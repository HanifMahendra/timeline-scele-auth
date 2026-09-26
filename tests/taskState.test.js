import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';
import { createApplication } from '../src/server.js';
import {
  MAX_COMPLETED_TASKS,
  applyCompletionChanges,
  createTaskStateService,
} from '../src/taskStateService.js';

function memoryRepository() {
  const store = new Map();
  return {
    store,
    async getCompleted(uid) { return store.get(uid) || []; },
    async updateCompleted(uid, mutate) {
      const next = mutate(store.get(uid) || []);
      store.set(uid, next);
      return next;
    },
  };
}

test('completion changes add once, remove, and keep the newest marks under the cap', () => {
  assert.deepEqual(applyCompletionChanges(['a'], { add: ['a', 'b'] }), ['a', 'b']);
  assert.deepEqual(applyCompletionChanges(['a', 'b'], { remove: ['a'] }), ['b']);
  assert.deepEqual(applyCompletionChanges([], { add: ['x'], remove: ['x'] }), []);

  const full = Array.from({ length: MAX_COMPLETED_TASKS }, (_, i) => `t${i}`);
  const next = applyCompletionChanges(full, { add: ['newest'] });
  assert.equal(next.length, MAX_COMPLETED_TASKS);
  assert.equal(next[0], 't1');
  assert.equal(next.at(-1), 'newest');
});

test('task state service isolates users and rejects invalid input', async () => {
  const repository = memoryRepository();
  const service = createTaskStateService({ repository });

  assert.deepEqual(await service.updateCompleted('u1', { add: ['https://scele.cs.ui.ac.id/mod/assign/view.php?id=1'] }), {
    ids: ['https://scele.cs.ui.ac.id/mod/assign/view.php?id=1'],
  });
  assert.deepEqual(await service.getCompleted('u2'), { ids: [] });

  await assert.rejects(service.updateCompleted('u1', {}), { code: 'TASK_STATE_INVALID' });
  await assert.rejects(service.updateCompleted('u1', { add: 'x' }), { code: 'TASK_STATE_INVALID' });
  await assert.rejects(service.updateCompleted('u1', { add: [''] }), { code: 'TASK_STATE_INVALID' });
  await assert.rejects(service.updateCompleted('u1', { add: ['x'.repeat(513)] }), { code: 'TASK_STATE_INVALID' });
});

test('task state routes require auth and use the caller uid', async (t) => {
  const repository = memoryRepository();
  const dependencies = {
    db: {}, auth: {}, logger: { info() {}, warn() {}, error() {} }, metrics: { increment() {}, observe() {} },
    requireFirebaseUser: (req, res, next) => {
      if (req.headers.authorization !== 'Bearer ok') {
        res.status(401).json({ error: 'AUTH_TOKEN_MISSING' });
        return;
      }
      req.user = { uid: 'caller' };
      next();
    },
    taskStateService: createTaskStateService({ repository }),
  };
  const { app } = createApplication({ config: loadConfig({ APP_ENV: 'test', FIREBASE_PROJECT_ID: 'demo-scele-timeline', ALLOWED_ORIGINS: 'http://localhost:3001' }), dependencies });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { Authorization: 'Bearer ok', 'Content-Type': 'application/json' };

  assert.equal((await fetch(`${base}/task-state/completed`)).status, 401);

  const patched = await fetch(`${base}/task-state/completed`, { method: 'PATCH', headers, body: JSON.stringify({ add: ['task-1'] }) });
  assert.equal(patched.status, 200);
  assert.deepEqual(await patched.json(), { ids: ['task-1'] });
  assert.deepEqual(repository.store.get('caller'), ['task-1']);

  const invalid = await fetch(`${base}/task-state/completed`, { method: 'PATCH', headers, body: JSON.stringify({ add: 5 }) });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error, 'TASK_STATE_INVALID');

  const listed = await fetch(`${base}/task-state/completed`, { headers });
  assert.deepEqual(await listed.json(), { ids: ['task-1'] });
});
