import assert from 'node:assert/strict';
import test from 'node:test';
import ExcelJS from 'exceljs';
import { parseCsvBuffer } from '../src/grades/imports/parsers/csvParser.js';
import { parseXlsxBuffer } from '../src/grades/imports/parsers/xlsxParser.js';
import {
  GradeImportError,
  parseImportLimits,
} from '../src/grades/imports/importValidation.js';

const limits = parseImportLimits({});

test('CSV parser supports comma, quoted comma, CRLF, and UTF-8', () => {
  const parsed = parseCsvBuffer(
    Buffer.from(
      'Component,Category,Score\r\n"Tugas, Besar",Praktikum,0\r\nKuis,Teori,\r\n',
      'utf8'
    ),
    limits
  );
  assert.equal(parsed.delimiter, ',');
  assert.equal(parsed.sheets[0].rows.length, 2);
  assert.equal(parsed.sheets[0].rows[0].cells[0].value, 'Tugas, Besar');
  assert.equal(parsed.sheets[0].rows[0].cells[2].value, '0');
  assert.equal(parsed.sheets[0].rows[1].cells[2].value, '');
});

test('CSV parser detects semicolon and tab delimiters', () => {
  assert.equal(
    parseCsvBuffer(Buffer.from('Component;Score\nQuiz;80'), limits).delimiter,
    ';'
  );
  assert.equal(
    parseCsvBuffer(Buffer.from('Component\tScore\nQuiz\t80'), limits).delimiter,
    'tab'
  );
});

test('CSV parser rejects malformed quoted input', () => {
  assert.throws(
    () =>
      parseCsvBuffer(
        Buffer.from('Component,Score\n"Unclosed,80'),
        limits
      ),
    (error) =>
      error instanceof GradeImportError && error.code === 'IMPORT_INVALID_CSV'
  );
});

test('CSV parser enforces row, column, and cell limits', () => {
  assert.throws(
    () =>
      parseCsvBuffer(Buffer.from('A,B,C\n1,2,3'), {
        ...limits,
        columns: 2,
      }),
    (error) => error.code === 'IMPORT_TOO_MANY_COLUMNS'
  );
  assert.throws(
    () =>
      parseCsvBuffer(Buffer.from('A\n1\n2'), {
        ...limits,
        rows: 1,
      }),
    (error) => error.code === 'IMPORT_TOO_MANY_ROWS'
  );
  assert.throws(
    () =>
      parseCsvBuffer(Buffer.from('A\nabcdef'), {
        ...limits,
        cellLength: 3,
      }),
    (error) =>
      ['IMPORT_CELL_TOO_LARGE', 'IMPORT_INVALID_CSV'].includes(error.code)
  );
});

test('CSV cells retain formula markers as non-executable metadata', () => {
  const parsed = parseCsvBuffer(
    Buffer.from('Component,Score\n"=HYPERLINK(""x"")",80'),
    limits
  );
  assert.equal(parsed.sheets[0].rows[0].cells[0].formula, true);
  assert.equal(
    parsed.sheets[0].rows[0].cells[0].value,
    '=HYPERLINK("x")'
  );
});

