import ExcelJS from 'exceljs';
import { GradeImportError } from '../importValidation.js';

const ZIP_LOCAL_SIGNATURE = 0x04034b50;
const ZIP_CENTRAL_SIGNATURE = 0x02014b50;
const ZIP_END_SIGNATURE = 0x06054b50;
const OLE_SIGNATURE = Buffer.from([
  0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1,
]);

function findEndOfCentralDirectory(buffer) {
  const minimum = Math.max(0, buffer.length - 65_557);
  for (let offset = buffer.length - 22; offset >= minimum; offset -= 1) {
    if (buffer.readUInt32LE(offset) === ZIP_END_SIGNATURE) return offset;
  }
  return -1;
}

function inspectXlsxZip(buffer, limits) {
  if (buffer.subarray(0, OLE_SIGNATURE.length).equals(OLE_SIGNATURE)) {
    throw new GradeImportError(
      'IMPORT_ENCRYPTED_WORKBOOK',
      'Workbook terenkripsi atau format Excel legacy tidak didukung.'
    );
  }
  if (buffer.length < 4 || buffer.readUInt32LE(0) !== ZIP_LOCAL_SIGNATURE) {
    throw new GradeImportError(
      'IMPORT_INVALID_XLSX',
      'File bukan container XLSX yang valid.'
    );
  }
  const endOffset = findEndOfCentralDirectory(buffer);
  if (endOffset < 0) {
    throw new GradeImportError(
      'IMPORT_INVALID_XLSX',
      'Central directory XLSX tidak ditemukan.'
    );
  }
  const entryCount = buffer.readUInt16LE(endOffset + 10);
  const centralSize = buffer.readUInt32LE(endOffset + 12);
  const centralOffset = buffer.readUInt32LE(endOffset + 16);
  if (
    entryCount === 0xffff ||
    centralSize === 0xffffffff ||
    centralOffset === 0xffffffff
  ) {
    throw new GradeImportError(
      'IMPORT_INVALID_XLSX',
      'ZIP64 workbook tidak didukung untuk import.'
    );
  }
  if (entryCount > limits.zipEntries) {
    throw new GradeImportError(
      'IMPORT_INVALID_XLSX',
      'Jumlah entry dalam XLSX melewati safety limit.'
    );
  }
  if (centralOffset + centralSize > buffer.length) {
    throw new GradeImportError(
      'IMPORT_INVALID_XLSX',
      'Central directory XLSX rusak.'
    );
  }

  let offset = centralOffset;
  let totalCompressed = 0;
  let totalUncompressed = 0;
  const names = new Set();
  for (let index = 0; index < entryCount; index += 1) {
    if (
      offset + 46 > buffer.length ||
      buffer.readUInt32LE(offset) !== ZIP_CENTRAL_SIGNATURE
    ) {
      throw new GradeImportError(
        'IMPORT_INVALID_XLSX',
        'Entry XLSX tidak valid.'
      );
    }
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const nameStart = offset + 46;
    const nameEnd = nameStart + nameLength;
    if (nameEnd > buffer.length) {
      throw new GradeImportError('IMPORT_INVALID_XLSX', 'Nama entry XLSX rusak.');
    }
    const name = buffer.subarray(nameStart, nameEnd).toString('utf8');
    if (
      name.includes('\u0000') ||
      name.includes('\\') ||
      name.startsWith('/') ||
      name.split('/').includes('..')
    ) {
      throw new GradeImportError(
        'IMPORT_INVALID_XLSX',
        'Workbook berisi path entry yang tidak aman.'
      );
    }
    if (names.has(name)) {
      throw new GradeImportError(
        'IMPORT_INVALID_XLSX',
        'Workbook memiliki duplicate ZIP entry.'
      );
    }
    names.add(name);
    totalCompressed += compressedSize;
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > limits.xlsxUncompressedBytes) {
      throw new GradeImportError(
        'IMPORT_INVALID_XLSX',
        'Ukuran hasil dekompresi XLSX melewati safety limit.'
      );
    }
    offset = nameEnd + extraLength + commentLength;
  }
  if (
    totalCompressed > 0 &&
    totalUncompressed / totalCompressed > 200
  ) {
    throw new GradeImportError(
      'IMPORT_INVALID_XLSX',
      'Rasio kompresi XLSX melewati safety limit.'
    );
  }
  if (!names.has('[Content_Types].xml') || !names.has('xl/workbook.xml')) {
    throw new GradeImportError(
      'IMPORT_INVALID_XLSX',
      'Container ZIP tidak memiliki struktur workbook XLSX.'
    );
  }
  if (
    [...names].some(
      (name) => name.toLowerCase() === 'xl/vbaproject.bin'
    )
  ) {
    throw new GradeImportError(
      'IMPORT_MACRO_WORKBOOK_REJECTED',
      'Workbook dengan VBA macro tidak didukung.'
    );
  }
}

function sheetVisibility(state) {
  if (state === 'hidden') return 'hidden';
  if (state === 'veryHidden') return 'very_hidden';
  return 'visible';
}

