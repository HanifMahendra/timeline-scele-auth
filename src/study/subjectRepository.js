import { FieldValue } from 'firebase-admin/firestore';

function collection(db, uid) { return db.collection('users').doc(uid).collection('subjects'); }
function data(snapshot) { return snapshot.exists ? { ...snapshot.data(), id: snapshot.id } : null; }
function clean(value) {
  if (Array.isArray(value)) return value.map(clean);
  if (value && typeof value === 'object' && !(value instanceof Date) && typeof value.toDate !== 'function' && !(value instanceof FieldValue)) {
    return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [key, clean(item)]));
  }
  return value;
}

export function createFirestoreSubjectRepository(db) {
  return {
    async listSubjects(uid, limit) {
      const snapshot = await collection(db, uid).where('status', '==', 'active').limit(limit).get();
      return snapshot.docs.map((doc) => ({ ...doc.data(), id: doc.id }));
    },
    async getSubject(uid, subjectId) { return data(await collection(db, uid).doc(subjectId).get()); },
    async createSubject(uid, input, subjectId) {
      const ref = subjectId ? collection(db, uid).doc(subjectId) : collection(db, uid).doc();
      if (subjectId) {
        const existing = await ref.get();
        if (existing.exists) return data(existing);
      }
      await ref.set(clean({ ...input, id: ref.id, uid, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }));
      return data(await ref.get());
    },
    async updateSubject(uid, subjectId, input) {
      const ref = collection(db, uid).doc(subjectId);
      await ref.set(clean({ ...input, id: subjectId, uid, updatedAt: FieldValue.serverTimestamp() }), { merge: true });
      return data(await ref.get());
    },
    async listSourceCourses(uid, limit) {
      const snapshot = await db.collection('users').doc(uid).collection('activities').limit(limit).get();
      const courses = new Map();
      for (const doc of snapshot.docs) {
        const activity = doc.data();
        if (!activity.courseId || activity.lifecycleState === 'missing') continue;
        courses.set(activity.courseId, { courseId: activity.courseId, courseName: activity.courseName || activity.course || activity.courseId });
      }
      return [...courses.values()];
    },
    async sourceCourseExists(uid, courseId) {
      const snapshot = await db.collection('users').doc(uid).collection('activities').where('courseId', '==', courseId).limit(1).get();
      return !snapshot.empty;
    },
  };
}
