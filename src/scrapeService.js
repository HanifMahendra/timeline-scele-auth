import { buildCourseRunResults, sanitizeErrorMessage } from './scrapeRunData.js';
import { uidReference } from './observability.js';
import { attachSubmissionStatuses } from './submissionStatus.js';

class ScrapePipelineError extends Error {
  constructor(code, cause) {
    super(sanitizeErrorMessage(cause));
    this.name = 'ScrapePipelineError';
    this.code = code;
  }
}

function summarizeResults(scrapeResults) {
  const discoveredCourseCount = scrapeResults.length;
  const successfulCourseCount = scrapeResults.filter((result) => result.success).length;
  return {
    discoveredCourseCount,
    successfulCourseCount,
    failedCourseCount: discoveredCourseCount - successfulCourseCount,
  };
}

export function createScrapeService({
  gate,
  runRepository,
  scrapeCourses,
  extractAssignments,
  activityService,
  buildTimeline,
  writeTimeline,
  syncGrades,
  logger = {},
}) {
  return async function scrapeForUser({
    uid,
    storageState,
    bypassCooldown = false,
    now,
    signal,
  }) {
    const startedAtMs = Date.now();
    const acquiredLease = await gate.acquire(uid, { bypassCooldown });
    const release =
      typeof acquiredLease === 'function'
        ? acquiredLease
        : acquiredLease.release.bind(acquiredLease);
    let runId;
    let runClosed = false;
    let failureContext = {
      discoveredCourseCount: 0,
      successfulCourseCount: 0,
      failedCourseCount: 0,
      courseResults: [],
      taskCount: 0,
    };

    const closeRun = async (result) => {
      await runRepository.complete(runId, result);
      runClosed = true;
      logger.info?.('scrape_run_completed', {
        runId,
        uidRef: uidReference(uid),
        status: result.status,
        discoveredCourseCount: result.discoveredCourseCount,
        successfulCourseCount: result.successfulCourseCount,
        failedCourseCount: result.failedCourseCount,
        taskCount: result.taskCount,
        timelineWritten: result.timelineWritten,
        durationMs: Date.now() - startedAtMs,
      });
      try {
        await runRepository.cleanup?.(uid);
      } catch (error) {
        logger.warn?.('scrape_run_retention_failed', {
          runId,
          error: sanitizeErrorMessage(error),
        });
      }
    };

    try {
      runId = await runRepository.start(uid);

      try {
        const scrapeResults = await scrapeCourses(storageState, { signal });
        const counts = summarizeResults(scrapeResults);
        failureContext = {
          ...failureContext,
          ...counts,
        };

        if (counts.discoveredCourseCount === 0) {
          const runResult = {
            status: 'failed',
            ...counts,
            courseResults: [],
            taskCount: 0,
            timelineWritten: false,
            previousTimelinePreserved: true,
            errorCode: 'NO_COURSES_FOUND',
            errorMessage: 'No SCELE courses were discovered.',
          };
          await closeRun(runResult);
          return {
            status: 'failed',
            runId,
            timelineWritten: false,
            error: 'NO_COURSES_FOUND',
            message: runResult.errorMessage,
          };
        }

        const successfulResults = scrapeResults.filter((result) => result.success);
        const extractedAssignments =
          successfulResults.length > 0 ? extractAssignments(successfulResults) : [];
        const assignments = attachSubmissionStatuses(extractedAssignments, successfulResults);
        const courseResults = buildCourseRunResults(scrapeResults, assignments);
        failureContext = {
          ...counts,
          courseResults,
          taskCount: assignments.length,
        };

        if (counts.failedCourseCount > 0) {
          const status = counts.successfulCourseCount > 0 ? 'partial' : 'failed';
          const runResult = {
            status,
            ...counts,
            courseResults,
            taskCount: assignments.length,
            timelineWritten: false,
            previousTimelinePreserved: true,
          };
          await closeRun(runResult);

          if (status === 'partial') {
            return {
              status,
              runId,
              timelineWritten: false,
              successfulCourseCount: counts.successfulCourseCount,
              failedCourseCount: counts.failedCourseCount,
              message: 'Partial scrape results were not published; the previous timeline was preserved.',
            };
          }
          return {
            status,
            runId,
            timelineWritten: false,
            error: 'ALL_COURSES_FAILED',
            message: 'All discovered SCELE courses failed to scrape.',
          };
        }

        if (assignments.length === 0) {
          const runResult = {
            status: 'failed',
            ...counts,
            courseResults,
            taskCount: 0,
            timelineWritten: false,
            previousTimelinePreserved: true,
            errorCode: 'NO_TASKS_EXTRACTED',
            errorMessage: 'No activities were extracted from the discovered courses.',
          };
          await closeRun(runResult);
          return {
            status: 'failed',
            runId,
            timelineWritten: false,
            error: 'NO_TASKS_EXTRACTED',
            message: runResult.errorMessage,
          };
        }

        let activityResult = {
          projectionActivities: assignments,
          summary: {
            new: 0,
            unchanged: assignments.length,
            changed: 0,
            missing: 0,
            reappeared: 0,
          },
          isBootstrapRun: false,
        };
        if (activityService) {
          try {
            activityResult = await activityService.processSuccessfulScrape({
              uid,
              currentActivities: assignments,
              successfulCourseIds: successfulResults.map(
                (result) => result.courseId
              ),
              runId,
              now,
            });
          } catch (error) {
            throw new ScrapePipelineError('ACTIVITY_PERSISTENCE_FAILED', error);
          }
        }

        const timeline = buildTimeline(activityResult.projectionActivities, { now });
        try {
          await writeTimeline({ uid, timeline, runId });
        } catch (error) {
          throw new ScrapePipelineError('TIMELINE_WRITE_FAILED', error);
        }

        // Released grades are a separate domain: syncing them must never
        // turn a published timeline into a failed scrape.
        let gradeSync;
        if (syncGrades) {
          try {
            gradeSync = await syncGrades({ uid, scrapeResults: successfulResults, assignments, now });
          } catch (error) {
            logger.warn?.('grade_sync_failed', { runId, uidRef: uidReference(uid), error: sanitizeErrorMessage(error) });
            gradeSync = { status: 'failed' };
          }
        }
        await closeRun({
          status: 'success',
          ...counts,
          courseResults,
          taskCount: assignments.length,
          timelineWritten: true,
          previousTimelinePreserved: false,
          activityDiff: activityResult.summary,
          isBootstrapRun: activityResult.isBootstrapRun,
        });

        return {
          status: 'success',
          runId,
          timelineWritten: true,
          taskCount: assignments.length,
          courses: counts.discoveredCourseCount,
          assignments: assignments.length,
          activityDiff: activityResult.summary,
          isBootstrapRun: activityResult.isBootstrapRun,
          ...(gradeSync ? { gradeSync } : {}),
        };
      } catch (error) {
        const errorMessage = sanitizeErrorMessage(error);
        const errorCode =
          error instanceof ScrapePipelineError
            ? error.code
            : error?.code === 'SCELE_SESSION_EXPIRED' || error?.code === 'BROWSER_POOL_BUSY'
              ? error.code
              : 'SCRAPE_FAILED';
        if (!runClosed) {
          await closeRun({
            status: 'failed',
            ...failureContext,
            timelineWritten: false,
            previousTimelinePreserved: true,
            errorCode,
            errorMessage,
          });
        }
        logger.error?.('scrape_pipeline_failed', {
          runId,
          uidRef: uidReference(uid),
          errorCode,
          error: errorMessage,
          durationMs: Date.now() - startedAtMs,
        });
        return {
          status: 'failed',
          runId,
          timelineWritten: false,
          error: errorCode,
          message: errorMessage,
        };
      }
    } finally {
      if (runId && !runClosed) {
        await runRepository
          .complete(runId, {
            status: 'failed',
            discoveredCourseCount: 0,
            successfulCourseCount: 0,
            failedCourseCount: 0,
            courseResults: [],
            taskCount: 0,
            timelineWritten: false,
            previousTimelinePreserved: true,
            errorCode: 'SCRAPE_INTERRUPTED',
            errorMessage: 'The scrape ended before a final result was recorded.',
          })
          .catch(() => undefined);
      }
      try {
        await release();
      } catch (error) {
        logger.warn?.('scrape_lock_release_failed', {
          runId,
          error: sanitizeErrorMessage(error),
        });
      }
    }
  };
}
