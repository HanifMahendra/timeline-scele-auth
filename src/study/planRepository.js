import { FieldValue } from 'firebase-admin/firestore';

function user(db, uid) { return db.collection('users').doc(uid); }
function plans(db, uid) { return user(db, uid).collection('studyPlans'); }
function drafts(db, uid) { return user(db, uid).collection('studyPlanDrafts'); }
function preferences(db, uid) { return user(db, uid).collection('studyPreferences').doc('default'); }
function data(snapshot) { return snapshot.exists ? { ...snapshot.data(), id: snapshot.id } : null; }
function clean(value) {
  if (Array.isArray(value)) return value.map(clean);
  if (value && typeof value === 'object' && !(value instanceof Date) && typeof value.toDate !== 'function' && !(value instanceof FieldValue)) return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [key, clean(item)]));
  return value;
}
async function list(collection, limit) {
  const snapshot = await collection.limit(limit).get();
  return snapshot.docs.map((doc) => ({ ...doc.data(), id: doc.id }));
}

export function createFirestorePlanRepository(db) {
  return {
    async getPreferences(uid) { return data(await preferences(db, uid).get()); },
    async setPreferences(uid, input) {
      const ref = preferences(db, uid); const previous = await ref.get();
      await ref.set(clean({ ...input, id: 'default', ...(previous.exists ? {} : { createdAt: FieldValue.serverTimestamp() }), updatedAt: FieldValue.serverTimestamp() }), { merge: true });
      return data(await ref.get());
    },
    async listPlans(uid, limit) { return (await list(plans(db, uid).where('status', 'in', ['active', 'completed']), limit)).sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? ''))); },
    async getPlan(uid, planId) { return data(await plans(db, uid).doc(planId).get()); },
    async listPlanSessions(uid, planId, limit) { return (await list(plans(db, uid).doc(planId).collection('sessions'), limit)).sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate) || (a.startTime ?? '').localeCompare(b.startTime ?? '')); },
    async getPlanSession(uid, planId, sessionId) { return data(await plans(db, uid).doc(planId).collection('sessions').doc(sessionId).get()); },
    async updatePlan(uid, planId, input) { const ref = plans(db, uid).doc(planId); await ref.set(clean({ ...input, id: planId, uid, updatedAt: FieldValue.serverTimestamp() }), { merge: true }); return data(await ref.get()); },
    async updatePlanSession(uid, planId, sessionId, input) { const ref = plans(db, uid).doc(planId).collection('sessions').doc(sessionId); await ref.set(clean({ ...input, id: sessionId, planId, updatedAt: FieldValue.serverTimestamp() }), { merge: true }); return data(await ref.get()); },
    async listDrafts(uid, limit) { return list(drafts(db, uid), limit); },
    async createDraft(uid, input, sessions) {
      if (sessions.length > 390) throw new RangeError('Study draft exceeds atomic batch safety limit.');
      const ref = drafts(db, uid).doc(); const batch = db.batch();
      batch.set(ref, clean({ ...input, id: ref.id, uid, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }));
      sessions.forEach((session, index) => {
        const sessionId = `draft_session_${String(index + 1).padStart(4, '0')}`;
        batch.set(ref.collection('sessions').doc(sessionId), clean({ ...session, id: sessionId, draftId: ref.id, createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }));
      });
      await batch.commit(); return { draft: data(await ref.get()), sessions: await list(ref.collection('sessions'), sessions.length + 1) };
    },
    async getDraft(uid, draftId) { return data(await drafts(db, uid).doc(draftId).get()); },
    async listDraftSessions(uid, draftId, limit) { return list(drafts(db, uid).doc(draftId).collection('sessions'), limit); },
    async updateDraft(uid, draftId, input) { const ref = drafts(db, uid).doc(draftId); await ref.set(clean({ ...input, id: draftId, uid, updatedAt: FieldValue.serverTimestamp() }), { merge: true }); return data(await ref.get()); },
    async applyDraft(uid, { draft, plan, sessions, replacementSessionIds = [] }) {
      if (sessions.length + replacementSessionIds.length > 390) throw new RangeError('Study apply exceeds atomic batch safety limit.');
      const draftRef = drafts(db, uid).doc(draft.id); const planRef = plans(db, uid).doc(plan.id);
      return db.runTransaction(async (transaction) => {
        const currentSnapshot = await transaction.get(draftRef); const current = data(currentSnapshot);
        if (!current) return { outcome: 'not_found' };
        if (current.status === 'applied') return { outcome: 'already_applied', planId: current.appliedPlanId };
        if (current.version !== draft.version || current.applyToken !== draft.applyToken) return { outcome: 'conflict' };
        const { existing, ...planData } = plan;
        transaction.set(planRef, clean({ ...planData, id: plan.id, uid, ...(existing ? {} : { createdAt: FieldValue.serverTimestamp() }), updatedAt: FieldValue.serverTimestamp() }), { merge: true });
        for (const sessionId of replacementSessionIds) transaction.set(planRef.collection('sessions').doc(sessionId), { status: 'rescheduled', rescheduledByDraftId: draft.id, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
        sessions.forEach((session, index) => {
          const sessionId = `session_${draft.id}_${String(index + 1).padStart(4, '0')}`;
          transaction.set(planRef.collection('sessions').doc(sessionId), clean({ ...session, id: sessionId, planId: plan.id, status: 'planned', createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }));
        });
        transaction.set(draftRef, { status: 'applied', appliedPlanId: plan.id, appliedAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
        return { outcome: 'applied', planId: plan.id };
      });
    },
  };
}
