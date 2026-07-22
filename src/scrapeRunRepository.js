import { FieldValue } from 'firebase-admin/firestore';
import { selectOverflowDocuments } from './retention.js';

export function createFirestoreScrapeRunRepository(
  db,
  {
    retentionCount = 50,
    cleanupMaxDeletes = 100,
  } = {}
) {
  return {
    async start(uid) {
      const ref = db.collection('scrapeRuns').doc();
      await ref.set({
        uid,
        startedAt: FieldValue.serverTimestamp(),
        status: 'running',
        discoveredCourseCount: 0,
        successfulCourseCount: 0,
        failedCourseCount: 0,
        courseResults: [],
        timelineWritten: false,
        previousTimelinePreserved: false,
      });
      return ref.id;
    },

    async complete(runId, result) {
      await db.collection('scrapeRuns').doc(runId).update({
        ...result,
        completedAt: FieldValue.serverTimestamp(),
      });
    },

    async cleanup(uid) {
      const snapshot = await db
        .collection('scrapeRuns')
        .where('uid', '==', uid)
        .orderBy('startedAt', 'desc')
        .limit(retentionCount + cleanupMaxDeletes)
        .get();
      const overflow = selectOverflowDocuments(snapshot.docs, {
        keepCount: retentionCount,
        maxDeletes: cleanupMaxDeletes,
        isProtected: (document) => document.data().status === 'running',
      });
      if (overflow.length === 0) return 0;

      const batch = db.batch();
      for (const document of overflow) {
        batch.delete(document.ref);
      }
      await batch.commit();
      return overflow.length;
    },
  };
}
