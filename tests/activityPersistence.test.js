import test from 'node:test';
import assert from 'node:assert/strict';
import { chunkOperations } from '../src/activityRepository.js';
import { createActivityService } from '../src/activityService.js';
import { selectOverflowDocuments } from '../src/retention.js';

const NOW = new Date('2026-07-20T08:30:00.000Z');

function task(overrides = {}) {
  return {
    activityId: '123:assign:456',
    courseId: '123',
    course: 'Software Engineering',
    moduleType: 'assign',
    type: 'assignment',
    title: 'Final Project',
    deadlineText: '10 August 2026, 23:59',
    deadlineISO: '2026-08-10T23:59:00+07:00',
    url: 'https://scele.cs.ui.ac.id/mod/assign/view.php?id=456',
    urlValid: true,
    identitySource: 'moodle',
    contentHash: 'hash-v1',
    rawText: 'not persisted',
    ...overrides,
  };
}

function snapshot(overrides = {}) {
  return {
    activityId: '123:assign:456',
    uid: 'user-1',
    courseId: '123',
    courseName: 'Software Engineering',
    moduleType: 'assign',
    type: 'assignment',
    title: 'Final Project',
    normalizedTitle: 'final project',
    deadlineText: '10 August 2026, 23:59',
    deadlineISO: '2026-08-10T23:59:00+07:00',
    url: 'https://scele.cs.ui.ac.id/mod/assign/view.php?id=456',
    urlValid: true,
    identitySource: 'moodle',
    contentHash: 'hash-v1',
    lifecycleState: 'active',
    changeState: 'unchanged',
    firstSeenAt: new Date('2026-07-01T00:00:00.000Z'),
    lastSeenAt: new Date('2026-07-10T00:00:00.000Z'),
    firstSeenRunId: 'run-1',
    lastSeenRunId: 'run-2',
    version: 1,
    ...overrides,
  };
}

function harness({ previous = [], cleanupError } = {}) {
  const persisted = [];
  const cleanups = [];
  const warnings = [];
  const repository = {
    async loadAll() {
      return previous;
    },
    async persistDiff(uid, diff) {
      persisted.push({ uid, diff });
      return {
        snapshotWriteCount: diff.snapshotWrites.length,
        historyWriteCount: diff.historyEntries.length,
        batchCount: 1,
      };
    },
    async cleanupHistory(uid, activityIds) {
      cleanups.push({ uid, activityIds });
      if (cleanupError) throw cleanupError;
      return 0;
    },
  };
  const service = createActivityService({
    repository,
    logger: {
      warn(event, data) {
        warnings.push({ event, data });
      },
    },
  });
  return { service, persisted, cleanups, warnings };
}

test('activity service persists snapshot and meaningful created history', async () => {
  const state = harness();
  const result = await state.service.processSuccessfulScrape({
    uid: 'user-1',
    currentActivities: [task()],
    successfulCourseIds: ['123'],
    runId: 'run-3',
    now: NOW,
  });

  assert.equal(state.persisted.length, 1);
  assert.equal(result.persistence.snapshotWriteCount, 1);
  assert.equal(result.persistence.historyWriteCount, 1);
  assert.equal(result.historyEntries[0].eventType, 'created');
  assert.equal(result.isBootstrapRun, true);
});

test('unchanged activity upserts last-seen snapshot without history', async () => {
  const state = harness({ previous: [snapshot()] });
  const result = await state.service.processSuccessfulScrape({
    uid: 'user-1',
    currentActivities: [task()],
    successfulCourseIds: ['123'],
    runId: 'run-3',
    now: NOW,
  });

  assert.equal(result.snapshotWrites.length, 1);
  assert.equal(result.historyEntries.length, 0);
  assert.equal(state.cleanups.length, 0);
});

test('history retention cleanup is best-effort and sanitized', async () => {
  const state = harness({
    cleanupError: new Error('token=secret https://private.example'),
  });
  const result = await state.service.processSuccessfulScrape({
    uid: 'user-1',
    currentActivities: [task()],
    successfulCourseIds: ['123'],
    runId: 'run-3',
    now: NOW,
  });

  assert.equal(result.persistence.snapshotWriteCount, 1);
  assert.equal(state.warnings.length, 1);
  assert.doesNotMatch(JSON.stringify(state.warnings), /secret|https:\/\/private/);
});

test('Firestore operation chunking stays below the 500 operation limit', () => {
  const operations = Array.from({ length: 1001 }, (_, index) => index);
  const chunks = chunkOperations(operations);
  assert.deepEqual(chunks.map((chunk) => chunk.length), [400, 400, 201]);
});

test('retention keeps latest N and bounds deletions', () => {
  const documents = Array.from({ length: 80 }, (_, index) => ({
    id: `history-${index}`,
  }));
  const overflow = selectOverflowDocuments(documents, {
    keepCount: 50,
    maxDeletes: 10,
  });
  assert.equal(overflow.length, 10);
  assert.equal(overflow[0].id, 'history-50');
});

test('retention never deletes a protected running run', () => {
  const documents = Array.from({ length: 8 }, (_, index) => ({
    id: `run-${index}`,
    status: index === 6 ? 'running' : 'success',
  }));
  const overflow = selectOverflowDocuments(documents, {
    keepCount: 5,
    maxDeletes: 10,
    isProtected: (document) => document.status === 'running',
  });
  assert.deepEqual(overflow.map((document) => document.id), ['run-5', 'run-7']);
});
