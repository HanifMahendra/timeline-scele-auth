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

test('AUD-10: v2 encryption binds AAD uid, rejects cross-uid decryption, and supports v1 legacy fallback + previousKeys rotation', () => {
  const previousKey = process.env.SESSION_ENCRYPTION_KEY;
  const oldKey = crypto.randomBytes(32);
  const newKey = crypto.randomBytes(32);
  const oldKeyBase64 = oldKey.toString('base64');
  const newKeyBase64 = newKey.toString('base64');

  try {
    process.env.SESSION_ENCRYPTION_KEY = oldKeyBase64;
    const payload = { cookies: [{ name: 'MoodleSession', value: 'secret-session' }] };

    // 1. Simulate a pre-existing v1 legacy ciphertext already stored in Firestore (no v field, no AAD).
    const iv = crypto.randomBytes(12);
    const legacyCipher = crypto.createCipheriv('aes-256-gcm', oldKey, iv);
    const legacyData = Buffer.concat([legacyCipher.update(JSON.stringify(payload), 'utf8'), legacyCipher.final()]);
    const legacyStored = {
      iv: iv.toString('base64'),
      tag: legacyCipher.getAuthTag().toString('base64'),
      data: legacyData.toString('base64'),
    };
    assert.deepEqual(decryptJson(legacyStored, { aad: 'scele_user_a' }), payload);

    // 2. Explicit v1 round-trip (encryptJson without aad) still works.
    const v1 = encryptJson(payload);
    assert.equal(v1.v, undefined);
    assert.deepEqual(decryptJson(v1), payload);
    assert.deepEqual(decryptJson(v1, { aad: 'scele_user_a' }), payload);

    // 3. v2 round-trip with AAD uid succeeds for same uid and FAILS for another uid or missing aad.
    const v2 = encryptJson(payload, { aad: 'scele_user_a' });
    assert.equal(v2.v, 2);
    assert.deepEqual(decryptJson(v2, { aad: 'scele_user_a' }), payload);
    assert.throws(() => decryptJson(v2, { aad: 'scele_user_b' }), 'cross-uid decryption of v2 must fail');
    assert.throws(() => decryptJson(v2), 'missing AAD on v2 must fail');

    // 4. Key rotation: after rotating SESSION_ENCRYPTION_KEY to newKey, decrypting old v1 and v2
    //    succeeds when previousKeys contains oldKey, and fails without previousKeys.
    process.env.SESSION_ENCRYPTION_KEY = newKeyBase64;
    assert.throws(() => decryptJson(legacyStored, { aad: 'scele_user_a' }));
    assert.throws(() => decryptJson(v2, { aad: 'scele_user_a' }));
    assert.deepEqual(
      decryptJson(legacyStored, { aad: 'scele_user_a', previousKeys: [oldKeyBase64] }),
      payload
    );
    assert.deepEqual(
      decryptJson(v2, { aad: 'scele_user_a', previousKeys: [oldKeyBase64] }),
      payload
    );
    assert.throws(
      () => decryptJson(v2, { aad: 'scele_user_b', previousKeys: [oldKeyBase64] }),
      'cross-uid decryption must still fail even with previousKeys'
    );
  } finally {
    if (previousKey === undefined) delete process.env.SESSION_ENCRYPTION_KEY;
    else process.env.SESSION_ENCRYPTION_KEY = previousKey;
  }
});
