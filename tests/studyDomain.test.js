import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSubjectName } from '../src/study/subjectNormalizer.js';
import { matchSubjectToCatalog } from '../src/study/subjectMatcher.js';
import { validateTopicGraph } from '../src/study/topicGraph.js';
import { calculateStudyPriority } from '../src/study/priorityCalculator.js';
import { generateStudyPlan, dateInTimezone } from '../src/study/planGenerator.js';
import { buildDirectedSearchLinks } from '../src/study/directedSearch.js';
import { validateResourceCatalog, validateResourceUrl } from '../src/study/resourceValidator.js';
import { RESOURCE_CATALOG } from '../src/study/resourceCatalog.js';
import { recommendResources } from '../src/study/resourceRecommender.js';

test('subject normalization handles casing, whitespace, Unicode, class, and semester suffixes conservatively', () => {
  assert.deepEqual(normalizeSubjectName('  DASAR–DASAR   Pemrograman  '), { normalizedKey: 'dasar_dasar_pemrograman', tokens: ['dasar', 'dasar', 'pemrograman'], removedTokens: [] });
  assert.equal(normalizeSubjectName('Statístika - Kelas A').normalizedKey, 'statistika');
  assert.equal(normalizeSubjectName('Basis Data (Semester Genap 2025/2026)').normalizedKey, 'basis_data');
  assert.equal(normalizeSubjectName('DDP 2').normalizedKey, 'ddp_2');
});

test('subject matcher supports exact and alias matches', () => {
  assert.deepEqual(matchSubjectToCatalog({ displayName: 'Basis Data' }).matchType, 'exact');
  const alias = matchSubjectToCatalog({ displayName: 'Pemrograman Dasar II' });
  assert.equal(alias.matchType, 'alias');
  assert.equal(alias.catalogSubjectKey, 'programming_fundamentals');
});

test('ambiguous or unrelated subject is never auto-assigned', () => {
  const ambiguous = matchSubjectToCatalog({ displayName: 'Pemrograman' });
  assert.equal(ambiguous.catalogSubjectKey, undefined);
  assert.equal(ambiguous.confidence, 'low');
  assert.equal(matchSubjectToCatalog({ displayName: 'Etika Profesi' }).matchType, 'none');
});

test('topic graph accepts same-subject DAG and returns prerequisite-first ordering', () => {
  const graph = validateTopicGraph([
    { id: 'b', subjectId: 's', order: 20, prerequisiteTopicIds: ['a'] },
    { id: 'a', subjectId: 's', order: 10, prerequisiteTopicIds: [] },
  ], 's');
  assert.equal(graph.valid, true);
  assert.deepEqual(graph.order, ['a', 'b']);
});

test('topic graph rejects self, indirect, and cross-subject prerequisites', () => {
  assert.equal(validateTopicGraph([{ id: 'a', subjectId: 's', prerequisiteTopicIds: ['a'] }], 's').valid, false);
  assert.equal(validateTopicGraph([
    { id: 'a', subjectId: 's', prerequisiteTopicIds: ['b'] },
    { id: 'b', subjectId: 's', prerequisiteTopicIds: ['a'] },
  ], 's').issues.some((issue) => issue.code === 'PREREQUISITE_CYCLE'), true);
  assert.equal(validateTopicGraph([
    { id: 'a', subjectId: 's', prerequisiteTopicIds: ['b'] },
    { id: 'b', subjectId: 'other', prerequisiteTopicIds: [] },
  ], 's').issues.some((issue) => issue.code === 'CROSS_SUBJECT_PREREQUISITE'), true);
});

test('priority formula is explainable for deadline, grade weight, gap, and override', () => {
  const result = calculateStudyPriority({ daysUntilDeadline: 1, gradeComponentWeight: 30, gradeComponentPending: true, currentGrade: 50, targetGrade: 80, prerequisiteBlocked: true, userPriorityOverride: 50 });
  assert.equal(result.breakdown.gradeWeight, 25);
  assert.equal(result.breakdown.targetGap, 20);
  assert.equal(result.breakdown.prerequisite, 10);
  assert.equal(result.breakdown.manualOverride, 10);
  assert.equal(result.score, 100);
  assert.ok(result.reasons.length >= 4);
});

