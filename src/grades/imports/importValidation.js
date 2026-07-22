import path from 'node:path';
import {
  GradeValidationError,
  requireGradeDocumentId,
  validateCategoryInput,
  validateComponentInput,
} from '../gradeValidation.js';

const SOURCE_TYPES = new Set(['csv', 'xlsx']);
const IMPORT_STATUSES = new Set([
  'parsing',
  'needs_mapping',
  'ready_for_review',
  'validation_failed',
  'committing',
  'committed',
  'commit_failed',
  'cancelled',
  'expired',
]);
const TARGET_FIELDS = new Set([
  'categoryName',
  'componentName',
  'componentType',
  'weight',
  'maxScore',
  'earnedScore',
  'scoreStatus',
  'isBonus',
  'isOptional',
  'dueDate',
  'aggregation',
  'dropLowestCount',
]);
const ROW_PATCH_FIELDS = new Set([
  'categoryName',
  'componentName',
  'componentType',
  'weightMode',
  'weight',
  'maxScore',
  'earnedScore',
  'scoreStatus',
  'aggregation',
  'dropLowestCount',
  'isBonus',
  'isOptional',
  'dueDate',
  'action',
]);
const CSV_MIME_TYPES = new Set([
  'text/csv',
  'text/plain',
  'application/csv',
  'application/vnd.ms-excel',
  'application/octet-stream',
]);
const XLSX_MIME_TYPES = new Set([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/zip',
  'application/octet-stream',
]);
const DOCUMENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export class GradeImportError extends Error {
  constructor(code, message, statusCode = 400, details = undefined) {
    super(message);
    this.name = 'GradeImportError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

function fail(code, message, statusCode = 400, details) {
  throw new GradeImportError(code, message, statusCode, details);
}

function parsePositiveInteger(env, name, fallback, maximum) {
  const value = Number(env[name]);
  return Number.isInteger(value) && value > 0
    ? Math.min(value, maximum)
    : fallback;
}

export function parseImportLimits(env = process.env) {
  return {
    fileBytes: parsePositiveInteger(
      env,
      'MAX_IMPORT_FILE_BYTES',
      5_242_880,
      20_971_520
    ),
    rows: parsePositiveInteger(env, 'MAX_IMPORT_ROWS', 2_000, 5_000),
    columns: parsePositiveInteger(env, 'MAX_IMPORT_COLUMNS', 50, 100),
    sheets: parsePositiveInteger(env, 'MAX_IMPORT_SHEETS', 20, 50),
    cellLength: parsePositiveInteger(
      env,
      'MAX_IMPORT_CELL_LENGTH',
      2_000,
      10_000
    ),
    drafts: parsePositiveInteger(
      env,
      'MAX_IMPORT_DRAFTS_PER_GRADEBOOK',
      20,
      50
    ),
    retention: parsePositiveInteger(
      env,
      'IMPORT_DRAFT_RETENTION_COUNT',
      20,
      50
    ),
    ttlHours: parsePositiveInteger(
      env,
      'IMPORT_DRAFT_TTL_HOURS',
      24,
      168
    ),
    commitEntities: parsePositiveInteger(
      env,
      'MAX_IMPORT_COMMIT_ENTITIES',
      300,
      400
    ),
    totalCells: parsePositiveInteger(
      env,
      'MAX_IMPORT_TOTAL_CELLS',
      100_000,
      250_000
    ),
    xlsxUncompressedBytes: parsePositiveInteger(
      env,
      'MAX_IMPORT_XLSX_UNCOMPRESSED_BYTES',
      52_428_800,
      104_857_600
    ),
    zipEntries: parsePositiveInteger(
      env,
      'MAX_IMPORT_ZIP_ENTRIES',
      5_000,
      10_000
    ),
    pageDefault: 50,
    pageMaximum: 100,
  };
}

export function safeOriginalFilename(filename) {
  const source = typeof filename === 'string' ? filename : 'import';
  const basename = path.win32.basename(path.posix.basename(source));
  const normalized = basename
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  return (normalized || 'import').slice(0, 180);
}

export function sanitizeImportFilename(filename) {
  const original = safeOriginalFilename(filename);
  const sanitized = original
    .replace(/[^\p{L}\p{N}._() -]+/gu, '_')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .trim();
  return (sanitized || 'import').slice(0, 120);
}

export function requireImportDocumentId(value, field = 'draftId') {
  if (typeof value !== 'string' || !DOCUMENT_ID_PATTERN.test(value)) {
    fail('INVALID_DOCUMENT_ID', `${field} tidak valid.`);
  }
  return value;
}

export function deriveImportSourceType(filename) {
  const extension = path.extname(safeOriginalFilename(filename)).toLowerCase();
  if (extension === '.xlsm' || extension === '.xlam') {
    fail(
      'IMPORT_MACRO_WORKBOOK_REJECTED',
      'Workbook dengan macro tidak didukung.'
    );
  }
  if (extension === '.xls') {
    fail('IMPORT_UNSUPPORTED_TYPE', 'Format XLS legacy tidak didukung.');
  }
  if (extension === '.csv') return 'csv';
  if (extension === '.xlsx') return 'xlsx';
  fail('IMPORT_UNSUPPORTED_TYPE', 'Hanya file CSV dan XLSX yang didukung.');
}

export function validateUploadFile(file, limits) {
  if (!file || !Buffer.isBuffer(file.buffer)) {
    fail('IMPORT_FILE_REQUIRED', 'Pilih satu file CSV atau XLSX.');
  }
  if (file.size <= 0 || file.buffer.length <= 0) {
    fail('IMPORT_FILE_REQUIRED', 'File import kosong.');
  }
  if (file.size > limits.fileBytes || file.buffer.length > limits.fileBytes) {
    fail(
      'IMPORT_FILE_TOO_LARGE',
      `Ukuran file maksimal ${limits.fileBytes} byte.`,
      413
    );
  }
  const sourceType = deriveImportSourceType(file.originalname);
  const mimeType = String(file.mimetype || '').toLowerCase();
  const allowedMimeTypes =
    sourceType === 'csv' ? CSV_MIME_TYPES : XLSX_MIME_TYPES;
  if (!allowedMimeTypes.has(mimeType)) {
    fail(
      'IMPORT_UNSUPPORTED_TYPE',
      'MIME file tidak sesuai dengan tipe import yang didukung.'
    );
  }
  return {
    sourceType,
    originalFilename: safeOriginalFilename(file.originalname),
    sanitizedFilename: sanitizeImportFilename(file.originalname),
  };
}

export function validatePagination(query, limits) {
  const requested = query?.limit === undefined ? limits.pageDefault : Number(query.limit);
  if (!Number.isInteger(requested) || requested <= 0) {
    fail('INVALID_PAGINATION', 'limit harus berupa integer positif.');
  }
  const cursor =
    query?.cursor === undefined || query.cursor === ''
      ? null
      : requireImportDocumentId(query.cursor, 'cursor');
  return {
    limit: Math.min(requested, limits.pageMaximum),
    cursor,
  };
}

export function validateColumnMapping(mapping, sourceColumns) {
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) {
    fail('IMPORT_MAPPING_REQUIRED', 'Column mapping wajib berupa object.');
  }
  const allowedColumnIds = new Set(sourceColumns.map((column) => column.id));
  const usedColumns = new Set();
  const normalized = {};
  for (const [targetField, sourceColumnId] of Object.entries(mapping)) {
    if (!TARGET_FIELDS.has(targetField)) {
      fail('IMPORT_MAPPING_REQUIRED', `Target field ${targetField} tidak valid.`);
    }
    if (sourceColumnId === null || sourceColumnId === '') continue;
    if (
      typeof sourceColumnId !== 'string' ||
      !allowedColumnIds.has(sourceColumnId)
    ) {
      fail(
        'IMPORT_MAPPING_REQUIRED',
        `Source column untuk ${targetField} tidak valid.`
      );
    }
    if (usedColumns.has(sourceColumnId)) {
      fail(
        'IMPORT_MAPPING_AMBIGUOUS',
        'Satu source column tidak boleh dipetakan ke beberapa target.'
      );
    }
    usedColumns.add(sourceColumnId);
    normalized[targetField] = sourceColumnId;
  }
  if (!normalized.componentName) {
    fail(
      'IMPORT_MAPPING_REQUIRED',
      'Mapping Component Name wajib dipilih.'
    );
  }
  return normalized;
}

export function validateMappingUpdate(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('IMPORT_MAPPING_REQUIRED', 'Payload mapping tidak valid.');
  }
  const result = {};
  if (input.selectedSheet !== undefined) {
    if (
      typeof input.selectedSheet !== 'string' ||
      input.selectedSheet.trim().length === 0 ||
      input.selectedSheet.length > 120
    ) {
      fail('IMPORT_SHEET_NOT_FOUND', 'Nama sheet tidak valid.');
    }
    result.selectedSheet = input.selectedSheet.trim();
  }
  if (input.columnMapping !== undefined) {
    if (
      !input.columnMapping ||
      typeof input.columnMapping !== 'object' ||
      Array.isArray(input.columnMapping)
    ) {
      fail('IMPORT_MAPPING_REQUIRED', 'Column mapping tidak valid.');
    }
    result.columnMapping = input.columnMapping;
  }
  if (input.categoryResolutions !== undefined) {
    if (
      !Array.isArray(input.categoryResolutions) ||
      input.categoryResolutions.length > 200
    ) {
      fail('IMPORT_VALIDATION_FAILED', 'Category resolutions tidak valid.');
    }
    result.categoryResolutions = input.categoryResolutions;
  }
  if (Object.keys(result).length === 0) {
    fail('IMPORT_MAPPING_REQUIRED', 'Tidak ada perubahan mapping.');
  }
  return result;
}

