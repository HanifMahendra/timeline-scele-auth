import { FieldValue } from 'firebase-admin/firestore';

function collection(db, uid, subjectId) { return db.collection('users').doc(uid).collection('subjects').doc(subjectId).collection('topics'); }
function data(snapshot) { return snapshot.exists ? { ...snapshot.data(), id: snapshot.id } : null; }
function clean(value) { return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)); }

export function createFirestoreTopicRepository(db) {
  return {
    async listTopics(uid, subjectId, limit) {
      const snapshot = await collection(db, uid, subjectId).limit(limit).get();
      return snapshot.docs.map((doc) => ({ ...doc.data(), id: doc.id })).sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.title.localeCompare(b.title));
    },
    async getTopic(uid, subjectId, topicId) { return data(await collection(db, uid, subjectId).doc(topicId).get()); },
    async createTopic(uid, subjectId, input, topicId) {
      const ref = topicId ? collection(db, uid, subjectId).doc(topicId) : collection(db, uid, subjectId).doc();
      if (topicId) { const existing = await ref.get(); if (existing.exists) return data(existing); }
      await ref.set(clean({ ...input, id: ref.id, subjectId, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }));
      return data(await ref.get());
    },
    async updateTopic(uid, subjectId, topicId, input) {
      const ref = collection(db, uid, subjectId).doc(topicId);
      await ref.set(clean({ ...input, id: topicId, subjectId, updatedAt: FieldValue.serverTimestamp() }), { merge: true });
      return data(await ref.get());
    },
    async deleteTopic(uid, subjectId, topicId) { await collection(db, uid, subjectId).doc(topicId).delete(); },
  };
}
