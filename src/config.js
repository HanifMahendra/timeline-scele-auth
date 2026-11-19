const APP_ENVIRONMENTS = new Set(['development', 'test', 'staging', 'production']);
const DEFAULT_PRODUCTION_PROJECTS = ['timeline-automated-scraper'];
const DOMAIN_INTEGER_SPECS = [
  ['SCRAPE_COOLDOWN_SECONDS', 0, 86_400], ['SCRAPE_LOCK_TTL_SECONDS', 30, 3_600],
  ['SCRAPE_RUN_RETENTION_COUNT', 1, 500], ['ACTIVITY_HISTORY_RETENTION_COUNT', 1, 500],
  ['MAX_GRADEBOOKS_PER_USER', 1, 200], ['MAX_CATEGORIES_PER_GRADEBOOK', 1, 200],
  ['MAX_COMPONENTS_PER_GRADEBOOK', 1, 2_000], ['MAX_SCENARIOS_PER_GRADEBOOK', 1, 100],
  ['MAX_IMPORT_FILE_BYTES', 1, 20_971_520], ['MAX_IMPORT_ROWS', 1, 5_000],
  ['MAX_IMPORT_COLUMNS', 1, 100], ['MAX_IMPORT_SHEETS', 1, 50],
  ['MAX_IMPORT_CELL_LENGTH', 1, 10_000], ['MAX_IMPORT_TOTAL_CELLS', 1, 250_000],
  ['MAX_IMPORT_DRAFTS_PER_GRADEBOOK', 1, 50], ['IMPORT_DRAFT_TTL_HOURS', 1, 168],
  ['IMPORT_DRAFT_RETENTION_COUNT', 1, 50], ['MAX_IMPORT_COMMIT_ENTITIES', 1, 400],
  ['MAX_IMPORT_XLSX_UNCOMPRESSED_BYTES', 1, 104_857_600], ['MAX_IMPORT_ZIP_ENTRIES', 1, 10_000],
  ['MAX_SUBJECTS_PER_USER', 1, 500], ['MAX_TOPICS_PER_SUBJECT', 1, 1_000],
  ['MAX_STUDY_PLANS_PER_USER', 1, 200], ['MAX_SESSIONS_PER_PLAN', 1, 5_000],
  ['MAX_PLAN_HORIZON_DAYS', 1, 365], ['MAX_DAILY_STUDY_MINUTES', 1, 1_440],
  ['MAX_RESOURCES_PER_TOPIC', 1, 100], ['MAX_PLAN_DRAFTS_PER_USER', 1, 100],
  ['STUDY_PLAN_DRAFT_TTL_HOURS', 1, 168],
];

export class ConfigurationError extends Error {
  constructor(variable, reason = 'invalid') {
    super(`Configuration ${reason}: ${variable}.`);
    this.name = 'ConfigurationError';
    this.code = 'CONFIGURATION_INVALID';
    this.variable = variable;
  }
}

function requireString(env, name, { required = false, fallback = '' } = {}) {
  const value = String(env[name] ?? fallback).trim();
  if (required && !value) throw new ConfigurationError(name, 'missing');
  return value;
}

function integer(env, name, fallback, min, max) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^-?\d+$/.test(String(raw).trim())) throw new ConfigurationError(name);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new ConfigurationError(name);
  }
  return value;
}

function boolean(env, name, fallback = false) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new ConfigurationError(name);
}

function parseOrigin(raw, name, { requireHttps = false } = {}) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new ConfigurationError(name);
  }
  if (
    !['http:', 'https:'].includes(parsed.protocol) ||
    (requireHttps && parsed.protocol !== 'https:') ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash
  ) {
    throw new ConfigurationError(name);
  }
  return parsed.origin;
}

function parseOrigins(env, appEnv) {
  const raw = requireString(env, 'ALLOWED_ORIGINS', {
    required: appEnv === 'production' || appEnv === 'staging',
    fallback: appEnv === 'development' ? 'http://localhost:3001' : '',
  });
  const values = raw ? raw.split(',').map((item) => item.trim()).filter(Boolean) : [];
  if (values.includes('*')) throw new ConfigurationError('ALLOWED_ORIGINS');
  return [...new Set(values.map((item) => parseOrigin(item, 'ALLOWED_ORIGINS', {
    requireHttps: appEnv === 'production' || appEnv === 'staging',
  })))];
}

