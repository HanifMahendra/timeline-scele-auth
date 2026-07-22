import assert from 'node:assert/strict';
import test from 'node:test';
import {
  deriveImportSourceType,
  GradeImportError,
  parseImportLimits,
  safeOriginalFilename,
  sanitizeImportFilename,
  validateCommitRequest,
  validateUploadFile,
} from '../src/grades/imports/importValidation.js';

test('sanitizes filename without retaining a client path', () => {
  assert.equal(
    safeOriginalFilename('../../nilai semester.csv'),
    'nilai semester.csv'
  );
  assert.equal(
    sanitizeImportFilename('..\\folder\\nilai<>semester.csv'),
    'nilai_semester.csv'
  );
});

test('rejects macro and unsupported extensions', () => {
  assert.throws(
    () => deriveImportSourceType('grades.xlsm'),
    (error) => error.code === 'IMPORT_MACRO_WORKBOOK_REJECTED'
  );
  assert.throws(
    () => deriveImportSourceType('grades.pdf'),
    (error) => error.code === 'IMPORT_UNSUPPORTED_TYPE'
  );
});

test('upload validation checks size, extension, and MIME together', () => {
  const limits = parseImportLimits({});
  const valid = validateUploadFile(
    {
      originalname: 'grades.csv',
      mimetype: 'text/csv',
      size: 3,
      buffer: Buffer.from('a,b'),
    },
    limits
  );
  assert.equal(valid.sourceType, 'csv');
  assert.throws(
    () =>
      validateUploadFile(
        {
          originalname: 'grades.xlsx',
          mimetype: 'text/csv',
          size: 3,
          buffer: Buffer.from('bad'),
        },
        limits
      ),
    (error) =>
      error instanceof GradeImportError &&
      error.code === 'IMPORT_UNSUPPORTED_TYPE'
  );
  assert.throws(
    () =>
      validateUploadFile(
        {
          originalname: 'grades.csv',
          mimetype: 'text/csv',
          size: limits.fileBytes + 1,
          buffer: Buffer.alloc(1),
        },
        limits
      ),
    (error) => error.code === 'IMPORT_FILE_TOO_LARGE'
  );
});

test('import limits use defaults and hard caps', () => {
  const parsed = parseImportLimits({
    MAX_IMPORT_ROWS: '999999',
    MAX_IMPORT_COMMIT_ENTITIES: '999999',
  });
  assert.equal(parsed.rows, 5_000);
  assert.equal(parsed.commitEntities, 400);
});

test('commit validation requires confirmation, version, and token', () => {
  assert.throws(
    () =>
      validateCommitRequest({
        confirmation: false,
        expectedDraftVersion: 1,
        commitToken: 'a'.repeat(32),
      }),
    (error) => error.code === 'IMPORT_CONFIRMATION_REQUIRED'
  );
  assert.deepEqual(
    validateCommitRequest({
      confirmation: true,
      expectedDraftVersion: 4,
      commitToken: 'a'.repeat(32),
    }),
    {
      expectedDraftVersion: 4,
      commitToken: 'a'.repeat(32),
    }
  );
});

