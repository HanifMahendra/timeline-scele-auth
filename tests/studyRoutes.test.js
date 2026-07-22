import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createFirebaseAuthMiddleware } from '../src/authMiddleware.js';
import { createSubjectRouter, createStudyRouter } from '../src/study/studyRoutes.js';
import { StudyError } from '../src/study/studyService.js';
import { createHttpErrorMiddleware } from '../src/httpErrorMiddleware.js';

function stub(overrides = {}) {
  const calls = [];
  const method = (name, value = {}) => async (input) => { calls.push({ name, input }); return value; };
  return { calls, service: {
    listSubjects: method('listSubjects', { subjects: [] }), createSubject: method('createSubject', { subject: { id: 's1' } }),
    syncSubjectsFromCourses: method('syncSubjectsFromCourses', { created: [] }), getCatalog() { calls.push({ name: 'getCatalog' }); return { subjects: [] }; },
    getSubject: method('getSubject', { subject: { id: 's1' }, topics: [] }), updateSubject: method('updateSubject', { subject: { id: 's1' } }), archiveSubject: method('archiveSubject', { subject: { id: 's1' } }),
    matchSubject: method('matchSubject', { match: { matchType: 'none' } }), applyCatalog: method('applyCatalog', { createdTopics: [] }),
    listTopics: method('listTopics', { topics: [] }), createTopic: method('createTopic', { topic: { id: 't1' } }), updateTopic: method('updateTopic', { topic: { id: 't1' } }), deleteTopic: method('deleteTopic', { ok: true }),
    getPreferences: method('getPreferences', { preferences: {} }), updatePreferences: method('updatePreferences', { preferences: {} }),
    listPlans: method('listPlans', { plans: [] }), generatePlanDraft: method('generatePlanDraft', { draft: { id: 'd1' }, sessions: [] }),
    getPlanDraft: method('getPlanDraft', { draft: { id: 'd1' }, sessions: [] }), applyPlanDraft: method('applyPlanDraft', { planId: 'p1' }), cancelPlanDraft: method('cancelPlanDraft', { draft: { id: 'd1' } }),
    getPlan: method('getPlan', { plan: { id: 'p1' }, sessions: [] }), updatePlan: method('updatePlan', { plan: { id: 'p1' } }), archivePlan: method('archivePlan', { plan: { id: 'p1' } }), updateSession: method('updateSession', { session: { id: 'x1' } }),
    listResources: method('listResources', { resources: [] }), getResourceRecommendations: method('getResourceRecommendations', { curated: [], fallback: [] }), ...overrides,
  } };
}

async function harness(t, service) {
  const app = express(); app.use(express.json({ limit: '20kb' }));
  const auth = createFirebaseAuthMiddleware(() => ({ async verifyIdToken(token) { if (token === 'valid') return { uid: 'owner' }; throw new Error('invalid'); } }));
  const options = { service, requireFirebaseUser: auth, logger: { error() {} } };
  app.use('/subjects', createSubjectRouter(options)); app.use('/study', createStudyRouter(options)); app.use(createHttpErrorMiddleware({ error() {} }));
  const server = app.listen(0, '127.0.0.1'); await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); }); t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}
function request(base, path, { method = 'GET', token, body } = {}) { return fetch(`${base}${path}`, { method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }); }

test('every subject and study route is protected by Firebase auth', async (t) => {
  const value = stub(); const base = await harness(t, value.service);
  assert.equal((await request(base, '/subjects')).status, 401);
  assert.equal((await request(base, '/study/plans')).status, 401);
  assert.equal(value.calls.length, 0);
});

test('study routes derive UID from token and dispatch bounded resource and draft inputs', async (t) => {
  const value = stub(); const base = await harness(t, value.service); const auth = { token: 'valid' };
  const requests = [
    request(base, '/subjects', auth), request(base, '/subjects', { ...auth, method: 'POST', body: { uid: 'attacker', displayName: 'Manual' } }),
    request(base, '/subjects/sync-from-courses', { ...auth, method: 'POST', body: { semester: '2026' } }), request(base, '/subjects/catalog', auth), request(base, '/subjects/s1', auth),
    request(base, '/subjects/s1', { ...auth, method: 'PATCH', body: { displayName: 'Changed' } }), request(base, '/subjects/s1', { ...auth, method: 'DELETE' }),
    request(base, '/subjects/s1/match-catalog', { ...auth, method: 'POST', body: {} }), request(base, '/subjects/s1/apply-catalog', { ...auth, method: 'POST', body: { catalogSubjectKey: 'algorithms' } }),
    request(base, '/subjects/s1/topics', auth), request(base, '/subjects/s1/topics', { ...auth, method: 'POST', body: { title: 'T' } }), request(base, '/subjects/s1/topics/t1', { ...auth, method: 'PATCH', body: { status: 'completed' } }), request(base, '/subjects/s1/topics/t1', { ...auth, method: 'DELETE' }),
    request(base, '/study/preferences', auth), request(base, '/study/preferences', { ...auth, method: 'PATCH', body: { defaultDailyMinutes: 60 } }), request(base, '/study/plans', auth),
    request(base, '/study/plans/generate', { ...auth, method: 'POST', body: { subjectIds: ['s1'] } }), request(base, '/study/plan-drafts/d1', auth),
    request(base, '/study/plan-drafts/d1/apply', { ...auth, method: 'POST', body: { expectedVersion: 1, applyToken: 'token' } }), request(base, '/study/plan-drafts/d1/cancel', { ...auth, method: 'POST', body: {} }),
    request(base, '/study/plans/p1', auth), request(base, '/study/plans/p1', { ...auth, method: 'PATCH', body: { name: 'P' } }), request(base, '/study/plans/p1', { ...auth, method: 'DELETE' }),
    request(base, '/study/plans/p1/sessions/x1', { ...auth, method: 'PATCH', body: { status: 'completed' } }), request(base, '/study/resources?limit=20', auth), request(base, '/study/resources/recommendations?subjectId=s1&topicId=t1', auth),
  ];
  const responses = await Promise.all(requests); assert.ok(responses.every((response) => response.status >= 200 && response.status < 300));
  assert.ok(value.calls.filter((call) => call.input).every((call) => call.input.uid === 'owner' || call.name === 'listResources'));
  assert.equal(value.calls.find((call) => call.name === 'createSubject').input.input.uid, 'attacker');
  assert.deepEqual(value.calls.find((call) => call.name === 'applyPlanDraft').input, { uid: 'owner', draftId: 'd1', expectedVersion: 1, applyToken: 'token' });
});

test('study route returns structured known errors and sanitizes unknown errors', async (t) => {
  const value = stub({ getSubject: async () => { throw new StudyError('SUBJECT_NOT_FOUND', 'Subject tidak ditemukan.', 404); }, listPlans: async () => { throw new Error('secret token and stack'); } }); const base = await harness(t, value.service);
  const known = await request(base, '/subjects/missing', { token: 'valid' }); assert.equal(known.status, 404); assert.equal((await known.json()).error, 'SUBJECT_NOT_FOUND');
  const unknown = await request(base, '/study/plans', { token: 'valid' }); const body = await unknown.json(); assert.equal(unknown.status, 500); assert.equal(body.error, 'STUDY_SERVICE_ERROR'); assert.equal(JSON.stringify(body).includes('secret'), false);
});
