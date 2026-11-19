import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateLetterSummary } from '../src/grades/gradeLetters.js';
import { planSemester, requiredSemesterGpa, resolveCurrentSemester } from '../src/grades/semesterPlanner.js';

const NOW = new Date('2026-09-26T10:00:00Z');
const SEMESTER = 'Gasal 2026/2027';

function course(id, credits, currentWeightedScore, remainingKnownWeight, extra = {}) {
  const letters = calculateLetterSummary({ currentWeightedScore, remainingKnownWeight, unknownWeightItemCount: 0, unknownWeight: 0 }, {});
  return { id, courseName: id, credits, semester: SEMESTER, status: 'active', summary: { letters }, ...extra };
}

test('current semester follows the Jakarta calendar', () => {
  assert.equal(resolveCurrentSemester(new Date('2026-09-26T10:00:00Z')), 'Gasal 2026/2027');
  assert.equal(resolveCurrentSemester(new Date('2027-01-15T10:00:00Z')), 'Gasal 2026/2027');
  assert.equal(resolveCurrentSemester(new Date('2027-03-01T10:00:00Z')), 'Genap 2026/2027');
});

test('target IPK is converted into the IP needed this semester', () => {
  const { requiredIp, basis } = requiredSemesterGpa({ targetGpa: 3.6, previousGpa: 3.5, previousCredits: 60 }, 20);
  assert.equal(basis, 'target_ipk');
  assert.ok(Math.abs(requiredIp - 3.9) < 1e-9);
  assert.deepEqual(requiredSemesterGpa({ targetSemesterGpa: 3.7, targetGpa: 3.9 }, 20), { requiredIp: 3.7, basis: 'target_ip' });
  assert.equal(requiredSemesterGpa({ targetGpa: 3.6 }, 20).requiredIp, null);
});

test('planner picks the least demanding letter combination that reaches the target IP', () => {
  const plan = planSemester({
    now: NOW,
    profile: { targetSemesterGpa: 3.7, previousGpa: 3.5, previousCredits: 60 },
    gradebooks: [
      course('Alin', 3, 60, 40), // A needs 62.5, A- 50, B+ 37.5
      course('DAA', 3, 20, 80), // A needs 81.25, A- 75, B+ 68.75
    ],
  });

  assert.equal(plan.status, 'achievable');
  assert.equal(plan.semesterCredits, 6);
  assert.deepEqual(plan.courses.map(({ courseName, letter, requiredAverage }) => [courseName, letter, requiredAverage]), [
    // A-/A- reaches exactly 3.7 with less total effort than A/A-.
    ['Alin', 'A-', 50],
    ['DAA', 'A-', 75],
  ]);
  assert.equal(plan.resultingIp, 3.7);
  assert.equal(plan.resultingGpa, Math.round(((3.5 * 60 + 3.7 * 6) / 66) * 1e4) / 1e4);
  assert.equal(plan.maxIp, 4);
});

test('planner reports impossible targets, already-guaranteed ones, and excluded courses', () => {
  const gradebooks = [
    course('Alin', 3, 90, 10),
    course('RPL', 3, 0, 70), // best possible is B (70)
    course('Lama', 3, 90, 0, { semester: 'Genap 2025/2026' }),
    course('Tanpa SKS', null, 90, 0),
  ];
  const impossible = planSemester({ now: NOW, profile: { targetSemesterGpa: 4 }, gradebooks });
  assert.equal(impossible.status, 'impossible');
  assert.equal(impossible.maxIp, 3.5);
  assert.deepEqual(impossible.excluded.map(({ courseName, reason }) => [courseName, reason]), [
    ['Lama', 'OTHER_SEMESTER'],
    ['Tanpa SKS', 'NO_CREDITS'],
  ]);

  const easy = planSemester({ now: NOW, profile: { targetSemesterGpa: 2 }, gradebooks: [course('Alin', 3, 90, 10)] });
  assert.equal(easy.status, 'already_guaranteed');

  const noTarget = planSemester({ now: NOW, profile: {}, gradebooks });
  assert.equal(noTarget.status, 'no_target');
  assert.equal(noTarget.guaranteedIp, 2, 'A (4) and E (0) at 3 SKS each');
});

test('AUD-07: planner matches equivalent semester label formats without excluding current semester courses', () => {
  const plan = planSemester({
    now: NOW,
    profile: { targetSemesterGpa: 3.5 },
    gradebooks: [
      course('Format Terbalik', 3, 90, 10, { semester: '2026/2027 Ganjil' }),
      course('Tahun Singkat', 3, 90, 10, { semester: 'Gasal 2026/27' }),
      course('Semester Lain', 3, 90, 10, { semester: '2026/2027 Genap' }),
    ],
  });
  assert.equal(plan.semesterCredits, 6);
  assert.deepEqual(plan.courses.map((item) => item.courseName), ['Format Terbalik', 'Tahun Singkat']);
  assert.deepEqual(plan.excluded.map(({ courseName, reason }) => [courseName, reason]), [
    ['Semester Lain', 'OTHER_SEMESTER'],
  ]);
});