export function validateRowPatch(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('IMPORT_VALIDATION_FAILED', 'Payload candidate tidak valid.');
  }
  const result = {};
  for (const [field, value] of Object.entries(input)) {
    if (ROW_PATCH_FIELDS.has(field)) result[field] = value;
  }
  if (Object.keys(result).length === 0) {
    fail('IMPORT_VALIDATION_FAILED', 'Tidak ada field candidate yang dapat diedit.');
  }
  if (
    result.action !== undefined &&
    result.action !== 'create' &&
    result.action !== 'skip'
  ) {
    fail('IMPORT_VALIDATION_FAILED', 'Action candidate tidak valid.');
  }
  return result;
}

export function validateCommitRequest(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('IMPORT_VALIDATION_FAILED', 'Payload commit tidak valid.');
  }
  if (input.confirmation !== true) {
    fail(
      'IMPORT_CONFIRMATION_REQUIRED',
      'Konfirmasi eksplisit diperlukan sebelum commit.'
    );
  }
  if (!Number.isInteger(input.expectedDraftVersion) || input.expectedDraftVersion < 1) {
    fail('IMPORT_DRAFT_VERSION_CONFLICT', 'Versi draft tidak valid.', 409);
  }
  if (
    typeof input.commitToken !== 'string' ||
    input.commitToken.length < 16 ||
    input.commitToken.length > 200
  ) {
    fail('IMPORT_ACCESS_DENIED', 'Commit token tidak valid.', 403);
  }
  return {
    expectedDraftVersion: input.expectedDraftVersion,
    commitToken: input.commitToken,
  };
}

