import express from 'express';
import { sanitizeErrorMessage } from '../scrapeRunData.js';
import { mapStudyError } from './studyService.js';
import { AppError, createAppError, mapErrorToHttpResponse } from '../appError.js';

function asyncRoute(handler) { return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next); }
function errorHandler(logger) {
  return (error, req, res, next) => {
    if (error instanceof AppError) {
      const mapped = mapErrorToHttpResponse(error, req.requestId);
      if (mapped.retryAfterSeconds) res.set('Retry-After', String(mapped.retryAfterSeconds));
      res.status(mapped.statusCode).json(mapped.body);
      return;
    }
    const mapped = mapStudyError(error);
    if (mapped) { res.status(mapped.statusCode).json({ ...mapped.body, ...(req.requestId ? { requestId: req.requestId } : {}) }); return; }
    logger.error?.('study_api_failed', { route: req.route?.path ?? req.path, error: sanitizeErrorMessage(error) });
    next(createAppError('STUDY_SERVICE_ERROR', 'Layanan belajar gagal memproses permintaan.', { kind: 'internal' }));
  };
}

export function createSubjectRouter({ service, requireFirebaseUser, logger = console }) {
  const router = express.Router(); router.use(requireFirebaseUser);
  router.get('/', asyncRoute(async (req, res) => res.json(await service.listSubjects({ uid: req.user.uid }))));
  router.post('/', asyncRoute(async (req, res) => res.status(201).json(await service.createSubject({ uid: req.user.uid, input: req.body }))));
  router.post('/sync-from-courses', asyncRoute(async (req, res) => res.json(await service.syncSubjectsFromCourses({ uid: req.user.uid, semester: req.body?.semester }))));
  router.get('/catalog', asyncRoute(async (_req, res) => res.json(service.getCatalog())));
  router.get('/:subjectId', asyncRoute(async (req, res) => res.json(await service.getSubject({ uid: req.user.uid, subjectId: req.params.subjectId }))));
  router.patch('/:subjectId', asyncRoute(async (req, res) => res.json(await service.updateSubject({ uid: req.user.uid, subjectId: req.params.subjectId, input: req.body }))));
  router.delete('/:subjectId', asyncRoute(async (req, res) => res.json(await service.archiveSubject({ uid: req.user.uid, subjectId: req.params.subjectId }))));
  router.post('/:subjectId/match-catalog', asyncRoute(async (req, res) => res.json(await service.matchSubject({ uid: req.user.uid, subjectId: req.params.subjectId }))));
  router.post('/:subjectId/apply-catalog', asyncRoute(async (req, res) => res.json(await service.applyCatalog({ uid: req.user.uid, subjectId: req.params.subjectId, catalogSubjectKey: req.body?.catalogSubjectKey }))));
  router.get('/:subjectId/topics', asyncRoute(async (req, res) => res.json(await service.listTopics({ uid: req.user.uid, subjectId: req.params.subjectId }))));
  router.post('/:subjectId/topics', asyncRoute(async (req, res) => res.status(201).json(await service.createTopic({ uid: req.user.uid, subjectId: req.params.subjectId, input: req.body }))));
  router.patch('/:subjectId/topics/:topicId', asyncRoute(async (req, res) => res.json(await service.updateTopic({ uid: req.user.uid, subjectId: req.params.subjectId, topicId: req.params.topicId, input: req.body }))));
  router.delete('/:subjectId/topics/:topicId', asyncRoute(async (req, res) => res.json(await service.deleteTopic({ uid: req.user.uid, subjectId: req.params.subjectId, topicId: req.params.topicId }))));
  router.use(errorHandler(logger)); return router;
}

export function createStudyRouter({ service, requireFirebaseUser, logger = console, planRateLimit = (_req, _res, next) => next(), metrics }) {
  const router = express.Router(); router.use(requireFirebaseUser);
  router.get('/preferences', asyncRoute(async (req, res) => res.json(await service.getPreferences({ uid: req.user.uid }))));
  router.patch('/preferences', asyncRoute(async (req, res) => res.json(await service.updatePreferences({ uid: req.user.uid, input: req.body }))));
  router.get('/plans', asyncRoute(async (req, res) => res.json(await service.listPlans({ uid: req.user.uid }))));
  router.post('/plans/generate', planRateLimit, asyncRoute(async (req, res) => {
    try {
      const result = await service.generatePlanDraft({ uid: req.user.uid, input: req.body });
      metrics?.increment('study_plan_generations_total', { statusGroup: '2xx' });
      res.status(201).json(result);
    } catch (error) {
      metrics?.increment('study_plan_generation_failures_total', { errorCode: error?.code || 'STUDY_PLAN_GENERATION_FAILED' });
      throw error;
    }
  }));
  router.get('/plan-drafts/:draftId', asyncRoute(async (req, res) => res.json(await service.getPlanDraft({ uid: req.user.uid, draftId: req.params.draftId }))));
  router.post('/plan-drafts/:draftId/apply', asyncRoute(async (req, res) => res.json(await service.applyPlanDraft({ uid: req.user.uid, draftId: req.params.draftId, expectedVersion: req.body?.expectedVersion, applyToken: req.body?.applyToken }))));
  router.post('/plan-drafts/:draftId/cancel', asyncRoute(async (req, res) => res.json(await service.cancelPlanDraft({ uid: req.user.uid, draftId: req.params.draftId }))));
  router.get('/plans/:planId', asyncRoute(async (req, res) => res.json(await service.getPlan({ uid: req.user.uid, planId: req.params.planId }))));
  router.patch('/plans/:planId', asyncRoute(async (req, res) => res.json(await service.updatePlan({ uid: req.user.uid, planId: req.params.planId, input: req.body }))));
  router.delete('/plans/:planId', asyncRoute(async (req, res) => res.json(await service.archivePlan({ uid: req.user.uid, planId: req.params.planId }))));
  router.patch('/plans/:planId/sessions/:sessionId', asyncRoute(async (req, res) => res.json(await service.updateSession({ uid: req.user.uid, planId: req.params.planId, sessionId: req.params.sessionId, input: req.body }))));
  router.get('/resources', asyncRoute(async (req, res) => res.json(await service.listResources({ subjectKey: req.query.subjectKey, topicKey: req.query.topicKey, limit: req.query.limit }))));
  router.get('/resources/recommendations', asyncRoute(async (req, res) => res.json(await service.getResourceRecommendations({ uid: req.user.uid, subjectId: req.query.subjectId, topicId: req.query.topicId, difficulty: req.query.difficulty, languagePreference: req.query.language }))));
  router.use(errorHandler(logger)); return router;
}
