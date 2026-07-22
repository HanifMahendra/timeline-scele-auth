import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { createFirestoreActivityRepository } from '../../src/activityRepository.js';
import { createActivityService } from '../../src/activityService.js';
import { createFirestoreScrapeCoordinationRepository } from '../../src/scrapeCoordinationRepository.js';
import { createFirestoreScrapeRunRepository } from '../../src/scrapeRunRepository.js';
import { createScrapeService } from '../../src/scrapeService.js';
import { createFirestoreGradebookRepository } from '../../src/grades/gradebookRepository.js';
import { createFirestoreGradeImportRepository } from '../../src/grades/imports/importRepository.js';
import { createFirestoreSubjectRepository } from '../../src/study/subjectRepository.js';
import { createFirestoreTopicRepository } from '../../src/study/topicRepository.js';
import { createFirestorePlanRepository } from '../../src/study/planRepository.js';
import { validateTopicGraph } from '../../src/study/topicGraph.js';

const projectId = process.env.FIREBASE_PROJECT_ID || 'demo-scele-timeline';
const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
if (!emulatorHost) throw new Error('FIRESTORE_EMULATOR_HOST is required for integration tests.');
if (!projectId.startsWith('demo-')) throw new Error('Integration tests require a demo Firebase project.');
const [host, portText] = emulatorHost.split(':');
const port = Number(portText);
if (!host || !Number.isInteger(port)) throw new Error('FIRESTORE_EMULATOR_HOST is invalid.');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const rules = await fs.readFile(path.join(root, 'firestore.rules'), 'utf8');
const testEnvironment = await initializeTestEnvironment({ projectId, firestore: { host, port, rules } });
const adminApp = initializeApp({ projectId }, `phase6-emulator-${Date.now()}`);
const db = getFirestore(adminApp);

test.beforeEach(async () => testEnvironment.clearFirestore());
test.after(async () => { await deleteApp(adminApp); await testEnvironment.cleanup(); });

function activity(overrides = {}) {
  return {
    activityId: '123:assign:456', courseId: '123', course: 'Software Engineering', moduleType: 'assign', type: 'assignment',
    title: 'Final Project', deadlineText: '10 August 2026, 23:59', deadlineISO: '2026-08-10T23:59:00+07:00',
    url: 'https://scele.cs.ui.ac.id/mod/assign/view.php?id=456', urlValid: true, identitySource: 'moodle', contentHash: 'hash-v1',
    ...overrides,
  };
}

test('timeline activity snapshots/history persist per user and retention stays bounded', async () => {
  const repository = createFirestoreActivityRepository(db, { historyRetentionCount: 1 });
  const service = createActivityService({ repository, logger: { warn() {} } });
  const first = await service.processSuccessfulScrape({ uid: 'user-a', currentActivities: [activity()], successfulCourseIds: ['123'], runId: 'run-1', now: new Date('2026-07-20T00:00:00Z') });
  assert.equal(first.persistence.snapshotWriteCount, 1); assert.equal(first.persistence.historyWriteCount, 1);
  await service.processSuccessfulScrape({ uid: 'user-a', currentActivities: [activity({ deadlineISO: '2026-08-11T23:59:00+07:00', contentHash: 'hash-v2' })], successfulCourseIds: ['123'], runId: 'run-2', now: new Date('2026-07-21T00:00:00Z') });
  const stored = await repository.loadAll('user-a'); assert.equal(stored.length, 1); assert.equal(stored[0].version, 2);
  assert.equal((await repository.loadAll('user-b')).length, 0);
  const history = await repository.loadHistory('user-a', '123:assign:456', 10); assert.equal(history.history.length, 1);
});

