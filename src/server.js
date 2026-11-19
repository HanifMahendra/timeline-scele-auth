import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import cors from 'cors';
import express from 'express';
import { FieldValue } from 'firebase-admin/firestore';
import { encryptJson, decryptJson } from './crypto.js';
import { getAdminApp, getAuth, getFirestore } from './firebaseAdmin.js';
import { createFirebaseAuthMiddleware } from './authMiddleware.js';
import { loginToScele } from './scele.js';
import { scrapeUserCourses } from './scrapeScele.js';
import { extractAllAssignments } from './extractAssignments.js';
import { buildTimeline } from './buildTimeline.js';
import { InMemoryScrapeGate, DistributedScrapeGate, ScrapeControlError, parseScrapeCooldownSeconds, parseScrapeLockTtlSeconds } from './scrapeControl.js';
import { createFirestoreScrapeCoordinationRepository } from './scrapeCoordinationRepository.js';
import { createFirestoreScrapeRunRepository } from './scrapeRunRepository.js';
import { createScrapeService } from './scrapeService.js';
import { createFirestoreActivityRepository } from './activityRepository.js';
import { createActivityService } from './activityService.js';
import { ActivityHistoryError, createActivityHistoryService } from './activityHistoryService.js';
import { createStructuredLogger } from './observability.js';
import { parseRetentionCount } from './retention.js';
import { createFirestoreGradebookRepository } from './grades/gradebookRepository.js';
import { createGradebookService } from './grades/gradebookService.js';
import { createGradeRouter } from './grades/gradeRoutes.js';
import { createSceleGradeSync } from './grades/sceleGradeSync.js';
import { createAcademicPlanRouter, createFirestoreAcademicProfileRepository } from './grades/academicPlan.js';
import { parseGradeLimits } from './grades/gradeValidation.js';
import { createFirestoreGradeImportRepository } from './grades/imports/importRepository.js';
import { createGradeImportService } from './grades/imports/importService.js';
import { createGradeImportRouter } from './grades/imports/importRoutes.js';
import { parseImportLimits } from './grades/imports/importValidation.js';
import { createHttpErrorMiddleware } from './httpErrorMiddleware.js';
import { createFirestoreSubjectRepository } from './study/subjectRepository.js';
import { createFirestoreTopicRepository } from './study/topicRepository.js';
import { createFirestorePlanRepository } from './study/planRepository.js';
import { createStudyService } from './study/studyService.js';
import { createStudyRouter, createSubjectRouter } from './study/studyRoutes.js';
import { parseStudyLimits } from './study/studyValidation.js';
import { RESOURCE_CATALOG } from './study/resourceCatalog.js';
import { loadConfig } from './config.js';
import { TaskStateError, createFirestoreTaskStateRepository, createTaskStateService } from './taskStateService.js';
import { createMetrics } from './metrics.js';
import { createCorsOriginValidator, createRequestIdMiddleware, createRequestTelemetryMiddleware, createSecurityHeadersMiddleware, createTimeoutMiddleware } from './httpMiddleware.js';
import { createInMemoryRateLimiter, ipRateLimitKey, userRateLimitKey } from './rateLimit.js';
import { createGracefulShutdown, registerShutdownSignals } from './gracefulShutdown.js';
import { createBrowserPool } from './browserPool.js';
import { AppError } from './appError.js';
import { createDiscordRouter } from './discord/discordBot.js';

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

// Moodle trims and lowercases usernames at login, so "Hanif" and " hanif"
// are the same SCELE account and must map to the same Firebase uid.
export function normalizeSceleUsername(username) {
  return String(username || '').trim().toLowerCase();
}

export function uidForUsername(username) {
  const hash = crypto.createHash('sha256').update(normalizeSceleUsername(username)).digest('hex').slice(0, 48);
  return `scele_${hash}`;
}

export function createReadinessChecker({ config, firebaseAdmin = getAdminApp, firestore = getFirestore } = {}) {
  return () => {
    const checks = { configuration: 'ok', firebaseAdmin: 'ok', firestore: 'ok', catalogs: 'ok' };
    if (!config) checks.configuration = 'failed';
    try { firebaseAdmin(); } catch { checks.firebaseAdmin = 'failed'; }
    try { firestore(); } catch { checks.firestore = 'failed'; }
    if (!Array.isArray(RESOURCE_CATALOG) || RESOURCE_CATALOG.length === 0) checks.catalogs = 'failed';
    return { ready: Object.values(checks).every((value) => value === 'ok'), checks };
  };
}

