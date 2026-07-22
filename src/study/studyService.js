import crypto from 'node:crypto';
import { getCatalogSubject, SUBJECT_CATALOG, SUBJECT_CATALOG_VERSION } from './catalog/subjects.js';
import { getCatalogTopics, TOPIC_CATALOG_VERSION } from './catalog/topics.js';
import { normalizeSubjectName } from './subjectNormalizer.js';
import { matchSubjectToCatalog } from './subjectMatcher.js';
import { validateTopicGraph } from './topicGraph.js';
import { generateStudyPlan, dateInTimezone } from './planGenerator.js';
import { RESOURCE_CATALOG, RESOURCE_CATALOG_VERSION } from './resourceCatalog.js';
import { recommendResources } from './resourceRecommender.js';
import {
  DEFAULT_STUDY_PREFERENCES, StudyValidationError, requireStudyId, validatePlanGenerationInput,
  validatePreferences, validateSessionPatch, validateSubjectInput, validateTopicInput,
} from './studyValidation.js';

export class StudyError extends Error {
  constructor(code, message, statusCode = 400, details) { super(message); this.name = 'StudyError'; this.code = code; this.statusCode = statusCode; this.details = details; }
}

function publicValue(value) {
  if (Array.isArray(value)) return value.map(publicValue);
  if (value instanceof Date || (value && typeof value.toDate === 'function')) {
    const date = value instanceof Date ? value : value.toDate(); return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  }
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'uid').map(([key, item]) => [key, publicValue(item)]));
  return value;
}
function hashId(prefix, input) { return `${prefix}_${crypto.createHash('sha256').update(input).digest('hex').slice(0, 40)}`; }
function active(document, code, label) { if (!document || document.status === 'archived') throw new StudyError(code, `${label} tidak ditemukan.`, 404); return document; }
function dateValue(value) { if (!value) return null; if (value instanceof Date) return value; if (typeof value.toDate === 'function') return value.toDate(); const result = new Date(value); return Number.isFinite(result.getTime()) ? result : null; }
function summaryForSubject(topics, sessions = []) {
  const activeTopics = topics.filter((topic) => topic.status !== 'skipped');
  const completedTopics = activeTopics.filter((topic) => topic.status === 'completed').length;
  const inProgressTopics = activeTopics.filter((topic) => topic.status === 'in_progress').length;
  const subjectId = topics[0]?.subjectId;
  const relevantSessions = sessions.filter((session) => session.subjectId === subjectId && topics.some((topic) => topic.id === session.topicId));
  return {
    totalTopics: activeTopics.length, completedTopics, inProgressTopics,
    completionPercent: activeTopics.length ? Number(((completedTopics / activeTopics.length) * 100).toFixed(1)) : 0,
    plannedMinutes: relevantSessions.reduce((sum, session) => sum + (session.plannedMinutes ?? 0), 0),
    completedMinutes: relevantSessions.filter((session) => session.status === 'completed').reduce((sum, session) => sum + (session.actualMinutes ?? session.plannedMinutes ?? 0), 0),
  };
}