function scalarCellValue(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  if (typeof value !== 'object') return value;
  if (Array.isArray(value.richText)) {
    return value.richText.map((part) => part.text ?? '').join('');
  }
  if (typeof value.text === 'string') return value.text;
  if (value.error) return String(value.error);
  return String(value);
}

function importCell(excelCell, limits) {
  const raw = excelCell.value;
  let value = raw;
  let formula = false;
  let formulaHasCachedValue = false;
  let externalFormulaReference = false;
  if (
    raw &&
    typeof raw === 'object' &&
    ('formula' in raw || 'sharedFormula' in raw)
  ) {
    formula = true;
    const formulaText = String(raw.formula ?? raw.sharedFormula ?? '');
    externalFormulaReference =
      /\[[^\]]+\]|(?:https?|file):\/\/|\\\\/i.test(formulaText);
    formulaHasCachedValue =
      !externalFormulaReference &&
      Object.prototype.hasOwnProperty.call(raw, 'result') &&
      raw.result !== undefined &&
      raw.result !== null;
    value = formulaHasCachedValue ? raw.result : '';
  }
  const normalized = scalarCellValue(value);
  if (String(normalized).length > limits.cellLength) {
    throw new GradeImportError(
      'IMPORT_CELL_TOO_LARGE',
      `Panjang cell maksimal ${limits.cellLength} karakter.`
    );
  }
  return {
    value: normalized,
    formula,
    formulaHasCachedValue,
    externalFormulaReference,
  };
}

function worksheetRows(worksheet, limits) {
  if (worksheet.columnCount > limits.columns) {
    throw new GradeImportError(
      'IMPORT_TOO_MANY_COLUMNS',
      `Sheet ${worksheet.name} melewati ${limits.columns} kolom.`
    );
  }
  if (worksheet.rowCount > limits.rows + 1) {
    throw new GradeImportError(
      'IMPORT_TOO_MANY_ROWS',
      `Sheet ${worksheet.name} melewati ${limits.rows} baris data.`
    );
  }
  const populated = [];
  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    const cells = [];
    for (let column = 1; column <= worksheet.columnCount; column += 1) {
      cells.push(importCell(row.getCell(column), limits));
    }
    if (cells.some((cell) => String(cell.value).trim() !== '')) {
      populated.push({ sourceRowNumber: rowNumber, cells });
    }
  });
  if (populated.length === 0) {
    return { headers: [], rows: [], columnCount: 0 };
  }
  const [headerRow, ...rows] = populated;
  if (rows.length > limits.rows) {
    throw new GradeImportError(
      'IMPORT_TOO_MANY_ROWS',
      `Sheet ${worksheet.name} melewati ${limits.rows} baris data.`
    );
  }
  return {
    headers: headerRow.cells,
    rows,
    columnCount: worksheet.columnCount,
  };
}

export async function parseXlsxBuffer(buffer, limits) {
  inspectXlsxZip(buffer, limits);
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer);
  } catch (error) {
    const message = String(error?.message ?? '').toLowerCase();
    if (message.includes('password') || message.includes('encrypt')) {
      throw new GradeImportError(
        'IMPORT_ENCRYPTED_WORKBOOK',
        'Workbook terenkripsi tidak didukung.'
      );
    }
    throw new GradeImportError(
      'IMPORT_INVALID_XLSX',
      'Workbook XLSX tidak dapat diparse.'
    );
  }
  if (workbook.worksheets.length === 0) {
    throw new GradeImportError(
      'IMPORT_INVALID_XLSX',
      'Workbook tidak memiliki sheet.'
    );
  }
  if (workbook.worksheets.length > limits.sheets) {
    throw new GradeImportError(
      'IMPORT_TOO_MANY_SHEETS',
      `Workbook maksimal memiliki ${limits.sheets} sheet.`
    );
  }

  let totalRows = 0;
  let totalCells = 0;
  const sheets = workbook.worksheets.map((worksheet) => {
    const parsed = worksheetRows(worksheet, limits);
    totalRows += parsed.rows.length;
    totalCells += parsed.rows.length * parsed.columnCount;
    return {
      name: worksheet.name.slice(0, 120),
      visibility: sheetVisibility(worksheet.state),
      rowCount: parsed.rows.length,
      columnCount: parsed.columnCount,
      headers: parsed.headers,
      rows: parsed.rows,
    };
  });
  if (totalRows > limits.rows) {
    throw new GradeImportError(
      'IMPORT_TOO_MANY_ROWS',
      `Total baris seluruh workbook maksimal ${limits.rows}.`
    );
  }
  if (totalCells > limits.totalCells) {
    throw new GradeImportError(
      'IMPORT_TOO_MANY_ROWS',
      'Total cell seluruh workbook melewati safety limit.'
    );
  }
  const visible = sheets.filter((sheet) => sheet.visibility === 'visible');
  return {
    sourceType: 'xlsx',
    sheets,
    selectedSheet: visible.length === 1 ? visible[0].name : null,
  };
}
