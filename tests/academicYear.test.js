import test from 'node:test';
import assert from 'node:assert/strict';
import {
  courseMatchesActiveAcademicYear,
  extractAcademicYears,
  filterCoursesForActiveAcademicYear,
  resolveAcademicYear,
} from '../src/academicYear.js';

test('resolves the active academic year in Asia/Jakarta', () => {
  assert.equal(
    resolveAcademicYear(new Date('2026-06-30T16:59:59Z')).label,
    '2025/2026'
  );
  assert.equal(
    resolveAcademicYear(new Date('2026-06-30T17:00:00Z')).label,
    '2026/2027'
  );
});

test('matches full, hyphenated, and abbreviated academic-year labels', () => {
  const now = new Date('2026-08-16T00:00:00Z');
  assert.equal(courseMatchesActiveAcademicYear({ name: 'Basis Data 2026/2027' }, { now }), true);
  assert.equal(courseMatchesActiveAcademicYear({ name: 'Basis Data 2026-27' }, { now }), true);
  assert.equal(courseMatchesActiveAcademicYear({ name: 'Basis Data 2025/2026' }, { now }), false);
});

test('rejects non-consecutive year-like text', () => {
  assert.deepEqual(extractAcademicYears('Course 2026/2028 id 20262027'), []);
});

test('filters discovered SCELE links before course navigation', () => {
  const links = [
    { name: 'Aktif 2026/2027', url: 'https://scele.cs.ui.ac.id/course/view.php?id=1' },
    { name: 'Lama 2025/2026', url: 'https://scele.cs.ui.ac.id/course/view.php?id=2' },
    { name: 'Tanpa Tahun', url: 'https://scele.cs.ui.ac.id/course/view.php?id=3' },
  ];

  assert.deepEqual(
    filterCoursesForActiveAcademicYear(links, {
      now: new Date('2026-08-16T00:00:00Z'),
    }),
    [links[0]]
  );
});

test('explicit academicYear metadata is used when present', () => {
  assert.equal(
    courseMatchesActiveAcademicYear(
      { name: 'Aktif 2026/2027', academicYear: '2025/2026' },
      { now: new Date('2026-08-16T00:00:00Z') }
    ),
    false
  );
});
