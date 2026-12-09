import type {
  ApiErrorEnvelope,
  AssembleAuthorizationResponse,
  AuditTrailQuery,
  AuditTrailResponse,
  CloseSigningSessionResponse,
  CreateSigningRequestPayload,
  CreateSigningSessionPayload,
  CreateSigningSessionResponse,
  GetSmartAccountQuery,
  GlobalAuditFeedQuery,
  GlobalAuditFeedResponse,
  HealthResponse,
  ListSigningRequestsQuery,
  ListSmartAccountsQuery,
  PaginatedSigningRequestsResponse,
  PaginatedSmartAccountsResponse,
  PublicRuntimeConfigDto,
  ReadyResponse,
  ReasonActionPayload,
  RegisterSmartAccountPayload,
  RelayerOperationalMetricsDto,
  ResimulatePayload,
  ResimulateTransactionResponse,
  SigningRequestDetailDto,
  SigningRequestSummaryDto,
  SmartAccountDetailDto,
  SmartAccountDto,
  SubmitSignaturePayload,
  SubmitTransactionPayload,
  SubmitTransactionResponse,
  UpdateSmartAccountPayload,
} from "../types/api";
import { isValidUuid } from "../utils/validation";
import { ApiClientError } from "./apiErrors";

const DEFAULT_API_BASE_URL = import.meta.env?.VITE_API_BASE_URL?.trim() || "http://localhost:3001";
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_SUBMIT_TIMEOUT_MS = 60_000;

export interface ApiCredentialsSnapshot {
  token: string | null;
  actorLabel?: string;
}

export interface ApiClientConfig {
  baseUrl?: string;
  defaultTimeoutMs?: number;
  submitTimeoutMs?: number;
  getCredentials?: () => ApiCredentialsSnapshot;
  onUnauthorized?: () => void;
  fetchImplementation?: typeof fetch;
}

function normalizeBaseUrl(rawBaseUrl: string): string {
  return rawBaseUrl.replace(/\/+$/, "");
}

const MAX_PAGINATION_LIMIT = 100;
const MAX_AUDIT_PAGINATION_LIMIT = 200;

function assertValidUuid(candidate: string, parameterName: string): void {
  if (!isValidUuid(candidate)) {
    throw new ApiClientError({
      status: 400,
      code: "VALIDATION_ERROR",
      message: `${parameterName} must be a valid UUID`,
    });
  }
}

function assertValidPagination(
  limit?: number,
  offset?: number,
  maxLimit: number = MAX_PAGINATION_LIMIT,
): void {
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > maxLimit)) {
    throw new ApiClientError({
      status: 400,
      code: "VALIDATION_ERROR",
      message: `limit must be an integer between 1 and ${maxLimit}`,
    });
  }
  if (offset !== undefined && (!Number.isInteger(offset) || offset < 0)) {
    throw new ApiClientError({
      status: 400,
      code: "VALIDATION_ERROR",
      message: "offset must be a non-negative integer",
    });
  }
}

function buildQueryString(
  queryParameters: Record<string, string | number | boolean | undefined>,
): string {
  const searchParams = new URLSearchParams();
  for (const [parameterKey, parameterValue] of Object.entries(queryParameters)) {
    if (parameterValue !== undefined && String(parameterValue).length > 0) {
      searchParams.set(parameterKey, String(parameterValue));
    }
  }
  const serializedParams = searchParams.toString();
  return serializedParams.length > 0 ? `?${serializedParams}` : "";
}

function inferErrorCodeFromStatus(httpStatus: number): string {
  switch (httpStatus) {
    case 400:
      return "VALIDATION_ERROR";
    case 401:
      return "UNAUTHORIZED";
    case 403:
      return "FORBIDDEN";
    case 404:
      return "NOT_FOUND";
    case 409:
      return "CONFLICT";
    case 410:
      return "EXPIRED_AUTHORIZATION";
    case 422:
      return "AUTHORIZATION_INTEGRITY_ERROR";
    case 429:
      return "RATE_LIMIT_EXCEEDED";
    case 502:
      return "BAD_GATEWAY";
    case 503:
      return "SERVICE_UNAVAILABLE";
    default:
      return httpStatus >= 500 ? "INTERNAL_ERROR" : "HTTP_ERROR";
  }
}

