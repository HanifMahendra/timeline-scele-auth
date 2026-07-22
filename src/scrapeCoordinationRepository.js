import { Timestamp } from 'firebase-admin/firestore';

function timestampMillis(value) {
  if (value && typeof value.toMillis === 'function') return value.toMillis();
  if (value instanceof Date) return value.getTime();
  return Number.NaN;
}

export function createFirestoreScrapeCoordinationRepository(db) {
  return {
    async acquire({
      uid,
      ownerId,
      nowMs,
      expiresAtMs,
      cooldownUntilMs,
      bypassCooldown,
    }) {
      const lockRef = db.collection('scrapeLocks').doc(uid);
      const controlRef = db.collection('scrapeControls').doc(uid);

      return db.runTransaction(async (transaction) => {
        const lockSnapshot = await transaction.get(lockRef);
        const controlSnapshot = await transaction.get(controlRef);
        const lock = lockSnapshot.exists ? lockSnapshot.data() : null;
        const control = controlSnapshot.exists ? controlSnapshot.data() : null;

        if (lock && timestampMillis(lock.expiresAt) > nowMs) {
          return { acquired: false, reason: 'lock' };
        }

        const existingCooldownUntil = timestampMillis(control?.cooldownUntil);
        if (
          !bypassCooldown &&
          Number.isFinite(existingCooldownUntil) &&
          existingCooldownUntil > nowMs
        ) {
          return {
            acquired: false,
            reason: 'cooldown',
            retryAfterSeconds: Math.max(
              1,
              Math.ceil((existingCooldownUntil - nowMs) / 1000)
            ),
          };
        }

        transaction.set(lockRef, {
          uid,
          ownerId,
          acquiredAt: Timestamp.fromMillis(nowMs),
          expiresAt: Timestamp.fromMillis(expiresAtMs),
        });
        transaction.set(
          controlRef,
          {
            uid,
            lastStartedAt: Timestamp.fromMillis(nowMs),
            cooldownUntil: Timestamp.fromMillis(cooldownUntilMs),
          },
          { merge: true }
        );
        return { acquired: true };
      });
    },

    async release({ uid, ownerId, completedAtMs }) {
      const lockRef = db.collection('scrapeLocks').doc(uid);
      const controlRef = db.collection('scrapeControls').doc(uid);
      return db.runTransaction(async (transaction) => {
        const lockSnapshot = await transaction.get(lockRef);
        if (!lockSnapshot.exists || lockSnapshot.data().ownerId !== ownerId) {
          return false;
        }

        transaction.delete(lockRef);
        transaction.set(
          controlRef,
          {
            uid,
            lastCompletedAt: Timestamp.fromMillis(completedAtMs),
          },
          { merge: true }
        );
        return true;
      });
    },
  };
}
