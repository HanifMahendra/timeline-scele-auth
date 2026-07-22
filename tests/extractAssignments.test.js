import test from 'node:test';
import assert from 'node:assert/strict';
import { extractAllAssignments } from '../src/extractAssignments.js';

function courseResult(html) {
  return {
    courseId: '12345',
    name: 'Secure Course',
    url: 'https://scele.cs.ui.ac.id/course/view.php?id=12345',
    html,
    success: true,
  };
}

test('production extraction adds stable identity and content metadata', () => {
  const items = extractAllAssignments([
    courseResult(`
      <li class="activity">
        <a href="https://scele.cs.ui.ac.id/mod/assign/view.php?id=876">
          <span class="instancename">Assignment 1</span>
        </a>
        <div>Due: Friday, 8 May 2026, 23:59</div>
      </li>
    `),
  ]);

  assert.equal(items.length, 1);
  assert.equal(items[0].activityId, '12345:assign:876');
  assert.equal(items[0].courseId, '12345');
  assert.equal(items[0].moduleType, 'assign');
  assert.equal(items[0].identitySource, 'moodle');
  assert.equal(items[0].urlValid, true);
  assert.match(items[0].contentHash, /^[a-f0-9]{64}$/);
});

test('unsafe activity URL is not stored or sent as a link', () => {
  const items = extractAllAssignments([
    courseResult(`
      <li class="activity">
        <a href="https://scele.cs.ui.ac.id.evil.com/mod/assign/view.php?id=876">
          <span class="instancename">Unsafe Assignment</span>
        </a>
        <div>Due: Friday, 8 May 2026, 23:59</div>
      </li>
    `),
  ]);

  assert.equal(items.length, 1);
  assert.equal(items[0].url, '');
  assert.equal(items[0].urlValid, false);
  assert.equal(items[0].identitySource, 'fallback');
});

test('known Moodle activity remains observable when its deadline is removed', () => {
  const items = extractAllAssignments([
    {
      courseId: '123',
      name: 'Software Engineering',
      url: 'https://scele.cs.ui.ac.id/course/view.php?id=123',
      html: `
        <li class="activity assign modtype_assign">
          <a href="https://scele.cs.ui.ac.id/mod/assign/view.php?id=901">
            <span class="instancename">Final Project</span>
          </a>
        </li>
      `,
      success: true,
    },
  ]);

  assert.equal(items.length, 1);
  assert.equal(items[0].activityId, '123:assign:901');
  assert.equal(items[0].deadlineISO, null);
});
