import test from 'node:test';
import assert from 'node:assert/strict';
import { createStudyService, StudyError } from '../src/study/studyService.js';
import { DEFAULT_STUDY_LIMITS } from '../src/study/studyValidation.js';

function harness() {
  const state = { subjects: new Map(), topics: new Map(), plans: new Map(), planSessions: new Map(), drafts: new Map(), draftSessions: new Map(), preferences: new Map(), activities: new Map(), gradebooks: new Map(), counter: 0 };
  const key = (uid, id) => `${uid}:${id}`;
  const subjectRepository = {
    async listSubjects(uid, limit) { return [...state.subjects.values()].filter((item) => item.uid === uid && item.status === 'active').slice(0, limit); },
    async getSubject(uid, id) { return state.subjects.get(key(uid, id)) ?? null; },
    async createSubject(uid, input, id = `subject_${++state.counter}`) { const entry = { ...input, id, uid, createdAt: new Date(), updatedAt: new Date() }; if (!state.subjects.has(key(uid, id))) state.subjects.set(key(uid, id), entry); return state.subjects.get(key(uid, id)); },
    async updateSubject(uid, id, input) { const entry = { ...state.subjects.get(key(uid, id)), ...input, id, uid, updatedAt: new Date() }; state.subjects.set(key(uid, id), entry); return entry; },
    async listSourceCourses(uid, limit) { return [...new Map((state.activities.get(uid) ?? []).filter((item) => item.lifecycleState !== 'missing').map((item) => [item.courseId, { courseId: item.courseId, courseName: item.courseName }])).values()].slice(0, limit); },
    async sourceCourseExists(uid, courseId) { return (state.activities.get(uid) ?? []).some((item) => item.courseId === courseId); },
  };
  const topicRepository = {
    async listTopics(uid, subjectId, limit) { return [...state.topics.values()].filter((item) => item.uid === uid && item.subjectId === subjectId).sort((a, b) => a.order - b.order).slice(0, limit); },
    async getTopic(uid, subjectId, id) { const item = state.topics.get(key(uid, id)); return item?.subjectId === subjectId ? item : null; },
    async createTopic(uid, subjectId, input, id = `topic_${++state.counter}`) { const entry = { ...input, id, uid, subjectId, createdAt: new Date(), updatedAt: new Date() }; if (!state.topics.has(key(uid, id))) state.topics.set(key(uid, id), entry); return state.topics.get(key(uid, id)); },
    async updateTopic(uid, subjectId, id, input) { const entry = { ...state.topics.get(key(uid, id)), ...input, id, uid, subjectId, updatedAt: new Date() }; state.topics.set(key(uid, id), entry); return entry; },
    async deleteTopic(uid, subjectId, id) { const item = await this.getTopic(uid, subjectId, id); if (item) state.topics.delete(key(uid, id)); },
  };
  const planRepository = {
    async getPreferences(uid) { return state.preferences.get(uid) ?? null; },
    async setPreferences(uid, input) { const entry = { ...input, id: 'default' }; state.preferences.set(uid, entry); return entry; },
    async listPlans(uid, limit) { return [...state.plans.values()].filter((item) => item.uid === uid && ['active', 'completed'].includes(item.status)).slice(0, limit); },
    async getPlan(uid, id) { return state.plans.get(key(uid, id)) ?? null; },
    async listPlanSessions(uid, planId, limit) { return [...(state.planSessions.get(key(uid, planId)) ?? [])].slice(0, limit); },
    async getPlanSession(uid, planId, sessionId) { return (state.planSessions.get(key(uid, planId)) ?? []).find((item) => item.id === sessionId) ?? null; },
    async updatePlan(uid, id, input) { const entry = { ...state.plans.get(key(uid, id)), ...input, id, uid }; state.plans.set(key(uid, id), entry); return entry; },
    async updatePlanSession(uid, planId, sessionId, input) { const entries = state.planSessions.get(key(uid, planId)) ?? []; const index = entries.findIndex((item) => item.id === sessionId); entries[index] = { ...entries[index], ...input, id: sessionId, planId }; state.planSessions.set(key(uid, planId), entries); return entries[index]; },
    async listDrafts(uid, limit) { return [...state.drafts.values()].filter((item) => item.uid === uid).slice(0, limit); },
    async createDraft(uid, input, sessions) { const id = `draft_${++state.counter}`; const draft = { ...input, id, uid }; const entries = sessions.map((session, index) => ({ ...session, id: `draft_session_${index + 1}`, draftId: id })); state.drafts.set(key(uid, id), draft); state.draftSessions.set(key(uid, id), entries); return { draft, sessions: entries }; },
    async getDraft(uid, id) { return state.drafts.get(key(uid, id)) ?? null; },
    async listDraftSessions(uid, id, limit) { return [...(state.draftSessions.get(key(uid, id)) ?? [])].slice(0, limit); },
    async updateDraft(uid, id, input) { const entry = { ...state.drafts.get(key(uid, id)), ...input, id, uid }; state.drafts.set(key(uid, id), entry); return entry; },
    async applyDraft(uid, { draft, plan, sessions, replacementSessionIds }) {
      const current = state.drafts.get(key(uid, draft.id)); if (!current) return { outcome: 'not_found' }; if (current.status === 'applied') return { outcome: 'already_applied', planId: current.appliedPlanId }; if (current.version !== draft.version || current.applyToken !== draft.applyToken) return { outcome: 'conflict' };
      const existing = state.planSessions.get(key(uid, plan.id)) ?? []; const replaced = existing.map((session) => replacementSessionIds.includes(session.id) ? { ...session, status: 'rescheduled' } : session); const created = sessions.map((session, index) => ({ ...session, id: `session_${draft.id}_${index + 1}`, planId: plan.id, status: 'planned' }));
      state.plans.set(key(uid, plan.id), { ...state.plans.get(key(uid, plan.id)), ...plan, uid, status: 'active' }); state.planSessions.set(key(uid, plan.id), [...replaced, ...created]); state.drafts.set(key(uid, draft.id), { ...current, status: 'applied', appliedPlanId: plan.id }); return { outcome: 'applied', planId: plan.id };
    },
  };
  const activityRepository = { async loadAll(uid) { return state.activities.get(uid) ?? []; } };
  const gradebookService = { async getGradebook({ uid, gradebookId }) { const item = state.gradebooks.get(key(uid, gradebookId)); if (!item) throw new Error('not found'); return item; } };
  const fixedNow = new Date('2026-07-22T00:00:00Z');
  const service = createStudyService({ subjectRepository, topicRepository, planRepository, activityRepository, gradebookService, limits: DEFAULT_STUDY_LIMITS, now: () => new Date(fixedNow) });
  return { state, service, repositories: { subjectRepository, topicRepository, planRepository } };
}

