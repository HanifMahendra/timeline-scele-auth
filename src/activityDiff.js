import crypto from 'node:crypto';
import { isValidActivityId, normalizeIdentityTitle } from './identity.js';
import { validateSceleUrl } from './urlValidator.js';

const CONTENT_FIELDS = [
  'title',
  'deadlineISO',
  'deadlineText',
  'type',
  'moduleType',
  'url',
  'urlValid',
];

function asDate(value) {
  if (value instanceof Date) return new Date(value.getTime());
  if (value && typeof value.toDate === 'function') return value.toDate();
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  return undefined;
}

function requireNow(value) {
  const parsed = asDate(value);
  if (!parsed) throw new TypeError('diffActivities now must be a valid date.');
  return parsed;
}

function safeUrl(value) {
  const validation = validateSceleUrl(value);
  return validation.valid ? validation.normalizedUrl : '';
}

function normalizedCurrentActivity(task, uid) {
  if (!isValidActivityId(task.activityId)) {
    throw new TypeError('Every current activity must have a valid stable activityId.');
  }

  const url = safeUrl(task.url);
  return {
    activityId: task.activityId,
    uid,
    courseId: String(task.courseId || ''),
    courseName: String(task.course || '').replace(/\s+/g, ' ').trim().slice(0, 200),
    moduleType: String(task.moduleType || 'other').toLowerCase(),
    type: String(task.type || 'other').toLowerCase(),
    title: String(task.title || '').replace(/\s+/g, ' ').trim().slice(0, 200),
    normalizedTitle: normalizeIdentityTitle(task.title),
    deadlineText: task.deadlineText || null,
    deadlineISO: task.deadlineISO || null,
    url,
    urlValid: Boolean(task.urlValid !== false && url),
    identitySource: task.identitySource === 'moodle' ? 'moodle' : 'fallback',
    contentHash: String(task.contentHash || ''),
  };
}

function comparableSnapshot(value) {
  return {
    title: String(value?.title || ''),
    deadlineISO: value?.deadlineISO || null,
    deadlineText: value?.deadlineText || null,
    type: String(value?.type || 'other'),
    moduleType: String(value?.moduleType || 'other'),
    url: safeUrl(value?.url),
    urlValid: Boolean(value?.urlValid !== false && safeUrl(value?.url)),
  };
}

function changedFields(previous, current) {
  const before = comparableSnapshot(previous);
  const after = comparableSnapshot(current);
  const fields = CONTENT_FIELDS.filter((field) => before[field] !== after[field]);
  if (previous.contentHash !== current.contentHash && fields.length === 0) {
    fields.push('contentHash');
  }
  return fields;
}

function historyView(value) {
  if (!value) return undefined;
  return {
    title: String(value.title || ''),
    deadlineISO: value.deadlineISO || null,
    contentHash: String(value.contentHash || ''),
    url: safeUrl(value.url),
  };
}

function historyId({ runId, activityId, eventType }) {
  return crypto
    .createHash('sha256')
    .update(`${runId}|${activityId}|${eventType}`)
    .digest('hex')
    .slice(0, 40);
}

function createHistory({
  uid,
  activityId,
  runId,
  eventType,
  now,
  previous,
  current,
  fields = [],
}) {
  return {
    historyId: historyId({ runId, activityId, eventType }),
    uid,
    activityId,
    runId,
    eventType,
    occurredAt: now,
    ...(previous ? { previous: historyView(previous) } : {}),
    ...(current ? { current: historyView(current) } : {}),
    ...(fields.length > 0 ? { changedFields: [...fields] } : {}),
  };
}

function previousVersion(previous) {
  return Number.isInteger(previous?.version) && previous.version > 0
    ? previous.version
    : 1;
}

function isoTimestamp(value) {
  return asDate(value)?.toISOString();
}

function enrichProjection(task, snapshot, previous, fields) {
  const deadlineChanged = fields.some(
    (field) => field === 'deadlineISO' || field === 'deadlineText'
  );
  return {
    ...task,
    changeState: snapshot.changeState,
    lifecycleState: 'active',
    version: snapshot.version,
    ...(deadlineChanged && previous?.deadlineISO
      ? { previousDeadlineISO: previous.deadlineISO }
      : {}),
    ...(snapshot.lastChangedAt
      ? { lastChangedAt: isoTimestamp(snapshot.lastChangedAt) }
      : {}),
  };
}