function decodeEncryptionKey(value) {
  try {
    const decoded = Buffer.from(value, 'base64');
    if (decoded.length !== 32 || decoded.toString('base64').replace(/=+$/, '') !== value.replace(/=+$/, '')) {
      throw new Error('invalid');
    }
    return true;
  } catch {
    throw new ConfigurationError('SESSION_ENCRYPTION_KEY');
  }
}

function validateServiceAccount(value) {
  try {
    const json = value.trim().startsWith('{')
      ? value
      : Buffer.from(value, 'base64').toString('utf8');
    const parsed = JSON.parse(json);
    if (!parsed || typeof parsed !== 'object' || !parsed.project_id || !parsed.client_email || !parsed.private_key) {
      throw new Error('invalid');
    }
    return parsed;
  } catch {
    throw new ConfigurationError('FIREBASE_SERVICE_ACCOUNT_JSON');
  }
}

function versionMetadata(env) {
  const version = requireString(env, 'APP_VERSION', { fallback: '0.1.0' }).slice(0, 40);
  const buildShaRaw = requireString(env, 'BUILD_SHA');
  if (buildShaRaw && !/^[a-f\d]{7,64}$/i.test(buildShaRaw)) throw new ConfigurationError('BUILD_SHA');
  const timestamp = requireString(env, 'BUILD_TIMESTAMP');
  if (timestamp && Number.isNaN(Date.parse(timestamp))) throw new ConfigurationError('BUILD_TIMESTAMP');
  return {
    version,
    buildSha: buildShaRaw ? buildShaRaw.slice(0, 12) : undefined,
    buildTimestamp: timestamp || undefined,
  };
}

export function assertSafeRuntimeEnvironment(config) {
  const productionProjects = new Set(config.productionProjectIds);
  const projectId = config.firebaseProjectId;
  const isProductionProject = productionProjects.has(projectId);
  const isDemoProject = /^demo-|(^|[-_])(test|staging)([-_]|$)/i.test(projectId);

  if (config.appEnv === 'production' && (!projectId || isDemoProject)) {
    throw new ConfigurationError('FIREBASE_PROJECT_ID', 'unsafe');
  }
  if (config.appEnv !== 'production' && isProductionProject && !config.allowProductionTargets) {
    throw new ConfigurationError('FIREBASE_PROJECT_ID', 'unsafe');
  }
  if (config.appEnv === 'staging' && config.stagingFirebaseProjectId !== projectId) {
    throw new ConfigurationError('STAGING_FIREBASE_PROJECT_ID', 'unsafe');
  }
  if (
    (config.appEnv === 'staging' || config.appEnv === 'production') &&
    config.serviceAccountProjectId !== projectId
  ) {
    throw new ConfigurationError('FIREBASE_SERVICE_ACCOUNT_JSON', 'unsafe');
  }
  if (config.appEnv === 'test' && config.requireFirestoreEmulator && !config.firestoreEmulatorHost) {
    throw new ConfigurationError('FIRESTORE_EMULATOR_HOST', 'missing');
  }
  if (
    config.appEnv === 'staging' &&
    config.stagingApiBaseUrl &&
    config.productionApiBaseUrls.includes(config.stagingApiBaseUrl) &&
    !config.allowProductionTargets
  ) {
    throw new ConfigurationError('STAGING_API_BASE_URL', 'unsafe');
  }
  if (
    config.appEnv === 'staging' &&
    config.allowedOrigins.some((origin) => config.productionDashboardOrigins.includes(origin)) &&
    !config.allowProductionTargets
  ) {
    throw new ConfigurationError('ALLOWED_ORIGINS', 'unsafe');
  }
  return config;
}

