import express from 'express';
import multer from 'multer';
import { mapGradebookError } from '../gradebookService.js';
import { mapGradeImportError } from './importService.js';
import { GradeImportError } from './importValidation.js';
import { AppError, createAppError, mapErrorToHttpResponse } from '../../appError.js';

function asyncRoute(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

function createUpload(limits) {
  return multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: limits.fileBytes,
      files: 1,
      fields: 2,
      parts: 3,
      fieldNameSize: 64,
      fieldSize: 2_000,
      headerPairs: 50,
      fieldNestingDepth: 0,
    },
  }).single('file');
}

function enforceUploadContentLength(limits) {
  return (req, _res, next) => {
    const header = req.get('content-length');
    if (header !== undefined) {
      const contentLength = Number(header);
      if (
        !Number.isSafeInteger(contentLength) ||
        contentLength < 0 ||
        contentLength > limits.fileBytes + 65_536
      ) {
        next(
          new GradeImportError(
            'IMPORT_FILE_TOO_LARGE',
            'Ukuran multipart upload melewati batas.',
            413
          )
        );
        return;
      }
    }
    next();
  };
}

function mapMulterError(error) {
  if (!(error instanceof multer.MulterError)) {
    const message = String(error?.message ?? '').toLowerCase();
    if (
      message.includes('multipart') ||
      message.includes('unexpected end of form')
    ) {
      return {
        statusCode: 400,
        body: {
          error: 'IMPORT_INVALID_MULTIPART',
          message: 'Struktur multipart upload tidak valid.',
        },
      };
    }
    return null;
  }
  if (error.code === 'LIMIT_FILE_SIZE') {
    return {
      statusCode: 413,
      body: {
        error: 'IMPORT_FILE_TOO_LARGE',
        message: 'Ukuran file import melewati batas.',
      },
    };
  }
  return {
    statusCode: 400,
    body: {
      error:
        error.code === 'LIMIT_UNEXPECTED_FILE'
          ? 'IMPORT_UNSUPPORTED_TYPE'
          : 'IMPORT_INVALID_MULTIPART',
      message: 'Struktur multipart upload tidak valid.',
    },
  };
}

function mapBodyError(error) {
  if (error?.type === 'entity.too.large') {
    return {
      statusCode: 413,
      body: {
        error: 'PAYLOAD_TOO_LARGE',
        message: 'Payload melebihi batas yang diizinkan.',
      },
    };
  }
  if (error instanceof SyntaxError && error?.status === 400) {
    return {
      statusCode: 400,
      body: {
        error: 'INVALID_JSON',
        message: 'Payload JSON tidak valid.',
      },
    };
  }
  return null;
}

export function createGradeImportRouter({
  service,
  limits,
  requireFirebaseUser,
  logger = console,
  rateLimit = (_req, _res, next) => next(),
  metrics,
}) {
  const router = express.Router({ mergeParams: true });
  const upload = createUpload(limits);
  router.use(requireFirebaseUser);

  router.post(
    '/',
    rateLimit,
    enforceUploadContentLength(limits),
    upload,
    asyncRoute(async (req, res) => {
      const result = await service.createImport({
        uid: req.user.uid,
        gradebookId: req.params.gradebookId,
        file: req.file,
      });
      metrics?.increment('grade_imports_total', { statusGroup: '2xx' });
      res.status(result.reused ? 200 : 201).json(result);
    })
  );

  router.get(
    '/',
    asyncRoute(async (req, res) => {
      res.json(
        await service.listImports({
          uid: req.user.uid,
          gradebookId: req.params.gradebookId,
        })
      );
    })
  );

  router.get(
    '/:draftId',
    asyncRoute(async (req, res) => {
      res.json(
        await service.getImport({
          uid: req.user.uid,
          gradebookId: req.params.gradebookId,
          draftId: req.params.draftId,
          query: req.query,
        })
      );
    })
  );

  router.patch(
    '/:draftId/mapping',
    asyncRoute(async (req, res) => {
      res.json(
        await service.updateMapping({
          uid: req.user.uid,
          gradebookId: req.params.gradebookId,
          draftId: req.params.draftId,
          input: req.body,
        })
      );
    })
  );

  router.patch(
    '/:draftId/rows/:rowId',
    asyncRoute(async (req, res) => {
      res.json(
        await service.updateRow({
          uid: req.user.uid,
          gradebookId: req.params.gradebookId,
          draftId: req.params.draftId,
          rowId: req.params.rowId,
          input: req.body,
        })
      );
    })
  );

  router.post(
    '/:draftId/revalidate',
    asyncRoute(async (req, res) => {
      res.json(
        await service.revalidateImport({
          uid: req.user.uid,
          gradebookId: req.params.gradebookId,
          draftId: req.params.draftId,
        })
      );
    })
  );

  router.post(
    '/:draftId/commit',
    asyncRoute(async (req, res) => {
      res.json(
        await service.commitImport({
          uid: req.user.uid,
          gradebookId: req.params.gradebookId,
          draftId: req.params.draftId,
          input: req.body,
        })
      );
    })
  );

  router.post(
    '/:draftId/cancel',
    asyncRoute(async (req, res) => {
      res.json(
        await service.cancelImport({
          uid: req.user.uid,
          gradebookId: req.params.gradebookId,
          draftId: req.params.draftId,
        })
      );
    })
  );

  router.delete(
    '/:draftId',
    asyncRoute(async (req, res) => {
      res.json(
        await service.deleteImport({
          uid: req.user.uid,
          gradebookId: req.params.gradebookId,
          draftId: req.params.draftId,
        })
      );
    })
  );

  router.use((error, req, res, next) => {
    if (error instanceof AppError) {
      const mapped = mapErrorToHttpResponse(error, req.requestId);
      if (mapped.retryAfterSeconds) res.set('Retry-After', String(mapped.retryAfterSeconds));
      res.status(mapped.statusCode).json(mapped.body);
      return;
    }
    const mapped =
      mapMulterError(error) ??
      mapBodyError(error) ??
      mapGradeImportError(error) ??
      mapGradebookError(error);
    if (mapped) {
      if (req.method === 'POST' && req.route?.path === '/') {
        metrics?.increment('grade_import_failures_total', { errorCode: mapped.body.error || 'IMPORT_FAILED' });
      }
      res.status(mapped.statusCode).json({ ...mapped.body, ...(req.requestId ? { requestId: req.requestId } : {}) });
      return;
    }
    logger.error?.('grade_import_api_failed', {
      route: req.route?.path ?? 'unmatched_import_route',
      errorCode:
        typeof error?.code === 'string'
          ? error.code.toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 80)
          : 'IMPORT_SERVICE_ERROR',
    });
    next(createAppError('IMPORT_SERVICE_ERROR', 'Layanan import nilai gagal memproses permintaan.', { kind: 'internal' }));
  });

  return router;
}
