import crypto from 'crypto';

const ALGORITHM = 'aes-256-gcm';

function decodeKey(raw, label = 'SESSION_ENCRYPTION_KEY') {
  if (Buffer.isBuffer(raw)) {
    if (raw.length !== 32) {
      throw new Error(`${label} harus 32 byte base64.`);
    }
    return raw;
  }
  if (!raw || typeof raw !== 'string') {
    throw new Error(`${label} belum di-set.`);
  }

  const key = Buffer.from(raw, 'base64');
  if (key.length !== 32) {
    throw new Error(`${label} harus 32 byte base64.`);
  }
  return key;
}

function getKey(explicitKey) {
  return decodeKey(explicitKey ?? process.env.SESSION_ENCRYPTION_KEY, 'SESSION_ENCRYPTION_KEY');
}

function resolveCandidateKeys(explicitKey, previousKeys = []) {
  const candidates = [getKey(explicitKey)];
  if (Array.isArray(previousKeys)) {
    for (const previous of previousKeys) {
      if (!previous) continue;
      candidates.push(decodeKey(previous, 'previousKeys'));
    }
  }
  return candidates;
}

export function encryptJson(value, { key, aad } = {}) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, getKey(key), iv);
  const hasAad = typeof aad === 'string' && aad.length > 0;
  if (hasAad) {
    cipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(value), 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  return {
    ...(hasAad ? { v: 2 } : {}),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: encrypted.toString('base64'),
  };
}

function decryptWithKey(encryptedObj, key, aad) {
  const iv = Buffer.from(encryptedObj.iv, 'base64');
  const tag = Buffer.from(encryptedObj.tag, 'base64');
  const data = Buffer.from(encryptedObj.data, 'base64');
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  if (encryptedObj.v === 2) {
    if (typeof aad !== 'string' || aad.length === 0) {
      throw new Error('AAD wajib disertakan untuk mendekripsi sesi v2.');
    }
    decipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
  return JSON.parse(decrypted.toString('utf8'));
}

export function decryptJson(encryptedObj, { key, aad, previousKeys } = {}) {
  const candidates = resolveCandidateKeys(key, previousKeys);
  let lastError;
  for (const candidateKey of candidates) {
    try {
      return decryptWithKey(encryptedObj, candidateKey, aad);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}
