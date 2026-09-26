import express from 'express';
import { FieldValue } from 'firebase-admin/firestore';
import { planSemester } from './semesterPlanner.js';

// Previous IPK/SKS come from SIAK-NG and are typed by the user; SCELE has no
// transcript. Stored server-side so the plan follows the user across devices.

export class AcademicProfileError extends Error {
  constructor(message, field) {
    super(message);
    this.name = 'AcademicProfileError';
    this.code = 'ACADEMIC_PROFILE_INVALID';
    this.statusCode = 400;
    this.field = field;
  }
}

const FIELDS = {
  previousGpa: { min: 0, max: 4, integer: false, label: 'IPK sebelumnya' },
  previousCredits: { min: 0, max: 300, integer: true, label: 'SKS lulus sebelumnya' },
  targetGpa: { min: 0, max: 4, integer: false, label: 'Target IPK' },
  targetSemesterGpa: { min: 0, max: 4, integer: false, label: 'Target IP semester' },
};

export function validateAcademicProfile(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AcademicProfileError('Profil akademik tidak valid.');
  }
  const profile = {};
  for (const [field, rule] of Object.entries(FIELDS)) {
    const value = input[field];
    if (value === undefined || value === null || value === '') { profile[field] = null; continue; }
    const number = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(number) || number < rule.min || number > rule.max || (rule.integer && !Number.isInteger(number))) {
      throw new AcademicProfileError(`${rule.label} harus ${rule.integer ? 'bilangan bulat ' : ''}antara ${rule.min} dan ${rule.max}.`, field);
    }
    profile[field] = number;
  }
  return profile;
}

export function createFirestoreAcademicProfileRepository(db) {
  const ref = (uid) => db.collection('users').doc(uid).collection('academicProfile').doc('default');
  return {
    async get(uid) {
      const snapshot = await ref(uid).get();
      return snapshot.exists ? snapshot.data() : null;
    },
    async set(uid, profile) {
      await ref(uid).set({ ...profile, updatedAt: FieldValue.serverTimestamp() });
    },
  };
}

function publicProfile(stored) {
  const profile = {};
  for (const field of Object.keys(FIELDS)) profile[field] = Number.isFinite(stored?.[field]) ? stored[field] : null;
  return profile;
}

export function createAcademicPlanRouter({ repository, gradebookService, requireFirebaseUser, now = () => new Date() }) {
  const router = express.Router();

  const respond = async (uid, profile, res) => {
    const { gradebooks } = await gradebookService.listGradebooks({ uid });
    res.json({ profile, plan: planSemester({ gradebooks, profile, now: now() }) });
  };

  router.get('/academic-plan', requireFirebaseUser, (req, res, next) => {
    repository.get(req.user.uid)
      .then((stored) => respond(req.user.uid, publicProfile(stored), res))
      .catch(next);
  });

  router.put('/academic-profile', requireFirebaseUser, (req, res, next) => {
    let profile;
    try {
      profile = validateAcademicProfile(req.body);
    } catch (error) {
      res.status(400).json({ error: error.code, message: error.message, requestId: req.requestId });
      return;
    }
    repository.set(req.user.uid, profile)
      .then(() => respond(req.user.uid, profile, res))
      .catch(next);
  });

  return router;
}
