import { isIP } from 'node:net';

export const TRUSTED_RESOURCE_DOMAINS = Object.freeze([
  'geeksforgeeks.org', 'developer.mozilla.org', 'docs.python.org', 'docs.oracle.com',
  'freecodecamp.org', 'w3schools.com', 'khanacademy.org', 'pytorch.org',
  'scikit-learn.org', 'huggingface.co', 'coursera.org', 'edx.org', 'youtube.com', 'youtu.be',
]);

function isPrivateIpv4(hostname) {
  const parts = hostname.split('.').map(Number);
  return parts[0] === 10 || parts[0] === 127 || (parts[0] === 169 && parts[1] === 254) ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) || (parts[0] === 192 && parts[1] === 168) || parts[0] === 0;
}

function isPrivateIpv6(hostname) {
  const value = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return value === '::1' || value === '::' || value.startsWith('fc') || value.startsWith('fd') || value.startsWith('fe8') || value.startsWith('fe9') || value.startsWith('fea') || value.startsWith('feb');
}

export function validateResourceUrl(value, trustedDomains = TRUSTED_RESOURCE_DOMAINS) {
  let url;
  try { url = new URL(value); } catch { return { valid: false, reason: 'MALFORMED_URL' }; }
  if (url.protocol !== 'https:') return { valid: false, reason: 'HTTPS_REQUIRED' };
  if (url.username || url.password) return { valid: false, reason: 'CREDENTIALS_NOT_ALLOWED' };
  if (url.port) return { valid: false, reason: 'PORT_NOT_ALLOWED' };
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) return { valid: false, reason: 'LOCAL_HOST_NOT_ALLOWED' };
  const ipVersion = isIP(hostname.replace(/^\[|\]$/g, ''));
  if ((ipVersion === 4 && isPrivateIpv4(hostname)) || (ipVersion === 6 && isPrivateIpv6(hostname))) return { valid: false, reason: 'PRIVATE_IP_NOT_ALLOWED' };
  if (!trustedDomains.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`))) return { valid: false, reason: 'UNTRUSTED_DOMAIN' };
  return { valid: true, normalizedUrl: url.toString(), hostname };
}

export function validateResourceCatalog(resources) {
  const ids = new Set();
  const errors = [];
  for (const resource of resources) {
    if (!resource?.id || ids.has(resource.id)) errors.push({ id: resource?.id, reason: 'INVALID_OR_DUPLICATE_ID' });
    ids.add(resource?.id);
    if (resource?.isCurated !== true) errors.push({ id: resource?.id, reason: 'CURATED_FLAG_REQUIRED' });
    const result = validateResourceUrl(resource?.url);
    if (!result.valid) errors.push({ id: resource?.id, reason: result.reason });
  }
  return { valid: errors.length === 0, errors };
}
