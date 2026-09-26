import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { createApplication } from '../src/server.js';
import { validateAcademicProfile } from '../src/grades/academicPlan.js';

test('academic profile accepts empty fields and rejects out-of-range values', () => {
  assert.deepEqual(validateAcademicProfile({ previousGpa: 3.5, previousCredits: 60, targetGpa: '' }), {
    previousGpa: 3.5, previousCredits: 60, targetGpa: null, targetSemesterGpa: null,
  });
  assert.throws(() => validateAcademicProfile({ previousGpa: 4.2 }), { code: 'ACADEMIC_PROFILE_INVALID' });
  assert.throws(() => validateAcademicProfile({ previousCredits: 10.5 }), { code: 'ACADEMIC_PROFILE_INVALID' });
  assert.throws(() => validateAcademicProfile(null), { code: 'ACADEMIC_PROFILE_INVALID' });
});

test('academic plan routes store the profile per user and return the computed plan', async (t) => {
  const stored = new Map();
  const dependencies = {
    db: {}, auth: {}, logger: { info() {}, warn() {}, error() {} }, metrics: { increment() {}, observe() {} },
    requireFirebaseUser: (req, res, next) => {
      if (req.headers.authorization !== 'Bearer ok') { res.status(401).json({ error: 'AUTH_TOKEN_MISSING' }); return; }
      req.user = { uid: 'caller' };
      next();
    },
    academicProfileRepository: {
      async get(uid) { return stored.get(uid) ?? null; },
      async set(uid, profile) { stored.set(uid, profile); },
    },
    gradebookService: { async listGradebooks() { return { gradebooks: [] }; } },
  };
  const { app } = createApplication({ config: loadConfig({ APP_ENV: 'test', FIREBASE_PROJECT_ID: 'demo-scele-timeline', ALLOWED_ORIGINS: 'http://localhost:3001' }), dependencies });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { Authorization: 'Bearer ok', 'Content-Type': 'application/json' };

  assert.equal((await fetch(`${base}/academic-plan`)).status, 401);

  const saved = await fetch(`${base}/academic-profile`, { method: 'PUT', headers, body: JSON.stringify({ previousGpa: 3.5, previousCredits: 60, targetGpa: 3.6 }) });
  assert.equal(saved.status, 200);
  const body = await saved.json();
  assert.equal(body.profile.targetGpa, 3.6);
  assert.equal(body.plan.status, 'no_courses');
  assert.equal(stored.get('caller').previousCredits, 60);

  const invalid = await fetch(`${base}/academic-profile`, { method: 'PUT', headers, body: JSON.stringify({ previousGpa: 5 }) });
  assert.equal(invalid.status, 400);

  const read = await (await fetch(`${base}/academic-plan`, { headers })).json();
  assert.equal(read.profile.previousGpa, 3.5);
  assert.equal((await fetch(`${base}/tidak-ada`)).status, 404, 'unknown routes are not swallowed by auth');
});
