import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import {
  createDiscordRouter,
  formatDiscordCommandReply,
  verifyDiscordSignature,
} from '../src/discord/discordBot.js';

function createFakeDb() {
  const collections = new Map();
  const getCol = (name) => {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name);
  };
  return {
    collection(name) {
      const store = getCol(name);
      return {
        doc(id) {
          const ref = {
            id,
            async get() {
              const data = store.get(id);
              return { id, exists: data !== undefined, data: () => data, ref };
            },
            async set(value) {
              store.set(id, value);
            },
            async delete() {
              store.delete(id);
            },
          };
          return ref;
        },
        where(field, _op, value) {
          const matchDocs = () =>
            [...store.entries()]
              .filter(([, data]) => data?.[field] === value)
              .map(([id, data]) => ({
                id,
                exists: true,
                data: () => data,
                ref: { async delete() { store.delete(id); } },
              }));
          return {
            limit(n) {
              return {
                async get() {
                  const docs = matchDocs().slice(0, n);
                  return { empty: docs.length === 0, docs };
                },
              };
            },
            async get() {
              const docs = matchDocs();
              return { empty: docs.length === 0, docs };
            },
          };
        },
        async get() {
          const docs = [...store.entries()].map(([id, data]) => ({
            id,
            exists: true,
            data: () => data,
          }));
          return { empty: docs.length === 0, docs };
        },
      };
    },
  };
}

function generateEd25519Pair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
  const rawPublicKeyHex = spkiDer.subarray(spkiDer.length - 32).toString('hex');
  return { rawPublicKeyHex, privateKey };
}

function signBody(privateKey, timestamp, rawBody) {
  const message = Buffer.concat([Buffer.from(timestamp, 'utf8'), Buffer.from(rawBody, 'utf8')]);
  return crypto.sign(null, message, privateKey).toString('hex');
}

async function withTestServer(router, fn) {
  const app = express();
  app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } }));
  app.use('/bot/discord', router);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('verifyDiscordSignature validates genuine Ed25519 signatures and rejects tampered payloads', () => {
  const { rawPublicKeyHex, privateKey } = generateEd25519Pair();
  const timestamp = '1763500000';
  const rawBody = JSON.stringify({ type: 1 });
  const signatureHex = signBody(privateKey, timestamp, rawBody);

  assert.equal(verifyDiscordSignature({ publicKeyHex: rawPublicKeyHex, signatureHex, timestamp, rawBody }), true);
  assert.equal(verifyDiscordSignature({ publicKeyHex: rawPublicKeyHex, signatureHex, timestamp, rawBody: '{"type":2}' }), false);
  assert.equal(verifyDiscordSignature({ publicKeyHex: rawPublicKeyHex, signatureHex: '00'.repeat(64), timestamp, rawBody }), false);
});

test('formatDiscordCommandReply excludes completed and SCELE-submitted tasks and groups in WIB', () => {
  const nowMs = Date.parse('2026-11-20T03:00:00+07:00');
  const timelineDoc = {
    today: [
      {
        activityId: 'a1',
        title: 'LK5',
        course: 'SDA',
        deadlineISO: '2026-11-20T22:00:00+07:00',
        url: 'https://scele.cs.ui.ac.id/mod/assign/view.php?id=101',
        submissionStatus: 'not_submitted',
      },
      {
        activityId: 'a2',
        title: 'Worksheet 06',
        course: 'SDA',
        deadlineISO: '2026-11-20T23:55:00+07:00',
        url: 'https://scele.cs.ui.ac.id/mod/assign/view.php?id=102',
        submissionStatus: 'submitted',
      },
    ],
    upcoming: [
      {
        activityId: 'a3',
        title: 'Lab 7',
        course: 'PBP',
        deadlineISO: '2026-11-22T20:00:00+07:00',
        url: 'https://scele.cs.ui.ac.id/mod/assign/view.php?id=103',
        submissionStatus: 'draft',
      },
    ],
    overdue: [],
  };

  const todayReply = formatDiscordCommandReply('today', timelineDoc, [], nowMs);
  assert.match(todayReply, /LK5/);
  assert.doesNotMatch(todayReply, /Worksheet 06/);

  const upcomingReply = formatDiscordCommandReply('upcoming', timelineDoc, [], nowMs);
  assert.match(upcomingReply, /Lab 7/);
  assert.match(upcomingReply, /\*\(Draft\)\*/);
});