export function isTerminalImportStatus(status) {
  return new Set(['committed', 'cancelled', 'expired']).has(status);
}

export function assertImportStatus(status) {
  if (!IMPORT_STATUSES.has(status)) {
    fail('IMPORT_VALIDATION_FAILED', 'Status import tidak valid.');
  }
  return status;
}

export function assertImportSourceType(sourceType) {
  if (!SOURCE_TYPES.has(sourceType)) {
    fail('IMPORT_UNSUPPORTED_TYPE', 'Source type import tidak valid.');
  }
  return sourceType;
}

export function assertNotExpired(draft, now = new Date()) {
  const expiresAt =
    draft?.expiresAt instanceof Date
      ? draft.expiresAt
      : typeof draft?.expiresAt?.toDate === 'function'
        ? draft.expiresAt.toDate()
        : new Date(draft?.expiresAt);
  if (!Number.isFinite(expiresAt.getTime()) || expiresAt <= now) {
    fail('IMPORT_DRAFT_EXPIRED', 'Import draft sudah kedaluwarsa.', 410);
  }
}

export function requireGradebookId(value) {
  return requireGradeDocumentId(value, 'gradebookId');
}

function persistentWarnings(candidate) {
  const persistentCodes = new Set([
    'FORMULA_CELL',
    'EXTERNAL_FORMULA_REFERENCE',
    'AMBIGUOUS_COLUMN_MAPPING',
    'AMBIGUOUS_PERCENTAGE',
    'AMBIGUOUS_DATE',
    'POSSIBLE_EXISTING_COMPONENT_MATCH',
    'DUPLICATE_COMPONENT_NAME',
  ]);
  return (candidate.warnings ?? []).filter((item) =>
    persistentCodes.has(item.code)
  );
}