function isApiErrorEnvelope(parsedBody: unknown): parsedBody is ApiErrorEnvelope {
  if (typeof parsedBody !== "object" || parsedBody === null || !("error" in parsedBody)) {
    return false;
  }
  const nestedError = (parsedBody as { error?: unknown }).error;
  return typeof nestedError === "object" && nestedError !== null && "message" in nestedError;
}

export function createApiClient(config: ApiClientConfig = {}) {
  const baseUrl = normalizeBaseUrl(config.baseUrl ?? DEFAULT_API_BASE_URL);
  const defaultTimeoutMs = config.defaultTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const submitTimeoutMs = config.submitTimeoutMs ?? DEFAULT_SUBMIT_TIMEOUT_MS;

  async function executeRequest<TResponse>(
    path: string,
    options: {
      method?: "GET" | "POST" | "PATCH";
      body?: unknown;
      timeoutMs?: number;
    } = {},
  ): Promise<TResponse> {
    const resolvedFetch = config.fetchImplementation ?? globalThis.fetch;
    const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
    const abortController = new AbortController();
    const timeoutHandle = setTimeout(() => {
      abortController.abort();
    }, timeoutMs);

    const requestHeaders: Record<string, string> = {
      Accept: "application/json",
    };

    if (options.body !== undefined) {
      requestHeaders["Content-Type"] = "application/json";
    }

    const credentials = config.getCredentials?.();
    const bearerToken = credentials?.token?.trim() ?? "";
    if (bearerToken.length > 0) {
      requestHeaders["Authorization"] = `Bearer ${bearerToken}`;
    }

    const actorLabel = credentials?.actorLabel?.trim() ?? "";
    if (actorLabel.length > 0) {
      requestHeaders["x-quorum-actor"] = actorLabel;
    }

    let response: Response;
    try {
      response = await resolvedFetch(`${baseUrl}${path}`, {
        method: options.method ?? "GET",
        headers: requestHeaders,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: abortController.signal,
      });
    } catch (transportError) {
      if (transportError instanceof Error && transportError.name === "AbortError") {
        throw new ApiClientError({
          status: 0,
          code: "TIMEOUT",
          message: `Request timed out after ${timeoutMs}ms`,
          isTimeout: true,
        });
      }

      const networkMessage =
        transportError instanceof Error && transportError.message
          ? transportError.message
          : "Network request failed";
      throw new ApiClientError({
        status: 0,
        code: "NETWORK_ERROR",
        message: networkMessage,
        isNetworkError: true,
      });
    } finally {
      clearTimeout(timeoutHandle);
    }

    const rawResponseText = await response.text();
    let parsedBody: unknown = null;

    if (rawResponseText.trim().length > 0) {
      try {
        parsedBody = JSON.parse(rawResponseText);
      } catch {
        throw new ApiClientError({
          status: response.status || 502,
          code: response.status >= 500 ? "BAD_GATEWAY" : "INVALID_RESPONSE",
          message: `Expected JSON response from API (HTTP ${response.status})`,
        });
      }
    }

    if (!response.ok) {
      if (response.status === 401) {
        config.onUnauthorized?.();
      }

      if (isApiErrorEnvelope(parsedBody)) {
        throw new ApiClientError({
          status: response.status,
          code: parsedBody.error.code || inferErrorCodeFromStatus(response.status),
          message: String(parsedBody.error.message || `HTTP ${response.status}`),
          details: parsedBody.error.details,
        });
      }

      const readinessErrorMessage =
        typeof parsedBody === "object" &&
        parsedBody !== null &&
        "error" in parsedBody &&
        typeof (parsedBody as { error?: unknown }).error === "string"
          ? (parsedBody as { error: string }).error
          : `HTTP ${response.status}`;

      throw new ApiClientError({
        status: response.status,
        code: inferErrorCodeFromStatus(response.status),
        message: readinessErrorMessage,
      });
    }

    return parsedBody as TResponse;
  }

  return {
    getHealth: () => executeRequest<HealthResponse>("/health"),

    getReady: () => executeRequest<ReadyResponse>("/ready"),

    getPublicConfig: () => executeRequest<PublicRuntimeConfigDto>("/v1/config"),

    getOperationalMetrics: () => executeRequest<RelayerOperationalMetricsDto>("/v1/metrics"),

    listSmartAccounts: async (query: ListSmartAccountsQuery = {}) => {
      assertValidPagination(query.limit, query.offset);
      const queryString = buildQueryString({
        limit: query.limit,
        offset: query.offset,
        search: query.search,
      });
      return executeRequest<PaginatedSmartAccountsResponse>(`/v1/smart-accounts${queryString}`);
    },

    getSmartAccount: async (smartAccountId: string, query: GetSmartAccountQuery = {}) => {
      assertValidUuid(smartAccountId, "smartAccountId");
      const queryString = buildQueryString({
        inspectWasm: query.inspectWasm,
      });
      return executeRequest<SmartAccountDetailDto>(
        `/v1/smart-accounts/${smartAccountId}${queryString}`,
      );
    },

    registerSmartAccount: (payload: RegisterSmartAccountPayload) =>
      executeRequest<SmartAccountDto>("/v1/smart-accounts", {
        method: "POST",
        body: payload,
      }),

    updateSmartAccount: async (smartAccountId: string, payload: UpdateSmartAccountPayload) => {
      assertValidUuid(smartAccountId, "smartAccountId");
      return executeRequest<SmartAccountDto>(`/v1/smart-accounts/${smartAccountId}`, {
        method: "PATCH",
        body: payload,
      });
    },

    listSigningRequests: async (query: ListSigningRequestsQuery = {}) => {
      assertValidPagination(query.limit, query.offset, MAX_PAGINATION_LIMIT);
      if (query.smartAccountId !== undefined) {
        assertValidUuid(query.smartAccountId, "smartAccountId");
      }
      const queryString = buildQueryString({
        limit: query.limit,
        offset: query.offset,
        status: query.status,
        smartAccountId: query.smartAccountId,
        search: query.search,
      });
      return executeRequest<PaginatedSigningRequestsResponse>(`/v1/signing-requests${queryString}`);
    },

    getSigningRequest: async (signingRequestId: string) => {
      assertValidUuid(signingRequestId, "signingRequestId");
      return executeRequest<SigningRequestDetailDto>(`/v1/signing-requests/${signingRequestId}`);
    },

    createSigningRequest: (payload: CreateSigningRequestPayload) =>
      executeRequest<SigningRequestDetailDto>("/v1/signing-requests", {
        method: "POST",
        body: payload,
      }),

    createSigningSession: async (
      signingRequestId: string,
      body: CreateSigningSessionPayload = {},
    ) => {
      assertValidUuid(signingRequestId, "signingRequestId");
      return executeRequest<CreateSigningSessionResponse>(
        `/v1/signing-requests/${signingRequestId}/sessions`,
        {
          method: "POST",
          body,
        },
      );
    },

    closeSigningSession: async (
      signingRequestId: string,
      sessionId: string,
      body: ReasonActionPayload = {},
    ) => {
      assertValidUuid(signingRequestId, "signingRequestId");
      assertValidUuid(sessionId, "sessionId");
      return executeRequest<CloseSigningSessionResponse>(
        `/v1/signing-requests/${signingRequestId}/sessions/${sessionId}/close`,
        {
          method: "POST",
          body,
        },
      );
    },

    submitSignature: async (signingRequestId: string, payload: SubmitSignaturePayload) => {
      assertValidUuid(signingRequestId, "signingRequestId");
      return executeRequest<SigningRequestDetailDto>(
        `/v1/signing-requests/${signingRequestId}/signatures`,
        {
          method: "POST",
          body: payload,
        },
      );
    },

    assembleAuthorization: async (signingRequestId: string, sessionId?: string) => {
      assertValidUuid(signingRequestId, "signingRequestId");
      if (sessionId !== undefined) {
        assertValidUuid(sessionId, "sessionId");
      }
      return executeRequest<AssembleAuthorizationResponse>(
        `/v1/signing-requests/${signingRequestId}/assemble`,
        {
          method: "POST",
          body: sessionId !== undefined ? { sessionId } : {},
        },
      );
    },

    resimulateTransaction: async (signingRequestId: string, payload: ResimulatePayload) => {
      assertValidUuid(signingRequestId, "signingRequestId");
      return executeRequest<ResimulateTransactionResponse>(
        `/v1/signing-requests/${signingRequestId}/resimulate`,
        {
          method: "POST",
          body: payload,
        },
      );
    },

    submitTransaction: async (signingRequestId: string, payload: SubmitTransactionPayload) => {
      assertValidUuid(signingRequestId, "signingRequestId");
      return executeRequest<SubmitTransactionResponse>(
        `/v1/signing-requests/${signingRequestId}/submit`,
        {
          method: "POST",
          body: payload,
          timeoutMs: submitTimeoutMs,
        },
      );
    },

    cancelSigningRequest: async (signingRequestId: string, body: ReasonActionPayload = {}) => {
      assertValidUuid(signingRequestId, "signingRequestId");
      return executeRequest<SigningRequestDetailDto>(
        `/v1/signing-requests/${signingRequestId}/cancel`,
        {
          method: "POST",
          body,
        },
      );
    },

    retrySigningRequest: async (signingRequestId: string, body: ReasonActionPayload = {}) => {
      assertValidUuid(signingRequestId, "signingRequestId");
      return executeRequest<SigningRequestDetailDto>(
        `/v1/signing-requests/${signingRequestId}/retry`,
        {
          method: "POST",
          body,
        },
      );
    },

    getAuditTrail: async (signingRequestId: string, query: AuditTrailQuery = {}) => {
      assertValidUuid(signingRequestId, "signingRequestId");
      assertValidPagination(query.limit, query.offset, MAX_AUDIT_PAGINATION_LIMIT);
      const queryString = buildQueryString({
        limit: query.limit,
        offset: query.offset,
        fullVerify: query.fullVerify,
      });
      return executeRequest<AuditTrailResponse>(
        `/v1/signing-requests/${signingRequestId}/audit${queryString}`,
      );
    },

    listAuditEvents: async (query: GlobalAuditFeedQuery = {}) => {
      assertValidPagination(query.limit, query.offset, MAX_AUDIT_PAGINATION_LIMIT);
      if (query.entityId !== undefined) {
        assertValidUuid(query.entityId, "entityId");
      }
      const queryString = buildQueryString({
        entityType: query.entityType,
        entityId: query.entityId,
        eventType: query.eventType,
        actor: query.actor,
        limit: query.limit,
        offset: query.offset,
        fullVerify: query.fullVerify,
      });
      return executeRequest<GlobalAuditFeedResponse>(`/v1/audit${queryString}`);
    },
  };
}

