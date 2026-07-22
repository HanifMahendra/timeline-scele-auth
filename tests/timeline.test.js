import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTimeline } from '../src/buildTimeline.js';

function task(title, deadlineISO) {
  return {
    title,
    type: 'assignment',
    course: 'Test Course',
    deadlineText: deadlineISO,
    deadlineISO,
    url: '',
    rawText: title,
  };
}

test('buildTimeline classifies overdue, today, due soon, and upcoming deterministically', () => {
  const now = new Date('2026-05-07T17:30:00.000Z'); // 8 May 2026, 00:30 WIB
  const timeline = buildTimeline(
    [
      task('overdue', '2026-05-08T00:00:00+07:00'),
      task('today', '2026-05-08T23:59:00+07:00'),
      task('due soon', '2026-05-10T23:59:00+07:00'),
      task('upcoming', '2026-05-11T00:00:00+07:00'),
    ],
    { now }
  );

  assert.deepEqual(timeline.overdue.map((item) => item.title), ['overdue']);
  assert.deepEqual(timeline.today.map((item) => item.title), ['today']);
  assert.equal(timeline.upcoming.find((item) => item.title === 'due soon')?.isDueSoon, true);
  assert.equal(timeline.upcoming.find((item) => item.title === 'upcoming')?.isDueSoon, false);
  assert.equal(timeline.updatedAt, now.toISOString());
});

test('WIB date boundary is independent from the host timezone', () => {
  const timeline = buildTimeline(
    [task('WIB today', '2026-05-08T23:59:00+07:00')],
    { now: new Date('2026-05-07T17:01:00.000Z') }
  );

  assert.equal(timeline.today.length, 1);
  assert.equal(timeline.today[0].title, 'WIB today');
});

test('buildTimeline remains backward-compatible when options are omitted', () => {
  const timeline = buildTimeline([]);
  assert.deepEqual(timeline.today, []);
  assert.deepEqual(timeline.upcoming, []);
  assert.deepEqual(timeline.overdue, []);
});
