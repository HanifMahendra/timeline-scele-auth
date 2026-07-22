const DAYS = new Set(['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']);
const DIFFICULTIES = new Set(['beginner', 'intermediate', 'advanced']);
const MASTERY = new Set(['unknown', 'learning', 'familiar', 'confident']);
const TOPIC_STATUSES = new Set(['not_started', 'in_progress', 'completed', 'skipped']);
const SESSION_STATUSES = new Set(['planned', 'in_progress', 'completed', 'skipped', 'rescheduled']);

export const DEFAULT_STUDY_LIMITS = Object.freeze({ subjects: 100, topics: 300, plans: 50, sessions: 1000, horizonDays: 90, dailyMinutes: 720, resources: 20, drafts: 10, draftTtlHours: 24 });
export const DEFAULT_STUDY_PREFERENCES = Object.freeze({
  timezone: 'Asia/Jakarta', defaultDailyMinutes: 60,
  availableDays: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'],
  preferredSessionMinutes: 30, minimumSessionMinutes: 15, maximumSessionMinutes: 60,
  preferredTimeBlocks: [], includeWeekends: false, planningHorizonDays: 14, difficultyPreference: 'balanced',
});

export class StudyValidationError extends Error {
  constructor(code, message, issues = []) { super(message); this.name = 'StudyValidationError'; this.code = code; this.statusCode = 400; this.issues = issues; }
}

export function parseStudyLimits(env = process.env) {
  function integer(name, fallback, minimum, maximum) {
    const value = env[name] === undefined || env[name] === '' ? fallback : Number(env[name]);
    if (!Number.isInteger(value) || value < minimum || value > maximum) throw new TypeError(`${name} must be an integer between ${minimum} and ${maximum}.`);
    return value;
  }
  return {
    subjects: integer('MAX_SUBJECTS_PER_USER', 100, 1, 500), topics: integer('MAX_TOPICS_PER_SUBJECT', 300, 1, 1000),
    plans: integer('MAX_STUDY_PLANS_PER_USER', 50, 1, 200), sessions: integer('MAX_SESSIONS_PER_PLAN', 1000, 1, 5000),
    horizonDays: integer('MAX_PLAN_HORIZON_DAYS', 90, 1, 365), dailyMinutes: integer('MAX_DAILY_STUDY_MINUTES', 720, 1, 1440),
    resources: integer('MAX_RESOURCES_PER_TOPIC', 20, 1, 100), drafts: integer('MAX_PLAN_DRAFTS_PER_USER', 10, 1, 100),
    draftTtlHours: integer('STUDY_PLAN_DRAFT_TTL_HOURS', 24, 1, 168),
  };
}

