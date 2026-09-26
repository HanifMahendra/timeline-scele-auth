import { isValidActivityId } from '../identity.js';

const GRADEBOOK_STATUSES = new Set(['active', 'archived']);
const GRADING_SCALES = new Set(['percentage', 'points']);
const FINAL_SCALES = new Set(['hundred', 'four']);
const CATEGORY_WEIGHT_MODES = new Set(['fixed', 'derived', 'unknown']);
const CATEGORY_AGGREGATIONS = new Set([
  'weighted_mean',
  'simple_mean',
  'sum_points',
]);
const COMPONENT_TYPES = new Set([
  'assignment',
  'quiz',
  'exam',
  'project',
  'participation',
  'lab',
  'bonus',
  'other',
]);
const COMPONENT_WEIGHT_MODES = new Set([
  'fixed',
  'equal_in_category',
  'unknown',
]);
const SCORE_STATUSES = new Set([
  'pending',
  'known',
  'not_applicable',
  'excluded',
]);
const DOCUMENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export class GradeValidationError extends Error {
  constructor(code, message, issues = []) {
    super(message);
    this.name = 'GradeValidationError';
    this.code = code;
    this.statusCode = 400;
    this.issues = issues;
  }
}

function fail(code, message, field) {
  throw new GradeValidationError(code, message, field ? [{ field, message }] : []);
}

function boundedString(value, field, { required = false, max = 120 } = {}) {
  if (value === undefined) {
    if (required) fail('FIELD_REQUIRED', `${field} wajib diisi.`, field);
    return undefined;
  }
  if (typeof value !== 'string') {
    fail('INVALID_STRING', `${field} harus berupa teks.`, field);
  }
  const normalized = value.trim();
  if (required && normalized.length === 0) {
    fail('FIELD_REQUIRED', `${field} wajib diisi.`, field);
  }
  if (normalized.length > max) {
    fail('STRING_TOO_LONG', `${field} maksimal ${max} karakter.`, field);
  }
  return normalized || undefined;
}

function finiteNumber(value, field, { min, max, integer = false } = {}) {
  if (value === undefined || value === null || value === '') return undefined;
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number)) {
    fail('INVALID_NUMBER', `${field} harus berupa angka finite.`, field);
  }
  if (integer && !Number.isInteger(number)) {
    fail('INVALID_INTEGER', `${field} harus berupa bilangan bulat.`, field);
  }
  if (min !== undefined && number < min) {
    fail('NUMBER_TOO_SMALL', `${field} minimal ${min}.`, field);
  }
  if (max !== undefined && number > max) {
    fail('NUMBER_TOO_LARGE', `${field} maksimal ${max}.`, field);
  }
  return number;
}

function booleanValue(value, field, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') {
    fail('INVALID_BOOLEAN', `${field} harus berupa boolean.`, field);
  }
  return value;
}

function enumValue(value, field, allowed, fallback) {
  if (value === undefined) return fallback;
  if (!allowed.has(value)) {
    fail('INVALID_ENUM', `${field} tidak valid.`, field);
  }
  return value;
}

function optionalDocumentId(value, field) {
  if (value === null || value === '') return null;
  const normalized = boundedString(value, field, { max: 128 });
  if (normalized && !DOCUMENT_ID_PATTERN.test(normalized)) {
    fail('INVALID_DOCUMENT_ID', `${field} tidak valid.`, field);
  }
  return normalized;
}

function dateValue(value, field) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const date =
    value instanceof Date
      ? value
      : typeof value?.toDate === 'function'
        ? value.toDate()
        : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    fail('INVALID_DATE', `${field} bukan tanggal yang valid.`, field);
  }
  return date;
}

function compact(object) {
  return Object.fromEntries(
    Object.entries(object).filter(([, value]) => value !== undefined)
  );
}

export function isValidGradeDocumentId(value) {
  return typeof value === 'string' && DOCUMENT_ID_PATTERN.test(value);
}

export function requireGradeDocumentId(value, field = 'id') {
  if (!isValidGradeDocumentId(value)) {
    fail('INVALID_DOCUMENT_ID', `${field} tidak valid.`, field);
  }
  return value;
}

