import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizeImportedAggregation,
  normalizeImportedBoolean,
  normalizeImportedComponentType,
  normalizeImportedDate,
  normalizeImportedNumber,
  normalizeImportedPercentage,
  normalizeImportedScoreStatus,
  normalizeImportRows,
} from '../src/grades/imports/importNormalizer.js';
import { validateImportCandidate } from '../src/grades/imports/importValidation.js';

test('normalizes percentage, zero, decimal comma, and blank distinctly', () => {
  assert.equal(normalizeImportedPercentage('20%').value, 20);
  assert.equal(normalizeImportedNumber('0').value, 0);
  assert.equal(normalizeImportedNumber('20,5').value, 20.5);
  assert.equal(normalizeImportedNumber('').value, null);
});

test('does not silently convert ambiguous fractional percentage', () => {
  const normalized = normalizeImportedPercentage('0.2');
  assert.equal(normalized.value, 0.2);
  assert.equal(normalized.warnings[0].code, 'AMBIGUOUS_PERCENTAGE');
  assert.equal(
    normalizeImportedPercentage('0.2', { fraction: true }).value,
    20
  );
});

test('rejects partial numeric strings and non-finite numbers', () => {
  assert.equal(normalizeImportedNumber('20abc').value, null);
  assert.equal(normalizeImportedNumber(Number.NaN).value, null);
  assert.equal(normalizeImportedNumber(Number.POSITIVE_INFINITY).value, null);
});

test('normalizes boolean, status, component, and aggregation aliases', () => {
  assert.equal(normalizeImportedBoolean('ya').value, true);
  assert.equal(normalizeImportedBoolean('tidak').value, false);
  assert.equal(normalizeImportedScoreStatus('N/A').value, 'not_applicable');
  assert.equal(normalizeImportedComponentType('praktikum').value, 'lab');
  assert.equal(
    normalizeImportedAggregation('jumlah poin').value,
    'sum_points'
  );
});

test('normalizes deterministic dates and flags ambiguous day/month', () => {
  assert.equal(
    normalizeImportedDate('2026-07-20').value,
    '2026-07-20T00:00:00+07:00'
  );
  assert.equal(
    normalizeImportedDate('20/07/2026').value,
    '2026-07-20T00:00:00+07:00'
  );
  assert.equal(
    normalizeImportedDate('2026-07-20T09:30:00+07:00').value,
    '2026-07-20T02:30:00.000Z'
  );
  assert.equal(normalizeImportedDate('03/04/2026').value, null);
  assert.equal(
    normalizeImportedDate('03/04/2026').warnings[0].code,
    'AMBIGUOUS_DATE'
  );
  assert.equal(normalizeImportedDate('July 20, 2026').value, null);
  assert.equal(
    normalizeImportedDate('July 20, 2026').warnings[0].code,
    'INVALID_DATE'
  );
});

test('normalizes Excel serial date', () => {
  assert.equal(
    normalizeImportedDate(45_292).value?.slice(0, 10),
    '2024-01-01'
  );
});

test('normalizes candidate rows while preserving zero and pending', () => {
  const rows = normalizeImportRows({
    sheet: {
      headers: [
        { value: 'Component' },
        { value: 'Weight' },
        { value: 'Score' },
      ],
      rows: [
        {
          sourceRowNumber: 2,
          cells: [{ value: 'Quiz 1' }, { value: '10%' }, { value: '0' }],
        },
        {
          sourceRowNumber: 3,
          cells: [{ value: 'Quiz 2' }, { value: '' }, { value: '' }],
        },
      ],
    },
    columnMapping: {
      componentName: 'column_0',
      weight: 'column_1',
      earnedScore: 'column_2',
    },
    confidenceByField: {
      componentName: 'high',
      weight: 'medium',
      earnedScore: 'medium',
    },
  });
  assert.equal(rows[0].earnedScore, 0);
  assert.equal(rows[0].scoreStatus, 'known');
  assert.equal(rows[1].earnedScore, null);
  assert.equal(rows[1].scoreStatus, 'pending');
  assert.equal(rows[1].weightMode, 'unknown');
});

test('grade validation marks known points without max score invalid', () => {
  const candidate = validateImportCandidate(
    {
      sourceRowNumber: 2,
      candidateKind: 'component',
      componentName: 'Quiz',
      componentType: 'quiz',
      weightMode: 'fixed',
      weight: 10,
      maxScore: null,
      earnedScore: 0,
      scoreStatus: 'known',
      isBonus: false,
      isOptional: false,
      action: 'create',
      warnings: [],
    },
    { gradingScale: 'points' }
  );
  assert.equal(candidate.validationStatus, 'invalid');
  assert.equal(
    candidate.warnings.some(
      (item) =>
        item.code === 'GRADE_VALIDATION_ERROR' &&
        item.validationCode === 'INVALID_MAX_SCORE'
    ),
    true
  );
});
