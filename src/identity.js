import crypto from 'node:crypto';
import { validateSceleUrl } from './urlValidator.js';

const POSITIVE_ID_PATTERN = /^[1-9]\d*$/;
const MODULE_PATH_PATTERN = /^\/mod\/([a-z0-9_]+)\/view\.php\/?$/i;
const ACTIVITY_ID_PATTERN = /^[1-9]\d*:[a-z0-9_]+:[A-Za-z0-9_-]{1,128}$/;

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function normalizeIdentityTitle(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function isValidActivityId(value) {
  return typeof value === 'string' && ACTIVITY_ID_PATTERN.test(value);
}

function parseValidatedUrl(value) {
  const validation = validateSceleUrl(value);
  if (!validation.valid) return { validation, parsed: null };
  return {
    validation,
    parsed: new URL(validation.normalizedUrl),
  };
}

export function extractMoodleCourseId(value) {
  const { parsed } = parseValidatedUrl(value);
  if (!parsed || !/^\/course\/view\.php\/?$/i.test(parsed.pathname)) return null;

  const id = parsed.searchParams.get('id') || '';
  return POSITIVE_ID_PATTERN.test(id) ? id : null;
}

export function extractMoodleActivityParts(value) {
  const { parsed, validation } = parseValidatedUrl(value);
  if (!parsed) return null;

  const pathMatch = parsed.pathname.match(MODULE_PATH_PATTERN);
  const id = parsed.searchParams.get('id') || '';
  if (!pathMatch || !POSITIVE_ID_PATTERN.test(id)) return null;

  return {
    moduleType: pathMatch[1].toLowerCase(),
    moodleActivityId: id,
    normalizedUrl: validation.normalizedUrl,
  };
}

function inferModuleType(value, taskType) {
  const { parsed } = parseValidatedUrl(value);
  if (parsed) {
    const moduleMatch = parsed.pathname.match(/^\/mod\/([a-z0-9_]+)\//i);
    if (moduleMatch) return moduleMatch[1].toLowerCase();
    if (parsed.pathname.startsWith('/calendar/')) return 'calendar';
    if (parsed.pathname.startsWith('/course/')) return 'course';
  }

  if (taskType === 'assignment') return 'assign';
  return String(taskType || 'other').toLowerCase();
}

function normalizedPath(value) {
  const { parsed } = parseValidatedUrl(value);
  return parsed ? parsed.pathname.replace(/\/+/g, '/').toLowerCase() : '';
}

function canonicalUrl(value) {
  const { parsed } = parseValidatedUrl(value);
  if (!parsed) return '';

  parsed.hash = '';
  parsed.searchParams.sort();
  return parsed.toString();
}

export function buildActivityIdentity({ courseId, title, url, type }) {
  const normalizedCourseId = String(courseId || '');
  if (!POSITIVE_ID_PATTERN.test(normalizedCourseId)) {
    throw new TypeError('courseId must be a positive Moodle course ID.');
  }

  const validation = validateSceleUrl(url);
  const moodleParts = extractMoodleActivityParts(url);
  const moduleType = moodleParts?.moduleType || inferModuleType(url, type);

  if (moodleParts) {
    return {
      activityId: `${normalizedCourseId}:${moduleType}:${moodleParts.moodleActivityId}`,
      courseId: normalizedCourseId,
      moduleType,
      identitySource: 'moodle',
      url: moodleParts.normalizedUrl,
      urlValid: true,
    };
  }

  const fallbackInput = [
    normalizedCourseId,
    normalizedPath(url),
    normalizeIdentityTitle(title),
  ].join('|');

  return {
    activityId: `${normalizedCourseId}:fallback:${sha256(fallbackInput).slice(0, 24)}`,
    courseId: normalizedCourseId,
    moduleType,
    identitySource: 'fallback',
    url: validation.valid ? validation.normalizedUrl : '',
    urlValid: validation.valid,
  };
}

export function buildContentHash({
  title,
  deadlineISO,
  type,
  moduleType,
  url,
}) {
  return sha256(
    [
      normalizeIdentityTitle(title),
      deadlineISO || '',
      String(type || '').toLowerCase(),
      String(moduleType || '').toLowerCase(),
      canonicalUrl(url),
    ].join('|')
  );
}

export function addActivityMetadata(task, courseId) {
  const identity = buildActivityIdentity({
    courseId,
    title: task.title,
    url: task.url,
    type: task.type,
  });

  return {
    ...task,
    ...identity,
    contentHash: buildContentHash({
      title: task.title,
      deadlineISO: task.deadlineISO,
      type: task.type,
      moduleType: identity.moduleType,
      url: identity.url,
    }),
  };
}
