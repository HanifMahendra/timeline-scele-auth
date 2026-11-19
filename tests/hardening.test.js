import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { loadConfig, assertSafeRuntimeEnvironment, ConfigurationError } from '../src/config.js';
import { redactSensitive } from '../src/redaction.js';
import { createLogger } from '../src/logger.js';
import { createMetrics, routeTemplate } from '../src/metrics.js';
import { AppError } from '../src/appError.js';
import { createHttpErrorMiddleware } from '../src/httpErrorMiddleware.js';
import { createCorsOriginValidator, createRequestIdMiddleware, createSecurityHeadersMiddleware } from '../src/httpMiddleware.js';
import { createInMemoryRateLimiter } from '../src/rateLimit.js';
import { createGracefulShutdown } from '../src/gracefulShutdown.js';
import { createApplication, createReadinessChecker, uidForUsername } from '../src/server.js';

const testEnv = (overrides = {}) => ({
  APP_ENV: 'test',
  FIREBASE_PROJECT_ID: 'demo-scele-timeline',
  ALLOWED_ORIGINS: 'http://localhost:3001',
  ...overrides,
});

async function listen(t, app) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test('configuration parses full integers and rejects NaN, infinity, and invalid URLs without values', () => {
  assert.equal(loadConfig(testEnv({ PORT: '7860' })).port, 7860);
  for (const value of ['1x', 'NaN', 'Infinity', '0']) {
    assert.throws(() => loadConfig(testEnv({ PORT: value })), (error) => {
      assert.equal(error instanceof ConfigurationError, true);
      assert.equal(error.message.includes(value), false);
      return true;
    });
  }
  assert.throws(() => loadConfig(testEnv({ ALLOWED_ORIGINS: 'https://good.test.evil.test/path' })), /ALLOWED_ORIGINS/);
  assert.throws(() => loadConfig(testEnv({ MAX_IMPORT_ROWS: '2000x' })), /MAX_IMPORT_ROWS/);
});

test('production requires explicit safe config and valid 32-byte encryption key', () => {
  assert.throws(() => loadConfig({ NODE_ENV: 'production' }), /APP_ENV/);
  const base = {
    APP_ENV: 'production', FIREBASE_PROJECT_ID: 'timeline-automated-scraper',
    ALLOWED_ORIGINS: 'https://timeline.example',
    FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ project_id: 'timeline-automated-scraper', client_email: 'service@example.test', private_key: 'placeholder' }),
  };
  assert.throws(() => loadConfig(base), /SESSION_ENCRYPTION_KEY/);
  assert.equal(loadConfig({ ...base, SESSION_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64') }).appEnv, 'production');
  assert.throws(() => loadConfig({ ...base, SESSION_ENCRYPTION_KEY: 'bad-secret-value' }), (error) => {
    assert.equal(error.message.includes('bad-secret-value'), false);
    return true;
  });
});

test('runtime guard rejects production targets from test, demo production, unsafe staging, and missing emulator host', () => {
  assert.throws(() => loadConfig(testEnv({ FIREBASE_PROJECT_ID: 'timeline-automated-scraper' })), /unsafe/);
  assert.throws(() => assertSafeRuntimeEnvironment({ appEnv: 'production', firebaseProjectId: 'demo-any', productionProjectIds: [], allowProductionTargets: false, productionApiBaseUrls: [], stagingApiBaseUrl: '' }), /unsafe/);
  assert.throws(() => loadConfig(testEnv({ REQUIRE_FIRESTORE_EMULATOR: 'true' })), /FIRESTORE_EMULATOR_HOST/);
  const staging = { ...testEnv(), APP_ENV: 'staging', FIREBASE_PROJECT_ID: 'academic-staging', STAGING_FIREBASE_PROJECT_ID: 'academic-staging', FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ project_id: 'academic-staging', client_email: 'service@example.test', private_key: 'placeholder' }), SESSION_ENCRYPTION_KEY: Buffer.alloc(32, 2).toString('base64'), ALLOWED_ORIGINS: 'https://staging.example', STAGING_API_BASE_URL: 'https://academic-staging.example' };
  assert.equal(loadConfig(staging).appEnv, 'staging');
  assert.throws(() => loadConfig({ ...staging, STAGING_API_BASE_URL: 'https://hanifmhndra-timeline-scele-auth.hf.space' }), /STAGING_API_BASE_URL/);
  assert.throws(() => loadConfig({ ...staging, STAGING_FIREBASE_PROJECT_ID: 'different-staging' }), /STAGING_FIREBASE_PROJECT_ID/);
  assert.throws(() => loadConfig({ ...staging, FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ project_id: 'different-staging', client_email: 'service@example.test', private_key: 'placeholder' }) }), /FIREBASE_SERVICE_ACCOUNT_JSON/);
  assert.throws(() => loadConfig({ ...staging, ALLOWED_ORIGINS: 'https://timeline-automated-scraper.web.app' }), /ALLOWED_ORIGINS/);
});

