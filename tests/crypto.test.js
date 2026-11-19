import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { decryptJson, encryptJson } from '../src/crypto.js';

test('AUD-12: crypto.js encrypts and decrypts JSON with unique IVs and rejects tampered ciphertext/tag', () => {
  const previousKey = process.env.SESSION_ENCRYPTION_KEY;
  process.env.SESSION_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
  try {
    const payload = { cookies: [{ name: 'MoodleSession', value: 'abc123' }] };
    const first = encryptJson(payload);
    const second = encryptJson(payload);

    assert.notEqual(first.iv, second.iv, 'each encryption must generate a fresh random IV');
    assert.deepEqual(decryptJson(first), payload);
    assert.deepEqual(decryptJson(second), payload);

    // Tampered tag must fail GCM authentication.
    const badTag = Buffer.from(first.tag, 'base64');
    badTag[0] ^= 0xff;
    assert.throws(() => decryptJson({ ...first, tag: badTag.toString('base64') }));

    // Tampered ciphertext must fail GCM authentication.
    const badData = Buffer.from(first.data, 'base64');
    badData[0] ^= 0xff;
    assert.throws(() => decryptJson({ ...first, data: badData.toString('base64') }));
  } finally {
    if (previousKey === undefined) delete process.env.SESSION_ENCRYPTION_KEY;
    else process.env.SESSION_ENCRYPTION_KEY = previousKey;
  }
});

test('AUD-12: crypto.js rejects missing or invalid-length SESSION_ENCRYPTION_KEY', () => {
  const previousKey = process.env.SESSION_ENCRYPTION_KEY;
  try {
    delete process.env.SESSION_ENCRYPTION_KEY;
    assert.throws(() => encryptJson({ ok: true }), /SESSION_ENCRYPTION_KEY/);
    process.env.SESSION_ENCRYPTION_KEY = Buffer.from('too-short').toString('base64');
    assert.throws(() => encryptJson({ ok: true }), /32 byte/);
  } finally {
    if (previousKey === undefined) delete process.env.SESSION_ENCRYPTION_KEY;
    else process.env.SESSION_ENCRYPTION_KEY = previousKey;
  }
});
