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

test('semester label keeps only the active Gasal/Genap courses of the academic year', () => {
  const courses = [
    { name: '[Reg] Desain & Analisis Algoritma (A,B,C) Gasal 2026/2027' },
    { name: '[Reg] Pemrograman Berbasis Platform Ganjil 2026/2027' },
    { name: '[Reg] Teori Bahasa & Automata (A,B,C) Genap 2026/2027' },
    { name: '[Reg] Kapita Selekta 2026/2027' },
    { name: '[Reg] Basis Data (A,B,C,D,E) Genap 2025/2026' },
  ];
  const names = (now) => filterCoursesForActiveAcademicYear(courses, { now: new Date(now) }).map((c) => c.name);

  assert.deepEqual(names('2026-09-26T10:00:00Z'), [courses[0].name, courses[1].name, courses[3].name]);
  assert.deepEqual(names('2027-03-01T10:00:00Z'), [courses[2].name, courses[3].name]);
  assert.deepEqual(names('2027-01-10T10:00:00Z'), [courses[0].name, courses[1].name, courses[2].name, courses[3].name]);
});