test('redaction is recursive, case-insensitive, circular-safe, and depth bounded', () => {
  const value = { Password: 'secret', headers: { Authorization: 'Bearer abc', cookie: 'x' }, nested: [{ customToken: 'token' }], error: new Error('Bearer hidden'), multipart: { filename: 'safe.csv', buffer: Buffer.from('grade') } };
  value.self = value;
  let deep = value;
  for (let index = 0; index < 20; index += 1) { deep.next = {}; deep = deep.next; }
  const safe = redactSensitive(value, { maxDepth: 4 });
  const output = JSON.stringify(safe);
  assert.equal(output.includes('secret'), false);
  assert.equal(output.includes('Bearer abc'), false);
  assert.equal(output.includes('grade'), false);
  assert.match(output, /REDACTED/);
  assert.match(output, /CIRCULAR|TRUNCATED/);
});

test('structured logger adds timestamp and redacts raw authorization and circular data', () => {
  const lines = [];
  const logger = createLogger({ baseLogger: { info: (line) => lines.push(line) }, environment: 'test', serviceVersion: '1.2.3', clock: () => new Date('2026-01-01T00:00:00Z') });
  const data = { authorization: 'Bearer secret' }; data.circular = data;
  logger.info('event', data);
  const parsed = JSON.parse(lines[0]);
  assert.equal(parsed.timestamp, '2026-01-01T00:00:00.000Z');
  assert.equal(parsed.authorization, '[REDACTED]');
  assert.match(JSON.stringify(parsed.circular), /CIRCULAR/);
});

test('metrics reject arbitrary names and high-cardinality labels', () => {
  const emitted = [];
  const metrics = createMetrics({ logger: { info: (_event, value) => emitted.push(value) }, environment: 'test' });
  metrics.increment('http_requests_total', { route: '/study/plans', uid: 'must-not-appear', statusGroup: '2xx' });
  assert.equal(JSON.stringify(emitted).includes('must-not-appear'), false);
  assert.throws(() => metrics.increment('arbitrary_metric', {}), /Unknown metric/);
  assert.equal(routeTemplate({ path: '/arbitrary/user-controlled/value' }), 'unmatched');
  assert.equal(routeTemplate({ baseUrl: '/gradebooks/book-id/imports', route: { path: '/:draftId/commit' } }), '/gradebooks/:gradebookId/imports/:draftId/commit');
});

