import { FieldPath } from 'firebase-admin/firestore';
import { isValidActivityId } from './identity.js';
import { selectOverflowDocuments } from './retention.js';

export const FIRESTORE_BATCH_OPERATION_LIMIT = 400;

export function chunkOperations(
  operations,
  maxOperations = FIRESTORE_BATCH_OPERATION_LIMIT
) {
  if (!Number.isInteger(maxOperations) || maxOperations < 1 || maxOperations > 500) {
    throw new RangeError('Firestore batch size must be between 1 and 500.');
  }

  const chunks = [];
  for (let index = 0; index < operations.length; index += maxOperations) {
    chunks.push(operations.slice(index, index + maxOperations));
  }
  return chunks;
}

async function commitOperations(db, operations, maxOperations) {
  for (const chunk of chunkOperations(operations, maxOperations)) {
    const batch = db.batch();
    for (const operation of chunk) {
      if (operation.type === 'set') {
        if (operation.options) {
          batch.set(operation.ref, operation.data, operation.options);
        } else {
          batch.set(operation.ref, operation.data);
        }
      } else if (operation.type === 'delete') {
        batch.delete(operation.ref);
      } else {
        throw new TypeError(`Unsupported Firestore batch operation: ${operation.type}`);
      }
    }
    await batch.commit();
  }
}

function activityCollection(db, uid) {
  return db.collection('users').doc(uid).collection('activities');
}

function requireActivityId(activityId) {
  if (!isValidActivityId(activityId)) {
    throw new TypeError('Invalid activityId.');
  }
  return activityId;
}

export function createFirestoreActivityRepository(
  db,
  {
    maxBatchOperations = FIRESTORE_BATCH_OPERATION_LIMIT,
    historyRetentionCount = 50,
    historyCleanupMaxDeletes = 100,
    historyCleanupMaxActivities = 100,
    activityLoadPageSize = 400,
    activityLoadMaxCount = 10_000,
  } = {}
) {
  return {
    async loadAll(uid) {
      const activities = activityCollection(db, uid);
      const results = [];
      let lastDocument;

      while (results.length < activityLoadMaxCount) {
        let query = activities
          .orderBy(FieldPath.documentId())
          .limit(activityLoadPageSize);
        if (lastDocument) query = query.startAfter(lastDocument);
        const snapshot = await query.get();
        if (snapshot.empty) break;
        for (const document of snapshot.docs) {
          results.push({
            ...document.data(),
            activityId: document.id,
          });
        }
        if (snapshot.size < activityLoadPageSize) break;
        lastDocument = snapshot.docs.at(-1);
      }

      if (results.length >= activityLoadMaxCount) {
        throw new RangeError('Activity snapshot safety limit exceeded.');
      }
      return results;
    },

    async persistDiff(uid, { snapshotWrites, historyEntries }) {
      const activities = activityCollection(db, uid);
      const operations = [];

      for (const snapshot of snapshotWrites) {
        const activityId = requireActivityId(snapshot.activityId);
        operations.push({
          type: 'set',
          ref: activities.doc(activityId),
          data: snapshot,
        });
      }

      for (const history of historyEntries) {
        const activityId = requireActivityId(history.activityId);
        operations.push({
          type: 'set',
          ref: activities
            .doc(activityId)
            .collection('history')
            .doc(history.historyId),
          data: history,
        });
      }

      await commitOperations(db, operations, maxBatchOperations);
      return {
        snapshotWriteCount: snapshotWrites.length,
        historyWriteCount: historyEntries.length,
        batchCount: chunkOperations(operations, maxBatchOperations).length,
      };
    },

    async loadHistory(uid, activityId, limit) {
      requireActivityId(activityId);
      const activityRef = activityCollection(db, uid).doc(activityId);
      const activitySnapshot = await activityRef.get();
      if (!activitySnapshot.exists) {
        return { exists: false, history: [] };
      }

      const historySnapshot = await activityRef
        .collection('history')
        .orderBy('occurredAt', 'desc')
        .limit(limit)
        .get();
      return {
        exists: true,
        history: historySnapshot.docs.map((document) => ({
          historyId: document.id,
          ...document.data(),
        })),
      };
    },

    async cleanupHistory(uid, activityIds) {
      const activities = activityCollection(db, uid);
      const uniqueIds = [...new Set(activityIds)]
        .filter(isValidActivityId)
        .slice(0, historyCleanupMaxActivities);
      const deleteOperations = [];

      for (const activityId of uniqueIds) {
        if (deleteOperations.length >= historyCleanupMaxDeletes) break;
        const queryLimit =
          historyRetentionCount +
          Math.min(
            historyCleanupMaxDeletes - deleteOperations.length,
            historyCleanupMaxDeletes
          );
        const historySnapshot = await activities
          .doc(activityId)
          .collection('history')
          .orderBy('occurredAt', 'desc')
          .limit(queryLimit)
          .get();
        const overflow = selectOverflowDocuments(historySnapshot.docs, {
          keepCount: historyRetentionCount,
          maxDeletes: historyCleanupMaxDeletes - deleteOperations.length,
        });
        for (const document of overflow) {
          deleteOperations.push({ type: 'delete', ref: document.ref });
        }
      }

      await commitOperations(db, deleteOperations, maxBatchOperations);
      return deleteOperations.length;
    },
  };
}