test('manual subject CRUD, course sync, catalog match, and roadmap apply are user scoped', async () => {
  const { state, service } = harness(); state.activities.set('u1', [{ activityId: 'a1', courseId: 'c1', courseName: 'Basis Data', lifecycleState: 'active' }]);
  const manual = await service.createSubject({ uid: 'u1', input: { source: 'manual', displayName: 'Etika Profesi' } });
  assert.equal(manual.subject.normalizedKey, 'etika_profesi');
  const synced = await service.syncSubjectsFromCourses({ uid: 'u1' }); assert.equal(synced.created.length, 1);
  const match = await service.matchSubject({ uid: 'u1', subjectId: synced.created[0].id }); assert.equal(match.match.catalogSubjectKey, 'databases');
  const applied = await service.applyCatalog({ uid: 'u1', subjectId: synced.created[0].id, catalogSubjectKey: 'databases' }); assert.equal(applied.createdTopics.length, 4);
  assert.equal((await service.getSubject({ uid: 'u1', subjectId: synced.created[0].id })).topics.length, 4);
  await assert.rejects(() => service.getSubject({ uid: 'u2', subjectId: synced.created[0].id }), (error) => error.code === 'SUBJECT_NOT_FOUND');
  const archived = await service.archiveSubject({ uid: 'u1', subjectId: manual.subject.id }); assert.equal(archived.subject.status, 'archived');
});