function candidateWarning(candidate, code, extra = {}) {
  return {
    code,
    row: candidate.sourceRowNumber,
    ...extra,
  };
}

export function validateImportCandidate(candidate, { gradingScale }) {
  const warnings = persistentWarnings(candidate);
  if (candidate.action === 'skip') {
    return {
      ...candidate,
      warnings,
      validationStatus: warnings.length > 0 ? 'warning' : 'valid',
    };
  }
  try {
    if (candidate.candidateKind === 'category') {
      const normalizedPreview = validateCategoryInput({
        name: candidate.categoryName,
        weightMode: 'unknown',
        weight: null,
        aggregation: candidate.aggregation ?? 'simple_mean',
        dropLowestCount: candidate.dropLowestCount ?? 0,
        optional: Boolean(candidate.isOptional),
        order: candidate.sourceRowNumber,
      });
      return {
        ...candidate,
        categoryName: normalizedPreview.name,
        aggregation: normalizedPreview.aggregation,
        dropLowestCount: normalizedPreview.dropLowestCount,
        normalizedPreview,
        warnings,
        validationStatus: warnings.length > 0 ? 'warning' : 'valid',
      };
    }
    if (candidate.candidateKind !== 'component') {
      warnings.push(candidateWarning(candidate, 'MISSING_COMPONENT_NAME'));
      return {
        ...candidate,
        warnings,
        validationStatus: 'invalid',
      };
    }
    const weightMode =
      candidate.weightMode ??
      (candidate.weight === null || candidate.weight === undefined
        ? 'unknown'
        : 'fixed');
    if (weightMode === 'unknown') {
      warnings.push(candidateWarning(candidate, 'UNKNOWN_WEIGHT'));
    } else if (Number(candidate.weight) === 0) {
      warnings.push(candidateWarning(candidate, 'ZERO_WEIGHT'));
    }
    const normalizedPreview = validateComponentInput(
      {
        categoryId: null,
        name: candidate.componentName,
        componentType: candidate.isBonus
          ? 'bonus'
          : candidate.componentType ?? 'other',
        weightMode,
        weight: weightMode === 'fixed' ? candidate.weight : null,
        maxScore: candidate.maxScore,
        earnedScore: candidate.earnedScore,
        scoreStatus: candidate.scoreStatus ?? 'pending',
        isBonus: Boolean(candidate.isBonus),
        isOptional: Boolean(candidate.isOptional),
        isDropped: false,
        replacementForComponentId: null,
        linkedActivityId: null,
        dueDate: candidate.dueDate ?? null,
        order: candidate.sourceRowNumber,
      },
      { gradingScale }
    );
    const normalizedCategory = candidate.categoryName
      ? validateCategoryInput({
          name: candidate.categoryName,
          weightMode: 'unknown',
          weight: null,
          aggregation: candidate.aggregation ?? 'simple_mean',
          dropLowestCount: candidate.dropLowestCount ?? 0,
          optional: Boolean(candidate.isOptional),
          order: candidate.sourceRowNumber,
        })
      : null;
    return {
      ...candidate,
      categoryName: normalizedCategory?.name,
      componentName: normalizedPreview.name,
      componentType: normalizedPreview.componentType,
      weightMode: normalizedPreview.weightMode,
      weight: normalizedPreview.weight,
      maxScore: normalizedPreview.maxScore,
      earnedScore: normalizedPreview.earnedScore,
      scoreStatus: normalizedPreview.scoreStatus,
      isBonus: normalizedPreview.isBonus,
      isOptional: normalizedPreview.isOptional,
      dueDate:
        candidate.dueDate ??
        (normalizedPreview.dueDate instanceof Date
          ? normalizedPreview.dueDate.toISOString()
          : normalizedPreview.dueDate),
      normalizedPreview,
      warnings,
      validationStatus: warnings.length > 0 ? 'warning' : 'valid',
    };
  } catch (error) {
    if (!(error instanceof GradeValidationError)) throw error;
    warnings.push(
      candidateWarning(candidate, 'GRADE_VALIDATION_ERROR', {
        validationCode: error.code,
        message: error.message,
      })
    );
    return {
      ...candidate,
      warnings,
      validationStatus: 'invalid',
    };
  }
}
