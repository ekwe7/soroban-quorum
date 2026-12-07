export class QuorumError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    statusCode = 400,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export class ValidationError extends QuorumError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("VALIDATION_ERROR", message, 400, details);
  }
}

export class UnauthorizedError extends QuorumError {
  constructor(message = "Unauthorized", details?: Record<string, unknown>) {
    super("UNAUTHORIZED", message, 401, details);
  }
}

export class AuthorizationIntegrityError extends QuorumError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("AUTHORIZATION_INTEGRITY_ERROR", message, 422, details);
  }
}

export class ExpiredAuthorizationError extends QuorumError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("EXPIRED_AUTHORIZATION", message, 410, details);
  }
}

export class ConflictError extends QuorumError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("CONFLICT", message, 409, details);
  }
}

export class NotFoundError extends QuorumError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("NOT_FOUND", message, 404, details);
  }
}

export class BlockchainSubmissionError extends QuorumError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("BLOCKCHAIN_SUBMISSION_ERROR", message, 502, details);
  }
}

export class RateLimitExceededError extends QuorumError {
  constructor(message = "Rate limit exceeded", details?: Record<string, unknown>) {
    super("RATE_LIMIT_EXCEEDED", message, 429, details);
  }
}