test('priority works without gradebook and never treats unknown weight as zero', () => {
  const noGrade = calculateStudyPriority({ daysUntilDeadline: 7 });
  assert.equal(noGrade.breakdown.gradeWeight, 0);
  assert.ok(noGrade.score > 0);
  const unknown = calculateStudyPriority({ gradeComponentPending: true });
  assert.equal(unknown.breakdown.gradeWeight, 0);
  assert.ok(unknown.warnings.includes('GRADE_WEIGHT_UNKNOWN'));
});

const preferences = {
  timezone: 'Asia/Jakarta', defaultDailyMinutes: 60,
  availableDays: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'],
  preferredSessionMinutes: 30, minimumSessionMinutes: 15, maximumSessionMinutes: 45,
  preferredTimeBlocks: [], includeWeekends: false, planningHorizonDays: 14, difficultyPreference: 'balanced',
};
const subjects = [{ id: 's1', sourceCourseId: 'c1', displayName: 'Algoritma' }];
function topic(id, minutes, extra = {}) { return { id, subjectId: 's1', title: id, estimatedMinutes: minutes, order: 10, prerequisiteTopicIds: [], difficulty: 'beginner', status: 'not_started', ...extra }; }

test('plan generator respects daily capacity, weekend/unavailable days, and topic splitting', () => {
  const result = generateStudyPlan({ subjects, topics: [topic('t1', 130)], preferences, activities: [], gradebooks: [], startDate: '2026-07-24', endDate: '2026-07-27', now: new Date('2026-07-22T00:00:00Z') });
  assert.deepEqual([...new Set(result.sessions.map((session) => session.scheduledDate))], ['2026-07-24', '2026-07-27']);
  assert.equal(result.sessions.filter((session) => session.scheduledDate === '2026-07-24').reduce((sum, session) => sum + session.plannedMinutes, 0), 60);
  assert.ok(result.sessions.every((session) => session.plannedMinutes <= 45));
  assert.equal(result.summary.unscheduledMinutes, 10);
});

test('plan generator preserves prerequisite order and excludes completed topics', () => {
  const result = generateStudyPlan({ subjects, topics: [topic('completed', 30, { status: 'completed' }), topic('second', 30, { order: 20, prerequisiteTopicIds: ['first'] }), topic('first', 30)], preferences, activities: [], gradebooks: [], startDate: '2026-07-22', endDate: '2026-07-22', now: new Date('2026-07-22T00:00:00Z') });
  assert.deepEqual(result.sessions.map((session) => session.topicId), ['first', 'second']);
  assert.equal(result.sessions.some((session) => session.topicId === 'completed'), false);
});

test('plan generator leaves exact unscheduled remainder without premature rounding', () => {
  const result = generateStudyPlan({ subjects, topics: [topic('t1', 100)], preferences: { ...preferences, defaultDailyMinutes: 33, preferredSessionMinutes: 20, maximumSessionMinutes: 20 }, activities: [], gradebooks: [], startDate: '2026-07-22', endDate: '2026-07-22', now: new Date('2026-07-22T00:00:00Z') });
  assert.equal(result.summary.totalScheduledMinutes, 20);
  assert.equal(result.unscheduledTopics[0].remainingMinutes, 80);
  assert.ok(result.warnings.some((warning) => warning.code === 'INSUFFICIENT_CAPACITY'));
});

test('plan generator includes deadline and grade signals while warning on overdue', () => {
  const result = generateStudyPlan({ subjects: [{ ...subjects[0], sourceGradebookId: 'g1' }], topics: [topic('t1', 30)], preferences, activities: [{ activityId: 'a1', courseId: 'c1', deadlineISO: '2026-07-21T12:00:00Z', lifecycleState: 'active' }], gradebooks: [{ gradebook: { id: 'g1', targetScore: 80 }, result: { currentAverageOnGradedWeight: 50 }, components: [{ id: 'x', scoreStatus: 'pending', weightMode: 'fixed', weight: 20 }] }], startDate: '2026-07-22', endDate: '2026-07-22', now: new Date('2026-07-22T00:00:00Z') });
  assert.ok(result.sessions[0].sourceReasons.includes('upcoming_deadline'));
  assert.ok(result.sessions[0].sourceReasons.includes('high_weight_component'));
  assert.ok(result.warnings.some((warning) => warning.code === 'DEADLINE_ALREADY_PASSED'));
});

