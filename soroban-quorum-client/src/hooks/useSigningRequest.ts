import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useOperatorAuth } from "../context/OperatorAuthContext";
import { createApiClient } from "../services/api";
import { ApiClientError, normalizeApiError } from "../services/apiErrors";
import type { SigningRequestDetailDto, SigningRequestStatus } from "../types/api";
import { isValidUuid } from "../utils/validation";

export const SIGNING_REQUEST_POLL_INTERVAL_MS = 15_000;

const POLLABLE_STATUSES: ReadonlySet<SigningRequestStatus> = new Set([
  "OPEN",
  "READY",
  "SUBMITTED",
]);

const INTERACTIVE_INPUT_TAGS: ReadonlySet<string> = new Set([
  "INPUT",
  "TEXTAREA",
  "SELECT",
]);

export interface SigningRequestQueryClient {
  getSigningRequest: (signingRequestId: string) => Promise<SigningRequestDetailDto>;
}

export interface UseSigningRequestOptions {
  requestId: string;
  client?: SigningRequestQueryClient;
  pausePolling?: boolean;
  pollIntervalMs?: number;
}

export interface UseSigningRequestResult {
  signingRequest: SigningRequestDetailDto | null;
  isLoading: boolean;
  isRefreshing: boolean;
  isInvalidUuid: boolean;
  isNotFound: boolean;
  errorMessage: string | null;
  autoRefreshEnabled: boolean;
  setAutoRefreshEnabled: (enabled: boolean) => void;
  refresh: () => Promise<void>;
  setSigningRequest: (updatedRequest: SigningRequestDetailDto) => void;
}

function isInteractiveElementFocused(): boolean {
  if (typeof document === "undefined") {
    return false;
  }
  const activeElement = document.activeElement;
  if (!activeElement) {
    return false;
  }
  return INTERACTIVE_INPUT_TAGS.has(activeElement.tagName);
}

/**
 * Fetches and polls a single signing request by UUID.
 * Rejects non-UUID route parameters client-side before issuing any network request,
 * and pauses 15s polling while an input/textarea/select has focus or pausePolling is true.
 */
export function useSigningRequest({
  requestId,
  client,
  pausePolling = false,
  pollIntervalMs = SIGNING_REQUEST_POLL_INTERVAL_MS,
}: UseSigningRequestOptions): UseSigningRequestResult {
  const { token, actorLabel, onUnauthorized } = useOperatorAuth();
  const tokenRef = useRef(token);
  const actorLabelRef = useRef(actorLabel);
  tokenRef.current = token;
  actorLabelRef.current = actorLabel;

  const resolvedClient = useMemo((): SigningRequestQueryClient => {
    if (client) {
      return client;
    }
    return createApiClient({
      getCredentials: () => ({
        token: tokenRef.current,
        actorLabel: actorLabelRef.current,
      }),
      onUnauthorized,
    });
  }, [client, onUnauthorized]);

  const isRequestIdValidUuid = isValidUuid(requestId);

  const [signingRequest, setSigningRequest] = useState<SigningRequestDetailDto | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(isRequestIdValidUuid);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [isInvalidUuid, setIsInvalidUuid] = useState<boolean>(!isRequestIdValidUuid);
  const [isNotFound, setIsNotFound] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [autoRefreshEnabled, setAutoRefreshEnabled] = useState<boolean>(true);

  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const fetchSigningRequest = useCallback(
    async (isBackgroundRefresh: boolean) => {
      if (!isRequestIdValidUuid) {
        if (isMountedRef.current) {
          setIsInvalidUuid(true);
          setIsLoading(false);
          setIsRefreshing(false);
          setSigningRequest(null);
        }
        return;
      }

      if (isMountedRef.current) {
        setIsInvalidUuid(false);
        setIsNotFound(false);
        setErrorMessage(null);
        if (isBackgroundRefresh) {
          setIsRefreshing(true);
        } else {
          setIsLoading(true);
        }
      }

      try {
        const fetchedDetail = await resolvedClient.getSigningRequest(requestId);
        if (!isMountedRef.current) {
          return;
        }
        setSigningRequest(fetchedDetail);
      } catch (caughtError) {
        if (!isMountedRef.current) {
          return;
        }

        if (caughtError instanceof ApiClientError && caughtError.status === 401) {
          onUnauthorized();
          return;
        }

        const normalizedError = normalizeApiError(caughtError);
        if (
          normalizedError.status === 400 ||
          (caughtError instanceof ApiClientError && caughtError.status === 400)
        ) {
          setIsInvalidUuid(true);
          setSigningRequest(null);
          return;
        }

        if (
          normalizedError.status === 404 ||
          normalizedError.code === "NOT_FOUND" ||
          (caughtError instanceof ApiClientError && caughtError.status === 404)
        ) {
          setIsNotFound(true);
          setSigningRequest(null);
          return;
        }

        setErrorMessage(normalizedError.userMessage);
      } finally {
        if (isMountedRef.current) {
          setIsLoading(false);
          setIsRefreshing(false);
        }
      }
    },
    [isRequestIdValidUuid, onUnauthorized, requestId, resolvedClient],
  );

  useEffect(() => {
    void fetchSigningRequest(false);
  }, [fetchSigningRequest]);

  const refresh = useCallback(async () => {
    await fetchSigningRequest(true);
  }, [fetchSigningRequest]);

  const currentStatus = signingRequest?.status ?? null;
  const shouldPollStatus = currentStatus !== null && POLLABLE_STATUSES.has(currentStatus);

  useEffect(() => {
    if (!isRequestIdValidUuid || !autoRefreshEnabled || !shouldPollStatus || pausePolling) {
      return;
    }

    const intervalHandle = setInterval(() => {
      if (isInteractiveElementFocused()) {
        return;
      }
      void fetchSigningRequest(true);
    }, pollIntervalMs);

    return () => {
      clearInterval(intervalHandle);
    };
  }, [
    autoRefreshEnabled,
    fetchSigningRequest,
    isRequestIdValidUuid,
    pausePolling,
    pollIntervalMs,
    shouldPollStatus,
  ]);

  return {
    signingRequest,
    isLoading,
    isRefreshing,
    isInvalidUuid,
    isNotFound,
    errorMessage,
    autoRefreshEnabled,
    setAutoRefreshEnabled,
    refresh,
    setSigningRequest,
  };
}
