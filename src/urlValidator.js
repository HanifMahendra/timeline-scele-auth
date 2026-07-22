import net from 'node:net';

export const SCELE_HOSTNAME = 'scele.cs.ui.ac.id';

function normalizeHostname(hostname) {
  return hostname.toLowerCase().replace(/^\[|\]$/g, '');
}

export function isPrivateOrLocalHostname(hostname) {
  const normalized = normalizeHostname(hostname);
  if (
    normalized === 'localhost' ||
    normalized.endsWith('.localhost') ||
    normalized === '0.0.0.0'
  ) {
    return true;
  }

  const ipVersion = net.isIP(normalized);
  if (ipVersion === 6) {
    return (
      normalized === '::' ||
      normalized === '::1' ||
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      normalized.startsWith('fe8') ||
      normalized.startsWith('fe9') ||
      normalized.startsWith('fea') ||
      normalized.startsWith('feb')
    );
  }

  if (ipVersion !== 4) return false;

  const [a, b] = normalized.split('.').map(Number);
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

function hostnameMatches(hostname, trustedDomains, allowSubdomains) {
  return trustedDomains.some((trustedDomain) => {
    const normalizedDomain = normalizeHostname(trustedDomain);
    return (
      hostname === normalizedDomain ||
      (allowSubdomains && hostname.endsWith(`.${normalizedDomain}`))
    );
  });
}

export function validateTrustedUrl(
  value,
  {
    trustedDomains,
    allowSubdomains = false,
  }
) {
  if (typeof value !== 'string' || value.trim() === '') {
    return { valid: false, reason: 'URL_MISSING', normalizedUrl: '' };
  }

  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return { valid: false, reason: 'URL_MALFORMED', normalizedUrl: '' };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, reason: 'URL_PROTOCOL_NOT_ALLOWED', normalizedUrl: '' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, reason: 'URL_CREDENTIALS_NOT_ALLOWED', normalizedUrl: '' };
  }
  if (parsed.port && parsed.port !== '443') {
    return { valid: false, reason: 'URL_PORT_NOT_ALLOWED', normalizedUrl: '' };
  }

  const hostname = normalizeHostname(parsed.hostname);
  if (isPrivateOrLocalHostname(hostname)) {
    return { valid: false, reason: 'URL_PRIVATE_HOST_NOT_ALLOWED', normalizedUrl: '' };
  }
  if (!hostnameMatches(hostname, trustedDomains, allowSubdomains)) {
    return { valid: false, reason: 'URL_HOST_NOT_ALLOWED', normalizedUrl: '' };
  }

  parsed.hash = '';
  return {
    valid: true,
    reason: null,
    hostname,
    normalizedUrl: parsed.toString(),
  };
}

export function validateSceleUrl(value) {
  return validateTrustedUrl(value, {
    trustedDomains: [SCELE_HOSTNAME],
    allowSubdomains: false,
  });
}
