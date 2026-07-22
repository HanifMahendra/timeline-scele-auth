import test from 'node:test';
import assert from 'node:assert/strict';
import { createFirebaseAuthMiddleware } from '../src/authMiddleware.js';
import {
  ActivityHistoryError,
  createActivityHistoryService,
  parseHistoryLimit,
} from '../src/activityHistoryService.js';

function responseHarness() {
  return {
    statusCode: 200,
    body: null,
    status(value) {
      this.statusCode = value;
      return this;
    },
    json(value) {
      this.body = value;
      return this;
    },
  };
}

test('history limit defaults to 10 and is capped at 50', () => {
  assert.equal(parseHistoryLimit(undefined), 10);
  assert.equal(parseHistoryLimit('not-a-number'), 10);
  assert.equal(parseHistoryLimit('100'), 50);
  assert.equal(parseHistoryLimit('25'), 25);
});

test('history lookup is scoped to the authenticated UID and response omits UID', async () => {
  const calls = [];
  const service = createActivityHistoryService({
    repository: {
      async loadHistory(uid, activityId, limit) {
        calls.push({ uid, activityId, limit });
        return {
          exists: true,
          history: [
            {
              uid: 'user-1',
              eventType: 'deadline_changed',
              occurredAt: new Date('2026-07-20T08:30:00.000Z'),
              previous: {
                title: 'Assignment',
                deadlineISO: '2026-08-10T23:59:00+07:00',
                url: 'https://scele.cs.ui.ac.id/mod/assign/view.php?id=456',
              },
              current: {
                title: 'Assignment',
                deadlineISO: '2026-08-12T23:59:00+07:00',
                url: 'https://scele.cs.ui.ac.id/mod/assign/view.php?id=456',
              },
              changedFields: ['deadlineISO', 'privateField'],
            },
          ],
        };
      },
    },
  });

  const result = await service.getHistory({
    uid: 'user-1',
    activityId: '123:assign:456',
  });
  assert.deepEqual(calls, [
    { uid: 'user-1', activityId: '123:assign:456', limit: 10 },
  ]);
  assert.equal(result.history[0].previousDeadlineISO, '2026-08-10T23:59:00+07:00');
  assert.deepEqual(result.history[0].changedFields, ['deadlineISO']);
  assert.doesNotMatch(JSON.stringify(result), /user-1|https:\/\/scele/);
});

test('invalid activity ID is rejected before repository access', async () => {
  let calls = 0;
  const service = createActivityHistoryService({
    repository: {
      async loadHistory() {
        calls += 1;
      },
    },
  });
  await assert.rejects(
    () =>
      service.getHistory({
        uid: 'user-1',
        activityId: '../../other-user',
      }),
    (error) =>
      error instanceof ActivityHistoryError &&
      error.code === 'ACTIVITY_ID_INVALID' &&
      error.statusCode === 400
  );
  assert.equal(calls, 0);
});

test('unknown activity is returned as not found', async () => {
  const service = createActivityHistoryService({
    repository: {
      async loadHistory() {
        return { exists: false, history: [] };
      },
    },
  });
  await assert.rejects(
    () =>
      service.getHistory({
        uid: 'user-1',
        activityId: '123:assign:456',
      }),
    (error) =>
      error instanceof ActivityHistoryError &&
      error.code === 'ACTIVITY_NOT_FOUND' &&
      error.statusCode === 404
  );
});

test('history response preserves an explicit removed deadline as null', async () => {
  const service = createActivityHistoryService({
    repository: {
      async loadHistory() {
        return {
          exists: true,
          history: [
            {
              eventType: 'deadline_changed',
              occurredAt: new Date('2026-07-20T08:30:00.000Z'),
              previous: { deadlineISO: '2026-08-10T23:59:00+07:00' },
              current: { deadlineISO: null },
              changedFields: ['deadlineISO'],
            },
          ],
        };
      },
    },
  });
  const result = await service.getHistory({
    uid: 'user-1',
    activityId: '123:assign:456',
  });
  assert.equal(result.history[0].currentDeadlineISO, null);
});

test('Firebase auth middleware rejects missing token', async () => {
  const middleware = createFirebaseAuthMiddleware(() => ({
    async verifyIdToken() {
      throw new Error('should not be called');
    },
  }));
  const req = { get: () => '' };
  const res = responseHarness();
  let nextCalled = false;
  await middleware(req, res, () => {
    nextCalled = true;
  });
  assert.equal(res.statusCode, 401);
  assert.equal(nextCalled, false);
});

test('Firebase auth middleware attaches verified user before endpoint handling', async () => {
  const middleware = createFirebaseAuthMiddleware(() => ({
    async verifyIdToken(token) {
      assert.equal(token, 'valid-token');
      return { uid: 'user-1' };
    },
  }));
  const req = { get: () => 'Bearer valid-token' };
  const res = responseHarness();
  let nextCalled = false;
  await middleware(req, res, () => {
    nextCalled = true;
  });
  assert.equal(req.user.uid, 'user-1');
  assert.equal(nextCalled, true);
});
