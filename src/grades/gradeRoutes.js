import express from 'express';
import { sanitizeErrorMessage } from '../scrapeRunData.js';
import { mapGradebookError } from './gradebookService.js';
import { createAppError } from '../appError.js';

function responseBody(body, req) {
  return { ...body, ...(req.requestId ? { requestId: req.requestId } : {}) };
}

function asyncRoute(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

export function createGradeRouter({
  service,
  requireFirebaseUser,
  logger = console,
}) {
  const router = express.Router();
  router.use(requireFirebaseUser);

  router.get(
    '/',
    asyncRoute(async (req, res) => {
      res.json(await service.listGradebooks({ uid: req.user.uid }));
    })
  );
  router.post(
    '/',
    asyncRoute(async (req, res) => {
      const result = await service.createGradebook({
        uid: req.user.uid,
        input: req.body,
      });
      res.status(201).json(result);
    })
  );
  router.get(
    '/:gradebookId',
    asyncRoute(async (req, res) => {
      res.json(
        await service.getGradebook({
          uid: req.user.uid,
          gradebookId: req.params.gradebookId,
        })
      );
    })
  );
  router.patch(
    '/:gradebookId',
    asyncRoute(async (req, res) => {
      res.json(
        await service.updateGradebook({
          uid: req.user.uid,
          gradebookId: req.params.gradebookId,
          input: req.body,
        })
      );
    })
  );
  router.delete(
    '/:gradebookId',
    asyncRoute(async (req, res) => {
      res.json(
        await service.archiveGradebook({
          uid: req.user.uid,
          gradebookId: req.params.gradebookId,
        })
      );
    })
  );

  router.post(
    '/:gradebookId/categories',
    asyncRoute(async (req, res) => {
      const result = await service.createCategory({
        uid: req.user.uid,
        gradebookId: req.params.gradebookId,
        input: req.body,
      });
      res.status(201).json(result);
    })
  );
  router.patch(
    '/:gradebookId/categories/:categoryId',
    asyncRoute(async (req, res) => {
      res.json(
        await service.updateCategory({
          uid: req.user.uid,
          gradebookId: req.params.gradebookId,
          categoryId: req.params.categoryId,
          input: req.body,
        })
      );
    })
  );
  router.delete(
    '/:gradebookId/categories/:categoryId',
    asyncRoute(async (req, res) => {
      res.json(
        await service.archiveCategory({
          uid: req.user.uid,
          gradebookId: req.params.gradebookId,
          categoryId: req.params.categoryId,
        })
      );
    })
  );

  router.post(
    '/:gradebookId/components',
    asyncRoute(async (req, res) => {
      const result = await service.createComponent({
        uid: req.user.uid,
        gradebookId: req.params.gradebookId,
        input: req.body,
      });
      res.status(201).json(result);
    })
  );
  router.patch(
    '/:gradebookId/components/:componentId',
    asyncRoute(async (req, res) => {
      res.json(
        await service.updateComponent({
          uid: req.user.uid,
          gradebookId: req.params.gradebookId,
          componentId: req.params.componentId,
          input: req.body,
        })
      );
    })
  );
  router.delete(
    '/:gradebookId/components/:componentId',
    asyncRoute(async (req, res) => {
      res.json(
        await service.archiveComponent({
          uid: req.user.uid,
          gradebookId: req.params.gradebookId,
          componentId: req.params.componentId,
        })
      );
    })
  );

  router.get(
    '/:gradebookId/result',
    asyncRoute(async (req, res) => {
      res.json(
        await service.calculateResult({
          uid: req.user.uid,
          gradebookId: req.params.gradebookId,
        })
      );
    })
  );

  router.post(
    '/:gradebookId/scenarios',
    asyncRoute(async (req, res) => {
      const result = await service.createScenario({
        uid: req.user.uid,
        gradebookId: req.params.gradebookId,
        input: req.body,
      });
      res.status(201).json(result);
    })
  );
  router.patch(
    '/:gradebookId/scenarios/:scenarioId',
    asyncRoute(async (req, res) => {
      res.json(
        await service.updateScenario({
          uid: req.user.uid,
          gradebookId: req.params.gradebookId,
          scenarioId: req.params.scenarioId,
          input: req.body,
        })
      );
    })
  );
  router.delete(
    '/:gradebookId/scenarios/:scenarioId',
    asyncRoute(async (req, res) => {
      res.json(
        await service.archiveScenario({
          uid: req.user.uid,
          gradebookId: req.params.gradebookId,
          scenarioId: req.params.scenarioId,
        })
      );
    })
  );
  router.post(
    '/:gradebookId/scenarios/:scenarioId/calculate',
    asyncRoute(async (req, res) => {
      res.json(
        await service.calculateScenario({
          uid: req.user.uid,
          gradebookId: req.params.gradebookId,
          scenarioId: req.params.scenarioId,
        })
      );
    })
  );

  router.use((error, req, res, next) => {
    const mapped = mapGradebookError(error);
    if (mapped) {
      res.status(mapped.statusCode).json(responseBody(mapped.body, req));
      return;
    }
    logger.error?.('grade_api_failed', { requestId: req.requestId, route: req.route?.path ?? req.path, error: sanitizeErrorMessage(error) });
    next(createAppError('GRADE_SERVICE_ERROR', 'Layanan nilai gagal memproses permintaan.', { kind: 'internal' }));
  });

  return router;
}
