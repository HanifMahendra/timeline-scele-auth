import test from 'node:test';
import assert from 'node:assert/strict';
import {
  InMemoryScrapeGate,
  ScrapeControlError,
} from '../src/scrapeControl.js';
import { createScrapeService } from '../src/scrapeService.js';
import { sceleSessionExpiredError } from '../src/scrapeScele.js';

function successfulCourse(courseId = '1') {
  return {
    courseId,
    name: `Course ${courseId}`,
    url: `https://scele.cs.ui.ac.id/course/view.php?id=${courseId}`,
    html: '<html></html>',
    success: true,
  };
}

function failedCourse(courseId = '2', error = 'Course navigation failed.') {
  return {
    courseId,
    name: `Course ${courseId}`,
    url: `https://scele.cs.ui.ac.id/course/view.php?id=${courseId}`,
    html: '',
    success: false,
    errorCode: 'COURSE_SCRAPE_FAILED',
    error,
  };
}

function assignment(courseId = '1') {
  return {
    activityId: `${courseId}:assign:10`,
    courseId,
    moduleType: 'assign',
    identitySource: 'moodle',
    contentHash: 'hash',
    title: 'Assignment',
    type: 'assignment',
    course: `Course ${courseId}`,
    deadlineText: '8 May 2026, 23:59',
    deadlineISO: '2026-05-08T23:59:00+07:00',
    url: 'https://scele.cs.ui.ac.id/mod/assign/view.php?id=10',
    urlValid: true,
    rawText: '',
  };
}

function createHarness({
  scrapeCourses,
  extractAssignments = (courses) => courses.map((course) => assignment(course.courseId)),
  activityService,
  cooldownSeconds = 60,
  now = () => 1_000,
  cleanupError,
  gate: suppliedGate,
} = {}) {
  let nextRunId = 1;
  const startedRuns = [];
  const completedRuns = [];
  const writes = [];
  const runRepository = {
    async start(uid) {
      const runId = `run-${nextRunId++}`;
      startedRuns.push({ runId, uid });
      return runId;
    },
    async complete(runId, result) {
      completedRuns.push({ runId, ...result });
    },
    async cleanup() {
      if (cleanupError) throw cleanupError;
    },
  };
  const gate =
    suppliedGate || new InMemoryScrapeGate({ cooldownSeconds, now });
  const service = createScrapeService({
    gate,
    runRepository,
    scrapeCourses: scrapeCourses || (async () => [successfulCourse()]),
    extractAssignments,
    activityService,
    buildTimeline: (items) => ({
      today: [],
      upcoming: items,
      overdue: [],
      updatedAt: '2026-05-01T00:00:00.000Z',
    }),
    async writeTimeline(value) {
      writes.push(value);
    },
  });

  return { service, startedRuns, completedRuns, writes };
}

test('all courses succeed and publish a backward-compatible timeline', async () => {
  const harness = createHarness();
  const result = await harness.service({
    uid: 'user-1',
    storageState: { cookies: [{ value: 'secret-cookie' }] },
    bypassCooldown: true,
  });

  assert.equal(result.status, 'success');
  assert.equal(result.timelineWritten, true);
  assert.equal(harness.writes.length, 1);
  assert.deepEqual(Object.keys(harness.writes[0].timeline).sort(), [
    'overdue',
    'today',
    'upcoming',
    'updatedAt',
  ]);
  assert.equal(harness.completedRuns[0].status, 'success');
  assert.equal(harness.completedRuns[0].timelineWritten, true);
  assert.doesNotMatch(JSON.stringify({ result, runs: harness.completedRuns }), /secret-cookie/);
});

test('partial scrape preserves the previous timeline', async () => {
  const harness = createHarness({
    scrapeCourses: async () => [successfulCourse('1'), failedCourse('2')],
  });
  const result = await harness.service({
    uid: 'user-1',
    storageState: {},
    bypassCooldown: true,
  });

  assert.equal(result.status, 'partial');
  assert.equal(result.timelineWritten, false);
  assert.equal(harness.writes.length, 0);
  assert.equal(harness.completedRuns[0].previousTimelinePreserved, true);
  assert.equal(harness.completedRuns[0].successfulCourseCount, 1);
  assert.equal(harness.completedRuns[0].failedCourseCount, 1);
});