test('partial scrape preservation leaves existing timeline and activity snapshots untouched', async () => {
  await db.collection('userTimelines').doc('user-a').set({ today: [{ title: 'existing' }], upcoming: [], overdue: [] });
  await db.collection('users').doc('user-a').collection('activities').doc('123:assign:456').set({ ...activity(), uid: 'user-a', lifecycleState: 'active', version: 1 });
  const beforeTimeline = (await db.collection('userTimelines').doc('user-a').get()).data();
  const beforeActivity = (await db.collection('users').doc('user-a').collection('activities').doc('123:assign:456').get()).data();
  let activityCalls = 0; let timelineWrites = 0;
  const scrape = createScrapeService({
    gate: { async acquire() { return async () => {}; } },
    runRepository: createFirestoreScrapeRunRepository(db, { retentionCount: 10 }),
    scrapeCourses: async () => [
      { courseId: '123', name: 'Course A', success: true },
      { courseId: '456', name: 'Course B', success: false, errorCode: 'COURSE_SCRAPE_FAILED' },
    ],
    extractAssignments: () => [activity()],
    activityService: { async processSuccessfulScrape() { activityCalls += 1; } },
    buildTimeline: () => ({ today: [], upcoming: [], overdue: [] }),
    async writeTimeline() { timelineWrites += 1; },
    logger: { info() {}, warn() {}, error() {} },
  });
  const result = await scrape({ uid: 'user-a', storageState: {} });
  assert.equal(result.status, 'partial'); assert.equal(activityCalls, 0); assert.equal(timelineWrites, 0);
  const afterTimeline = (await db.collection('userTimelines').doc('user-a').get()).data();
  const afterActivity = (await db.collection('users').doc('user-a').collection('activities').doc('123:assign:456').get()).data();
  assert.deepEqual(afterTimeline, beforeTimeline); assert.deepEqual(afterActivity, beforeActivity);
});

test('distributed lock, persisted cooldown, and scrape-run retention work through emulator transactions and index', async () => {
  const coordination = createFirestoreScrapeCoordinationRepository(db);
  const first = await coordination.acquire({ uid: 'user-a', ownerId: 'owner-a', nowMs: 1_000, expiresAtMs: 10_000, cooldownUntilMs: 5_000, bypassCooldown: false });
  assert.deepEqual(first, { acquired: true });
  const locked = await coordination.acquire({ uid: 'user-a', ownerId: 'owner-b', nowMs: 2_000, expiresAtMs: 11_000, cooldownUntilMs: 6_000, bypassCooldown: false });
  assert.equal(locked.reason, 'lock');
  assert.equal(await coordination.release({ uid: 'user-a', ownerId: 'owner-a', completedAtMs: 2_500 }), true);
  const cooldown = await coordination.acquire({ uid: 'user-a', ownerId: 'owner-b', nowMs: 3_000, expiresAtMs: 12_000, cooldownUntilMs: 7_000, bypassCooldown: false });
  assert.equal(cooldown.reason, 'cooldown');

  const runs = createFirestoreScrapeRunRepository(db, { retentionCount: 1, cleanupMaxDeletes: 10 });
  for (let index = 0; index < 3; index += 1) {
    await db.collection('scrapeRuns').doc(`run-${index}`).set({ uid: 'user-a', status: 'success', startedAt: Timestamp.fromMillis(index + 1) });
  }
  assert.equal(await runs.cleanup('user-a'), 2);
  assert.equal((await db.collection('scrapeRuns').where('uid', '==', 'user-a').get()).size, 1);
});

test('grade CRUD hierarchy and deterministic imported entities are admin-only and UID-scoped', async () => {
  const repository = createFirestoreGradebookRepository(db);
  const gradebook = await repository.createGradebook('user-a', { courseName: 'Smoke Grade', gradingScale: 'percentage', status: 'active' });
  const category = await repository.createCategory('user-a', gradebook.id, { name: 'Assignments', status: 'active' });
  await repository.createComponent('user-a', gradebook.id, { name: 'Task 1', categoryId: category.id, status: 'active' });
  await repository.createScenario('user-a', gradebook.id, { name: 'Target', assumptions: [], status: 'active' });
  assert.equal((await repository.loadBundle('user-a', gradebook.id, { categories: 10, components: 10, scenarios: 10 })).components.length, 1);
  assert.equal(await repository.getGradebook('user-b', gradebook.id), null);
  const plan = { categories: [], components: [{ id: 'import_component_fixed', data: { name: 'Imported', status: 'active' }, importSource: { draftId: 'draft-fixed' } }] };
  await repository.commitImportedEntities('user-a', gradebook.id, plan);
  await repository.commitImportedEntities('user-a', gradebook.id, plan);
  assert.equal((await db.collection('users').doc('user-a').collection('gradebooks').doc(gradebook.id).collection('components').where('id', '==', 'import_component_fixed').get()).size, 1);
});