export function diffActivities({
  uid,
  previousActivities,
  currentActivities,
  successfulCourseIds = [],
  runId,
  now,
  allowMissing = true,
  isBootstrapRun = false,
}) {
  const occurredAt = requireNow(now);
  const previousById = new Map(
    previousActivities.map((activity) => [activity.activityId, activity])
  );
  const successfulCourses = new Set(successfulCourseIds.map(String));
  const seenIds = new Set();
  const snapshotWrites = [];
  const historyEntries = [];
  const projectionActivities = [];
  const summary = {
    new: 0,
    unchanged: 0,
    changed: 0,
    missing: 0,
    reappeared: 0,
  };

  for (const task of currentActivities) {
    const current = normalizedCurrentActivity(task, uid);
    if (seenIds.has(current.activityId)) {
      throw new TypeError(`Duplicate activityId in current scrape: ${current.activityId}`);
    }
    seenIds.add(current.activityId);

    const previous = previousById.get(current.activityId);
    let snapshot;
    let fields = [];

    if (!previous) {
      const projectionState = isBootstrapRun ? 'unchanged' : 'new';
      snapshot = {
        ...current,
        lifecycleState: 'active',
        changeState: projectionState,
        firstSeenAt: occurredAt,
        lastSeenAt: occurredAt,
        firstSeenRunId: runId,
        lastSeenRunId: runId,
        version: 1,
      };
      summary[projectionState] += 1;
      historyEntries.push(
        createHistory({
          uid,
          activityId: current.activityId,
          runId,
          eventType: 'created',
          now: occurredAt,
          current,
        })
      );
    } else if (previous.lifecycleState === 'missing') {
      fields = changedFields(previous, current);
      const contentChanged = previous.contentHash !== current.contentHash;
      snapshot = {
        ...current,
        lifecycleState: 'active',
        changeState: 'reappeared',
        firstSeenAt: asDate(previous.firstSeenAt) || occurredAt,
        lastSeenAt: occurredAt,
        reappearedAt: occurredAt,
        firstSeenRunId: previous.firstSeenRunId || runId,
        lastSeenRunId: runId,
        version: previousVersion(previous) + (contentChanged ? 1 : 0),
        ...(contentChanged
          ? {
              lastChangedAt: occurredAt,
              lastChangedRunId: runId,
            }
          : {
              ...(previous.lastChangedAt
                ? { lastChangedAt: asDate(previous.lastChangedAt) }
                : {}),
              ...(previous.lastChangedRunId
                ? { lastChangedRunId: previous.lastChangedRunId }
                : {}),
            }),
      };
      summary.reappeared += 1;
      historyEntries.push(
        createHistory({
          uid,
          activityId: current.activityId,
          runId,
          eventType: 'reappeared',
          now: occurredAt,
          previous,
          current,
          fields,
        })
      );
    } else if (previous.contentHash === current.contentHash) {
      snapshot = {
        ...current,
        lifecycleState: 'active',
        changeState: 'unchanged',
        firstSeenAt: asDate(previous.firstSeenAt) || occurredAt,
        lastSeenAt: occurredAt,
        firstSeenRunId: previous.firstSeenRunId || runId,
        lastSeenRunId: runId,
        version: previousVersion(previous),
        ...(previous.lastChangedAt
          ? { lastChangedAt: asDate(previous.lastChangedAt) }
          : {}),
        ...(previous.lastChangedRunId
          ? { lastChangedRunId: previous.lastChangedRunId }
          : {}),
        ...(previous.reappearedAt
          ? { reappearedAt: asDate(previous.reappearedAt) }
          : {}),
      };
      summary.unchanged += 1;
    } else {
      fields = changedFields(previous, current);
      const deadlineChanged = fields.some(
        (field) => field === 'deadlineISO' || field === 'deadlineText'
      );
      snapshot = {
        ...current,
        lifecycleState: 'active',
        changeState: 'changed',
        firstSeenAt: asDate(previous.firstSeenAt) || occurredAt,
        lastSeenAt: occurredAt,
        lastChangedAt: occurredAt,
        firstSeenRunId: previous.firstSeenRunId || runId,
        lastSeenRunId: runId,
        lastChangedRunId: runId,
        version: previousVersion(previous) + 1,
        ...(previous.reappearedAt
          ? { reappearedAt: asDate(previous.reappearedAt) }
          : {}),
      };
      summary.changed += 1;
      historyEntries.push(
        createHistory({
          uid,
          activityId: current.activityId,
          runId,
          eventType: deadlineChanged ? 'deadline_changed' : 'content_changed',
          now: occurredAt,
          previous,
          current,
          fields,
        })
      );
    }

    snapshotWrites.push(snapshot);
    projectionActivities.push(enrichProjection(task, snapshot, previous, fields));
  }

  if (allowMissing) {
    for (const previous of previousActivities) {
      if (
        previous.lifecycleState !== 'active' ||
        seenIds.has(previous.activityId) ||
        !successfulCourses.has(String(previous.courseId))
      ) {
        continue;
      }

      const missingSnapshot = {
        ...previous,
        uid,
        lifecycleState: 'missing',
        changeState: previous.changeState || 'unchanged',
        missingSince: occurredAt,
      };
      snapshotWrites.push(missingSnapshot);
      summary.missing += 1;
      historyEntries.push(
        createHistory({
          uid,
          activityId: previous.activityId,
          runId,
          eventType: 'marked_missing',
          now: occurredAt,
          previous,
          current: missingSnapshot,
        })
      );
    }
  }

  return {
    snapshotWrites,
    historyEntries,
    projectionActivities,
    summary,
    isBootstrapRun,
  };
}
