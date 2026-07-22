import test from 'node:test';
import assert from 'node:assert/strict';
import { diffActivities } from '../src/activityDiff.js';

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
    ...task(),
    uid: 'user-1',
    courseName: 'Software Engineering',
    normalizedTitle: 'final project',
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

function run(previousActivities, currentActivities, options = {}) {
  return diffActivities({
    uid: 'user-1',
    previousActivities,
    currentActivities,
    successfulCourseIds: ['123'],
    runId: 'run-3',
    now: NOW,
    ...options,
  });
}

test('new activity creates version one snapshot and created history', () => {
  const result = run([], [task()]);
  assert.equal(result.summary.new, 1);
  assert.equal(result.snapshotWrites[0].changeState, 'new');
  assert.equal(result.snapshotWrites[0].version, 1);
  assert.equal(result.historyEntries[0].eventType, 'created');
  assert.equal(result.projectionActivities[0].rawText, 'not persisted');
  assert.equal('rawText' in result.snapshotWrites[0], false);
});

test('bootstrap creates snapshots and history without new projection badges', () => {
  const result = run([], [task()], { isBootstrapRun: true });
  assert.equal(result.summary.new, 0);
  assert.equal(result.summary.unchanged, 1);
  assert.equal(result.snapshotWrites[0].changeState, 'unchanged');
  assert.equal(result.historyEntries[0].eventType, 'created');
});

test('same content hash is unchanged and creates no history', () => {
  const result = run([snapshot()], [task()]);
  assert.equal(result.summary.unchanged, 1);
  assert.equal(result.snapshotWrites[0].version, 1);
  assert.equal(result.snapshotWrites[0].lastSeenRunId, 'run-3');
  assert.equal(result.historyEntries.length, 0);
});

test('changed content increments version and creates content history', () => {
  const current = task({ title: 'Final Project Revised', contentHash: 'hash-v2' });
  const result = run([snapshot()], [current]);
  assert.equal(result.summary.changed, 1);
  assert.equal(result.snapshotWrites[0].version, 2);
  assert.equal(result.historyEntries[0].eventType, 'content_changed');
  assert.deepEqual(result.historyEntries[0].changedFields, ['title']);
});

test('deadline change has an explicit deadline_changed event and projection metadata', () => {
  const current = task({
    deadlineText: '12 August 2026, 23:59',
    deadlineISO: '2026-08-12T23:59:00+07:00',
    contentHash: 'hash-v2',
  });
  const result = run([snapshot()], [current]);
  const event = result.historyEntries[0];
  assert.equal(event.eventType, 'deadline_changed');
  assert.deepEqual(event.changedFields, ['deadlineISO', 'deadlineText']);
  assert.equal(event.previous.deadlineISO, '2026-08-10T23:59:00+07:00');
  assert.equal(event.current.deadlineISO, '2026-08-12T23:59:00+07:00');
  assert.equal(
    result.projectionActivities[0].previousDeadlineISO,
    '2026-08-10T23:59:00+07:00'
  );
  assert.equal(result.projectionActivities[0].activityId, current.activityId);
});

test('removed deadline is recorded as deadline_changed rather than deleting the activity', () => {
  const current = task({
    deadlineText: null,
    deadlineISO: null,
    contentHash: 'hash-without-deadline',
  });
  const result = run([snapshot()], [current]);
  assert.equal(result.summary.changed, 1);
  assert.equal(result.summary.missing, 0);
  assert.equal(result.snapshotWrites[0].lifecycleState, 'active');
  assert.equal(result.historyEntries[0].eventType, 'deadline_changed');
  assert.equal(result.historyEntries[0].previous.deadlineISO, '2026-08-10T23:59:00+07:00');
  assert.equal(result.historyEntries[0].current.deadlineISO, null);
});

test('missing activity is marked only for an authoritative successful course', () => {
  const result = run([snapshot()], []);
  assert.equal(result.summary.missing, 1);
  assert.equal(result.snapshotWrites[0].lifecycleState, 'missing');
  assert.equal(result.snapshotWrites[0].version, 1);
  assert.equal(result.historyEntries[0].eventType, 'marked_missing');
});

test('partial mode never marks an absent activity missing', () => {
  const result = run([snapshot()], [], { allowMissing: false });
  assert.equal(result.summary.missing, 0);
  assert.equal(result.snapshotWrites.length, 0);
  assert.equal(result.historyEntries.length, 0);
});

test('activity in a failed or undiscovered course is not marked missing', () => {
  const result = run([snapshot({ courseId: '999' })], []);
  assert.equal(result.summary.missing, 0);
});

test('missing activity that returns is reappeared and clears missing metadata', () => {
  const previous = snapshot({
    lifecycleState: 'missing',
    changeState: 'changed',
    missingSince: new Date('2026-07-15T00:00:00.000Z'),
    version: 2,
  });
  const result = run([previous], [task()]);
  const current = result.snapshotWrites[0];
  assert.equal(result.summary.reappeared, 1);
  assert.equal(current.lifecycleState, 'active');
  assert.equal(current.changeState, 'reappeared');
  assert.equal(current.version, 2);
  assert.equal('missingSince' in current, false);
  assert.equal(result.historyEntries[0].eventType, 'reappeared');
});

test('reappeared activity with changed deadline increments version and records fields', () => {
  const previous = snapshot({ lifecycleState: 'missing', version: 2 });
  const current = task({
    deadlineISO: '2026-08-12T23:59:00+07:00',
    contentHash: 'hash-v2',
  });
  const result = run([previous], [current]);
  assert.equal(result.snapshotWrites[0].version, 3);
  assert.equal(result.historyEntries[0].eventType, 'reappeared');
  assert.ok(result.historyEntries[0].changedFields.includes('deadlineISO'));
});

test('same activity ID survives a deadline change', () => {
  const current = task({
    deadlineISO: '2026-08-12T23:59:00+07:00',
    contentHash: 'hash-v2',
  });
  const result = run([snapshot()], [current]);
  assert.equal(result.snapshotWrites[0].activityId, '123:assign:456');
});