test('explicit topic mappings narrow deadline and grade-component signals', () => {
  const mappedTopic = topic('t1', 30, { linkedActivityIds: ['later'], linkedGradeComponentIds: ['mapped'] });
  const result = generateStudyPlan({ subjects: [{ ...subjects[0], sourceGradebookId: 'g1' }], topics: [mappedTopic], preferences, activities: [
    { activityId: 'soon', courseId: 'c1', deadlineISO: '2026-07-23T00:00:00Z', lifecycleState: 'active' },
    { activityId: 'later', courseId: 'c1', deadlineISO: '2026-08-02T00:00:00Z', lifecycleState: 'active' },
  ], gradebooks: [{ gradebook: { id: 'g1', targetScore: 80 }, result: { currentAverageOnGradedWeight: 70 }, components: [
    { id: 'other', scoreStatus: 'pending', weightMode: 'fixed', weight: 30 },
    { id: 'mapped', scoreStatus: 'pending', weightMode: 'fixed', weight: 5 },
  ] }], startDate: '2026-07-22', endDate: '2026-07-22', now: new Date('2026-07-22T00:00:00Z') });
  assert.deepEqual(result.sessions[0].linkedActivityIds, ['later']);
  assert.deepEqual(result.sessions[0].linkedGradeComponentIds, ['mapped']);
  assert.ok(result.sessions[0].priorityBreakdown.gradeWeight < 10);
});

test('timezone date boundary uses the configured IANA timezone', () => {
  assert.equal(dateInTimezone(new Date('2026-07-21T18:30:00Z'), 'Asia/Jakarta'), '2026-07-22');
});

test('trusted URL validation accepts exact/subdomain and rejects unsafe variants', () => {
  assert.equal(validateResourceUrl('https://docs.python.org/3/tutorial/').valid, true);
  assert.equal(validateResourceUrl('https://sub.geeksforgeeks.org/path').valid, true);
  for (const url of ['https://geeksforgeeks.org.evil.test/x', 'http://docs.python.org/3/', 'https://user:pass@docs.python.org/3/', 'https://localhost/x', 'https://127.0.0.1/x', 'javascript:alert(1)', 'not a url']) assert.equal(validateResourceUrl(url).valid, false, url);
  assert.equal(validateResourceCatalog(RESOURCE_CATALOG).valid, true);
  assert.equal(validateResourceCatalog([{ ...RESOURCE_CATALOG[0], url: 'https://evil.test' }]).valid, false);
});

test('directed fallback URL is encoded and excludes unrelated sensitive fields', () => {
  const links = buildDirectedSearchLinks({ topicTitle: 'Binary search & proof', subjectName: 'Algorithms', preferredProviders: ['geeksforgeeks', 'youtube'], userName: 'secret', currentGrade: 12 });
  assert.equal(links.length, 2);
  assert.ok(links[0].url.includes('%20'));
  assert.equal(links.some((link) => link.url.includes(' ')), false);
  assert.equal(links.some((link) => link.url.includes('secret') || link.url.includes('12')), false);
});

test('resource recommendation distinguishes curated resources and fallback search', () => {
  const curated = recommendResources({ subject: { catalogSubjectKey: 'web_development', displayName: 'Web' }, topic: { catalogTopicKey: 'web_html_css', title: 'HTML' } });
  assert.ok(curated.curated.length > 0);
  assert.ok(curated.curated.every((entry) => entry.label === 'Terkurasi'));
  const fallback = recommendResources({ subject: { displayName: 'Etika Profesi' }, topic: { title: 'Kode etik' } });
  assert.equal(fallback.curated.length, 0);
  assert.ok(fallback.fallback.every((entry) => entry.label === 'Pencarian terarah' && entry.isFallback));
});
