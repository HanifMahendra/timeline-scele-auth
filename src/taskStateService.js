import { FieldValue } from 'firebase-admin/firestore';

// Completed-task marks are per user and follow the user across devices.
// Task ids are the dashboard's stable task keys (activity URL, else title).
export const MAX_COMPLETED_TASKS = 2000;
export const MAX_TASK_ID_LENGTH = 512;
export const MAX_CHANGES_PER_REQUEST = 200;

export class TaskStateError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TaskStateError';
    this.code = 'TASK_STATE_INVALID';
    this.statusCode = 400;
  }
}

function validateIds(value, field) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new TaskStateError(`${field} harus berupa daftar.`);
  if (value.length > MAX_CHANGES_PER_REQUEST) {
    throw new TaskStateError(`${field} maksimal ${MAX_CHANGES_PER_REQUEST} item per permintaan.`);
  }
  for (const id of value) {
    if (typeof id !== 'string' || !id.trim() || id.length > MAX_TASK_ID_LENGTH) {
      throw new TaskStateError(`${field} berisi ID tugas yang tidak valid.`);
    }
  }
  return value;
}

// Removals win over additions of the same id; newest marks are kept when the
// list exceeds the cap, so very old completions are the ones dropped.
export function applyCompletionChanges(current, { add = [], remove = [] }) {
  const removed = new Set(remove);
  const next = current.filter((id) => !removed.has(id));
  const present = new Set(next);
  for (const id of add) {
    if (removed.has(id) || present.has(id)) continue;
    present.add(id);
    next.push(id);
  }
  return next.slice(-MAX_COMPLETED_TASKS);
}

export function createFirestoreTaskStateRepository(db) {
  const docFor = (uid) => db.collection('users').doc(uid).collection('taskState').doc('completed');
  const idsOf = (snapshot) => (snapshot.exists && Array.isArray(snapshot.data()?.ids) ? snapshot.data().ids : []);
  return {
    async getCompleted(uid) {
      return idsOf(await docFor(uid).get());
    },
    async updateCompleted(uid, mutate) {
      return db.runTransaction(async (transaction) => {
        const ref = docFor(uid);
        const next = mutate(idsOf(await transaction.get(ref)));
        transaction.set(ref, { ids: next, updatedAt: FieldValue.serverTimestamp() });
        return next;
      });
    },
  };
}

export function createTaskStateService({ repository }) {
  return {
    async getCompleted(uid) {
      return { ids: await repository.getCompleted(uid) };
    },
    async updateCompleted(uid, body) {
      const add = validateIds(body?.add, 'add');
      const remove = validateIds(body?.remove, 'remove');
      if (add.length === 0 && remove.length === 0) {
        throw new TaskStateError('Tidak ada perubahan status tugas.');
      }
      const ids = await repository.updateCompleted(uid, (current) => applyCompletionChanges(current, { add, remove }));
      return { ids };
    },
  };
}
