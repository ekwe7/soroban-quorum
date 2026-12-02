export type RecoveryAction = "RELOAD" | "AUTH_PROMPT" | "CLONE_EXPIRED" | "CHECK_AUDIT" | "RETRY";

export interface ApiClientErrorOptions {
  status: number;
  code: string;
  message: string;
  details?: Record<string, unknown>;
  isNetworkError?: boolean;
  isTimeout?: boolean;
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;
  readonly isNetworkError: boolean;
  readonly isTimeout: boolean;

  constructor(options: ApiClientErrorOptions) {
    super(options.message);
    this.name = "ApiClientError";
    this.status = options.status;
    this.code = options.code;
    this.details = options.details;
    this.isNetworkError = options.isNetworkError ?? false;
    this.isTimeout = options.isTimeout ?? false;
  }
}

export interface NormalizedApiError {
  status: number;
  code: string;
  message: string;
  userMessage: string;
  recoveryAction: RecoveryAction;
  details?: Record<string, unknown>;
  isNetworkError: boolean;
  isTimeout: boolean;
}

interface StatusMapping {
  userMessage: string;
  recoveryAction: RecoveryAction;
}

const HTTP_STATUS_MAPPINGS: Record<number, StatusMapping> = {
  400: {
    userMessage: "The submitted data is invalid. Review the highlighted fields and try again.",
    recoveryAction: "RETRY",
  },
  401: {
    userMessage: "Operator authentication is required. Enter a valid Bearer token to continue.",
    recoveryAction: "AUTH_PROMPT",
  },
  403: {
    userMessage: "Access denied. Verify your operator credentials and permissions.",
    recoveryAction: "AUTH_PROMPT",
  },
  404: {
    userMessage: "The requested record was not found. Reload the latest state from the server.",
    recoveryAction: "RELOAD",
  },
  409: {
    userMessage: "This operation conflicts with the current request state. Reload before retrying.",
    recoveryAction: "RELOAD",
  },
  410: {
    userMessage:
      "This authorization has expired on-ledger. Clone or create a new signing request with a fresh expiration.",
    recoveryAction: "CLONE_EXPIRED",
  },
  422: {
    userMessage:
      "Authorization integrity verification failed. Inspect the audit trail before proceeding.",
    recoveryAction: "CHECK_AUDIT",
  },
  500: {
    userMessage: "The coordinator encountered an internal error. Retry shortly.",
    recoveryAction: "RETRY",
  },
  502: {
    userMessage: "Upstream blockchain or gateway communication failed. Retry after checking RPC.",
    recoveryAction: "RETRY",
  },
  503: {
    userMessage: "Coordinator database or Stellar RPC is currently unavailable. Retry shortly.",
    recoveryAction: "RETRY",
  },
};

export function normalizeApiError(error: unknown): NormalizedApiError {
  if (error instanceof ApiClientError) {
    if (error.isTimeout || error.code === "TIMEOUT") {
      return {
        status: error.status,
        code: "TIMEOUT",
        message: error.message,
        userMessage: "The request timed out while waiting for the coordinator or Stellar RPC.",
        recoveryAction: "RETRY",
        details: error.details,
        isNetworkError: false,
        isTimeout: true,
      };
    }

    if (error.isNetworkError || error.code === "NETWORK_ERROR") {
      return {
        status: error.status,
        code: "NETWORK_ERROR",
        message: error.message,
        userMessage: "Unable to reach the Soroban Quorum API. Check your network connection.",
        recoveryAction: "RETRY",
        details: error.details,
        isNetworkError: true,
        isTimeout: false,
      };
    }

    const mappedStatus = HTTP_STATUS_MAPPINGS[error.status];
    if (mappedStatus) {
      return {
        status: error.status,
        code: error.code,
        message: error.message,
        userMessage: mappedStatus.userMessage,
        recoveryAction: mappedStatus.recoveryAction,
        details: error.details,
        isNetworkError: false,
        isTimeout: false,
      };
    }

    return {
      status: error.status,
      code: error.code,
      message: error.message,
      userMessage: error.message,
      recoveryAction: error.status >= 500 ? "RETRY" : "RELOAD",
      details: error.details,
      isNetworkError: false,
      isTimeout: false,
    };
  }

  if (error instanceof Error && error.name === "AbortError") {
    return {
      status: 0,
      code: "TIMEOUT",
      message: error.message || "Request timed out",
      userMessage: "The request timed out while waiting for the coordinator or Stellar RPC.",
      recoveryAction: "RETRY",
      isNetworkError: false,
      isTimeout: true,
    };
  }

  if (error instanceof TypeError) {
    return {
      status: 0,
      code: "NETWORK_ERROR",
      message: error.message || "Network request failed",
      userMessage: "Unable to reach the Soroban Quorum API. Check your network connection.",
      recoveryAction: "RETRY",
      isNetworkError: true,
      isTimeout: false,
    };
  }

  const fallbackMessage = error instanceof Error ? error.message : String(error);
  return {
    status: 0,
    code: "UNKNOWN_ERROR",
    message: fallbackMessage,
    userMessage: fallbackMessage || "An unexpected error occurred.",
    recoveryAction: "RETRY",
    isNetworkError: false,
    isTimeout: false,
  };
}