export function loadConfig(env = process.env) {
  const explicitAppEnv = requireString(env, 'APP_ENV');
  if (!explicitAppEnv && env.NODE_ENV === 'production') {
    throw new ConfigurationError('APP_ENV', 'missing');
  }
  const appEnv = explicitAppEnv || (env.NODE_ENV === 'test' ? 'test' : 'development');
  if (!APP_ENVIRONMENTS.has(appEnv)) throw new ConfigurationError('APP_ENV');
  const protectedRuntime = appEnv === 'production' || appEnv === 'staging';
  const firebaseProjectId = requireString(env, 'FIREBASE_PROJECT_ID', { required: protectedRuntime });
  const stagingFirebaseProjectId = requireString(env, 'STAGING_FIREBASE_PROJECT_ID', {
    required: appEnv === 'staging',
  });
  const serviceAccount = requireString(env, 'FIREBASE_SERVICE_ACCOUNT_JSON', { required: protectedRuntime });
  const encryptionKey = requireString(env, 'SESSION_ENCRYPTION_KEY', { required: protectedRuntime });
  const serviceAccountValue = serviceAccount ? validateServiceAccount(serviceAccount) : null;
  if (encryptionKey) decodeEncryptionKey(encryptionKey);
  for (const [name, min, max] of DOMAIN_INTEGER_SPECS) {
    if (env[name] !== undefined && env[name] !== '') integer(env, name, 0, min, max);
  }

  const productionProjectIds = requireString(env, 'PRODUCTION_FIREBASE_PROJECT_IDS', {
    fallback: DEFAULT_PRODUCTION_PROJECTS.join(','),
  }).split(',').map((item) => item.trim()).filter(Boolean);
  const productionApiBaseUrls = requireString(env, 'PRODUCTION_API_BASE_URLS', {
    fallback: 'https://hanifmhndra-timeline-scele-auth.hf.space',
  }).split(',').map((item) => parseOrigin(item.trim(), 'PRODUCTION_API_BASE_URLS', { requireHttps: true }));
  const productionDashboardOrigins = requireString(env, 'PRODUCTION_DASHBOARD_ORIGINS', {
    fallback: 'https://timeline-automated-scraper.web.app,https://timeline-automated-scraper.firebaseapp.com',
  }).split(',').map((item) => parseOrigin(item.trim(), 'PRODUCTION_DASHBOARD_ORIGINS', { requireHttps: true }));
  const stagingApiRaw = requireString(env, 'STAGING_API_BASE_URL', { required: appEnv === 'staging' });

  const config = {
    appEnv,
    port: integer(env, 'PORT', 7860, 1, 65535),
    firebaseProjectId,
    stagingFirebaseProjectId,
    serviceAccountProjectId: serviceAccountValue?.project_id || '',
    allowedOrigins: parseOrigins(env, appEnv),
    firestoreEmulatorHost: requireString(env, 'FIRESTORE_EMULATOR_HOST'),
    requireFirestoreEmulator: boolean(env, 'REQUIRE_FIRESTORE_EMULATOR', false),
    allowProductionTargets: boolean(env, 'ALLOW_PRODUCTION_TARGETS', false),
    productionProjectIds,
    productionApiBaseUrls,
    productionDashboardOrigins,
    stagingApiBaseUrl: stagingApiRaw
      ? parseOrigin(stagingApiRaw, 'STAGING_API_BASE_URL', { requireHttps: true })
      : '',
    trustProxyHops: integer(env, 'TRUST_PROXY_HOPS', protectedRuntime ? 1 : 0, 0, 3),
    requestTimeoutMs: integer(env, 'REQUEST_TIMEOUT_MS', 30_000, 1_000, 120_000),
    importTimeoutMs: integer(env, 'IMPORT_REQUEST_TIMEOUT_MS', 120_000, 5_000, 300_000),
    scrapeTimeoutMs: integer(env, 'SCRAPE_REQUEST_TIMEOUT_MS', 180_000, 30_000, 600_000),
    shutdownGraceMs: integer(env, 'SHUTDOWN_GRACE_MS', 20_000, 1_000, 60_000),
    loginRateLimit: integer(env, 'AUTH_LOGIN_RATE_LIMIT', 10, 1, 100),
    importRateLimit: integer(env, 'IMPORT_UPLOAD_RATE_LIMIT', 10, 1, 100),
    planRateLimit: integer(env, 'STUDY_PLAN_RATE_LIMIT', 20, 1, 200),
    rateLimitWindowMs: integer(env, 'RATE_LIMIT_WINDOW_MS', 60_000, 1_000, 3_600_000),
    maxConcurrentBrowsers: integer(env, 'MAX_CONCURRENT_BROWSERS', 2, 1, 10),
    browserQueueTimeoutMs: integer(env, 'BROWSER_QUEUE_TIMEOUT_MS', 15_000, 500, 120_000),
    ...versionMetadata(env),
  };
  Object.defineProperty(config, 'rawEnv', { value: { ...env }, enumerable: false });
  return assertSafeRuntimeEnvironment(config);
}

export const configInternals = { integer, boolean, parseOrigin, decodeEncryptionKey };