test('all failed courses preserve the previous timeline', async () => {
  const harness = createHarness({
    scrapeCourses: async () => [failedCourse('1'), failedCourse('2')],
  });
  const result = await harness.service({
    uid: 'user-1',
    storageState: {},
    bypassCooldown: true,
  });

  assert.equal(result.status, 'failed');
  assert.equal(result.error, 'ALL_COURSES_FAILED');
  assert.equal(harness.writes.length, 0);
  assert.equal(harness.completedRuns[0].status, 'failed');
  assert.equal(harness.completedRuns[0].previousTimelinePreserved, true);
});

test('no discovered courses is a safe failure', async () => {
  const harness = createHarness({ scrapeCourses: async () => [] });
  const result = await harness.service({
    uid: 'user-1',
    storageState: {},
    bypassCooldown: true,
  });

  assert.equal(result.status, 'failed');
  assert.equal(result.error, 'NO_COURSES_FOUND');
  assert.equal(harness.writes.length, 0);
  assert.equal(harness.completedRuns[0].status, 'failed');
});

test('zero extracted activities preserves the previous timeline', async () => {
  const harness = createHarness({ extractAssignments: () => [] });
  const result = await harness.service({
    uid: 'user-1',
    storageState: {},
    bypassCooldown: true,
  });

  assert.equal(result.status, 'failed');
  assert.equal(result.error, 'NO_TASKS_EXTRACTED');
  assert.equal(harness.writes.length, 0);
  assert.equal(harness.completedRuns[0].previousTimelinePreserved, true);
});

test('handled exception closes the scrape run and sanitizes sensitive details', async () => {
  const harness = createHarness({
    scrapeCourses: async () => {
      throw new Error(
        'cookie=secret-cookie password=hunter2 token=abc https://scele.cs.ui.ac.id/private'
      );
    },
  });
  const result = await harness.service({
    uid: 'user-1',
    storageState: { cookies: [{ value: 'secret-cookie' }] },
    bypassCooldown: true,
  });

  assert.equal(result.status, 'failed');
  assert.equal(harness.completedRuns.length, 1);
  assert.equal(harness.completedRuns[0].status, 'failed');
  const serialized = JSON.stringify({ result, runs: harness.completedRuns });
  assert.doesNotMatch(serialized, /secret-cookie|hunter2|https:\/\/scele/);
});

test('concurrent scrape for the same UID is rejected with 409', async () => {
  let signalStarted;
  const started = new Promise((resolve) => {
    signalStarted = resolve;
  });
  let finishScrape;
  const waitingScrape = new Promise((resolve) => {
    finishScrape = resolve;
  });
  const harness = createHarness({
    scrapeCourses: async () => {
      signalStarted();
      await waitingScrape;
      return [successfulCourse()];
    },
  });

  const first = harness.service({
    uid: 'user-1',
    storageState: {},
    bypassCooldown: true,
  });
  await started;

  await assert.rejects(
    () =>
      harness.service({
        uid: 'user-1',
        storageState: {},
        bypassCooldown: true,
      }),
    (error) =>
      error instanceof ScrapeControlError &&
      error.code === 'SCRAPE_ALREADY_RUNNING' &&
      error.statusCode === 409
  );

  finishScrape();
  await first;
});

test('cooldown rejects rapid repeat scrape with 429 and permits it later', async () => {
  let nowMs = 1_000;
  const harness = createHarness({ now: () => nowMs });

  await harness.service({ uid: 'user-1', storageState: {} });
  await assert.rejects(
    () => harness.service({ uid: 'user-1', storageState: {} }),
    (error) =>
      error instanceof ScrapeControlError &&
      error.code === 'SCRAPE_COOLDOWN' &&
      error.statusCode === 429 &&
      error.retryAfterSeconds === 60
  );

  nowMs += 61_000;
  const result = await harness.service({ uid: 'user-1', storageState: {} });
  assert.equal(result.status, 'success');
});

