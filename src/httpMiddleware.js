import crypto from 'node:crypto';
import { createAppError } from './appError.js';
import { routeTemplate } from './metrics.js';

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;

export function createRequestIdMiddleware({ randomBytes = crypto.randomBytes } = {}) {
  return (req, res, next) => {
    const incoming = req.get('x-request-id');
    req.requestId = incoming && REQUEST_ID_PATTERN.test(incoming)
      ? incoming
      : `req_${randomBytes(12).toString('base64url')}`;
    res.set('X-Request-ID', req.requestId);
    next();
  };
}

export function createSecurityHeadersMiddleware() {
  return (_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Cache-Control': 'no-store',
    });
    next();
  };
}

export function createCorsOriginValidator(allowedOrigins) {
  const allowed = new Set(allowedOrigins);
  return (origin, callback) => {
    if (!origin) return callback(null, true);
    let normalized;
    try {
      const parsed = new URL(origin);
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
        throw new Error('invalid');
      }
      normalized = parsed.origin;
    } catch {
      return callback(createAppError('CORS_ORIGIN_INVALID', 'Origin permintaan tidak valid.', { kind: 'access' }));
    }
    return allowed.has(normalized)
      ? callback(null, true)
      : callback(createAppError('CORS_ORIGIN_DENIED', 'Origin tidak diizinkan.', { kind: 'access' }));
  };
}

export function createRequestTelemetryMiddleware({ logger, metrics, clock = () => Date.now() }) {
  return (req, res, next) => {
    const startedAt = clock();
    res.once('finish', () => {
      const labels = { route: routeTemplate(req), statusGroup: `${Math.floor(res.statusCode / 100)}xx` };
      metrics?.increment('http_requests_total', labels);
      metrics?.observe('http_request_duration_ms', clock() - startedAt, labels);
      logger?.info?.('http_request_completed', {
        requestId: req.requestId,
        route: labels.route,
        method: req.method,
        statusCode: res.statusCode,
        durationMs: Math.max(0, clock() - startedAt),
      });
    });
    next();
  };
}

export function createTimeoutMiddleware({ normalMs, importMs, scrapeMs, logger }) {
  return (req, res, next) => {
    const path = String(req.path || req.url || '');
    const timeoutMs = path === '/scrape' ? scrapeMs : path.includes('/imports') ? importMs : normalMs;
    const controller = new AbortController();
    req.abortSignal = controller.signal;
    const timer = setTimeout(() => {
      controller.abort(new Error('request_timeout'));
      logger?.warn?.('http_request_timeout', { requestId: req.requestId, route: path.slice(0, 120), method: req.method });
      if (!res.headersSent) {
        res.status(503).json({ error: 'REQUEST_TIMEOUT', message: 'Permintaan melewati batas waktu.', requestId: req.requestId });
      }
    }, timeoutMs);
    timer.unref?.();
    const clear = () => clearTimeout(timer);
    res.once('finish', clear);
    res.once('close', () => {
      clear();
      if (!res.writableEnded) controller.abort(new Error('client_aborted'));
    });
    next();
  };
}