export function validateGradebookInput(input, { partial = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('INVALID_GRADEBOOK_INPUT', 'Payload gradebook tidak valid.');
  }
  const result = compact({
    courseId: boundedString(input.courseId, 'courseId', { max: 128 }),
    courseName: boundedString(input.courseName, 'courseName', {
      required: !partial,
      max: 120,
    }),
    courseCode: boundedString(input.courseCode, 'courseCode', { max: 40 }),
    semester: boundedString(input.semester, 'semester', { max: 60 }),
    gradingScale: enumValue(
      input.gradingScale,
      'gradingScale',
      GRADING_SCALES,
      partial ? undefined : 'percentage'
    ),
    targetScore:
      input.targetScore === null
        ? null
        : finiteNumber(input.targetScore, 'targetScore', {
            min: 0,
            max: 100,
          }),
    capFinalScoreAt100: booleanValue(
      input.capFinalScoreAt100,
      'capFinalScoreAt100',
      partial ? undefined : false
    ),
    status: enumValue(
      input.status,
      'status',
      GRADEBOOK_STATUSES,
      partial ? undefined : 'active'
    ),
    credits:
      input.credits === null
        ? null
        : finiteNumber(input.credits, 'credits', { min: 1, max: 24, integer: true }),
    finalScale: enumValue(
      input.finalScale,
      'finalScale',
      FINAL_SCALES,
      partial ? undefined : 'hundred'
    ),
    letterBounds: validateLetterBounds(input.letterBounds, input.finalScale),
  });
  // Decimal courses score each category 0.0-4.0, i.e. points out of 4.
  if (result.finalScale === 'four') result.gradingScale = 'points';
  if (partial && Object.keys(result).length === 0) {
    fail('INVALID_GRADEBOOK_INPUT', 'Tidak ada field gradebook yang dapat diperbarui.');
  }
  return result;
}

function validateLetterBounds(value, finalScale) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    fail('INVALID_LETTER_BOUNDS', 'Batas huruf mutu tidak valid.', 'letterBounds');
  }
  // Some lecturers grade out of 110, so allow bounds slightly above the scale.
  const max = finalScale === 'four' ? 4.4 : 110;
  const aMin = finiteNumber(value.aMin, 'letterBounds.aMin', { min: 0, max });
  const cMin = finiteNumber(value.cMin, 'letterBounds.cMin', { min: 0, max });
  const dMin = finiteNumber(value.dMin, 'letterBounds.dMin', { min: 0, max });
  if (aMin === undefined || cMin === undefined) {
    fail('INVALID_LETTER_BOUNDS', 'Batas A dan batas C wajib diisi.', 'letterBounds');
  }
  if (aMin <= cMin) {
    fail('INVALID_LETTER_BOUNDS', 'Batas A harus lebih tinggi dari batas C.', 'letterBounds');
  }
  if (dMin !== undefined && dMin > cMin) {
    fail('INVALID_LETTER_BOUNDS', 'Batas D tidak boleh lebih tinggi dari batas C.', 'letterBounds');
  }
  return compact({ aMin, cMin, dMin });
}

export function validateCategoryInput(input, { partial = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('INVALID_CATEGORY_INPUT', 'Payload kategori tidak valid.');
  }
  const weightMode = enumValue(
    input.weightMode,
    'weightMode',
    CATEGORY_WEIGHT_MODES,
    partial ? undefined : 'unknown'
  );
  const weight = finiteNumber(input.weight, 'weight', { min: 0, max: 100 });
  if (weightMode === 'fixed' && weight === undefined) {
    fail('FIXED_WEIGHT_REQUIRED', 'Kategori fixed wajib memiliki weight.', 'weight');
  }
  const result = compact({
    name: boundedString(input.name, 'name', {
      required: !partial,
      max: 100,
    }),
    description: boundedString(input.description, 'description', { max: 500 }),
    weightMode,
    weight:
      weightMode === 'fixed' || (partial && weightMode === undefined)
        ? weight
        : weightMode
          ? null
          : undefined,
    aggregation: enumValue(
      input.aggregation,
      'aggregation',
      CATEGORY_AGGREGATIONS,
      partial ? undefined : 'simple_mean'
    ),
    dropLowestCount: finiteNumber(input.dropLowestCount, 'dropLowestCount', {
      min: 0,
      max: 100,
      integer: true,
    }) ?? (partial ? undefined : 0),
    optional: booleanValue(
      input.optional,
      'optional',
      partial ? undefined : false
    ),
    order: finiteNumber(input.order, 'order', {
      min: 0,
      max: 10_000,
      integer: true,
    }) ?? (partial ? undefined : 0),
    status: enumValue(
      input.status,
      'status',
      GRADEBOOK_STATUSES,
      partial ? undefined : 'active'
    ),
  });
  if (partial && Object.keys(result).length === 0) {
    fail('INVALID_CATEGORY_INPUT', 'Tidak ada field kategori yang dapat diperbarui.');
  }
  return result;
}

