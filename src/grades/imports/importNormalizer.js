import {
  createSourceColumns,
  mappingConfidence,
} from './columnMapping.js';

const COMPONENT_TYPES = new Map([
  ['assignment', 'assignment'],
  ['tugas', 'assignment'],
  ['quiz', 'quiz'],
  ['kuis', 'quiz'],
  ['exam', 'exam'],
  ['ujian', 'exam'],
  ['uts', 'exam'],
  ['uas', 'exam'],
  ['project', 'project'],
  ['proyek', 'project'],
  ['participation', 'participation'],
  ['partisipasi', 'participation'],
  ['lab', 'lab'],
  ['praktikum', 'lab'],
  ['bonus', 'bonus'],
  ['other', 'other'],
  ['lainnya', 'other'],
]);
const AGGREGATIONS = new Map([
  ['weighted_mean', 'weighted_mean'],
  ['weighted mean', 'weighted_mean'],
  ['rata-rata berbobot', 'weighted_mean'],
  ['simple_mean', 'simple_mean'],
  ['simple mean', 'simple_mean'],
  ['average', 'simple_mean'],
  ['rata-rata', 'simple_mean'],
  ['sum_points', 'sum_points'],
  ['sum points', 'sum_points'],
  ['jumlah poin', 'sum_points'],
]);
const SCORE_STATUSES = new Map([
  ['pending', 'pending'],
  ['belum', 'pending'],
  ['belum tersedia', 'pending'],
  ['known', 'known'],
  ['diketahui', 'known'],
  ['graded', 'known'],
  ['not_applicable', 'not_applicable'],
  ['not applicable', 'not_applicable'],
  ['n/a', 'not_applicable'],
  ['na', 'not_applicable'],
  ['excluded', 'excluded'],
  ['dikeluarkan', 'excluded'],
]);
const TRUE_VALUES = new Set(['true', 'yes', 'ya', '1']);
const FALSE_VALUES = new Set(['false', 'no', 'tidak', '0']);

function result(value, warnings = []) {
  return { value, warnings };
}

function rawCellValue(input) {
  return input && typeof input === 'object' && 'value' in input
    ? input.value
    : input;
}

function warning(code, value) {
  return {
    code,
    ...(value === undefined ? {} : { value: String(value).slice(0, 200) }),
  };
}

export function normalizeImportedText(input) {
  const value = rawCellValue(input);
  if (value === undefined || value === null) return result('');
  const text = String(value).normalize('NFKC').trim();
  return result(
    text,
    /^[=+\-@]/.test(text) ? [warning('FORMULA_CELL')] : []
  );
}

export function normalizeImportedNumber(input) {
  const value = rawCellValue(input);
  if (value === undefined || value === null || value === '') return result(null);
  if (typeof value === 'number') {
    return Number.isFinite(value)
      ? result(value)
      : result(null, [warning('INVALID_NUMBER', value)]);
  }
  const text = String(value).trim();
  if (text === '' || text === '-') return result(null);
  let normalized = text;
  if (/^[+-]?\d+,\d+$/.test(normalized)) {
    normalized = normalized.replace(',', '.');
  }
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(normalized)) {
    return result(null, [warning('INVALID_NUMBER', text)]);
  }
  const number = Number(normalized);
  return Number.isFinite(number)
    ? result(number)
    : result(null, [warning('INVALID_NUMBER', text)]);
}

export function normalizeImportedPercentage(input, { fraction = false } = {}) {
  const value = rawCellValue(input);
  if (value === undefined || value === null || value === '') return result(null);
  const text = String(value).trim();
  const hasPercent = text.endsWith('%');
  const numeric = normalizeImportedNumber(
    hasPercent ? text.slice(0, -1).trim() : value
  );
  if (numeric.value === null) return numeric;
  if (!hasPercent && numeric.value > 0 && numeric.value < 1) {
    if (fraction) return result(numeric.value * 100);
    return result(numeric.value, [
      warning('AMBIGUOUS_PERCENTAGE', value),
    ]);
  }
  return result(numeric.value, numeric.warnings);
}

export function normalizeImportedBoolean(input) {
  const value = rawCellValue(input);
  if (typeof value === 'boolean') return result(value);
  if (value === undefined || value === null || value === '') return result(false);
  const normalized = String(value).trim().toLowerCase();
  if (TRUE_VALUES.has(normalized)) return result(true);
  if (FALSE_VALUES.has(normalized)) return result(false);
  return result(false, [warning('UNKNOWN_BOOLEAN', value)]);
}