test('SCELE and gradebook references must belong to the authenticated user', async () => {
  const { state, service } = harness(); state.activities.set('other', [{ courseId: 'c1', courseName: 'Course' }]); state.gradebooks.set('other:g1', { gradebook: { id: 'g1' }, result: {}, components: [] });
  await assert.rejects(() => service.createSubject({ uid: 'u1', input: { source: 'scele', sourceCourseId: 'c1', displayName: 'Course' } }), (error) => error.code === 'INVALID_SUBJECT_INPUT');
  await assert.rejects(() => service.createSubject({ uid: 'u1', input: { source: 'manual', sourceGradebookId: 'g1', displayName: 'Course' } }), (error) => error.code === 'INVALID_SUBJECT_INPUT');
});

test('topic CRUD rejects a cycle and supports progress/mastery updates', async () => {
  const { service } = harness(); const subject = (await service.createSubject({ uid: 'u1', input: { source: 'manual', displayName: 'Custom' } })).subject;
  const first = (await service.createTopic({ uid: 'u1', subjectId: subject.id, input: { title: 'First', estimatedMinutes: 30, difficulty: 'beginner' } })).topic;
  const second = (await service.createTopic({ uid: 'u1', subjectId: subject.id, input: { title: 'Second', estimatedMinutes: 30, difficulty: 'beginner', prerequisiteTopicIds: [first.id] } })).topic;
  await assert.rejects(() => service.updateTopic({ uid: 'u1', subjectId: subject.id, topicId: first.id, input: { prerequisiteTopicIds: [second.id] } }), (error) => error.code === 'TOPIC_PREREQUISITE_CYCLE');
  const completed = await service.updateTopic({ uid: 'u1', subjectId: subject.id, topicId: first.id, input: { status: 'completed', masteryLevel: 'confident' } }); assert.equal(completed.topic.progressPercent, 100);
});

test('topic activity mapping validates ownership and subject course', async () => {
  const { state, service } = harness(); state.activities.set('u1', [
    { activityId: 'a1', courseId: 'c1', courseName: 'Course 1', lifecycleState: 'active' },
    { activityId: 'a2', courseId: 'c2', courseName: 'Course 2', lifecycleState: 'active' },
  ]);
  const subject = (await service.createSubject({ uid: 'u1', input: { source: 'scele', sourceCourseId: 'c1', displayName: 'Course 1' } })).subject;
  const linked = await service.createTopic({ uid: 'u1', subjectId: subject.id, input: { title: 'Linked', estimatedMinutes: 30, difficulty: 'beginner', linkedActivityIds: ['a1'] } }); assert.deepEqual(linked.topic.linkedActivityIds, ['a1']);
  await assert.rejects(() => service.createTopic({ uid: 'u1', subjectId: subject.id, input: { title: 'Wrong course', estimatedMinutes: 30, difficulty: 'beginner', linkedActivityIds: ['a2'] } }), (error) => error.code === 'INVALID_TOPIC_INPUT');
  await assert.rejects(() => service.createTopic({ uid: 'u1', subjectId: subject.id, input: { title: 'Other user', estimatedMinutes: 30, difficulty: 'beginner', linkedActivityIds: ['missing'] } }), (error) => error.code === 'INVALID_TOPIC_INPUT');
});

test('preferences validate bounds and persist user-specific values', async () => {
  const { service } = harness(); const defaults = await service.getPreferences({ uid: 'u1' }); assert.equal(defaults.preferences.timezone, 'Asia/Jakarta');
  const changed = await service.updatePreferences({ uid: 'u1', input: { ...defaults.preferences, defaultDailyMinutes: 90, availableDays: ['monday'] } }); assert.equal(changed.preferences.defaultDailyMinutes, 90);
  await assert.rejects(() => service.updatePreferences({ uid: 'u1', input: { ...defaults.preferences, minimumSessionMinutes: 60, preferredSessionMinutes: 30 } }), (error) => error.code === 'STUDY_PREFERENCES_INVALID');
});

