const ALLOWED_METRICS = new Set([
  'http_requests_total', 'http_request_duration_ms', 'scrape_runs_total',
  'scrape_duration_ms', 'scrape_failures_total', 'grade_imports_total',
  'grade_import_failures_total', 'study_plan_generations_total',
  'study_plan_generation_failures_total', 'firestore_operation_failures_total',
]);
const ALLOWED_LABELS = new Set(['route', 'statusGroup', 'errorCode', 'environment']);

function normalizeLabels(labels = {}) {
  const output = {};
  for (const [key, value] of Object.entries(labels)) {
    if (!ALLOWED_LABELS.has(key)) continue;
    output[key] = String(value).replace(/[^A-Za-z0-9_./:-]/g, '_').slice(0, 80);
  }
  return output;
}

export function createMetrics({ logger, environment = 'development' } = {}) {
  const state = new Map();
  function record(name, value, labels) {
    if (!ALLOWED_METRICS.has(name)) throw new Error(`Unknown metric: ${name}`);
    const safeLabels = normalizeLabels({ ...labels, environment });
    const key = `${name}|${JSON.stringify(safeLabels)}`;
    const next = (state.get(key) || 0) + value;
    state.set(key, next);
    logger?.info?.('metric', { metric: name, value, labels: safeLabels });
    return next;
  }
  return {
    increment: (name, labels) => record(name, 1, labels),
    observe: (name, value, labels) => record(name, Math.max(0, Number(value) || 0), labels),
    snapshot: () => new Map(state),
    reset: () => state.clear(),
  };
}

export function routeTemplate(req) {
  const base = String(req.baseUrl || '')
    .replace(/^\/gradebooks\/[^/]+\/imports$/, '/gradebooks/:gradebookId/imports');
  const route = req.route?.path;
  const routePath = Array.isArray(route) ? route[0] : route;
  if (routePath) return `${base}${routePath}`.replace(/\/+/g, '/').slice(0, 120);
  // An unmatched path is user-controlled and therefore unsuitable as a
  // metric label: recording it would create unbounded cardinality.
  return 'unmatched';
}
