import { diffActivities } from './activityDiff.js';
import { sanitizeErrorMessage } from './scrapeRunData.js';

function resolveNow(now) {
  if (now === undefined) return new Date();
  if (now instanceof Date && Number.isFinite(now.getTime())) {
    return new Date(now.getTime());
  }
  if (typeof now === 'number' && Number.isFinite(now)) return new Date(now);
  throw new TypeError('Activity service now must be a valid Date or timestamp.');
}

export function createActivityService({
  repository,
  logger = console,
}) {
  return {
    async processSuccessfulScrape({
      uid,
      currentActivities,
      successfulCourseIds,
      runId,
      now,
    }) {
      const previousActivities = await repository.loadAll(uid);
      const isBootstrapRun = previousActivities.length === 0;
      const diff = diffActivities({
        uid,
        previousActivities,
        currentActivities,
        successfulCourseIds,
        runId,
        now: resolveNow(now),
        allowMissing: true,
        isBootstrapRun,
      });

      const persistence = await repository.persistDiff(uid, diff);

      const activityIdsWithHistory = diff.historyEntries.map(
        (entry) => entry.activityId
      );
      if (activityIdsWithHistory.length > 0) {
        try {
          await repository.cleanupHistory(uid, activityIdsWithHistory);
        } catch (error) {
          logger.warn?.('activity_history_retention_failed', {
            runId,
            error: sanitizeErrorMessage(error),
          });
        }
      }

      return {
        ...diff,
        persistence,
      };
    },
  };
}
