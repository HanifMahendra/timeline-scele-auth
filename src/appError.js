const STATUS_BY_KIND = {
  validation: 400,
  auth: 401,
  access: 403,
  not_found: 404,
  conflict: 409,
  rate_limit: 429,
  unavailable: 503,
  internal: 500,
};

export class AppError extends Error {
  constructor(code, message, { kind = 'internal', statusCode, details, retryAfterSeconds } = {}) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.kind = kind;
    this.statusCode = statusCode || STATUS_BY_KIND[kind] || 500;
    this.details = details;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function createAppError(code, message, options) {
  return new AppError(code, message, options);
}

export function mapErrorToHttpResponse(error, requestId) {
  if (error?.type === 'entity.too.large') {
    return { statusCode: 413, body: { error: 'PAYLOAD_TOO_LARGE', message: 'Payload melebihi batas yang diizinkan.', requestId } };
  }
  if (error instanceof SyntaxError && error?.status === 400) {
    return { statusCode: 400, body: { error: 'INVALID_JSON', message: 'Payload JSON tidak valid.', requestId } };
  }
  if (error instanceof AppError) {
    return {
      statusCode: error.statusCode,
      retryAfterSeconds: error.retryAfterSeconds,
      body: {
        error: error.code,
        message: error.message,
        requestId,
        ...(Array.isArray(error.details) ? { issues: error.details } : {}),
        ...(error.retryAfterSeconds ? { retryAfterSeconds: error.retryAfterSeconds } : {}),
      },
    };
  }
  return { statusCode: 500, body: { error: 'INTERNAL_SERVER_ERROR', message: 'Permintaan gagal diproses.', requestId } };
}