function object(input, code) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new StudyValidationError(code, 'Payload harus berupa object.');
}
function text(value, field, max = 160) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw new StudyValidationError('INVALID_STUDY_INPUT', `${field} wajib diisi dan maksimal ${max} karakter.`, [{ field }]);
  return value.trim();
}
export function requireStudyId(value, field = 'id') {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new StudyValidationError('INVALID_STUDY_INPUT', `${field} tidak valid.`, [{ field }]);
  return value;
}
export function validateSubjectInput(input, { partial = false } = {}) {
  object(input, 'INVALID_SUBJECT_INPUT');
  const result = {};
  if (!partial || input.displayName !== undefined) result.displayName = text(input.displayName, 'displayName');
  if (!partial || input.source !== undefined) {
    if (!['scele', 'manual'].includes(input.source)) throw new StudyValidationError('INVALID_SUBJECT_INPUT', 'Source subject tidak valid.');
    result.source = input.source;
  }
  for (const field of ['sourceCourseId', 'sourceGradebookId', 'courseCode', 'semester', 'catalogSubjectKey']) {
    if (input[field] !== undefined && input[field] !== null) result[field] = text(input[field], field, 128);
  }
  if (input.status !== undefined) {
    if (!['active', 'archived'].includes(input.status)) throw new StudyValidationError('INVALID_SUBJECT_INPUT', 'Status subject tidak valid.');
    result.status = input.status;
  }
  if (partial && !Object.keys(result).length) throw new StudyValidationError('INVALID_SUBJECT_INPUT', 'Tidak ada perubahan subject.');
  return result;
}
export function validateTopicInput(input, { partial = false } = {}) {
  object(input, 'INVALID_TOPIC_INPUT');
  const result = {};
  if (!partial || input.title !== undefined) result.title = text(input.title, 'title', 200);
  if (input.description !== undefined) result.description = String(input.description).trim().slice(0, 2000);
  if (!partial || input.estimatedMinutes !== undefined) {
    if (!Number.isInteger(input.estimatedMinutes) || input.estimatedMinutes < 1 || input.estimatedMinutes > 10000) throw new StudyValidationError('INVALID_TOPIC_INPUT', 'estimatedMinutes harus 1–10000.');
    result.estimatedMinutes = input.estimatedMinutes;
  }
  if (input.order !== undefined) { if (!Number.isInteger(input.order) || input.order < 0 || input.order > 100000) throw new StudyValidationError('INVALID_TOPIC_INPUT', 'Order topik tidak valid.'); result.order = input.order; }
  if (input.prerequisiteTopicIds !== undefined) { if (!Array.isArray(input.prerequisiteTopicIds) || input.prerequisiteTopicIds.length > 100) throw new StudyValidationError('INVALID_TOPIC_INPUT', 'Prasyarat topik tidak valid.'); result.prerequisiteTopicIds = [...new Set(input.prerequisiteTopicIds.map((id) => requireStudyId(id, 'prerequisiteTopicId')))]; }
  if (input.difficulty !== undefined) { if (!DIFFICULTIES.has(input.difficulty)) throw new StudyValidationError('INVALID_TOPIC_INPUT', 'Difficulty tidak valid.'); result.difficulty = input.difficulty; }
  if (input.status !== undefined) { if (!TOPIC_STATUSES.has(input.status)) throw new StudyValidationError('INVALID_TOPIC_INPUT', 'Status topik tidak valid.'); result.status = input.status; }
  if (input.masteryLevel !== undefined) { if (!MASTERY.has(input.masteryLevel)) throw new StudyValidationError('INVALID_TOPIC_INPUT', 'Mastery tidak valid.'); result.masteryLevel = input.masteryLevel; }
  if (input.progressPercent !== undefined) { if (!Number.isFinite(input.progressPercent) || input.progressPercent < 0 || input.progressPercent > 100) throw new StudyValidationError('INVALID_TOPIC_INPUT', 'Progress harus 0–100.'); result.progressPercent = input.progressPercent; }
  if (input.catalogTopicKey !== undefined) result.catalogTopicKey = text(input.catalogTopicKey, 'catalogTopicKey', 128);
  if (input.userPriorityOverride !== undefined) { if (!Number.isFinite(input.userPriorityOverride) || input.userPriorityOverride < 0 || input.userPriorityOverride > 100) throw new StudyValidationError('INVALID_TOPIC_INPUT', 'Priority override harus 0–100.'); result.userPriorityOverride = input.userPriorityOverride; }
  for (const field of ['linkedActivityIds', 'linkedGradeComponentIds']) {
    if (input[field] !== undefined) {
      if (!Array.isArray(input[field]) || input[field].length > 100) throw new StudyValidationError('INVALID_TOPIC_INPUT', `${field} tidak valid.`);
      result[field] = [...new Set(input[field].map((id) => requireStudyId(id, field)))];
    }
  }
  if (partial && !Object.keys(result).length) throw new StudyValidationError('INVALID_TOPIC_INPUT', 'Tidak ada perubahan topik.');
  return result;
}
export function validatePreferences(input, limits = DEFAULT_STUDY_LIMITS) {
  object(input, 'STUDY_PREFERENCES_INVALID');
  const merged = { ...DEFAULT_STUDY_PREFERENCES, ...input };
  try { new Intl.DateTimeFormat('en-US', { timeZone: merged.timezone }).format(); } catch { throw new StudyValidationError('STUDY_PREFERENCES_INVALID', 'Timezone tidak valid.'); }
  if (!Number.isInteger(merged.defaultDailyMinutes) || merged.defaultDailyMinutes < 1 || merged.defaultDailyMinutes > limits.dailyMinutes) throw new StudyValidationError('STUDY_PREFERENCES_INVALID', 'Daily minutes di luar batas.');
  if (!Array.isArray(merged.availableDays) || !merged.availableDays.length || merged.availableDays.some((day) => !DAYS.has(day))) throw new StudyValidationError('STUDY_PREFERENCES_INVALID', 'Available days tidak valid.');
  for (const field of ['minimumSessionMinutes', 'preferredSessionMinutes', 'maximumSessionMinutes']) if (!Number.isInteger(merged[field]) || merged[field] < 1 || merged[field] > limits.dailyMinutes) throw new StudyValidationError('STUDY_PREFERENCES_INVALID', 'Durasi sesi tidak valid.');
  if (!(merged.minimumSessionMinutes <= merged.preferredSessionMinutes && merged.preferredSessionMinutes <= merged.maximumSessionMinutes)) throw new StudyValidationError('STUDY_PREFERENCES_INVALID', 'Durasi harus minimum ≤ preferred ≤ maximum.');
  if (!Number.isInteger(merged.planningHorizonDays) || merged.planningHorizonDays < 1 || merged.planningHorizonDays > limits.horizonDays) throw new StudyValidationError('STUDY_PREFERENCES_INVALID', 'Planning horizon di luar batas.');
  if (!['balanced', 'easier_first', 'harder_first'].includes(merged.difficultyPreference)) throw new StudyValidationError('STUDY_PREFERENCES_INVALID', 'Difficulty preference tidak valid.');
  if (typeof merged.includeWeekends !== 'boolean') throw new StudyValidationError('STUDY_PREFERENCES_INVALID', 'includeWeekends harus boolean.');
  if (!Array.isArray(merged.preferredTimeBlocks) || merged.preferredTimeBlocks.length > 50) throw new StudyValidationError('STUDY_PREFERENCES_INVALID', 'Time block tidak valid.');
  const byDay = new Map();
  for (const block of merged.preferredTimeBlocks) {
    if (!DAYS.has(block.day) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(block.startTime) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(block.endTime) || block.startTime >= block.endTime) throw new StudyValidationError('STUDY_PREFERENCES_INVALID', 'Time block tidak valid.');
    const entries = byDay.get(block.day) ?? [];
    if (entries.some((entry) => block.startTime < entry.endTime && block.endTime > entry.startTime)) throw new StudyValidationError('STUDY_PREFERENCES_INVALID', 'Time block tidak boleh overlap.');
    entries.push(block); byDay.set(block.day, entries);
  }
  return { ...merged, availableDays: [...new Set(merged.availableDays)], preferredTimeBlocks: merged.preferredTimeBlocks.map((block) => ({ ...block })) };
}
export function validatePlanGenerationInput(input, preferences, limits = DEFAULT_STUDY_LIMITS) {
  object(input, 'INVALID_STUDY_PLAN_INPUT');
  if (!Array.isArray(input.subjectIds) || !input.subjectIds.length || input.subjectIds.length > limits.subjects) throw new StudyValidationError('INVALID_STUDY_PLAN_INPUT', 'Pilih minimal satu subject.');
  const subjectIds = [...new Set(input.subjectIds.map((id) => requireStudyId(id, 'subjectId')))];
  const validDate = (value) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };
  if (!validDate(input.startDate) || !validDate(input.endDate) || input.endDate < input.startDate) throw new StudyValidationError('INVALID_STUDY_PLAN_INPUT', 'Rentang tanggal tidak valid.');
  const days = Math.round((new Date(`${input.endDate}T00:00:00Z`) - new Date(`${input.startDate}T00:00:00Z`)) / 86400000) + 1;
  if (days < 1 || days > limits.horizonDays) throw new StudyValidationError('INVALID_STUDY_PLAN_INPUT', 'Rentang plan melewati batas horizon.');
  const dailyMinutes = input.dailyMinutes ?? preferences.defaultDailyMinutes;
  if (!Number.isInteger(dailyMinutes) || dailyMinutes < 1 || dailyMinutes > limits.dailyMinutes) throw new StudyValidationError('INVALID_STUDY_PLAN_INPUT', 'Daily minutes tidak valid.');
  return { name: input.name ? text(input.name, 'name', 160) : `Rencana Belajar ${input.startDate}`, subjectIds, startDate: input.startDate, endDate: input.endDate, dailyMinutes, existingPlanId: input.existingPlanId ? requireStudyId(input.existingPlanId, 'existingPlanId') : null, replaceManualSessions: input.replaceManualSessions === true };
}
export function validateSessionPatch(input) {
  object(input, 'INVALID_STUDY_SESSION_INPUT'); const result = {};
  if (input.status !== undefined) { if (!SESSION_STATUSES.has(input.status)) throw new StudyValidationError('INVALID_STUDY_SESSION_INPUT', 'Status session tidak valid.'); result.status = input.status; }
  if (input.actualMinutes !== undefined) { if (!Number.isInteger(input.actualMinutes) || input.actualMinutes < 0 || input.actualMinutes > 10000) throw new StudyValidationError('INVALID_STUDY_SESSION_INPUT', 'Actual minutes tidak valid.'); result.actualMinutes = input.actualMinutes; }
  if (input.scheduledDate !== undefined) { if (!/^\d{4}-\d{2}-\d{2}$/.test(input.scheduledDate)) throw new StudyValidationError('INVALID_STUDY_SESSION_INPUT', 'Scheduled date tidak valid.'); result.scheduledDate = input.scheduledDate; }
  if (input.startTime !== undefined) { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(input.startTime)) throw new StudyValidationError('INVALID_STUDY_SESSION_INPUT', 'Start time tidak valid.'); result.startTime = input.startTime; }
  if (input.notes !== undefined) result.notes = String(input.notes).trim().slice(0, 2000);
  if (!Object.keys(result).length) throw new StudyValidationError('INVALID_STUDY_SESSION_INPUT', 'Tidak ada perubahan session.');
  return result;
}