test('generation is draft-only, stale apply is rejected, and duplicate apply is idempotent', async () => {
  const { state, service } = harness(); const subject = (await service.createSubject({ uid: 'u1', input: { source: 'manual', displayName: 'Custom' } })).subject;
  await service.createTopic({ uid: 'u1', subjectId: subject.id, input: { title: 'Topic', estimatedMinutes: 60, difficulty: 'beginner' } });
  const generated = await service.generatePlanDraft({ uid: 'u1', input: { name: 'Plan', subjectIds: [subject.id], startDate: '2026-07-22', endDate: '2026-07-23', dailyMinutes: 60 } });
  assert.equal(state.plans.size, 0); assert.ok(generated.sessions.length > 0);
  await assert.rejects(() => service.applyPlanDraft({ uid: 'u1', draftId: generated.draft.id, expectedVersion: 2, applyToken: generated.draft.applyToken }), (error) => error.code === 'STUDY_PLAN_DRAFT_VERSION_CONFLICT');
  const applied = await service.applyPlanDraft({ uid: 'u1', draftId: generated.draft.id, expectedVersion: 1, applyToken: generated.draft.applyToken }); assert.equal(state.plans.size, 1);
  const duplicate = await service.applyPlanDraft({ uid: 'u1', draftId: generated.draft.id, expectedVersion: 1, applyToken: generated.draft.applyToken }); assert.equal(duplicate.planId, applied.planId); assert.equal(duplicate.alreadyApplied, true);
  await assert.rejects(() => service.applyPlanDraft({ uid: 'u1', draftId: generated.draft.id, expectedVersion: 1, applyToken: 'wrong-token' }), (error) => error.code === 'STUDY_PLAN_DRAFT_VERSION_CONFLICT');
});

test('expired drafts are rejected and cancellation never writes an authoritative plan', async () => {
  const { state, service } = harness(); const subject = (await service.createSubject({ uid: 'u1', input: { source: 'manual', displayName: 'Custom' } })).subject; await service.createTopic({ uid: 'u1', subjectId: subject.id, input: { title: 'Topic', estimatedMinutes: 30, difficulty: 'beginner' } });
  const generated = await service.generatePlanDraft({ uid: 'u1', input: { subjectIds: [subject.id], startDate: '2026-07-22', endDate: '2026-07-22', dailyMinutes: 30 } }); state.drafts.get(`u1:${generated.draft.id}`).expiresAt = new Date('2026-07-21T00:00:00Z');
  await assert.rejects(() => service.applyPlanDraft({ uid: 'u1', draftId: generated.draft.id, expectedVersion: 1, applyToken: generated.draft.applyToken }), (error) => error.code === 'STUDY_PLAN_DRAFT_EXPIRED');
  const cancelled = await service.cancelPlanDraft({ uid: 'u1', draftId: generated.draft.id }); assert.equal(cancelled.draft.status, 'cancelled'); assert.equal(state.plans.size, 0);
});

test('regeneration preserves completed and manual sessions and replaces only future generated sessions after apply', async () => {
  const { state, service } = harness(); const subject = (await service.createSubject({ uid: 'u1', input: { source: 'manual', displayName: 'Custom' } })).subject; const topic = (await service.createTopic({ uid: 'u1', subjectId: subject.id, input: { title: 'Topic', estimatedMinutes: 120, difficulty: 'beginner' } })).topic;
  const plan = { id: 'plan1', uid: 'u1', name: 'Old', subjectIds: [subject.id], startDate: '2026-07-20', endDate: '2026-07-30', status: 'active' }; state.plans.set('u1:plan1', plan); state.planSessions.set('u1:plan1', [
    { id: 'done', planId: 'plan1', subjectId: subject.id, topicId: topic.id, title: 'Done', scheduledDate: '2026-07-20', plannedMinutes: 30, status: 'completed', sourceReasons: ['catalog_order'] },
    { id: 'manual', planId: 'plan1', subjectId: subject.id, topicId: topic.id, title: 'Manual', scheduledDate: '2026-07-25', plannedMinutes: 30, status: 'planned', sourceReasons: ['manual'] },
    { id: 'future', planId: 'plan1', subjectId: subject.id, topicId: topic.id, title: 'Future', scheduledDate: '2026-07-25', plannedMinutes: 30, status: 'planned', sourceReasons: ['catalog_order'] },
  ]);
  const generated = await service.generatePlanDraft({ uid: 'u1', input: { name: 'New', subjectIds: [subject.id], startDate: '2026-07-22', endDate: '2026-07-24', dailyMinutes: 60, existingPlanId: 'plan1' } }); assert.deepEqual(generated.preservedSessions.map((session) => session.id).sort(), ['done', 'manual']); assert.equal(state.planSessions.get('u1:plan1').find((session) => session.id === 'future').status, 'planned');
  await service.applyPlanDraft({ uid: 'u1', draftId: generated.draft.id, expectedVersion: 1, applyToken: generated.draft.applyToken }); const sessions = state.planSessions.get('u1:plan1'); assert.equal(sessions.find((session) => session.id === 'future').status, 'rescheduled'); assert.equal(sessions.find((session) => session.id === 'manual').status, 'planned'); assert.equal(sessions.find((session) => session.id === 'done').status, 'completed');
});

