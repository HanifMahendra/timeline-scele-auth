import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createSourceColumns,
  detectColumnMapping,
  normalizeImportHeader,
} from '../src/grades/imports/columnMapping.js';
import {
  GradeImportError,
  validateColumnMapping,
} from '../src/grades/imports/importValidation.js';

test('normalizes import headers without collapsing meaningful words', () => {
  assert.equal(normalizeImportHeader('  Nilai Maksimum (%) '), 'nilai_maksimum');
  assert.equal(normalizeImportHeader('Nama  Komponen'), 'nama_komponen');
});

test('source-column metadata is bounded for Firestore draft documents', () => {
  const [column] = createSourceColumns([`Component ${'x'.repeat(1_000)}`]);
  assert.equal(column.header.length, 120);
  assert.ok(column.normalizedHeader.length <= 120);
});

test('detects exact and Indonesian aliases deterministically', () => {
  const result = detectColumnMapping([
    'component_name',
    'Kategori',
    'Bobot',
    'Nilai',
  ]);
  assert.equal(result.mapping.componentName, 'column_0');
  assert.equal(result.mapping.categoryName, 'column_1');
  assert.equal(result.mapping.weight, 'column_2');
  assert.equal(result.mapping.earnedScore, 'column_3');
  assert.equal(result.confidenceByField.componentName, 'high');
  assert.equal(result.isComplete, true);
});

test('ambiguous aliases require manual mapping', () => {
  const result = detectColumnMapping(['component', 'assessment', 'score']);
  assert.equal(result.mapping.componentName, undefined);
  assert.equal(result.isAmbiguous, true);
});

test('duplicate normalized headers emit ambiguity warning', () => {
  const result = detectColumnMapping(['Component Name', 'component-name']);
  assert.equal(
    result.warnings.some(
      (warning) => warning.code === 'AMBIGUOUS_COLUMN_MAPPING'
    ),
    true
  );
});

test('manual mapping rejects one source column mapped twice', () => {
  const columns = detectColumnMapping(['Component', 'Score']).sourceColumns;
  assert.throws(
    () =>
      validateColumnMapping(
        {
          componentName: 'column_0',
          earnedScore: 'column_0',
        },
        columns
      ),
    (error) =>
      error instanceof GradeImportError &&
      error.code === 'IMPORT_MAPPING_AMBIGUOUS'
  );
});

test('manual mapping requires component name', () => {
  const columns = detectColumnMapping(['Score']).sourceColumns;
  assert.throws(
    () => validateColumnMapping({ earnedScore: 'column_0' }, columns),
    (error) =>
      error instanceof GradeImportError &&
      error.code === 'IMPORT_MAPPING_REQUIRED'
  );
});
