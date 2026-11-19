import crypto from 'node:crypto';
import { createAppError } from './appError.js';

function opaqueKey(value) {
  return crypto.createHash('sha256').update(String(value || 'unknown')).digest('hex').slice(0, 24);
}

export const DEFAULT_MAX_BUCKETS = 10_000;

export function createInMemoryRateLimiter({
  limit,
  windowMs,
  key,
  clock = () => Date.now(),
  maxBuckets = DEFAULT_MAX_BUCKETS,
}) {
  const buckets = new Map();
  const sweepExpired = (now) => {
    for (const [entryKey, entry] of buckets) {
      if (entry.resetAt <= now) buckets.delete(entryKey);
    }
  };
  const middleware = (req, _res, next) => {
    const now = clock();
    const bucketKey = opaqueKey(key(req));
    let bucket = buckets.get(bucketKey);
    if (!bucket || bucket.resetAt <= now) {
      if (buckets.size >= maxBuckets) {
        sweepExpired(now);
        while (buckets.size >= maxBuckets) {
          const oldestKey = buckets.keys().next().value;
          if (oldestKey === undefined) break;
          buckets.delete(oldestKey);
        }
      }
      bucket = { count: 0, resetAt: now + windowMs };
    }
    bucket.count += 1;
    buckets.set(bucketKey, bucket);
    if (bucket.count > limit) {
      const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      next(createAppError('RATE_LIMITED', 'Terlalu banyak permintaan. Coba lagi nanti.', {
        kind: 'rate_limit', retryAfterSeconds,
      }));
      return;
    }
    next();
  };
  middleware.reset = () => buckets.clear();
  middleware.size = () => buckets.size;
  return middleware;
}

export function ipRateLimitKey(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

export function userRateLimitKey(req) {
  return req.user?.uid || 'unauthenticated';
}