test('Discord router handles PING, pairing (/link), /today, and authenticated daily-digest', async () => {
  const db = createFakeDb();
  const { rawPublicKeyHex, privateKey } = generateEd25519Pair();
  const fixedNow = Date.parse('2026-11-20T07:00:00+07:00');
  const sentMessages = [];

  await db.collection('userTimelines').doc('uid-hanif').set({
    today: [
      {
        activityId: 'a1',
        title: 'LK5',
        course: 'SDA',
        deadlineISO: '2026-11-20T22:00:00+07:00',
        url: 'https://scele.cs.ui.ac.id/mod/assign/view.php?id=101',
      },
    ],
    upcoming: [],
    overdue: [],
  });

  const router = createDiscordRouter({
    db,
    requireFirebaseUser: (req, _res, next) => { req.user = { uid: 'uid-hanif' }; next(); },
    env: {
      DISCORD_APP_ID: '123456789012345678',
      DISCORD_PUBLIC_KEY: rawPublicKeyHex,
      DISCORD_BOT_TOKEN: 'bot-token-test',
      DISCORD_DIGEST_SECRET: 'super-secret-digest-token',
    },
    now: () => fixedNow,
    fetchImpl: async (url, init) => {
      if (url.endsWith('/users/@me/channels')) {
        return { ok: true, json: async () => ({ id: 'dm-channel-99' }) };
      }
      sentMessages.push({ url, body: JSON.parse(init.body) });
      return { ok: true, json: async () => ({}) };
    },
  });

  await withTestServer(router, async (baseUrl) => {
    // 1. PING interaction
    const pingBody = JSON.stringify({ type: 1 });
    const pingRes = await fetch(`${baseUrl}/bot/discord/interactions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Signature-Timestamp': '1763500001',
        'X-Signature-Ed25519': signBody(privateKey, '1763500001', pingBody),
      },
      body: pingBody,
    });
    assert.equal(pingRes.status, 200);
    assert.deepEqual(await pingRes.json(), { type: 1 });

    // 2. Generate pairing code from dashboard
    const codeRes = await fetch(`${baseUrl}/bot/discord/link-code`, { method: 'POST' });
    assert.equal(codeRes.status, 201);
    const { code } = await codeRes.json();
    assert.match(code, /^[A-Z0-9]{6}$/);

    // 3. Link Discord user via /link slash command
    const linkBody = JSON.stringify({
      type: 2,
      user: { id: 'discord-user-42' },
      data: { name: 'link', options: [{ name: 'code', value: code }] },
    });
    const linkRes = await fetch(`${baseUrl}/bot/discord/interactions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Signature-Timestamp': '1763500002',
        'X-Signature-Ed25519': signBody(privateKey, '1763500002', linkBody),
      },
      body: linkBody,
    });
    assert.equal(linkRes.status, 200);
    const linkPayload = await linkRes.json();
    assert.match(linkPayload.data.content, /Berhasil terhubung/);

    // 4. Query /today via Discord slash command
    const todayBody = JSON.stringify({
      type: 2,
      user: { id: 'discord-user-42' },
      data: { name: 'today' },
    });
    const todayRes = await fetch(`${baseUrl}/bot/discord/interactions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Signature-Timestamp': '1763500003',
        'X-Signature-Ed25519': signBody(privateKey, '1763500003', todayBody),
      },
      body: todayBody,
    });
    assert.equal(todayRes.status, 200);
    const todayPayload = await todayRes.json();
    assert.match(todayPayload.data.content, /LK5/);
    assert.match(todayPayload.data.content, /Terakhir sinkron:/);
    // Because no sceleSessions doc exists yet, /today proactively warns & attaches the Login button!
    assert.match(todayPayload.data.content, /Sesi SCELE sudah berakhir/);
    assert.equal(todayPayload.data.components?.[0]?.components?.[0]?.url, 'https://timeline-automated-scraper.web.app');

    // 4b. /login and /sync return redirect button to Scheduler Web when session is missing/logged out
    const loginBody = JSON.stringify({
      type: 2,
      user: { id: 'discord-user-42' },
      data: { name: 'login' },
    });
    const loginRes = await fetch(`${baseUrl}/bot/discord/interactions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Signature-Timestamp': '1763500004',
        'X-Signature-Ed25519': signBody(privateKey, '1763500004', loginBody),
      },
      body: loginBody,
    });
    assert.equal(loginRes.status, 200);
    const loginPayload = await loginRes.json();
    assert.equal(loginPayload.data.components?.[0]?.components?.[0]?.url, 'https://timeline-automated-scraper.web.app');

    const syncBody = JSON.stringify({
      type: 2,
      user: { id: 'discord-user-42' },
      data: { name: 'sync' },
    });
    const syncRes = await fetch(`${baseUrl}/bot/discord/interactions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Signature-Timestamp': '1763500005',
        'X-Signature-Ed25519': signBody(privateKey, '1763500005', syncBody),
      },
      body: syncBody,
    });
    assert.equal(syncRes.status, 200);
    const syncPayload = await syncRes.json();
    assert.match(syncPayload.data.content, /belum aktif atau sudah kedaluwarsa/);
    assert.equal(syncPayload.data.components?.[0]?.components?.[0]?.url, 'https://timeline-automated-scraper.web.app');

    // 5. Daily digest rejects wrong token, sends at matching WIB hour, and deduplicates same day
    const unauthDigest = await fetch(`${baseUrl}/bot/discord/daily-digest`, { method: 'POST' });
    assert.equal(unauthDigest.status, 401);

    // Update preferred hour to 20:00 WIB (fixedNow is 07:00 WIB -> should skip)
    const prefRes = await fetch(`${baseUrl}/bot/discord/preferences`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reminderHourWib: 20, reminderEnabled: true }),
    });
    assert.equal(prefRes.status, 200);
    assert.equal((await prefRes.json()).reminderHourWib, 20);

    const skipDigest = await fetch(`${baseUrl}/bot/discord/daily-digest`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super-secret-digest-token' },
    });
    assert.equal(skipDigest.status, 200);
    assert.equal((await skipDigest.json()).sent, 0);

    // Set preferred hour back to 07:00 WIB -> sends once, second call on same day skips
    await fetch(`${baseUrl}/bot/discord/preferences`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reminderHourWib: 7 }),
    });

    const okDigest = await fetch(`${baseUrl}/bot/discord/daily-digest`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super-secret-digest-token' },
    });
    assert.equal(okDigest.status, 200);
    const digestJson = await okDigest.json();
    assert.equal(digestJson.sent, 1);
    assert.equal(sentMessages.length, 1);
    assert.match(sentMessages[0].body.content, /Update Harian Scheduler/);
    assert.match(sentMessages[0].body.content, /LK5/);

    const secondDigest = await fetch(`${baseUrl}/bot/discord/daily-digest`, {
      method: 'POST',
      headers: { Authorization: 'Bearer super-secret-digest-token' },
    });
    assert.equal((await secondDigest.json()).sent, 0);
  });
});