export function validateComponentInput(
  input,
  { partial = false, gradingScale = 'percentage', componentId } = {}
) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('INVALID_COMPONENT_INPUT', 'Payload komponen tidak valid.');
  }
  const weightMode = enumValue(
    input.weightMode,
    'weightMode',
    COMPONENT_WEIGHT_MODES,
    partial ? undefined : 'unknown'
  );
  const weight = finiteNumber(input.weight, 'weight', { min: 0, max: 100 });
  if (weightMode === 'fixed' && weight === undefined) {
    fail('FIXED_WEIGHT_REQUIRED', 'Komponen fixed wajib memiliki weight.', 'weight');
  }
  const scoreStatus = enumValue(
    input.scoreStatus,
    'scoreStatus',
    SCORE_STATUSES,
    partial ? undefined : 'pending'
  );
  const isBonus = booleanValue(
    input.isBonus,
    'isBonus',
    partial ? undefined : false
  );
  const earnedScore = finiteNumber(input.earnedScore, 'earnedScore', {
    min: 0,
    max: isBonus ? 1_000 : 100_000,
  });
  const maxScore = finiteNumber(input.maxScore, 'maxScore', {
    min: Number.EPSILON,
    max: 1_000_000,
  });
  if (
    scoreStatus === 'known' &&
    earnedScore === undefined
  ) {
    fail('KNOWN_SCORE_REQUIRED', 'Nilai known wajib memiliki earnedScore.', 'earnedScore');
  }
  if (
    scoreStatus === 'known' &&
    gradingScale === 'points' &&
    maxScore === undefined
  ) {
    fail('INVALID_MAX_SCORE', 'Mode points membutuhkan maxScore > 0.', 'maxScore');
  }
  if (
    scoreStatus === 'known' &&
    gradingScale === 'percentage' &&
    !isBonus &&
    earnedScore !== undefined &&
    earnedScore > 100
  ) {
    fail('SCORE_OUT_OF_RANGE', 'Nilai percentage non-bonus maksimal 100.', 'earnedScore');
  }
  if (
    scoreStatus === 'known' &&
    gradingScale === 'points' &&
    !isBonus &&
    earnedScore !== undefined &&
    maxScore !== undefined &&
    earnedScore > maxScore
  ) {
    fail(
      'SCORE_ABOVE_MAX',
      'Nilai non-bonus tidak boleh melebihi maxScore.',
      'earnedScore'
    );
  }

  const linkedActivityId =
    input.linkedActivityId === null || input.linkedActivityId === ''
      ? null
      : boundedString(input.linkedActivityId, 'linkedActivityId', { max: 200 });
  if (linkedActivityId && !isValidActivityId(linkedActivityId)) {
    fail('INVALID_LINKED_ACTIVITY', 'linkedActivityId tidak valid.', 'linkedActivityId');
  }
  const replacementForComponentId = optionalDocumentId(
    input.replacementForComponentId,
    'replacementForComponentId'
  );
  if (replacementForComponentId && replacementForComponentId === componentId) {
    fail(
      'SELF_REPLACEMENT',
      'Komponen tidak boleh menggantikan dirinya sendiri.',
      'replacementForComponentId'
    );
  }

  const result = compact({
    categoryId: optionalDocumentId(input.categoryId, 'categoryId'),
    name: boundedString(input.name, 'name', {
      required: !partial,
      max: 120,
    }),
    description: boundedString(input.description, 'description', { max: 500 }),
    componentType: enumValue(
      input.componentType,
      'componentType',
      COMPONENT_TYPES,
      partial ? undefined : 'other'
    ),
    weightMode,
    weight:
      weightMode === 'fixed' || (partial && weightMode === undefined)
        ? weight
        : weightMode
          ? null
          : undefined,
    maxScore,
    earnedScore:
      scoreStatus && scoreStatus !== 'known' ? null : earnedScore,
    scoreStatus,
    isBonus,
    isOptional: booleanValue(
      input.isOptional,
      'isOptional',
      partial ? undefined : false
    ),
    isDropped: booleanValue(
      input.isDropped,
      'isDropped',
      partial ? undefined : false
    ),
    replacementForComponentId,
    linkedActivityId,
    dueDate: dateValue(input.dueDate, 'dueDate'),
    order: finiteNumber(input.order, 'order', {
      min: 0,
      max: 100_000,
      integer: true,
    }) ?? (partial ? undefined : 0),
    status: enumValue(
      input.status,
      'status',
      GRADEBOOK_STATUSES,
      partial ? undefined : 'active'
    ),
  });
  if (partial && Object.keys(result).length === 0) {
    fail('INVALID_COMPONENT_INPUT', 'Tidak ada field komponen yang dapat diperbarui.');
  }
  return result;
}