function validDateParts(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function jakartaDateIso(year, month, day) {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T00:00:00+07:00`;
}

export function normalizeImportedDate(input) {
  const value = rawCellValue(input);
  if (value === undefined || value === null || value === '') return result(null);
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0 || value > 2_958_465) {
      return result(null, [warning('INVALID_DATE', value)]);
    }
    const milliseconds = Math.round((value - 25_569) * 86_400_000);
    const date = new Date(milliseconds);
    return Number.isFinite(date.getTime())
      ? result(date.toISOString())
      : result(null, [warning('INVALID_DATE', value)]);
  }
  const text = String(value).trim();
  const ymd = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (ymd) {
    const [, year, month, day] = ymd.map(Number);
    return validDateParts(year, month, day)
      ? result(jakartaDateIso(year, month, day))
      : result(null, [warning('INVALID_DATE', text)]);
  }
  const dmy = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    const year = Number(dmy[3]);
    if (day <= 12 && month <= 12) {
      return result(null, [warning('AMBIGUOUS_DATE', text)]);
    }
    return validDateParts(year, month, day)
      ? result(jakartaDateIso(year, month, day))
      : result(null, [warning('INVALID_DATE', text)]);
  }
  if (
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      text
    )
  ) {
    const date = new Date(text);
    if (Number.isFinite(date.getTime())) return result(date.toISOString());
  }
  return result(null, [warning('INVALID_DATE', text)]);
}

export function normalizeImportedScoreStatus(input) {
  const value = rawCellValue(input);
  if (value === undefined || value === null || value === '' || value === '-') {
    return result('pending');
  }
  const normalized = String(value).trim().toLowerCase();
  return SCORE_STATUSES.has(normalized)
    ? result(SCORE_STATUSES.get(normalized))
    : result('pending', [warning('UNKNOWN_SCORE_STATUS', value)]);
}

export function normalizeImportedComponentType(input) {
  const value = rawCellValue(input);
  if (value === undefined || value === null || value === '') {
    return result('other');
  }
  const normalized = String(value).trim().toLowerCase();
  return COMPONENT_TYPES.has(normalized)
    ? result(COMPONENT_TYPES.get(normalized))
    : result('other', [warning('UNKNOWN_COMPONENT_TYPE', value)]);
}

export function normalizeImportedAggregation(input) {
  const value = rawCellValue(input);
  if (value === undefined || value === null || value === '') {
    return result('simple_mean');
  }
  const normalized = String(value).trim().toLowerCase();
  return AGGREGATIONS.has(normalized)
    ? result(AGGREGATIONS.get(normalized))
    : result('simple_mean', [warning('UNKNOWN_AGGREGATION', value)]);
}

function contextualWarnings(items, sourceRowNumber, column) {
  return items.map((item) => ({
    ...item,
    row: sourceRowNumber,
    ...(column ? { column } : {}),
  }));
}

function columnIndex(columnId) {
  const match = /^column_(\d+)$/.exec(String(columnId));
  return match ? Number(match[1]) : -1;
}

function candidateStatus(warnings) {
  const invalidCodes = new Set([
    'MISSING_COMPONENT_NAME',
    'INVALID_NUMBER',
    'INVALID_DATE',
  ]);
  if (warnings.some((item) => invalidCodes.has(item.code))) return 'invalid';
  return warnings.length > 0 ? 'warning' : 'valid';
}

export function normalizeImportRows({
  sheet,
  columnMapping,
  confidenceByField = {},
}) {
  const sourceColumns = createSourceColumns(
    sheet.headers.map((header) => rawCellValue(header))
  );
  const confidence = mappingConfidence(confidenceByField);
  return sheet.rows.map((row) => {
    const warnings = [];
    const sourceValues = {};
    const formulaColumns = [];
    const externalFormulaColumns = [];
    for (const column of sourceColumns) {
      const cell = row.cells[column.index] ?? { value: '' };
      sourceValues[column.id] = rawCellValue(cell);
      if (cell.formula) formulaColumns.push(column.id);
      if (cell.externalFormulaReference) {
        externalFormulaColumns.push(column.id);
      }
    }
    function mapped(field) {
      const id = columnMapping[field];
      const index = columnIndex(id);
      return index >= 0 ? row.cells[index] ?? { value: '' } : { value: '' };
    }
    function add(normalized, field) {
      warnings.push(
        ...contextualWarnings(
          normalized.warnings,
          row.sourceRowNumber,
          columnMapping[field]
        )
      );
      if (mapped(field)?.formula) {
        warnings.push({
          code: 'FORMULA_CELL',
          row: row.sourceRowNumber,
          column: columnMapping[field],
        });
      }
      if (mapped(field)?.externalFormulaReference) {
        warnings.push({
          code: 'EXTERNAL_FORMULA_REFERENCE',
          row: row.sourceRowNumber,
          column: columnMapping[field],
        });
      }
      return normalized.value;
    }

    const categoryName = add(
      normalizeImportedText(mapped('categoryName')),
      'categoryName'
    );
    const componentName = add(
      normalizeImportedText(mapped('componentName')),
      'componentName'
    );
    const aggregation = add(
      normalizeImportedAggregation(mapped('aggregation')),
      'aggregation'
    );
    const dropLowestCount =
      add(normalizeImportedNumber(mapped('dropLowestCount')), 'dropLowestCount') ??
      0;

    if (!componentName && !categoryName) {
      warnings.push({
        code: 'MISSING_COMPONENT_NAME',
        row: row.sourceRowNumber,
      });
    }

    if (!componentName && categoryName) {
      const normalizedPreview = {
        name: categoryName,
        weightMode: 'unknown',
        weight: null,
        aggregation,
        dropLowestCount,
        optional: false,
        order: row.sourceRowNumber,
      };
      return {
        sourceRowNumber: row.sourceRowNumber,
        candidateKind: 'category',
        categoryName,
        aggregation,
        dropLowestCount,
        action: 'create',
        confidence,
        warnings,
        validationStatus: candidateStatus(warnings),
        normalizedPreview,
        sourceValues,
        formulaColumns,
        externalFormulaColumns,
      };
    }

    const componentType = add(
      normalizeImportedComponentType(mapped('componentType')),
      'componentType'
    );
    const weight = add(
      normalizeImportedPercentage(mapped('weight')),
      'weight'
    );
    const maxScore = add(
      normalizeImportedNumber(mapped('maxScore')),
      'maxScore'
    );
    const earnedScore = add(
      normalizeImportedNumber(mapped('earnedScore')),
      'earnedScore'
    );
    const explicitStatus = columnMapping.scoreStatus
      ? add(
          normalizeImportedScoreStatus(mapped('scoreStatus')),
          'scoreStatus'
        )
      : earnedScore === null
        ? 'pending'
        : 'known';
    const isBonus =
      add(normalizeImportedBoolean(mapped('isBonus')), 'isBonus') ||
      componentType === 'bonus';
    const isOptional = add(
      normalizeImportedBoolean(mapped('isOptional')),
      'isOptional'
    );
    const dueDate = add(
      normalizeImportedDate(mapped('dueDate')),
      'dueDate'
    );
    const scoreStatus = explicitStatus;
    if (scoreStatus === 'known' && earnedScore === null) {
      warnings.push({
        code: 'KNOWN_SCORE_MISSING',
        row: row.sourceRowNumber,
      });
    }
    if (weight === null) {
      warnings.push({
        code: 'UNKNOWN_WEIGHT',
        row: row.sourceRowNumber,
      });
    } else if (weight === 0) {
      warnings.push({
        code: 'ZERO_WEIGHT',
        row: row.sourceRowNumber,
      });
    }
    const normalizedPreview = {
      categoryId: null,
      name: componentName,
      componentType: isBonus ? 'bonus' : componentType,
      weightMode: weight === null ? 'unknown' : 'fixed',
      weight,
      maxScore,
      earnedScore: scoreStatus === 'known' ? earnedScore : null,
      scoreStatus,
      isBonus,
      isOptional,
      isDropped: false,
      dueDate,
      order: row.sourceRowNumber,
    };
    return {
      sourceRowNumber: row.sourceRowNumber,
      candidateKind: componentName ? 'component' : 'unknown',
      categoryName: categoryName || undefined,
      componentName: componentName || undefined,
      componentType: normalizedPreview.componentType,
      weightMode: normalizedPreview.weightMode,
      weight,
      maxScore,
      earnedScore: normalizedPreview.earnedScore,
      scoreStatus,
      aggregation,
      dropLowestCount,
      isBonus,
      isOptional,
      dueDate,
      action: 'create',
      confidence,
      warnings,
      validationStatus: candidateStatus(warnings),
      normalizedPreview,
      sourceValues,
      formulaColumns,
      externalFormulaColumns,
    };
  });
}
