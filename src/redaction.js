const SENSITIVE_KEY = /^(password|authorization|cookie|set-cookie|token|idtoken|customtoken|storagestate|serviceaccount|firebase_service_account_json|private_key|client_email|session|buffer|rawhtml|filecontent)$/i;
const SECRET_TEXT = /(bearer\s+)[A-Za-z0-9._~+/=-]+|-----BEGIN [A-Z ]*PRIVATE KEY-----/gi;
const REDACTED = '[REDACTED]';
const TRUNCATED = '[TRUNCATED]';

function sanitizeString(value) {
  return value.replace(SECRET_TEXT, (_match, prefix) => prefix ? `${prefix}${REDACTED}` : REDACTED).slice(0, 2_000);
}

export function redactSensitive(value, { maxDepth = 6, maxEntries = 50 } = {}) {
  const seen = new WeakSet();
  function visit(current, depth, key = '') {
    if (SENSITIVE_KEY.test(key)) return REDACTED;
    if (current === null || current === undefined || typeof current === 'boolean' || typeof current === 'number') return current;
    if (typeof current === 'string') return sanitizeString(current);
    if (typeof current === 'bigint') return String(current);
    if (typeof current === 'function' || typeof current === 'symbol') return `[${typeof current}]`;
    if (depth >= maxDepth) return TRUNCATED;
    if (typeof current !== 'object') return sanitizeString(String(current));
    if (seen.has(current)) return '[CIRCULAR]';
    seen.add(current);
    if (current instanceof Error) {
      return {
        name: sanitizeString(String(current.name || 'Error')),
        message: sanitizeString(String(current.message || 'Error')),
        ...(typeof current.code === 'string' ? { code: sanitizeString(current.code) } : {}),
      };
    }
    if (Array.isArray(current)) {
      return current.slice(0, maxEntries).map((item) => visit(item, depth + 1));
    }
    const output = {};
    for (const [childKey, childValue] of Object.entries(current).slice(0, maxEntries)) {
      output[childKey] = visit(childValue, depth + 1, childKey);
    }
    return output;
  }
  return visit(value, 0);
}

export function isSensitiveKey(key) {
  return SENSITIVE_KEY.test(String(key));
}