async function collectAllPages<TItem>(
  fetchPage: (offset: number, limit: number) => Promise<{ items: TItem[]; total: number }>,
  pageLimit: number = MAX_PAGINATION_LIMIT,
): Promise<TItem[]> {
  assertValidPagination(pageLimit, 0, MAX_PAGINATION_LIMIT);
  const collectedItems: TItem[] = [];
  let currentOffset = 0;
  let totalItems = Infinity;

  while (collectedItems.length < totalItems) {
    const pageResponse = await fetchPage(currentOffset, pageLimit);
    const pageItems = Array.isArray(pageResponse?.items) ? pageResponse.items : [];
    collectedItems.push(...pageItems);

    totalItems =
      typeof pageResponse?.total === "number" ? pageResponse.total : collectedItems.length;
    if (pageItems.length < pageLimit || pageItems.length === 0) {
      break;
    }
    currentOffset += pageItems.length;
  }

  return collectedItems;
}

export async function fetchAllSmartAccounts(
  fetchPage: (
    query?: ListSmartAccountsQuery,
  ) => Promise<{ accounts: SmartAccountDto[]; total: number }>,
  pageLimit: number = MAX_PAGINATION_LIMIT,
): Promise<SmartAccountDto[]> {
  return collectAllPages<SmartAccountDto>(async (offset, limit) => {
    const pageResponse = await fetchPage({ limit, offset });
    return {
      items: Array.isArray(pageResponse?.accounts) ? pageResponse.accounts : [],
      total: typeof pageResponse?.total === "number" ? pageResponse.total : 0,
    };
  }, pageLimit);
}

export async function fetchAllSigningRequests(
  fetchPage: (
    query?: ListSigningRequestsQuery,
  ) => Promise<{ requests: SigningRequestSummaryDto[]; total: number }>,
  baseQuery: Omit<ListSigningRequestsQuery, "limit" | "offset"> = {},
  pageLimit: number = MAX_PAGINATION_LIMIT,
): Promise<SigningRequestSummaryDto[]> {
  return collectAllPages<SigningRequestSummaryDto>(async (offset, limit) => {
    const pageResponse = await fetchPage({
      ...baseQuery,
      limit,
      offset,
    });
    return {
      items: Array.isArray(pageResponse?.requests) ? pageResponse.requests : [],
      total: typeof pageResponse?.total === "number" ? pageResponse.total : 0,
    };
  }, pageLimit);
}

export const apiClient = createApiClient();