test('different UIDs can scrape independently', async () => {
  let starts = 0;
  let releaseBoth;
  const wait = new Promise((resolve) => {
    releaseBoth = resolve;
  });
  const bothStarted = new Promise((resolve) => {
    const timer = setInterval(() => {
      if (starts === 2) {
        clearInterval(timer);
        resolve();
      }
    }, 1);
  });
  const harness = createHarness({
    scrapeCourses: async () => {
      starts += 1;
      await wait;
      return [successfulCourse()];
    },
  });

  const first = harness.service({ uid: 'user-1', storageState: {}, bypassCooldown: true });
  const second = harness.service({ uid: 'user-2', storageState: {}, bypassCooldown: true });
  await bothStarted;
  assert.equal(starts, 2);
  releaseBoth();

  const results = await Promise.all([first, second]);
  assert.deepEqual(results.map((result) => result.status), ['success', 'success']);
});

test('activity persistence runs before timeline write and enriches the projection', async () => {
  const order = [];
  const harness = createHarness({
    activityService: {
      async processSuccessfulScrape({ currentActivities }) {
        order.push('activities');
        return {
          projectionActivities: currentActivities.map((item) => ({
            ...item,
            changeState: 'changed',
            lifecycleState: 'active',
            previousDeadlineISO: '2026-05-07T23:59:00+07:00',
            version: 2,
          })),
          summary: {
            new: 0,
            unchanged: 0,
            changed: 1,
            missing: 0,
            reappeared: 0,
          },
          isBootstrapRun: false,
        };
      },
    },
  });
  const originalWrite = harness.writes.push.bind(harness.writes);
  harness.writes.push = (...values) => {
    order.push('timeline');
    return originalWrite(...values);
  };

  const result = await harness.service({
    uid: 'user-1',
    storageState: {},
    bypassCooldown: true,
  });

  assert.deepEqual(order, ['activities', 'timeline']);
  assert.equal(harness.writes[0].timeline.upcoming[0].changeState, 'changed');
  assert.equal(result.activityDiff.changed, 1);
  assert.equal(harness.completedRuns[0].activityDiff.changed, 1);
});

test('activity persistence failure prevents timeline write and fails the run', async () => {
  const harness = createHarness({
    activityService: {
      async processSuccessfulScrape() {
        throw new Error('activity batch failed');
      },
    },
  });

  const result = await harness.service({
    uid: 'user-1',
    storageState: {},
    bypassCooldown: true,
  });

  assert.equal(result.status, 'failed');
  assert.equal(result.error, 'ACTIVITY_PERSISTENCE_FAILED');
  assert.equal(harness.writes.length, 0);
  assert.equal(harness.completedRuns[0].status, 'failed');
  assert.equal(harness.completedRuns[0].timelineWritten, false);
});

test('partial scrape never invokes activity persistence', async () => {
  let activityCalls = 0;
  const harness = createHarness({
    scrapeCourses: async () => [successfulCourse('1'), failedCourse('2')],
    activityService: {
      async processSuccessfulScrape() {
        activityCalls += 1;
      },
    },
  });
  const result = await harness.service({
    uid: 'user-1',
    storageState: {},
    bypassCooldown: true,
  });
  assert.equal(result.status, 'partial');
  assert.equal(activityCalls, 0);
});

test('scrape-run retention failure is best-effort', async () => {
  const harness = createHarness({
    cleanupError: new Error('retention unavailable'),
  });
  const result = await harness.service({
    uid: 'user-1',
    storageState: {},
    bypassCooldown: true,
  });
  assert.equal(result.status, 'success');
  assert.equal(harness.writes.length, 1);
});

test('handled pipeline failure releases an asynchronous distributed lease', async () => {
  let releases = 0;
  const harness = createHarness({
    scrapeCourses: async () => {
      throw new Error('scrape failed');
    },
    gate: {
      async acquire() {
        return {
          async release() {
            releases += 1;
            return true;
          },
        };
      },
    },
  });
  const result = await harness.service({
    uid: 'user-1',
    storageState: {},
    bypassCooldown: true,
  });
  assert.equal(result.status, 'failed');
  assert.equal(releases, 1);
});

test('expired SCELE session is reported with a dedicated code so the user can re-login', async () => {
  const harness = createHarness({
    scrapeCourses: async () => { throw sceleSessionExpiredError(); },
  });
  const result = await harness.service({ uid: 'user-1', storageState: {}, bypassCooldown: true });

  assert.equal(result.status, 'failed');
  assert.equal(result.error, 'SCELE_SESSION_EXPIRED');
  assert.equal(harness.writes.length, 0);
});
