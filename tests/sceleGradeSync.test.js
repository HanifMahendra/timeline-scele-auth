import test from 'node:test';
import assert from 'node:assert/strict';
import { parseUserGradeReport } from '../src/grades/sceleGradeReport.js';
import { createSceleGradeSync, sceleComponentId, sceleGradebookId, semesterLabel } from '../src/grades/sceleGradeSync.js';

const QUIZ_ICON = '<img class="icon itemicon" src="https://scele.cs.ui.ac.id/theme/image.php/classic/quiz/1/icon" alt="Quiz">';

function row(itemId, header, grade, range = '0&ndash;100', extraClass = 'item') {
  return `<tr><th id="row_${itemId}_9" class="level2 ${extraClass} b1b column-itemname" colspan="1">${header}</th>
    <td class="level2 item column-weight">-</td><td class="level2 item column-grade">${grade}</td>
    <td class="level2 item column-range">${range}</td><td class="level2 item column-percentage">-</td></tr>`;
}

function report({ quizGrade = '6.00' } = {}) {
  return `<table class="user-grade"><thead><tr><th class="header column-itemname">Grade item</th></tr></thead><tbody>
    <tr><th id="cat_1_9" class="level1 column-itemname" colspan="7">Kursus</th></tr>
    ${row(101, '<a class="gradeitemheader" href="https://scele.cs.ui.ac.id/mod/assign/view.php?id=501">Tugas 1</a>', '-')}
    ${row(102, `<a class="gradeitemheader" href="https://scele.cs.ui.ac.id/mod/quiz/grade.php?id=502&amp;itemnumber=0&amp;userid=9">${QUIZ_ICON}Mini Quiz</a>`, quizGrade, '0&ndash;10')}
    ${row(103, `<span class="gradeitemheader" title="[Kelas A] Checkpoint">${QUIZ_ICON}[Kelas A] Checkpoint</span>`, '-')}
    ${row(104, '<span class="gradeitemheader" title="UTS">UTS</span>', '78.50')}
    ${row(199, '<span class="gradeitemheader" title="Course total">Course total</span><div class="gradeitemdescription">Mean</div>', '-', '0&ndash;100', 'baggt')}
  </tbody></table>`;
}

test('user grade report yields numeric grades, module links, and inaccessible activities', () => {
  const { items, courseTotal } = parseUserGradeReport(report());
  assert.deepEqual(items.map(({ itemId, name, moduleType, cmid, grade, rangeMax, inaccessibleActivity }) => ({ itemId, name, moduleType, cmid, grade, rangeMax, inaccessibleActivity })), [
    { itemId: '101', name: 'Tugas 1', moduleType: 'assign', cmid: '501', grade: null, rangeMax: 100, inaccessibleActivity: false },
    { itemId: '102', name: 'Mini Quiz', moduleType: 'quiz', cmid: '502', grade: 6, rangeMax: 10, inaccessibleActivity: false },
    { itemId: '103', name: '[Kelas A] Checkpoint', moduleType: null, cmid: null, grade: null, rangeMax: 100, inaccessibleActivity: true },
    { itemId: '104', name: 'UTS', moduleType: null, cmid: null, grade: 78.5, rangeMax: 100, inaccessibleActivity: false },
  ]);
  assert.deepEqual(courseTotal, { grade: null, rangeMin: 0, rangeMax: 100 });
});

test('semester label is read from the SCELE course name', () => {
  assert.equal(semesterLabel('[Reg] Basis Data (A,B) Gasal 2026/2027'), 'Gasal 2026/2027');
  assert.equal(semesterLabel('[Reg] Kursus Ganjil 2026-2027'), 'Gasal 2026/2027');
  assert.equal(semesterLabel('[Reg] Kursus Gasal 2026/27'), 'Gasal 2026/2027');
  assert.equal(semesterLabel('2026/2027 Ganjil'), 'Gasal 2026/2027');
  assert.equal(semesterLabel('[SP] Aljabar Linier 2026'), undefined);
});

function memoryRepository() {
  const gradebooks = new Map();
  const components = new Map();
  const key = (gradebookId, id) => `${gradebookId}/${id}`;
  return {
    gradebooks,
    components,
    async listGradebooks() { return [...gradebooks.values()].filter((g) => g.status !== 'archived'); },
    async getGradebook(uid, id) { return gradebooks.get(id) ?? null; },
    async createGradebookWithId(uid, id, input) { const value = { ...input, id }; gradebooks.set(id, value); return value; },
    async listComponents(uid, gradebookId) { return [...components.values()].filter((c) => c.gradebookId === gradebookId && c.status !== 'archived'); },
    async getComponent(uid, gradebookId, id) { return components.get(key(gradebookId, id)) ?? null; },
    async createComponentWithId(uid, gradebookId, id, input) { const value = { ...input, id, gradebookId }; components.set(key(gradebookId, id), value); return value; },
    async updateComponent(uid, gradebookId, id, input) { const value = { ...components.get(key(gradebookId, id)), ...input }; components.set(key(gradebookId, id), value); return value; },
  };
}

