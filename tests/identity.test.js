import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addActivityMetadata,
  buildActivityIdentity,
  buildContentHash,
  extractMoodleActivityParts,
  extractMoodleCourseId,
} from '../src/identity.js';

test('extracts a Moodle course ID from a validated course URL', () => {
  assert.equal(
    extractMoodleCourseId('https://scele.cs.ui.ac.id/course/view.php?id=12345'),
    '12345'
  );
  assert.equal(
    extractMoodleCourseId('https://scele.cs.ui.ac.id/course/view.php?id=invalid'),
    null
  );
});

test('extracts module type and Moodle activity ID', () => {
  assert.deepEqual(
    extractMoodleActivityParts('https://scele.cs.ui.ac.id/mod/quiz/view.php?id=456'),
    {
      moduleType: 'quiz',
      moodleActivityId: '456',
      normalizedUrl: 'https://scele.cs.ui.ac.id/mod/quiz/view.php?id=456',
    }
  );
});

test('Moodle identity is stable when the deadline changes', () => {
  const baseTask = {
    title: 'Quiz 1',
    type: 'quiz',
    course: 'Course',
    deadlineText: null,
    deadlineISO: '2026-05-08T23:59:00+07:00',
    url: 'https://scele.cs.ui.ac.id/mod/quiz/view.php?id=456',
    rawText: '',
  };
  const first = addActivityMetadata(baseTask, '12345');
  const changed = addActivityMetadata(
    { ...baseTask, deadlineISO: '2026-05-09T23:59:00+07:00' },
    '12345'
  );

  assert.equal(first.activityId, '12345:quiz:456');
  assert.equal(first.identitySource, 'moodle');
  assert.equal(first.activityId, changed.activityId);
  assert.notEqual(first.contentHash, changed.contentHash);
});

test('fallback identity is deterministic and does not depend on the deadline', () => {
  const input = {
    courseId: '12345',
    title: 'Weekly Reflection',
    type: 'assignment',
    url: 'https://scele.cs.ui.ac.id/calendar/view.php?time=123',
  };
  const first = buildActivityIdentity(input);
  const second = buildActivityIdentity({
    ...input,
    url: 'https://scele.cs.ui.ac.id/calendar/view.php?time=456',
  });

  assert.equal(first.identitySource, 'fallback');
  assert.equal(first.activityId, second.activityId);
});

test('content hash excludes urgency flags but includes deadline changes', () => {
  const base = {
    title: 'Assignment',
    deadlineISO: '2026-05-08T23:59:00+07:00',
    type: 'assignment',
    moduleType: 'assign',
    url: 'https://scele.cs.ui.ac.id/mod/assign/view.php?id=9',
  };
  assert.notEqual(
    buildContentHash(base),
    buildContentHash({ ...base, deadlineISO: '2026-05-09T23:59:00+07:00' })
  );
});

test('invalid activity URL is removed while the activity keeps a fallback identity', () => {
  const result = buildActivityIdentity({
    courseId: '12345',
    title: 'Unsafe activity',
    type: 'assignment',
    url: 'https://scele.cs.ui.ac.id.evil.com/mod/assign/view.php?id=9',
  });

  assert.equal(result.urlValid, false);
  assert.equal(result.url, '');
  assert.equal(result.identitySource, 'fallback');
});