test('request IDs accept bounded valid input, reject invalid input, and security headers are present', async (t) => {
  const app = express();
  app.use(createRequestIdMiddleware({ randomBytes: () => Buffer.alloc(12, 1) }));
  app.use(createSecurityHeadersMiddleware());
  app.get('/', (req, res) => res.json({ requestId: req.requestId }));
  const base = await listen(t, app);
  const accepted = await fetch(base, { headers: { 'X-Request-ID': 'req_client-1' } });
  assert.equal(accepted.headers.get('x-request-id'), 'req_client-1');
  assert.equal(accepted.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(accepted.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(accepted.headers.get('x-frame-options'), 'DENY');
  assert.equal(accepted.headers.get('cache-control'), 'no-store');
  const generated = await fetch(base, { headers: { 'X-Request-ID': `bad ${'x'.repeat(100)}` } });
  assert.match(generated.headers.get('x-request-id'), /^req_/);
});

test('CORS validator allows exact origin and no origin while denying suffix and malformed origins', async () => {
  const validate = createCorsOriginValidator(['https://dashboard.example']);
  const run = (origin) => new Promise((resolve) => validate(origin, (error, allowed) => resolve({ error, allowed })));
  assert.equal((await run(undefined)).allowed, true);
  assert.equal((await run('https://dashboard.example')).allowed, true);
  assert.equal((await run('https://dashboard.example.evil.test')).error.code, 'CORS_ORIGIN_DENIED');
  assert.equal((await run('not a url')).error.code, 'CORS_ORIGIN_INVALID');
});

test('central error middleware returns safe known and unknown responses with request ID and no stack', async (t) => {
  const app = express();
  app.use((req, _res, next) => { req.requestId = 'req_test'; next(); });
  app.get('/known', () => { throw new AppError('CONFLICT', 'Konflik aman.', { kind: 'conflict' }); });
  app.get('/unknown', () => { throw new Error('secret filesystem path C:\\private'); });
  app.use(createHttpErrorMiddleware({ error() {} }));
  const base = await listen(t, app);
  const known = await fetch(`${base}/known`); assert.equal(known.status, 409); assert.deepEqual(await known.json(), { error: 'CONFLICT', message: 'Konflik aman.', requestId: 'req_test' });
  const unknown = await fetch(`${base}/unknown`); const body = await unknown.json(); assert.equal(unknown.status, 500); assert.equal(body.requestId, 'req_test'); assert.equal(JSON.stringify(body).includes('private'), false);
});

test('rate limiter has isolated keys, structured retry, Retry-After metadata, and reset', async () => {
  let now = 1_000;
  const limiter = createInMemoryRateLimiter({ limit: 1, windowMs: 10_000, key: (req) => req.user.uid, clock: () => now });
  const invoke = (uid) => new Promise((resolve) => limiter({ user: { uid } }, {}, (error) => resolve(error)));
  assert.equal(await invoke('a'), undefined);
  const blocked = await invoke('a'); assert.equal(blocked.code, 'RATE_LIMITED'); assert.equal(blocked.retryAfterSeconds, 10);
  assert.equal(await invoke('b'), undefined);
  limiter.reset(); assert.equal(await invoke('a'), undefined);
  now += 11_000; assert.equal(await invoke('a'), undefined);
});

test('AUD-05: rate limiter sweeps expired buckets and bounds map size', async () => {
  let now = 1_000;
  const limiter = createInMemoryRateLimiter({
    limit: 2,
    windowMs: 10_000,
    maxBuckets: 5,
    key: (req) => req.ip,
    clock: () => now,
  });
  const invoke = (ip) => new Promise((resolve) => limiter({ ip }, {}, (error) => resolve(error)));
  for (let i = 0; i < 5; i += 1) assert.equal(await invoke(`10.0.0.${i}`), undefined);
  assert.equal(limiter.size(), 5);

  // Advance past window and add a new key: expired buckets should be swept.
  now += 11_000;
  assert.equal(await invoke('10.0.0.99'), undefined);
  assert.equal(limiter.size(), 1);

  // Bursting beyond maxBuckets within the same window stays bounded.
  for (let i = 0; i < 12; i += 1) await invoke(`192.168.1.${i}`);
  assert.ok(limiter.size() <= 5, `expected bounded bucket size <= 5, got ${limiter.size()}`);
});

test('rate-limit error is serialized with Retry-After and request ID', async (t) => {
  const limiter = createInMemoryRateLimiter({ limit: 1, windowMs: 10_000, key: () => 'same', clock: () => 1_000 });
  const app = express(); app.use((req, _res, next) => { req.requestId = 'req_rate'; next(); });
  app.get('/', limiter, (_req, res) => res.json({ ok: true })); app.use(createHttpErrorMiddleware({ error() {} }));
  const base = await listen(t, app); assert.equal((await fetch(base)).status, 200);
  const blocked = await fetch(base); assert.equal(blocked.status, 429); assert.equal(blocked.headers.get('retry-after'), '10'); assert.equal((await blocked.json()).requestId, 'req_rate');
});

test('health has no dependency access and readiness reports sanitized success or failure', async (t) => {
  let readyCalls = 0;
  const config = loadConfig(testEnv());
  const dependencies = {
    db: {}, auth: {}, logger: { info() {}, warn() {}, error() {} }, metrics: { increment() {}, observe() {} },
    readiness: () => { readyCalls += 1; return { ready: false, checks: { configuration: 'ok', firebaseAdmin: 'failed', firestore: 'unknown', catalogs: 'ok' } }; },
  };
  const { app } = createApplication({ config, dependencies });
  const base = await listen(t, app);
  const health = await fetch(`${base}/health`); assert.equal(health.status, 200); assert.equal(readyCalls, 0); assert.equal((await health.json()).service, 'timeline-scele-auth');
  const preflight = await fetch(`${base}/health`, { method: 'OPTIONS', headers: { Origin: 'http://localhost:3001', 'Access-Control-Request-Method': 'GET' } });
  assert.equal(preflight.status, 204); assert.equal(preflight.headers.get('access-control-allow-origin'), 'http://localhost:3001');
  const denied = await fetch(`${base}/health`, { headers: { Origin: 'https://evil.test' } }); assert.equal(denied.status, 403); assert.equal((await denied.json()).error, 'CORS_ORIGIN_DENIED');
  const ready = await fetch(`${base}/ready`); assert.equal(ready.status, 503); assert.equal(readyCalls, 1); assert.equal(JSON.stringify(await ready.json()).includes('stack'), false);
});

test('readiness checker performs initialization-only checks without a Firestore query', () => {
  let admin = 0; let firestore = 0;
  const check = createReadinessChecker({ config: {}, firebaseAdmin: () => { admin += 1; return {}; }, firestore: () => { firestore += 1; return {}; } });
  assert.equal(check().ready, true); assert.equal(admin, 1); assert.equal(firestore, 1);
  const failed = createReadinessChecker({ config: {}, firebaseAdmin: () => { throw new Error('credential detail'); }, firestore: () => ({}) })();
  assert.deepEqual(failed, { ready: false, checks: { configuration: 'ok', firebaseAdmin: 'failed', firestore: 'ok', catalogs: 'ok' } });
});

test('graceful shutdown closes the server once and force-closes after a bounded timeout', async () => {
  let closed = 0;
  const graceful = createGracefulShutdown({ server: { close(callback) { closed += 1; callback(); } }, logger: { info() {} }, closeResources: async () => {} });
  assert.deepEqual(await graceful('test'), { forced: false });
  assert.deepEqual(await graceful('test-again'), { alreadyStopping: true });
  assert.equal(closed, 1);
  let forced = 0;
  const bounded = createGracefulShutdown({
    server: { close() {}, closeAllConnections() { forced += 1; } }, logger: { info() {} }, graceMs: 5,
    setTimer(fn, ms) { const timer = setTimeout(fn, ms); timer.unref = () => timer; return timer; },
  });
  assert.deepEqual(await bounded('test'), { forced: true });
  assert.equal(forced, 1);
});

test('SCELE uid ignores username case and surrounding whitespace like Moodle login', () => {
  const uid = uidForUsername('hanif.mahendra');
  assert.equal(uidForUsername(' Hanif.Mahendra '), uid);
  assert.match(uid, /^scele_[0-9a-f]{48}$/);
  assert.notEqual(uidForUsername('someone.else'), uid);
});