test('session completion updates authoritative session and topic progress', async () => {
  const { state, service } = harness(); const subject = (await service.createSubject({ uid: 'u1', input: { source: 'manual', displayName: 'Custom' } })).subject; const topic = (await service.createTopic({ uid: 'u1', subjectId: subject.id, input: { title: 'Topic', estimatedMinutes: 30, difficulty: 'beginner' } })).topic; state.plans.set('u1:plan1', { id: 'plan1', uid: 'u1', status: 'active' }); state.planSessions.set('u1:plan1', [{ id: 's1', planId: 'plan1', subjectId: subject.id, topicId: topic.id, scheduledDate: '2026-07-22', plannedMinutes: 30, status: 'planned', sourceReasons: ['catalog_order'] }]);
  await service.updateSession({ uid: 'u1', planId: 'plan1', sessionId: 's1', input: { status: 'completed', actualMinutes: 25 } }); const updated = await service.getSubject({ uid: 'u1', subjectId: subject.id }); assert.equal(updated.topics[0].status, 'completed'); assert.equal(updated.topics[0].progressPercent, 100);
});

test('rescheduling an untouched session does not start its topic', async () => {
  const { state, service } = harness(); const subject = (await service.createSubject({ uid: 'u1', input: { source: 'manual', displayName: 'Custom' } })).subject; const topic = (await service.createTopic({ uid: 'u1', subjectId: subject.id, input: { title: 'Topic', estimatedMinutes: 30, difficulty: 'beginner' } })).topic; state.plans.set('u1:plan1', { id: 'plan1', uid: 'u1', status: 'active' }); state.planSessions.set('u1:plan1', [{ id: 's1', planId: 'plan1', subjectId: subject.id, topicId: topic.id, scheduledDate: '2026-07-22', plannedMinutes: 30, status: 'planned', sourceReasons: ['catalog_order'] }]);
  await service.updateSession({ uid: 'u1', planId: 'plan1', sessionId: 's1', input: { status: 'planned', scheduledDate: '2026-07-23' } }); const updated = await service.getSubject({ uid: 'u1', subjectId: subject.id }); assert.equal(updated.topics[0].status, 'not_started'); assert.equal(updated.topics[0].progressPercent, 0);
});

test('resource recommendations use curated entries then labeled fallback', async () => {
  const { service } = harness(); const known = (await service.createSubject({ uid: 'u1', input: { source: 'manual', displayName: 'Web', catalogSubjectKey: 'web_development' } })).subject; const custom = (await service.createSubject({ uid: 'u1', input: { source: 'manual', displayName: 'Etika' } })).subject;
  assert.ok((await service.getResourceRecommendations({ uid: 'u1', subjectId: known.id })).curated.length > 0);
  const result = await service.getResourceRecommendations({ uid: 'u1', subjectId: custom.id }); assert.equal(result.curated.length, 0); assert.ok(result.fallback.every((entry) => entry.label === 'Pencarian terarah'));
});

test('AUD-08: subject safety limit blocks create while reads remain accessible', async () => {
  const { state, service } = harness(); for (let index = 0; index < 101; index += 1) state.subjects.set(`u1:x${index}`, { id: `x${index}`, uid: 'u1', displayName: `X${index}`, normalizedKey: `x${index}`, source: 'manual', status: 'active' });
  const listed = await service.listSubjects({ uid: 'u1' });
  assert.equal(listed.subjects.length, 101);
  await assert.rejects(() => service.createSubject({ uid: 'u1', input: { source: 'manual', displayName: 'Overflow' } }), (error) => error instanceof StudyError && error.code === 'SUBJECT_LIMIT_REACHED');
});