const LIMITS = { gradebooks: 50, components: 300 };
const course = (html) => ({ success: true, courseId: '77', name: '[Reg] Kursus (A) Gasal 2026/2027', gradeReportHtml: html });

test('grade sync creates a course gradebook with uncategorized SCELE components', async () => {
  const repository = memoryRepository();
  const sync = createSceleGradeSync({ repository, limits: LIMITS });
  const summary = await sync({ uid: 'u', scrapeResults: [course(report())], assignments: [{ activityId: '77:quiz:502' }] });

  assert.deepEqual(summary, { status: 'success', gradebooks: 1, createdComponents: 3, updatedComponents: 0, skippedItems: 1 });
  const gradebook = repository.gradebooks.get(sceleGradebookId('77'));
  assert.equal(gradebook.gradingScale, 'points');
  assert.equal(gradebook.semester, 'Gasal 2026/2027');

  const quiz = repository.components.get(`${gradebook.id}/${sceleComponentId('77', '102')}`);
  assert.equal(quiz.scoreStatus, 'known');
  assert.equal(quiz.earnedScore, 6);
  assert.equal(quiz.maxScore, 10);
  assert.equal(quiz.componentType, 'quiz');
  assert.equal(quiz.weightMode, 'equal_in_category');
  assert.equal(quiz.categoryId, undefined);
  assert.equal(quiz.linkedActivityId, '77:quiz:502');
  assert.equal(quiz.scoreOrigin, 'scele');

  const assignment = repository.components.get(`${gradebook.id}/${sceleComponentId('77', '101')}`);
  assert.equal(assignment.scoreStatus, 'pending');
  assert.equal(assignment.linkedActivityId, null, 'activity not in this scrape is not linked');
});

test('grade sync updates released grades but never overrides manual scores or archived items', async () => {
  const repository = memoryRepository();
  const sync = createSceleGradeSync({ repository, limits: LIMITS });
  await sync({ uid: 'u', scrapeResults: [course(report({ quizGrade: '-' }))] });
  const gradebookId = sceleGradebookId('77');
  const quizKey = `${gradebookId}/${sceleComponentId('77', '102')}`;
  const utsKey = `${gradebookId}/${sceleComponentId('77', '104')}`;
  assert.equal(repository.components.get(quizKey).scoreStatus, 'pending');

  repository.components.set(utsKey, { ...repository.components.get(utsKey), earnedScore: 90, scoreOrigin: 'manual' });
  const second = await sync({ uid: 'u', scrapeResults: [course(report({ quizGrade: '8.00' }))] });

  assert.equal(second.updatedComponents, 1);
  assert.equal(repository.components.get(quizKey).earnedScore, 8);
  assert.equal(repository.components.get(utsKey).earnedScore, 90);
  assert.equal(repository.components.get(utsKey).sceleSource.grade, 78.5);

  repository.gradebooks.set(gradebookId, { ...repository.gradebooks.get(gradebookId), status: 'archived' });
  const third = await sync({ uid: 'u', scrapeResults: [course(report({ quizGrade: '9.00' }))] });
  assert.equal(third.gradebooks, 0);
  assert.equal(repository.components.get(quizKey).earnedScore, 8);
});

test('a user-created gradebook for the same course is reused instead of duplicated', async () => {
  const repository = memoryRepository();
  repository.gradebooks.set('mine', { id: 'mine', courseId: '77', courseName: 'Kursus', gradingScale: 'percentage', status: 'active' });
  const sync = createSceleGradeSync({ repository, limits: LIMITS });
  await sync({ uid: 'u', scrapeResults: [course(report())] });

  assert.equal(repository.gradebooks.size, 1);
  const quiz = repository.components.get(`mine/${sceleComponentId('77', '102')}`);
  assert.equal(quiz.earnedScore, 60, 'percentage gradebooks receive SCELE points converted to percent');
  assert.equal(quiz.maxScore, undefined);
});

test('a released grade without a readable range is skipped rather than assumed out of 100', async () => {
  const repository = memoryRepository();
  const sync = createSceleGradeSync({ repository, limits: LIMITS });
  const html = `<table><tbody>${row(301, '<span class="gradeitemheader">Kuis</span>', '7.00', '?')}</tbody></table>`;
  const summary = await sync({ uid: 'u', scrapeResults: [course(html)] });
  assert.equal(summary.createdComponents, 0);
  assert.equal(summary.skippedItems, 1);
});
