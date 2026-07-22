import { mapErrorToHttpResponse } from './appError.js';
import { routeTemplate } from './metrics.js';

export function createHttpErrorMiddleware(logger = console, metrics) {
  return function httpErrorMiddleware(error, req, res, _next) {
    const mapped = mapErrorToHttpResponse(error, req.requestId);
    if (mapped.retryAfterSeconds) res.set('Retry-After', String(mapped.retryAfterSeconds));
    if (mapped.statusCode >= 500) logger.error?.('http_request_failed', {
      requestId: req.requestId,
      method: req.method,
      route: routeTemplate(req),
      errorCode: typeof error?.code === 'string' ? error.code.slice(0, 80) : 'INTERNAL_SERVER_ERROR',
    });
    if (/firestore|firebase/i.test(String(error?.name || error?.code || ''))) {
      metrics?.increment('firestore_operation_failures_total', { errorCode: mapped.body.error });
    }
    if (!res.headersSent) res.status(mapped.statusCode).json(mapped.body);
  };
}
