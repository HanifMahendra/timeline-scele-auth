import { isValidActivityId } from './identity.js';

const ALLOWED_EVENT_TYPES = new Set([
  'created',
  'content_changed',
  'deadline_changed',
  'marked_missing',
  'reappeared',
]);
const ALLOWED_CHANGED_FIELDS = new Set([
  'title',
  'deadlineISO',
  'deadlineText',
  'type',
  'moduleType',
  'url',
  'urlValid',
  'contentHash',
]);

export class ActivityHistoryError extends Error {
  constructor(code, message, statusCode) {
    super(message);
    this.name = 'ActivityHistoryError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function parseHistoryLimit(value, defaultLimit = 10, maxLimit = 50) {
  if (value === undefined || value === '') return defaultLimit;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) return defaultLimit;
  return Math.min(parsed, maxLimit);
}

function timestampIso(value) {
  const date =
    value instanceof Date
      ? value
      : value && typeof value.toDate === 'function'
        ? value.toDate()
        : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function sanitizedEvent(entry) {
  const eventType = ALLOWED_EVENT_TYPES.has(entry.eventType)
    ? entry.eventType
    : 'content_changed';
  const changedFields = Array.isArray(entry.changedFields)
    ? entry.changedFields
        .filter((field) => ALLOWED_CHANGED_FIELDS.has(field))
        .slice(0, 20)
    : [];
  const hasPreviousDeadline =
    entry.previous &&
    Object.prototype.hasOwnProperty.call(entry.previous, 'deadlineISO');
  const hasCurrentDeadline =
    entry.current &&
    Object.prototype.hasOwnProperty.call(entry.current, 'deadlineISO');

  return {
    eventType,
    occurredAt: timestampIso(entry.occurredAt),
    ...(hasPreviousDeadline
      ? { previousDeadlineISO: entry.previous.deadlineISO }
      : {}),
    ...(hasCurrentDeadline
      ? { currentDeadlineISO: entry.current.deadlineISO }
      : {}),
    ...(entry.previous?.title
      ? { previousTitle: String(entry.previous.title).slice(0, 200) }
      : {}),
    ...(entry.current?.title
      ? { currentTitle: String(entry.current.title).slice(0, 200) }
      : {}),
    ...(changedFields.length > 0 ? { changedFields } : {}),
  };
}

export function createActivityHistoryService({ repository }) {
  return {
    async getHistory({ uid, activityId, limit }) {
      if (!isValidActivityId(activityId)) {
        throw new ActivityHistoryError(
          'ACTIVITY_ID_INVALID',
          'The activity ID is invalid.',
          400
        );
      }
      const boundedLimit = parseHistoryLimit(limit);
      const result = await repository.loadHistory(uid, activityId, boundedLimit);
      if (!result.exists) {
        throw new ActivityHistoryError(
          'ACTIVITY_NOT_FOUND',
          'Activity history was not found.',
          404
        );
      }

      return {
        activityId,
        history: result.history.map(sanitizedEvent),
      };
    },
  };
}