export function createApplication({ config = loadConfig(), dependencies = {} } = {}) {
  const logger = dependencies.logger || createStructuredLogger(console, { environment: config.appEnv, serviceVersion: config.version });
  const metrics = dependencies.metrics || createMetrics({ logger, environment: config.appEnv });
  const db = dependencies.db || getFirestore();
  const auth = dependencies.auth || getAuth();
  const requireFirebaseUser = dependencies.requireFirebaseUser || createFirebaseAuthMiddleware(() => auth);
  const login = dependencies.loginToScele || loginToScele;
  const scrapeCourses = dependencies.scrapeUserCourses || scrapeUserCourses;
  const app = express();
  if (config.trustProxyHops > 0) app.set('trust proxy', config.trustProxyHops);

  app.disable('x-powered-by');
  app.use(createRequestIdMiddleware());
  app.use(createSecurityHeadersMiddleware());
  app.use(cors({ credentials: false, origin: createCorsOriginValidator(config.allowedOrigins) }));
  app.use(createRequestTelemetryMiddleware({ logger, metrics }));
  app.use(createTimeoutMiddleware({ normalMs: config.requestTimeoutMs, importMs: config.importTimeoutMs, scrapeMs: config.scrapeTimeoutMs, logger }));
  app.use(express.json({
    limit: '1mb',
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  }));

  const env = config.rawEnv;
  const cooldownSeconds = parseScrapeCooldownSeconds(env.SCRAPE_COOLDOWN_SECONDS);
  const lockTtlSeconds = parseScrapeLockTtlSeconds(env.SCRAPE_LOCK_TTL_SECONDS);
  const scrapeRunRetentionCount = parseRetentionCount(env.SCRAPE_RUN_RETENTION_COUNT);
  const activityHistoryRetentionCount = parseRetentionCount(env.ACTIVITY_HISTORY_RETENTION_COUNT);
  const gradeLimits = parseGradeLimits(env);
  const importLimits = parseImportLimits(env);
  const studyLimits = parseStudyLimits(env);
  const localScrapeGate = new InMemoryScrapeGate({ cooldownSeconds: 0 });

  const loginRateLimit = createInMemoryRateLimiter({ limit: config.loginRateLimit, windowMs: config.rateLimitWindowMs, key: ipRateLimitKey });
  const importRateLimit = createInMemoryRateLimiter({ limit: config.importRateLimit, windowMs: config.rateLimitWindowMs, key: userRateLimitKey });
  const planRateLimit = createInMemoryRateLimiter({ limit: config.planRateLimit, windowMs: config.rateLimitWindowMs, key: userRateLimitKey });
  const browserPool = dependencies.browserPool || createBrowserPool({
    maxConcurrent: config.maxConcurrentBrowsers,
    queueTimeoutMs: config.browserQueueTimeoutMs,
  });

  app.get(['/health', '/healthz'], (_req, res) => res.json({
    status: 'ok', service: 'timeline-scele-auth', version: config.version, environment: config.appEnv,
    ...(config.buildSha ? { buildSha: config.buildSha } : {}),
    ...(config.buildTimestamp ? { buildTimestamp: config.buildTimestamp } : {}),
  }));

  const readiness = dependencies.readiness || createReadinessChecker({ config, firebaseAdmin: dependencies.firebaseAdmin || getAdminApp, firestore: () => db });
  app.get('/ready', (_req, res) => {
    const result = readiness();
    res.status(result.ready ? 200 : 503).json({ status: result.ready ? 'ready' : 'not_ready', checks: result.checks });
  });

  app.post('/auth/login', loginRateLimit, asyncRoute(async (req, res) => {
    const { username, password } = req.body || {};
    if (typeof username !== 'string' || !username.trim() || typeof password !== 'string' || !password) {
      res.status(400).json({ error: 'AUTH_CREDENTIALS_REQUIRED', message: 'Username dan password wajib diisi.', requestId: req.requestId });
      return;
    }
    try {
      const normalizedUsername = normalizeSceleUsername(username);
      const storageState = await browserPool.run(
        (poolSignal) => login(normalizedUsername, password, { signal: poolSignal }),
        { signal: req.abortSignal }
      );
      const uid = uidForUsername(normalizedUsername);
      await db.collection('sceleSessions').doc(uid).set({ username: normalizedUsername, storageState: encryptJson(storageState, { aad: uid }), sessionStatus: 'active', expiredAt: FieldValue.delete(), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      const customToken = await auth.createCustomToken(uid, { provider: 'scele' });
      res.json({ customToken });
    } catch (error) {
      if (error instanceof AppError && error.code === 'BROWSER_POOL_BUSY') {
        if (error.retryAfterSeconds) res.set('Retry-After', String(error.retryAfterSeconds));
        res.status(503).json({ error: error.code, message: error.message, requestId: req.requestId, retryAfterSeconds: error.retryAfterSeconds });
        return;
      }
      res.status(401).json({ error: 'SCELE_LOGIN_FAILED', message: 'Login SCELE gagal. Periksa kredensial atau coba lagi.', requestId: req.requestId });
    }
  }));

  app.post('/auth/logout', requireFirebaseUser, asyncRoute(async (req, res) => {
    await db.collection('sceleSessions').doc(req.user.uid).delete();
    res.json({ ok: true });
  }));

  app.get('/activities/:activityId/history', requireFirebaseUser, asyncRoute(async (req, res) => {
    try {
      const repository = createFirestoreActivityRepository(db, { historyRetentionCount: activityHistoryRetentionCount });
      const service = createActivityHistoryService({ repository });
      res.json(await service.getHistory({ uid: req.user.uid, activityId: req.params.activityId, limit: req.query.limit }));
    } catch (error) {
      if (error instanceof ActivityHistoryError) {
        res.status(error.statusCode).json({ error: error.code, message: error.message, requestId: req.requestId });
        return;
      }
      throw error;
    }
  }));

  const gradebookRepository = createFirestoreGradebookRepository(db);
  const gradebookService = dependencies.gradebookService || createGradebookService({ repository: gradebookRepository, limits: gradeLimits });
  const syncGrades = dependencies.syncGrades || createSceleGradeSync({ repository: gradebookRepository, limits: gradeLimits, logger });
  const gradeImportService = dependencies.gradeImportService || createGradeImportService({ repository: createFirestoreGradeImportRepository(db), gradebookService, limits: importLimits, logger });
  app.use('/gradebooks/:gradebookId/imports', createGradeImportRouter({ service: gradeImportService, limits: importLimits, requireFirebaseUser, logger, rateLimit: importRateLimit, metrics }));
  app.use('/gradebooks', createGradeRouter({ service: gradebookService, requireFirebaseUser, logger }));
  app.use(createAcademicPlanRouter({
    repository: dependencies.academicProfileRepository || createFirestoreAcademicProfileRepository(db),
    gradebookService,
    requireFirebaseUser,
  }));

  const studyService = dependencies.studyService || createStudyService({
    subjectRepository: createFirestoreSubjectRepository(db), topicRepository: createFirestoreTopicRepository(db),
    planRepository: createFirestorePlanRepository(db),
    activityRepository: createFirestoreActivityRepository(db, { historyRetentionCount: activityHistoryRetentionCount }),
    gradebookService, limits: studyLimits,
  });
  app.use('/subjects', createSubjectRouter({ service: studyService, requireFirebaseUser, logger }));
  app.use('/study', createStudyRouter({ service: studyService, requireFirebaseUser, logger, planRateLimit, metrics }));

  const taskStateService = dependencies.taskStateService || createTaskStateService({ repository: createFirestoreTaskStateRepository(db) });
  const taskStateRoute = (handler) => asyncRoute(async (req, res) => {
    try {
      res.json(await handler(req));
    } catch (error) {
      if (error instanceof TaskStateError) {
        res.status(error.statusCode).json({ error: error.code, message: error.message, requestId: req.requestId });
        return;
      }
      throw error;
    }
  });
  async function executeUserScrape(uid, { signal } = {}) {
    const startedAt = Date.now();
    const sessionDoc = await db.collection('sceleSessions').doc(uid).get();
    if (!sessionDoc.exists) {
      return { httpStatus: 404, status: 'failed', error: 'SCELE_SESSION_NOT_FOUND', message: 'Sesi SCELE tidak ditemukan. Silakan login ulang.' };
    }
    const sessionData = sessionDoc.data();
    if (sessionData?.sessionStatus === 'expired') {
      return { httpStatus: 401, status: 'failed', error: 'SCELE_SESSION_EXPIRED', message: 'Sesi SCELE tidak valid atau sudah expired.' };
    }
    let storageState;
    try {
      storageState = decryptJson(sessionData.storageState, { aad: uid, previousKeys: dependencies.previousSessionKeys });
    } catch {
      return { httpStatus: 503, status: 'failed', error: 'SCELE_SESSION_UNAVAILABLE', message: 'Sesi SCELE tidak dapat digunakan. Silakan login ulang.' };
    }

    const activityRepository = createFirestoreActivityRepository(db, { historyRetentionCount: activityHistoryRetentionCount });
    const scrapeService = createScrapeService({
      gate: new DistributedScrapeGate({ localGate: localScrapeGate, repository: createFirestoreScrapeCoordinationRepository(db), cooldownSeconds, lockTtlSeconds }),
      runRepository: createFirestoreScrapeRunRepository(db, { retentionCount: scrapeRunRetentionCount }),
      scrapeCourses: (state, options) => browserPool.run((poolSignal) => scrapeCourses(state, { ...options, signal: poolSignal }), { signal: options?.signal }),
      extractAssignments: extractAllAssignments,
      activityService: createActivityService({ repository: activityRepository, logger }), buildTimeline,
      async writeTimeline({ uid: timelineUid, timeline, runId }) {
        await db.collection('userTimelines').doc(timelineUid).set({ ...timeline, scrapedAt: FieldValue.serverTimestamp(), lastScrapeRunId: runId });
      }, syncGrades, logger,
    });
    const result = await scrapeService({ uid, storageState, signal });
    metrics.increment('scrape_runs_total', { statusGroup: result.status === 'failed' ? '5xx' : '2xx' });
    metrics.observe('scrape_duration_ms', Date.now() - startedAt, { statusGroup: result.status === 'failed' ? '5xx' : '2xx' });
    if (result.status === 'failed') metrics.increment('scrape_failures_total', { errorCode: result.error || 'SCRAPE_FAILED' });
    if (result.status === 'failed' && result.error === 'SCELE_SESSION_EXPIRED') {
      await db.collection('sceleSessions').doc(uid).set({ sessionStatus: 'expired', expiredAt: FieldValue.serverTimestamp() }, { merge: true }).catch(() => undefined);
    }
    const failedStatus = result.error === 'SCELE_SESSION_EXPIRED'
      ? 401
      : result.error === 'BROWSER_POOL_BUSY'
        ? 503
        : 502;
    return {
      ...result,
      httpStatus: result.status === 'failed' ? failedStatus : 200,
    };
  }

  app.get('/task-state/completed', requireFirebaseUser, taskStateRoute((req) => taskStateService.getCompleted(req.user.uid)));
  app.patch('/task-state/completed', requireFirebaseUser, taskStateRoute((req) => taskStateService.updateCompleted(req.user.uid, req.body)));
  app.use('/bot/discord', createDiscordRouter({
    db,
    requireFirebaseUser,
    triggerUserScrape: (uid) => executeUserScrape(uid),
    env,
    fetchImpl: dependencies.fetch,
    logger,
  }));

  app.post('/scrape', requireFirebaseUser, asyncRoute(async (req, res) => {
    try {
      const outcome = await executeUserScrape(req.user.uid, { signal: req.abortSignal });
      const { httpStatus, ...payload } = outcome;
      if (payload.error === 'BROWSER_POOL_BUSY') res.set('Retry-After', '10');
      if (httpStatus >= 400 && !payload.requestId) payload.requestId = req.requestId;
      res.status(httpStatus).json(payload);
    } catch (error) {
      metrics.increment('scrape_failures_total', { errorCode: error?.code || 'SCRAPE_SERVICE_ERROR' });
      if (error instanceof ScrapeControlError) {
        if (error.retryAfterSeconds) res.set('Retry-After', String(error.retryAfterSeconds));
        res.status(error.statusCode).json({ error: error.code, message: error.message, requestId: req.requestId, ...(error.retryAfterSeconds ? { retryAfterSeconds: error.retryAfterSeconds } : {}) });
        return;
      }
      throw error;
    }
  }));

  app.use((_req, res) => res.status(404).json({ error: 'ROUTE_NOT_FOUND', message: 'Endpoint tidak ditemukan.', requestId: _req.requestId }));
  app.use(createHttpErrorMiddleware(logger, metrics));
  return { app, logger, metrics, browserPool, rateLimiters: { loginRateLimit, importRateLimit, planRateLimit } };
}

export function startServer({ config = loadConfig(), dependencies } = {}) {
  const runtime = createApplication({ config, dependencies });
  const server = runtime.app.listen(config.port, () => runtime.logger.info('service_started', { port: config.port }));
  server.requestTimeout = Math.max(config.scrapeTimeoutMs + 5_000, config.importTimeoutMs + 5_000);
  server.headersTimeout = Math.min(server.requestTimeout, 65_000);
  const shutdown = createGracefulShutdown({
    server,
    logger: runtime.logger,
    graceMs: config.shutdownGraceMs,
    closeResources: async () => { runtime.browserPool?.abortAll(); },
  });
  const unregisterSignals = registerShutdownSignals({ shutdown });
  return { ...runtime, server, shutdown, unregisterSignals };
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  try { startServer(); }
  catch (error) {
    console.error(JSON.stringify({ level: 'error', event: 'startup_failed', errorCode: error?.code || 'STARTUP_FAILED', variable: error?.variable }));
    process.exitCode = 1;
  }
}