async function workbookFixture() {
  const workbook = new ExcelJS.Workbook();
  const grades = workbook.addWorksheet('Grades');
  grades.addRow(['Component', 'Score', 'Due Date', 'Formula']);
  grades.addRow([
    'Quiz',
    0,
    new Date('2026-07-20T00:00:00Z'),
    { formula: '1+1', result: 2 },
  ]);
  const hidden = workbook.addWorksheet('Hidden');
  hidden.state = 'hidden';
  hidden.addRow(['Component']);
  hidden.addRow(['Secret']);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

test('XLSX parser reads sheets, state, numeric/date, and cached formula safely', async () => {
  const parsed = await parseXlsxBuffer(await workbookFixture(), limits);
  assert.equal(parsed.sheets.length, 2);
  assert.equal(parsed.sheets[1].visibility, 'hidden');
  assert.equal(parsed.selectedSheet, 'Grades');
  const row = parsed.sheets[0].rows[0];
  assert.equal(row.cells[1].value, 0);
  assert.match(row.cells[2].value, /^2026-07-20/);
  assert.equal(row.cells[3].formula, true);
  assert.equal(row.cells[3].formulaHasCachedValue, true);
  assert.equal(row.cells[3].value, 2);
});

test('XLSX parser requires explicit selection for multiple visible sheets', async () => {
  const workbook = new ExcelJS.Workbook();
  for (const name of ['A', 'B']) {
    const sheet = workbook.addWorksheet(name);
    sheet.addRow(['Component']);
    sheet.addRow([name]);
  }
  const parsed = await parseXlsxBuffer(
    Buffer.from(await workbook.xlsx.writeBuffer()),
    limits
  );
  assert.equal(parsed.selectedSheet, null);
});

test('XLSX parser leaves formulas without a cached value blank and marked', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Grades');
  sheet.addRow(['Component', 'Formula']);
  sheet.addRow(['Quiz', { formula: '1+1' }]);
  const parsed = await parseXlsxBuffer(
    Buffer.from(await workbook.xlsx.writeBuffer()),
    limits
  );
  const formula = parsed.sheets[0].rows[0].cells[1];
  assert.equal(formula.formula, true);
  assert.equal(formula.formulaHasCachedValue, false);
  assert.equal(formula.value, '');
});

test('XLSX parser suppresses cached values from external formula references', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Grades');
  sheet.addRow(['Component', 'External Formula']);
  sheet.addRow([
    'Quiz',
    { formula: '[external.xlsx]Grades!A1', result: 99 },
  ]);
  const parsed = await parseXlsxBuffer(
    Buffer.from(await workbook.xlsx.writeBuffer()),
    limits
  );
  const formula = parsed.sheets[0].rows[0].cells[1];
  assert.equal(formula.formula, true);
  assert.equal(formula.externalFormulaReference, true);
  assert.equal(formula.formulaHasCachedValue, false);
  assert.equal(formula.value, '');
});

test('XLSX parser enforces sheet, row, and column limits', async () => {
  const multiple = new ExcelJS.Workbook();
  for (const name of ['A', 'B']) {
    const sheet = multiple.addWorksheet(name);
    sheet.addRow(['Component']);
    sheet.addRow([name]);
  }
  const multipleBuffer = Buffer.from(await multiple.xlsx.writeBuffer());
  await assert.rejects(
    () => parseXlsxBuffer(multipleBuffer, { ...limits, sheets: 1 }),
    (error) => error.code === 'IMPORT_TOO_MANY_SHEETS'
  );

  const rows = new ExcelJS.Workbook();
  const rowSheet = rows.addWorksheet('Rows');
  rowSheet.addRow(['Component']);
  rowSheet.addRow(['A']);
  rowSheet.addRow(['B']);
  const rowBuffer = Buffer.from(await rows.xlsx.writeBuffer());
  await assert.rejects(
    () =>
      parseXlsxBuffer(rowBuffer, {
        ...limits,
        rows: 1,
      }),
    (error) => error.code === 'IMPORT_TOO_MANY_ROWS'
  );

  const columns = new ExcelJS.Workbook();
  const columnSheet = columns.addWorksheet('Columns');
  columnSheet.addRow(['A', 'B', 'C']);
  columnSheet.addRow(['1', '2', '3']);
  const columnBuffer = Buffer.from(await columns.xlsx.writeBuffer());
  await assert.rejects(
    () =>
      parseXlsxBuffer(columnBuffer, {
        ...limits,
        columns: 2,
      }),
    (error) => error.code === 'IMPORT_TOO_MANY_COLUMNS'
  );
});

test('XLSX parser rejects invalid and encrypted container signatures', async () => {
  await assert.rejects(
    () => parseXlsxBuffer(Buffer.from('not xlsx'), limits),
    (error) =>
      error instanceof GradeImportError && error.code === 'IMPORT_INVALID_XLSX'
  );
  await assert.rejects(
    () =>
      parseXlsxBuffer(
        Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
        limits
      ),
    (error) =>
      error instanceof GradeImportError &&
      error.code === 'IMPORT_ENCRYPTED_WORKBOOK'
  );
});
