import { TextDecoder } from 'node:util';
import { parse } from 'csv-parse/sync';
import { GradeImportError } from '../importValidation.js';

const DELIMITERS = [',', ';', '\t'];
const FORMULA_MARKER = /^[=+\-@]/;

function decodeUtf8(buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true })
      .decode(buffer)
      .replace(/^\uFEFF/, '');
  } catch {
    throw new GradeImportError(
      'IMPORT_INVALID_CSV',
      'CSV harus menggunakan encoding UTF-8.'
    );
  }
}

function parseRecords(text, delimiter, limits, preview = false) {
  return parse(text, {
    delimiter,
    bom: true,
    skip_empty_lines: true,
    relax_column_count: false,
    max_record_size: limits.cellLength * limits.columns,
    ...(preview ? { to_line: 12 } : {}),
  });
}

function detectDelimiter(text, limits) {
  const candidates = [];
  for (const delimiter of DELIMITERS) {
    try {
      const rows = parseRecords(text, delimiter, limits, true);
      const widths = rows.map((row) => row.length);
      const maximumWidth = Math.max(0, ...widths);
      const consistent =
        widths.length <= 1 || widths.every((width) => width === widths[0]);
      candidates.push({ delimiter, maximumWidth, consistent });
    } catch {
      // The full parse below will return a sanitized malformed CSV error.
    }
  }
  const usable = candidates
    .filter((candidate) => candidate.consistent && candidate.maximumWidth > 1)
    .sort(
      (left, right) =>
        right.maximumWidth - left.maximumWidth ||
        DELIMITERS.indexOf(left.delimiter) - DELIMITERS.indexOf(right.delimiter)
    );
  return usable[0]?.delimiter ?? ',';
}

function cell(value, limits) {
  const text = String(value ?? '');
  if (text.length > limits.cellLength) {
    throw new GradeImportError(
      'IMPORT_CELL_TOO_LARGE',
      `Panjang cell maksimal ${limits.cellLength} karakter.`
    );
  }
  return {
    value: text,
    formula: FORMULA_MARKER.test(text.trimStart()),
    formulaHasCachedValue: false,
  };
}

export function parseCsvBuffer(buffer, limits) {
  const text = decodeUtf8(buffer);
  const delimiter = detectDelimiter(text, limits);
  let records;
  try {
    records = parseRecords(text, delimiter, limits);
  } catch {
    throw new GradeImportError(
      'IMPORT_INVALID_CSV',
      'Struktur CSV tidak valid atau memiliki quoted cell yang tidak lengkap.'
    );
  }
  if (records.length === 0) {
    throw new GradeImportError('IMPORT_INVALID_CSV', 'CSV tidak memiliki header.');
  }
  const columnCount = records[0].length;
  if (columnCount === 0) {
    throw new GradeImportError('IMPORT_INVALID_CSV', 'CSV tidak memiliki kolom.');
  }
  if (columnCount > limits.columns) {
    throw new GradeImportError(
      'IMPORT_TOO_MANY_COLUMNS',
      `CSV maksimal memiliki ${limits.columns} kolom.`
    );
  }
  const dataRows = records.slice(1);
  if (dataRows.length > limits.rows) {
    throw new GradeImportError(
      'IMPORT_TOO_MANY_ROWS',
      `CSV maksimal memiliki ${limits.rows} baris data.`
    );
  }
  if (dataRows.length * columnCount > limits.totalCells) {
    throw new GradeImportError(
      'IMPORT_TOO_MANY_ROWS',
      'Jumlah cell CSV melewati safety limit.'
    );
  }
  const headers = records[0].map((value) => cell(value, limits));
  const rows = dataRows.map((record, index) => ({
    sourceRowNumber: index + 2,
    cells: record.map((value) => cell(value, limits)),
  }));
  return {
    sourceType: 'csv',
    delimiter: delimiter === '\t' ? 'tab' : delimiter,
    sheets: [
      {
        name: 'CSV',
        visibility: 'visible',
        rowCount: rows.length,
        columnCount,
        headers,
        rows,
      },
    ],
    selectedSheet: 'CSV',
  };
}

