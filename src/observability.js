import crypto from 'node:crypto';
import { createLogger } from './logger.js';

export function uidReference(uid) {
  return crypto
    .createHash('sha256')
    .update(String(uid || ''))
    .digest('hex')
    .slice(0, 12);
}

export function createStructuredLogger(baseLogger = console, options = {}) {
  return createLogger({ baseLogger, ...options });
}