export function validateScenarioInput(input, { partial = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    fail('INVALID_SCENARIO_INPUT', 'Payload skenario tidak valid.');
  }
  let assumptions;
  if (input.assumptions !== undefined) {
    if (!Array.isArray(input.assumptions) || input.assumptions.length > 500) {
      fail('INVALID_SCENARIO_INPUT', 'assumptions harus berupa array bounded.', 'assumptions');
    }
    const seen = new Set();
    assumptions = input.assumptions.map((assumption, index) => {
      if (!assumption || typeof assumption !== 'object') {
        fail('INVALID_SCENARIO_INPUT', `Asumsi ke-${index + 1} tidak valid.`, 'assumptions');
      }
      const componentId = requireGradeDocumentId(
        assumption.componentId,
        `assumptions[${index}].componentId`
      );
      if (seen.has(componentId)) {
        fail(
          'DUPLICATE_SCENARIO_ASSUMPTION',
          'Satu komponen hanya boleh memiliki satu asumsi.',
          'assumptions'
        );
      }
      seen.add(componentId);
      const assumedScore = finiteNumber(
        assumption.assumedScore,
        `assumptions[${index}].assumedScore`,
        { min: 0, max: 1_000 }
      );
      if (assumedScore === undefined) {
        fail(
          'FIELD_REQUIRED',
          `assumptions[${index}].assumedScore wajib diisi.`,
          'assumptions'
        );
      }
      return {
        componentId,
        assumedScore,
      };
    });
  }
  const result = compact({
    name: boundedString(input.name, 'name', {
      required: !partial,
      max: 100,
    }),
    targetScore:
      input.targetScore === null
        ? null
        : finiteNumber(input.targetScore, 'targetScore', {
            min: 0,
            max: 100,
          }),
    assumptions,
    status: enumValue(
      input.status,
      'status',
      GRADEBOOK_STATUSES,
      partial ? undefined : 'active'
    ),
  });
  if (!partial && assumptions === undefined) result.assumptions = [];
  if (partial && Object.keys(result).length === 0) {
    fail('INVALID_SCENARIO_INPUT', 'Tidak ada field skenario yang dapat diperbarui.');
  }
  return result;
}

export function parseGradeLimits(env = process.env) {
  function parse(name, fallback, maximum) {
    const value = Number(env[name]);
    return Number.isInteger(value) && value > 0
      ? Math.min(value, maximum)
      : fallback;
  }
  return {
    gradebooks: parse('MAX_GRADEBOOKS_PER_USER', 50, 200),
    categories: parse('MAX_CATEGORIES_PER_GRADEBOOK', 50, 200),
    components: parse('MAX_COMPONENTS_PER_GRADEBOOK', 500, 2_000),
    scenarios: parse('MAX_SCENARIOS_PER_GRADEBOOK', 20, 100),
  };
}