test('import draft rows, status transaction, and committed replay persist idempotently', async () => {
  const imports = createFirestoreGradeImportRepository(db);
  const draft = await imports.createDraft('user-a', 'grade-1', {
    status: 'ready_for_review', version: 1, commitToken: 'token-fixed', expiresAt: new Date('2026-08-01T00:00:00Z'), summary: {},
  }, [{ rowId: 'sheet_000001', action: 'create', validationStatus: 'valid' }]);
  assert.equal((await imports.listAllRows('user-a', 'grade-1', draft.id, 10)).length, 1);
  const locked = await imports.lockDraftForCommit('user-a', 'grade-1', draft.id, { expectedVersion: 1, commitToken: 'token-fixed', now: new Date('2026-07-20T00:00:00Z') });
  assert.equal(locked.replay, false); assert.equal(locked.draft.status, 'committing');
  await imports.updateDraft('user-a', 'grade-1', draft.id, { status: 'committed', commitExpectedVersion: 1, committedComponentIds: ['component-fixed'] });
  const replay = await imports.lockDraftForCommit('user-a', 'grade-1', draft.id, { expectedVersion: 1, commitToken: 'token-fixed', now: new Date('2026-07-20T00:00:00Z') });
  assert.equal(replay.replay, true); assert.deepEqual(replay.draft.committedComponentIds, ['component-fixed']);
});

test('study subject/topic DAG and draft/apply session persistence remain UID-scoped', async () => {
  const subjects = createFirestoreSubjectRepository(db); const topics = createFirestoreTopicRepository(db); const plans = createFirestorePlanRepository(db);
  const subject = await subjects.createSubject('user-a', { displayName: 'Algorithms', normalizedKey: 'algorithms', source: 'manual', status: 'active' });
  const first = await topics.createTopic('user-a', subject.id, { title: 'Graphs', prerequisiteTopicIds: [], order: 1, status: 'not_started' }, 'topic_graphs');
  await topics.createTopic('user-a', subject.id, { title: 'Shortest Path', prerequisiteTopicIds: [first.id], order: 2, status: 'not_started' }, 'topic_shortest');
  const graph = validateTopicGraph(await topics.listTopics('user-a', subject.id, 10), subject.id); assert.equal(graph.valid, true);
  assert.equal(await subjects.getSubject('user-b', subject.id), null);
  const created = await plans.createDraft('user-a', { status: 'draft', version: 1, applyToken: 'apply-fixed' }, [{ subjectId: subject.id, topicId: first.id, scheduledDate: '2026-07-23', plannedMinutes: 30 }]);
  const applied = await plans.applyDraft('user-a', { draft: created.draft, plan: { id: `plan_${created.draft.id}`, status: 'active' }, sessions: created.sessions });
  assert.equal(applied.outcome, 'applied'); assert.equal((await plans.listPlanSessions('user-a', applied.planId, 10)).length, 1);
  assert.equal((await plans.applyDraft('user-a', { draft: created.draft, plan: { id: applied.planId, status: 'active' }, sessions: created.sessions })).outcome, 'already_applied');
});

test('rules allow only own timeline/activity reads and deny all server-only/unknown paths', async () => {
  const paths = {
    timeline: 'userTimelines/user-a', activity: 'users/user-a/activities/activity-1', history: 'users/user-a/activities/activity-1/history/history-1',
    session: 'sceleSessions/user-a', grade: 'users/user-a/gradebooks/grade-1', importDraft: 'users/user-a/gradebooks/grade-1/importDrafts/draft-1',
    subject: 'users/user-a/subjects/subject-1', plan: 'users/user-a/studyPlans/plan-1', lock: 'scrapeLocks/user-a', control: 'scrapeControls/user-a', unknown: 'unknown/doc-1',
  };
  await Promise.all(Object.entries(paths).map(([name, documentPath]) => db.doc(documentPath).set({ name })));
  const own = testEnvironment.authenticatedContext('user-a').firestore();
  const other = testEnvironment.authenticatedContext('user-b').firestore();
  await assertSucceeds(getDoc(doc(own, paths.timeline))); await assertFails(getDoc(doc(other, paths.timeline)));
  await assertSucceeds(getDoc(doc(own, paths.activity))); await assertSucceeds(getDoc(doc(own, paths.history))); await assertFails(getDoc(doc(other, paths.activity)));
  for (const documentPath of [paths.session, paths.grade, paths.importDraft, paths.subject, paths.plan, paths.lock, paths.control, paths.unknown]) {
    await assertFails(getDoc(doc(own, documentPath)));
    await assertFails(setDoc(doc(own, documentPath), { attack: true }));
  }
  await assertFails(setDoc(doc(own, paths.timeline), { attack: true }));
});
