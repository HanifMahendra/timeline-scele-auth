import test from 'node:test';
import assert from 'node:assert/strict';
import {
  attachSubmissionStatuses,
  classifySubmissionStatusText,
  extractAssignCmid,
  extractAssignCmidsFromCourseHtml,
  parseAssignIndexStatuses,
  parseAssignmentSubmissionStatus,
} from '../src/submissionStatus.js';

test('parseAssignmentSubmissionStatus detects "No attempt" (not submitted)', () => {
  const html = `
    <div class="submissionstatustable">
      <h3>Submission status</h3>
      <table class="generaltable">
        <tbody>
          <tr>
            <th scope="row">Submission status</th>
            <td class="cell c1 lastcol">No attempt</td>
          </tr>
          <tr>
            <th scope="row">Grading status</th>
            <td class="cell c1 lastcol">Not graded</td>
          </tr>
        </tbody>
      </table>
      <div>You have not made a submission yet.</div>
    </div>
  `;

  assert.deepEqual(parseAssignmentSubmissionStatus(html), {
    submissionStatus: 'not_submitted',
    submissionStatusText: 'No attempt',
  });
});

test('parseAssignmentSubmissionStatus detects "Submitted for grading" (submitted)', () => {
  const html = `
    <div class="submissionstatustable">
      <h3>Submission status</h3>
      <table class="generaltable">
        <tbody>
          <tr>
            <th scope="row">Submission status</th>
            <td class="submissionstatussubmitted cell c1 lastcol">Submitted for grading</td>
          </tr>
          <tr>
            <th scope="row">Grading status</th>
            <td class="cell c1 lastcol">Not graded</td>
          </tr>
          <tr>
            <th scope="row">Time remaining</th>
            <td class="earlysubmission cell c1 lastcol">Assignment was submitted 1 day 2 hours early</td>
          </tr>
        </tbody>
      </table>
    </div>
  `;

  assert.deepEqual(parseAssignmentSubmissionStatus(html), {
    submissionStatus: 'submitted',
    submissionStatusText: 'Submitted for grading',
  });
});

test('parseAssignmentSubmissionStatus distinguishes "Draft (not submitted)" from submitted', () => {
  const html = `
    <table>
      <tr>
        <th>Submission status</th>
        <td class="submissionstatusdraft">Draft (not submitted)</td>
      </tr>
    </table>
  `;

  assert.deepEqual(parseAssignmentSubmissionStatus(html), {
    submissionStatus: 'draft',
    submissionStatusText: 'Draft (not submitted)',
  });
});

test('classifySubmissionStatusText supports Indonesian Moodle labels', () => {
  assert.equal(classifySubmissionStatusText('Telah dikumpulkan untuk dinilai').submissionStatus, 'submitted');
  assert.equal(classifySubmissionStatusText('Belum ada pengiriman').submissionStatus, 'not_submitted');
  assert.equal(classifySubmissionStatusText('Draf (belum dikirim)').submissionStatus, 'draft');
});

test('parseAssignIndexStatuses extracts per-cmid submission status from course assign index table', () => {
  const html = `
    <table class="generaltable">
      <tbody>
        <tr>
          <td class="cell c0">Week 1</td>
          <td class="cell c1"><a href="https://scele.cs.ui.ac.id/mod/assign/view.php?id=101">LK5</a></td>
          <td class="cell c2">Saturday, 21 November 2026, 10:00 PM</td>
          <td class="cell c3">No submission</td>
        </tr>
        <tr>
          <td class="cell c0">Week 2</td>
          <td class="cell c1"><a href="view.php?id=202">Worksheet 06</a></td>
          <td class="cell c2">Saturday, 7 November 2026, 11:55 PM</td>
          <td class="cell c3">Submitted for grading</td>
        </tr>
      </tbody>
    </table>
  `;

  const parsed = parseAssignIndexStatuses(html);
  assert.equal(parsed['101']?.submissionStatus, 'not_submitted');
  assert.equal(parsed['202']?.submissionStatus, 'submitted');
});

test('extractAssignCmid and extractAssignCmidsFromCourseHtml deduplicate assign IDs', () => {
  assert.equal(extractAssignCmid('https://scele.cs.ui.ac.id/mod/assign/view.php?id=991'), '991');
  assert.equal(extractAssignCmid('https://scele.cs.ui.ac.id/mod/quiz/view.php?id=991'), null);

  const courseHtml = `
    <a href="https://scele.cs.ui.ac.id/mod/assign/view.php?id=101">A</a>
    <a href="/mod/assign/view.php?id=101">A dup</a>
    <a href="https://scele.cs.ui.ac.id/mod/assign/view.php?id=202">B</a>
    <a href="https://scele.cs.ui.ac.id/mod/quiz/view.php?id=303">Quiz</a>
  `;
  assert.deepEqual(extractAssignCmidsFromCourseHtml(courseHtml), ['101', '202']);
});

test('attachSubmissionStatuses merges statuses onto matching assignments only', () => {
  const assignments = [
    { title: 'LK5', url: 'https://scele.cs.ui.ac.id/mod/assign/view.php?id=101', type: 'assignment' },
    { title: 'Worksheet 06', url: 'https://scele.cs.ui.ac.id/mod/assign/view.php?id=202', type: 'assignment' },
    { title: 'Quiz 1', url: 'https://scele.cs.ui.ac.id/mod/quiz/view.php?id=303', type: 'quiz' },
  ];
  const courseResults = [
    {
      courseId: '1',
      submissionStatuses: {
        '101': { submissionStatus: 'not_submitted', submissionStatusText: 'No attempt' },
        '202': { submissionStatus: 'submitted', submissionStatusText: 'Submitted for grading' },
      },
    },
  ];

  const merged = attachSubmissionStatuses(assignments, courseResults);
  assert.equal(merged[0].submissionStatus, 'not_submitted');
  assert.equal(merged[0].submissionStatusText, 'No attempt');
  assert.equal(merged[1].submissionStatus, 'submitted');
  assert.equal(merged[1].submissionStatusText, 'Submitted for grading');
  assert.equal(merged[2].submissionStatus, undefined);
});