export function createStudyService({ subjectRepository, topicRepository, planRepository, activityRepository, gradebookService, limits, now = () => new Date() }) {
  async function requireSubject(uid, subjectId) { requireStudyId(subjectId, 'subjectId'); return active(await subjectRepository.getSubject(uid, subjectId), 'SUBJECT_NOT_FOUND', 'Subject'); }
  async function requireTopic(uid, subjectId, topicId) { await requireSubject(uid, subjectId); requireStudyId(topicId, 'topicId'); const topic = await topicRepository.getTopic(uid, subjectId, topicId); if (!topic) throw new StudyError('TOPIC_NOT_FOUND', 'Topik tidak ditemukan.', 404); return topic; }
  async function requirePlan(uid, planId) { requireStudyId(planId, 'planId'); return active(await planRepository.getPlan(uid, planId), 'STUDY_PLAN_NOT_FOUND', 'Study plan'); }
  async function preferencesFor(uid) { const stored = await planRepository.getPreferences(uid); return validatePreferences(stored ? { ...stored } : DEFAULT_STUDY_PREFERENCES, limits); }
  async function assertGradebook(uid, gradebookId) {
    if (!gradebookId) return null;
    try { return await gradebookService.getGradebook({ uid, gradebookId }); } catch { throw new StudyError('INVALID_SUBJECT_INPUT', 'Gradebook tidak ditemukan untuk pengguna ini.', 400); }
  }
  async function validateSubjectReferences(uid, input) {
    if (input.source === 'scele' && !input.sourceCourseId) throw new StudyError('INVALID_SUBJECT_INPUT', 'Subject SCELE memerlukan sourceCourseId.', 400);
    if (input.sourceCourseId && !(await subjectRepository.sourceCourseExists(uid, input.sourceCourseId))) throw new StudyError('INVALID_SUBJECT_INPUT', 'Course SCELE tidak ditemukan untuk pengguna ini.', 400);
    if (input.sourceGradebookId) await assertGradebook(uid, input.sourceGradebookId);
    if (input.catalogSubjectKey && !getCatalogSubject(input.catalogSubjectKey)) throw new StudyError('INVALID_SUBJECT_INPUT', 'Catalog subject tidak ditemukan.', 400);
  }
  async function validateTopicReferences(uid, subject, input) {
    if (input.linkedActivityIds?.length) {
      const activities = await activityRepository.loadAll(uid);
      const activityById = new Map(activities.map((activity) => [activity.activityId, activity]));
      if (input.linkedActivityIds.some((id) => !activityById.has(id))) throw new StudyError('INVALID_TOPIC_INPUT', 'Activity link tidak ditemukan untuk pengguna ini.', 400);
      if (subject.sourceCourseId && input.linkedActivityIds.some((id) => activityById.get(id).courseId !== subject.sourceCourseId)) throw new StudyError('INVALID_TOPIC_INPUT', 'Activity link harus berasal dari course subject.', 400);
    }
    if (input.linkedGradeComponentIds?.length) {
      if (!subject.sourceGradebookId) throw new StudyError('INVALID_TOPIC_INPUT', 'Subject belum terhubung ke gradebook.', 400);
      const detail = await assertGradebook(uid, subject.sourceGradebookId);
      const componentIds = new Set(detail.components.map((component) => component.id));
      if (input.linkedGradeComponentIds.some((id) => !componentIds.has(id))) throw new StudyError('INVALID_TOPIC_INPUT', 'Komponen nilai tidak ditemukan untuk pengguna ini.', 400);
    }
  }
  async function listAllPlanSessions(uid) {
    const plans = await planRepository.listPlans(uid, limits.plans + 1); if (plans.length > limits.plans) throw new StudyError('STUDY_PLAN_TOO_LARGE', 'Jumlah plan melewati safety limit.', 409);
    const sessions = [];
    for (const plan of plans) {
      const entries = await planRepository.listPlanSessions(uid, plan.id, limits.sessions + 1);
      if (entries.length > limits.sessions) throw new StudyError('STUDY_PLAN_TOO_LARGE', 'Jumlah session melewati safety limit.', 409);
      sessions.push(...entries);
    }
    return sessions;
  }

  return {
    async listSubjects({ uid }) {
      const subjects = await subjectRepository.listSubjects(uid, limits.subjects + 1);
      if (subjects.length > limits.subjects) throw new StudyError('SUBJECT_LIMIT_REACHED', 'Jumlah subject melewati safety limit.', 409);
      const activities = await activityRepository.loadAll(uid);
      const sessions = await listAllPlanSessions(uid);
      const output = [];
      for (const subject of subjects) {
        const topics = await topicRepository.listTopics(uid, subject.id, limits.topics + 1);
        if (topics.length > limits.topics) throw new StudyError('STUDY_PLAN_TOO_LARGE', 'Jumlah topik melewati safety limit.', 409);
        const deadlines = activities.filter((activity) => activity.courseId === subject.sourceCourseId && activity.lifecycleState !== 'missing' && activity.deadlineISO).sort((a, b) => a.deadlineISO.localeCompare(b.deadlineISO));
        let gradeTargetGap = null;
        if (subject.sourceGradebookId) {
          try { const detail = await gradebookService.getGradebook({ uid, gradebookId: subject.sourceGradebookId }); const current = detail.result.currentAverageOnGradedWeight; const target = detail.gradebook.targetScore; if (Number.isFinite(current) && Number.isFinite(target)) gradeTargetGap = Math.max(0, target - current); } catch { /* archived gradebooks do not break study list */ }
        }
        output.push({ ...publicValue(subject), progress: summaryForSubject(topics, sessions), nearestDeadline: deadlines[0]?.deadlineISO ?? null, gradeTargetGap });
      }
      return { subjects: output };
    },
    async createSubject({ uid, input }) {
      const existing = await subjectRepository.listSubjects(uid, limits.subjects); if (existing.length >= limits.subjects) throw new StudyError('SUBJECT_LIMIT_REACHED', 'Batas subject aktif tercapai.', 409);
      const validated = validateSubjectInput(input); await validateSubjectReferences(uid, validated);
      const normalized = normalizeSubjectName(validated.displayName);
      const duplicate = existing.find((subject) => validated.sourceCourseId && subject.sourceCourseId === validated.sourceCourseId && (subject.semester ?? '') === (validated.semester ?? ''));
      const subject = await subjectRepository.createSubject(uid, { ...validated, normalizedKey: normalized.normalizedKey, status: 'active' });
      return { subject: publicValue(subject), warnings: duplicate ? [{ code: 'DUPLICATE_COURSE_SEMESTER', subjectId: duplicate.id }] : [] };
    },
    async getSubject({ uid, subjectId }) {
      const subject = await requireSubject(uid, subjectId); const topics = await topicRepository.listTopics(uid, subjectId, limits.topics + 1);
      if (topics.length > limits.topics) throw new StudyError('STUDY_PLAN_TOO_LARGE', 'Jumlah topik melewati safety limit.', 409);
      const sessions = await listAllPlanSessions(uid);
      return { subject: publicValue(subject), topics: publicValue(topics), progress: summaryForSubject(topics, sessions) };
    },
    async updateSubject({ uid, subjectId, input }) {
      const current = await requireSubject(uid, subjectId); const patch = validateSubjectInput(input, { partial: true }); const merged = { ...current, ...patch };
      await validateSubjectReferences(uid, merged); if (patch.displayName) patch.normalizedKey = normalizeSubjectName(patch.displayName).normalizedKey;
      return { subject: publicValue(await subjectRepository.updateSubject(uid, subjectId, patch)) };
    },
    async archiveSubject({ uid, subjectId }) { await requireSubject(uid, subjectId); return { subject: publicValue(await subjectRepository.updateSubject(uid, subjectId, { status: 'archived', archivedAt: now() })) }; },
    async syncSubjectsFromCourses({ uid, semester }) {
      const [courses, existing] = await Promise.all([subjectRepository.listSourceCourses(uid, 10_000), subjectRepository.listSubjects(uid, limits.subjects + 1)]);
      if (existing.length > limits.subjects) throw new StudyError('SUBJECT_LIMIT_REACHED', 'Jumlah subject melewati safety limit.', 409);
      const created = []; const unchanged = [];
      for (const course of courses) {
        const match = existing.find((subject) => subject.source === 'scele' && subject.sourceCourseId === course.courseId && (subject.semester ?? '') === (semester ?? ''));
        if (match) { unchanged.push(match.id); continue; }
        if (existing.length + created.length >= limits.subjects) throw new StudyError('SUBJECT_LIMIT_REACHED', 'Sinkronisasi akan melewati batas subject.', 409);
        const normalized = normalizeSubjectName(course.courseName);
        const subjectId = hashId('scele_subject', `${course.courseId}:${semester ?? ''}`);
        const subject = await subjectRepository.createSubject(uid, { source: 'scele', sourceCourseId: course.courseId, displayName: course.courseName, normalizedKey: normalized.normalizedKey, ...(semester ? { semester } : {}), status: 'active' }, subjectId);
        created.push(publicValue(subject));
      }
      return { created, unchangedSubjectIds: unchanged, courseCount: courses.length };
    },
    async matchSubject({ uid, subjectId }) { const subject = await requireSubject(uid, subjectId); return { match: matchSubjectToCatalog(subject), catalogVersion: SUBJECT_CATALOG_VERSION }; },
    async applyCatalog({ uid, subjectId, catalogSubjectKey }) {
      const subject = await requireSubject(uid, subjectId); const catalogSubject = getCatalogSubject(catalogSubjectKey); if (!catalogSubject) throw new StudyError('INVALID_SUBJECT_INPUT', 'Catalog subject tidak ditemukan.', 400);
      const existing = await topicRepository.listTopics(uid, subjectId, limits.topics + 1); const catalogTopics = getCatalogTopics(catalogSubject.key);
      if (existing.length + catalogTopics.filter((topic) => !existing.some((item) => item.catalogTopicKey === topic.key)).length > limits.topics) throw new StudyError('STUDY_PLAN_TOO_LARGE', 'Catalog topic melewati batas subject.', 409);
      const created = [];
      for (const topic of catalogTopics) {
        if (existing.some((item) => item.catalogTopicKey === topic.key)) continue;
        const topicId = `catalog_${topic.key}`;
        const entry = await topicRepository.createTopic(uid, subjectId, { catalogTopicKey: topic.key, title: topic.title, description: topic.description ?? '', order: topic.order, estimatedMinutes: topic.estimatedMinutes, prerequisiteTopicIds: topic.prerequisiteTopicKeys.map((key) => `catalog_${key}`), difficulty: topic.difficulty, status: 'not_started', masteryLevel: 'unknown', progressPercent: 0 }, topicId);
        created.push(publicValue(entry));
      }
      const updated = await subjectRepository.updateSubject(uid, subjectId, { catalogSubjectKey: catalogSubject.key });
      return { subject: publicValue(updated), createdTopics: created, catalogVersions: { subjects: SUBJECT_CATALOG_VERSION, topics: TOPIC_CATALOG_VERSION } };
    },
    async listTopics({ uid, subjectId }) { await requireSubject(uid, subjectId); const topics = await topicRepository.listTopics(uid, subjectId, limits.topics + 1); if (topics.length > limits.topics) throw new StudyError('STUDY_PLAN_TOO_LARGE', 'Jumlah topik melewati batas.', 409); return { topics: publicValue(topics) }; },
    async createTopic({ uid, subjectId, input }) {
      const subject = await requireSubject(uid, subjectId); const existing = await topicRepository.listTopics(uid, subjectId, limits.topics); if (existing.length >= limits.topics) throw new StudyError('STUDY_PLAN_TOO_LARGE', 'Batas topik tercapai.', 409);
      const validated = validateTopicInput(input); const candidate = { ...validated, id: 'candidate_topic', subjectId, prerequisiteTopicIds: validated.prerequisiteTopicIds ?? [], order: validated.order ?? existing.length * 10 + 10, difficulty: validated.difficulty ?? 'beginner', status: validated.status ?? 'not_started', masteryLevel: validated.masteryLevel ?? 'unknown', progressPercent: validated.status === 'completed' ? 100 : validated.progressPercent ?? 0 };
      await validateTopicReferences(uid, subject, candidate);
      const graph = validateTopicGraph([...existing, candidate], subjectId); if (!graph.valid) throw new StudyError(graph.issues.some((issue) => issue.code === 'PREREQUISITE_CYCLE' || issue.code === 'SELF_PREREQUISITE') ? 'TOPIC_PREREQUISITE_CYCLE' : 'INVALID_TOPIC_INPUT', 'Prasyarat topik tidak valid.', 400, graph.issues);
      delete candidate.id; if (candidate.status === 'completed') candidate.completedAt = now();
      return { topic: publicValue(await topicRepository.createTopic(uid, subjectId, candidate)) };
    },
    async updateTopic({ uid, subjectId, topicId, input }) {
      const subject = await requireSubject(uid, subjectId); const current = await requireTopic(uid, subjectId, topicId); const patch = validateTopicInput(input, { partial: true }); const existing = await topicRepository.listTopics(uid, subjectId, limits.topics + 1); const merged = { ...current, ...patch };
      await validateTopicReferences(uid, subject, merged);
      if (patch.status === 'completed') { patch.progressPercent = 100; patch.completedAt = now(); } else if (patch.status && current.status === 'completed') patch.completedAt = null;
      const graph = validateTopicGraph(existing.map((topic) => topic.id === topicId ? merged : topic), subjectId); if (!graph.valid) throw new StudyError(graph.issues.some((issue) => issue.code === 'PREREQUISITE_CYCLE' || issue.code === 'SELF_PREREQUISITE') ? 'TOPIC_PREREQUISITE_CYCLE' : 'INVALID_TOPIC_INPUT', 'Prasyarat topik tidak valid.', 400, graph.issues);
      return { topic: publicValue(await topicRepository.updateTopic(uid, subjectId, topicId, patch)) };
    },
    async deleteTopic({ uid, subjectId, topicId }) { await requireTopic(uid, subjectId, topicId); const existing = await topicRepository.listTopics(uid, subjectId, limits.topics + 1); if (existing.some((topic) => topic.id !== topicId && (topic.prerequisiteTopicIds ?? []).includes(topicId))) throw new StudyError('INVALID_TOPIC_INPUT', 'Topik masih menjadi prasyarat topik lain.', 409); await topicRepository.deleteTopic(uid, subjectId, topicId); return { ok: true }; },
    async getPreferences({ uid }) { return { preferences: publicValue(await preferencesFor(uid)) }; },
    async updatePreferences({ uid, input }) { return { preferences: publicValue(await planRepository.setPreferences(uid, validatePreferences(input, limits))) }; },
    async listPlans({ uid }) { const plans = await planRepository.listPlans(uid, limits.plans + 1); if (plans.length > limits.plans) throw new StudyError('STUDY_PLAN_TOO_LARGE', 'Jumlah plan melewati batas.', 409); return { plans: publicValue(plans) }; },
    async generatePlanDraft({ uid, input }) {
      const preferences = await preferencesFor(uid); const generationInput = validatePlanGenerationInput(input, preferences, limits); const effectivePreferences = { ...preferences, defaultDailyMinutes: generationInput.dailyMinutes };
      const allSubjects = await subjectRepository.listSubjects(uid, limits.subjects + 1); const selected = generationInput.subjectIds.map((id) => active(allSubjects.find((subject) => subject.id === id), 'SUBJECT_NOT_FOUND', 'Subject'));
      const topics = []; for (const subject of selected) { const entries = await topicRepository.listTopics(uid, subject.id, limits.topics + 1); if (entries.length > limits.topics) throw new StudyError('STUDY_PLAN_TOO_LARGE', 'Jumlah topik melewati batas.', 409); topics.push(...entries.map((entry) => ({ ...entry, prerequisiteTopicIds: [...(entry.prerequisiteTopicIds ?? [])] }))); }
      let existingPlan = null; let existingSessions = []; let replacementSessionIds = []; let preservedSessionIds = [];
      if (generationInput.existingPlanId) {
        existingPlan = await requirePlan(uid, generationInput.existingPlanId); existingSessions = await planRepository.listPlanSessions(uid, existingPlan.id, limits.sessions + 1); if (existingSessions.length > limits.sessions) throw new StudyError('STUDY_PLAN_TOO_LARGE', 'Jumlah session melewati batas.', 409);
        const today = dateInTimezone(now(), effectivePreferences.timezone);
        const replaceable = existingSessions.filter((session) => session.status === 'planned' && session.scheduledDate >= today && (generationInput.replaceManualSessions || !(session.sourceReasons ?? []).includes('manual')));
        replacementSessionIds = replaceable.map((session) => session.id); preservedSessionIds = existingSessions.filter((session) => !replacementSessionIds.includes(session.id)).map((session) => session.id);
        const preservedMinutes = new Map(); for (const session of existingSessions.filter((entry) => preservedSessionIds.includes(entry.id) && entry.topicId)) preservedMinutes.set(session.topicId, (preservedMinutes.get(session.topicId) ?? 0) + (session.plannedMinutes ?? 0));
        for (const topic of topics) topic.estimatedMinutes = Math.max(0, topic.estimatedMinutes - (preservedMinutes.get(topic.id) ?? 0));
      }
      if (!existingPlan) {
        const existingPlans = await planRepository.listPlans(uid, limits.plans);
        if (existingPlans.length >= limits.plans) throw new StudyError('STUDY_PLAN_TOO_LARGE', 'Batas study plan aktif tercapai.', 409);
      }
      const activities = await activityRepository.loadAll(uid); const gradebooks = [];
      for (const id of [...new Set(selected.map((subject) => subject.sourceGradebookId).filter(Boolean))]) { try { gradebooks.push(await gradebookService.getGradebook({ uid, gradebookId: id })); } catch { /* linked archived gradebook becomes unavailable input */ } }
      const room = 390 - replacementSessionIds.length; if (room < 1) throw new StudyError('STUDY_PLAN_TOO_LARGE', 'Regenerasi terlalu besar untuk apply atomik.', 409);
      const generated = generateStudyPlan({ subjects: selected, topics: topics.filter((topic) => topic.estimatedMinutes > 0), activities, gradebooks, preferences: effectivePreferences, startDate: generationInput.startDate, endDate: generationInput.endDate, now: now(), maxSessions: Math.min(limits.sessions, room) });
      const draftCount = (await planRepository.listDrafts(uid, limits.drafts + 1)).filter((draft) => draft.status === 'ready' && (!dateValue(draft.expiresAt) || dateValue(draft.expiresAt) > now())).length; if (draftCount >= limits.drafts) throw new StudyError('STUDY_PLAN_TOO_LARGE', 'Batas draft aktif tercapai.', 409);
      const applyToken = crypto.randomBytes(24).toString('base64url'); const expiresAt = new Date(now().getTime() + limits.draftTtlHours * 3600000);
      const draftInput = { name: generationInput.name, status: 'ready', version: 1, applyToken, expiresAt, existingPlanId: existingPlan?.id ?? null, replacementSessionIds, preservedSessionIds, planningInputs: { dailyMinutes: generationInput.dailyMinutes, preferredSessionMinutes: effectivePreferences.preferredSessionMinutes, includeWeekends: effectivePreferences.includeWeekends, subjectIds: generationInput.subjectIds, startDate: generationInput.startDate, endDate: generationInput.endDate, targetGradebookIds: gradebooks.map((entry) => entry.gradebook.id) }, generationSummary: { totalTopics: topics.length, totalEstimatedMinutes: generated.summary.totalRequiredMinutes, totalScheduledMinutes: generated.summary.totalScheduledMinutes, unscheduledMinutes: generated.summary.unscheduledMinutes, totalAvailableMinutes: generated.summary.totalAvailableMinutes, warnings: generated.warnings, unscheduledTopics: generated.unscheduledTopics }, sourceSnapshotTimestamps: { activitiesReadAt: now(), gradebooksReadAt: now() } };
      const created = await planRepository.createDraft(uid, draftInput, generated.sessions);
      return { draft: publicValue(created.draft), sessions: publicValue(created.sessions), preservedSessions: publicValue(existingSessions.filter((session) => preservedSessionIds.includes(session.id))), preview: { replacedSessionIds: replacementSessionIds, warnings: generated.warnings, unscheduledTopics: generated.unscheduledTopics } };
    },
    async getPlanDraft({ uid, draftId }) { requireStudyId(draftId, 'draftId'); const draft = await planRepository.getDraft(uid, draftId); if (!draft) throw new StudyError('STUDY_PLAN_DRAFT_NOT_FOUND', 'Draft tidak ditemukan.', 404); const sessions = await planRepository.listDraftSessions(uid, draftId, limits.sessions + 1); if (sessions.length > limits.sessions) throw new StudyError('STUDY_PLAN_TOO_LARGE', 'Draft session melewati batas.', 409); return { draft: publicValue(draft), sessions: publicValue(sessions) }; },
    async applyPlanDraft({ uid, draftId, expectedVersion, applyToken }) {
      requireStudyId(draftId, 'draftId'); const draft = await planRepository.getDraft(uid, draftId); if (!draft) throw new StudyError('STUDY_PLAN_DRAFT_NOT_FOUND', 'Draft tidak ditemukan.', 404);
      if (draft.status === 'applied') {
        if (draft.version !== expectedVersion || draft.applyToken !== applyToken) throw new StudyError('STUDY_PLAN_DRAFT_VERSION_CONFLICT', 'Versi atau apply token draft tidak cocok.', 409);
        return { planId: draft.appliedPlanId, alreadyApplied: true };
      }
      if (dateValue(draft.expiresAt) <= now()) throw new StudyError('STUDY_PLAN_DRAFT_EXPIRED', 'Draft sudah kedaluwarsa.', 409);
      if (draft.version !== expectedVersion || draft.applyToken !== applyToken) throw new StudyError('STUDY_PLAN_DRAFT_VERSION_CONFLICT', 'Versi atau apply token draft tidak cocok.', 409);
      if (draft.status !== 'ready') throw new StudyError('STUDY_PLAN_DRAFT_VERSION_CONFLICT', 'Draft tidak siap diterapkan.', 409);
      const sessions = await planRepository.listDraftSessions(uid, draftId, limits.sessions + 1); const planId = draft.existingPlanId || hashId('study_plan', draftId);
      const plan = { id: planId, existing: Boolean(draft.existingPlanId), name: draft.name, subjectIds: draft.planningInputs.subjectIds, startDate: draft.planningInputs.startDate, endDate: draft.planningInputs.endDate, status: 'active', generationMode: 'automatic', planningInputs: { dailyMinutes: draft.planningInputs.dailyMinutes, preferredSessionMinutes: draft.planningInputs.preferredSessionMinutes, includeWeekends: draft.planningInputs.includeWeekends, targetGradebookIds: draft.planningInputs.targetGradebookIds }, generationSummary: draft.generationSummary, sourceDraftId: draftId };
      const result = await planRepository.applyDraft(uid, { draft, plan, sessions: sessions.map(({ id, draftId: ignoredDraftId, ...session }) => session), replacementSessionIds: draft.replacementSessionIds ?? [] });
      if (result.outcome === 'not_found') throw new StudyError('STUDY_PLAN_DRAFT_NOT_FOUND', 'Draft tidak ditemukan.', 404); if (result.outcome === 'conflict') throw new StudyError('STUDY_PLAN_DRAFT_VERSION_CONFLICT', 'Draft berubah sebelum apply.', 409);
      return { planId: result.planId, alreadyApplied: result.outcome === 'already_applied' };
    },
    async cancelPlanDraft({ uid, draftId }) { const draft = await planRepository.getDraft(uid, requireStudyId(draftId, 'draftId')); if (!draft) throw new StudyError('STUDY_PLAN_DRAFT_NOT_FOUND', 'Draft tidak ditemukan.', 404); if (draft.status === 'applied') throw new StudyError('STUDY_PLAN_ALREADY_APPLIED', 'Draft sudah diterapkan.', 409); return { draft: publicValue(await planRepository.updateDraft(uid, draftId, { status: 'cancelled', cancelledAt: now(), version: draft.version + 1 })) }; },
    async getPlan({ uid, planId }) { const plan = await requirePlan(uid, planId); const sessions = await planRepository.listPlanSessions(uid, planId, limits.sessions + 1); if (sessions.length > limits.sessions) throw new StudyError('STUDY_PLAN_TOO_LARGE', 'Jumlah session melewati batas.', 409); return { plan: publicValue(plan), sessions: publicValue(sessions) }; },
    async updatePlan({ uid, planId, input }) { await requirePlan(uid, planId); const patch = {}; if (input.name !== undefined) { if (typeof input.name !== 'string' || !input.name.trim() || input.name.trim().length > 160) throw new StudyError('INVALID_STUDY_PLAN_INPUT', 'Nama plan tidak valid.'); patch.name = input.name.trim(); } if (input.status !== undefined) { if (!['active', 'completed', 'archived'].includes(input.status)) throw new StudyError('INVALID_STUDY_PLAN_INPUT', 'Status plan tidak valid.'); patch.status = input.status; } if (!Object.keys(patch).length) throw new StudyError('INVALID_STUDY_PLAN_INPUT', 'Tidak ada perubahan plan.'); return { plan: publicValue(await planRepository.updatePlan(uid, planId, patch)) }; },
    async archivePlan({ uid, planId }) { await requirePlan(uid, planId); return { plan: publicValue(await planRepository.updatePlan(uid, planId, { status: 'archived', archivedAt: now() })) }; },
    async updateSession({ uid, planId, sessionId, input }) {
      await requirePlan(uid, planId); requireStudyId(sessionId, 'sessionId'); const current = await planRepository.getPlanSession(uid, planId, sessionId); if (!current) throw new StudyError('STUDY_PLAN_NOT_FOUND', 'Session tidak ditemukan.', 404); const patch = validateSessionPatch(input); if (patch.status === 'completed') patch.completedAt = now(); else if (patch.status && current.status === 'completed') patch.completedAt = null;
      const session = await planRepository.updatePlanSession(uid, planId, sessionId, patch);
      if (session.topicId && patch.status) {
        const topic = await topicRepository.getTopic(uid, session.subjectId, session.topicId);
        if (topic) {
          const sessions = await planRepository.listPlanSessions(uid, planId, limits.sessions + 1);
          const related = sessions.filter((entry) => entry.topicId === session.topicId && entry.status !== 'rescheduled');
          const completedCount = related.filter((entry) => entry.status === 'completed').length;
          const completed = related.length > 0 && completedCount === related.length;
          if (completed) {
            await topicRepository.updateTopic(uid, session.subjectId, session.topicId, { status: 'completed', progressPercent: 100, completedAt: now() });
          } else if (related.some((entry) => ['in_progress', 'completed'].includes(entry.status))) {
            await topicRepository.updateTopic(uid, session.subjectId, session.topicId, { status: 'in_progress', progressPercent: Math.round((completedCount / Math.max(related.length, 1)) * 100), completedAt: null });
          } else if (topic.status === 'completed') {
            await topicRepository.updateTopic(uid, session.subjectId, session.topicId, { status: 'not_started', progressPercent: 0, completedAt: null });
          }
        }
      }
      return { session: publicValue(session) };
    },
    async listResources({ subjectKey, topicKey, limit = limits.resources }) { const bounded = Math.min(limits.resources, Math.max(1, Number(limit) || limits.resources)); const resources = RESOURCE_CATALOG.filter((entry) => (!subjectKey || entry.subjectKey === subjectKey) && (!topicKey || entry.topicKey === topicKey)).slice(0, bounded); return { resources, catalogVersion: RESOURCE_CATALOG_VERSION }; },
    async getResourceRecommendations({ uid, subjectId, topicId, difficulty, languagePreference }) { const subject = await requireSubject(uid, subjectId); const topic = topicId ? await requireTopic(uid, subjectId, topicId) : null; return recommendResources({ subject, topic, difficulty, languagePreference, limit: limits.resources }); },
    getCatalog() { return { subjects: SUBJECT_CATALOG, versions: { subjects: SUBJECT_CATALOG_VERSION, topics: TOPIC_CATALOG_VERSION, resources: RESOURCE_CATALOG_VERSION } }; },
  };
}

export function mapStudyError(error) {
  if (error instanceof StudyError || error instanceof StudyValidationError) return { statusCode: error.statusCode ?? 400, body: { error: error.code, message: error.message, ...(error.details?.length || error.issues?.length ? { issues: error.details ?? error.issues } : {}) } };
  if (error instanceof RangeError) return { statusCode: 409, body: { error: 'STUDY_PLAN_TOO_LARGE', message: 'Operasi study plan melewati safety limit.' } };
  return null;
}
