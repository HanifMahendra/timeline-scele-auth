import { calculateStudyPriority } from './priorityCalculator.js';
import { validateTopicGraph } from './topicGraph.js';

const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

function parseDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
}

function addDays(value, amount) {
  const date = parseDate(value);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

export function dateInTimezone(value, timezone) {
  const date = value instanceof Date ? value : new Date(value);
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${byType.year}-${byType.month}-${byType.day}`;
}

function minutesFromTime(value) {
  const [hour, minute] = String(value).split(':').map(Number);
  return hour * 60 + minute;
}

function timeFromMinutes(value) {
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

function datesBetween(startDate, endDate) {
  const dates = [];
  for (let date = startDate; date <= endDate; date = addDays(date, 1)) dates.push(date);
  return dates;
}

function capacityForDate(dateValue, preferences) {
  const date = parseDate(dateValue);
  const day = DAY_NAMES[date.getUTCDay()];
  if (!preferences.availableDays.includes(day)) return null;
  if (!preferences.includeWeekends && (day === 'saturday' || day === 'sunday')) return null;
  const blocks = (preferences.preferredTimeBlocks ?? []).filter((block) => block.day === day);
  if (!blocks.length) return { day, capacity: preferences.defaultDailyMinutes, blocks: [] };
  const normalizedBlocks = blocks.map((block) => ({ start: minutesFromTime(block.startTime), end: minutesFromTime(block.endTime) }));
  const blockMinutes = normalizedBlocks.reduce((sum, block) => sum + block.end - block.start, 0);
  return { day, capacity: Math.min(preferences.defaultDailyMinutes, blockMinutes), blocks: normalizedBlocks };
}

function topicSignals(subject, topic, activities, gradebookBundles, now) {
  const explicitActivityIds = new Set(topic.linkedActivityIds ?? []);
  const relatedActivities = activities.filter((activity) =>
    activity.lifecycleState !== 'missing' && subject.sourceCourseId && activity.courseId === subject.sourceCourseId
  ).filter((activity) => explicitActivityIds.size === 0 || explicitActivityIds.has(activity.activityId));
  const deadlines = relatedActivities
    .filter((activity) => activity.deadlineISO)
    .map((activity) => {
      const difference = new Date(activity.deadlineISO).getTime() - now.getTime();
      return { activity, days: difference < 0 ? -1 : Math.ceil(difference / 86_400_000) };
    })
    .sort((a, b) => a.days - b.days);
  const bundle = gradebookBundles.find((entry) =>
    (subject.sourceGradebookId && (entry.gradebook?.id ?? entry.id) === subject.sourceGradebookId) ||
    (subject.sourceCourseId && (entry.gradebook?.courseId ?? entry.courseId) === subject.sourceCourseId)
  );
  const explicitComponentIds = new Set(topic.linkedGradeComponentIds ?? []);
  const pending = (bundle?.components ?? []).filter((component) => component.status !== 'archived' && component.scoreStatus === 'pending' && !component.isDropped).filter((component) => explicitComponentIds.size === 0 || explicitComponentIds.has(component.id));
  const weights = pending.map((component) => component.weightMode === 'fixed' && Number.isFinite(component.weight) ? component.weight : null).filter(Number.isFinite);
  const currentGrade = bundle?.result?.currentAverageOnGradedWeight ?? bundle?.summary?.currentAverageOnGradedWeight;
  const targetGrade = bundle?.gradebook?.targetScore ?? bundle?.targetScore;
  return {
    daysUntilDeadline: deadlines[0]?.days,
    activityIds: relatedActivities.map((activity) => activity.activityId).filter(Boolean),
    pendingComponentIds: pending.map((component) => component.id),
    pending: pending.length > 0,
    weight: weights.length ? Math.max(...weights) : undefined,
    hasUnknownWeight: pending.some((component) => component.weightMode === 'unknown' || component.weight == null),
    currentGrade,
    targetGrade,
  };
}

function reasonCodes(priority, signals, hasPrerequisites) {
  const reasons = [];
  if (priority.breakdown.deadlineUrgency > 0) reasons.push('upcoming_deadline');
  if (priority.breakdown.gradeWeight > 0) reasons.push('high_weight_component');
  if (priority.breakdown.targetGap > 0) reasons.push('low_current_grade');
  if (hasPrerequisites) reasons.push('prerequisite');
  if (priority.breakdown.manualOverride > 0) reasons.push('manual');
  if (!reasons.length) reasons.push('catalog_order');
  return reasons;
}

function difficultyRank(topic, preference) {
  const rank = { beginner: 0, intermediate: 1, advanced: 2 }[topic.difficulty] ?? 1;
  if (preference === 'easier_first') return rank;
  if (preference === 'harder_first') return -rank;
  return 0;
}

function topologicalPriorityOrder(topics, priorityByTopic, difficultyPreference) {
  const selected = new Map(topics.map((topic) => [topic.id, topic]));
  const indegree = new Map(topics.map((topic) => [topic.id, 0]));
  const dependents = new Map(topics.map((topic) => [topic.id, []]));
  for (const topic of topics) {
    for (const prerequisiteId of topic.prerequisiteTopicIds ?? []) {
      if (!selected.has(prerequisiteId)) continue;
      indegree.set(topic.id, indegree.get(topic.id) + 1);
      dependents.get(prerequisiteId).push(topic.id);
    }
  }
  const ready = topics.filter((topic) => indegree.get(topic.id) === 0);
  const result = [];
  while (ready.length) {
    ready.sort((left, right) =>
      priorityByTopic.get(right.id).score - priorityByTopic.get(left.id).score ||
      difficultyRank(left, difficultyPreference) - difficultyRank(right, difficultyPreference) ||
      (left.order ?? 0) - (right.order ?? 0) || left.id.localeCompare(right.id)
    );
    const topic = ready.shift();
    result.push(topic);
    for (const dependentId of dependents.get(topic.id)) {
      indegree.set(dependentId, indegree.get(dependentId) - 1);
      if (indegree.get(dependentId) === 0) ready.push(selected.get(dependentId));
    }
  }
  return result;
}

function startTimeForSession(dayState, plannedMinutes) {
  if (!dayState.blocks.length) return undefined;
  while (dayState.blockIndex < dayState.blocks.length) {
    const block = dayState.blocks[dayState.blockIndex];
    const cursor = Math.max(dayState.cursor ?? block.start, block.start);
    if (cursor + plannedMinutes <= block.end) {
      dayState.cursor = cursor + plannedMinutes;
      return timeFromMinutes(cursor);
    }
    dayState.blockIndex += 1;
    dayState.cursor = dayState.blocks[dayState.blockIndex]?.start;
  }
  return undefined;
}

export function generateStudyPlan({ subjects = [], topics = [], activities = [], gradebooks = [], components = [], preferences, startDate, endDate, now = new Date(), maxSessions = 400 }) {
  const warnings = [];
  const completedIds = new Set(topics.filter((topic) => topic.status === 'completed').map((topic) => topic.id));
  const skippedIds = new Set(topics.filter((topic) => topic.status === 'skipped').map((topic) => topic.id));
  const candidates = topics.filter((topic) => !completedIds.has(topic.id) && !skippedIds.has(topic.id));
  for (const subject of subjects) {
    const graph = validateTopicGraph(topics.filter((topic) => topic.subjectId === subject.id), subject.id);
    if (!graph.valid) throw new TypeError(`Invalid topic graph for subject ${subject.id}.`);
  }
  const blocked = candidates.filter((topic) => (topic.prerequisiteTopicIds ?? []).some((id) => skippedIds.has(id)));
  const schedulable = candidates.filter((topic) => !blocked.includes(topic));
  const bundleInputs = gradebooks.map((bundle) => ({ ...bundle, components: bundle.components ?? components.filter((item) => item.gradebookId === (bundle.gradebook?.id ?? bundle.id)) }));
  const subjectById = new Map(subjects.map((subject) => [subject.id, subject]));
  const priorityByTopic = new Map();
  for (const topic of schedulable) {
    const subject = subjectById.get(topic.subjectId);
    const signals = topicSignals(subject, topic, activities, bundleInputs, now);
    const priority = calculateStudyPriority({
      daysUntilDeadline: signals.daysUntilDeadline,
      gradeComponentWeight: signals.weight,
      gradeComponentPending: signals.pending,
      currentGrade: signals.currentGrade,
      targetGrade: signals.targetGrade,
      prerequisiteBlocked: (topic.prerequisiteTopicIds ?? []).some((id) => !completedIds.has(id)),
      userPriorityOverride: topic.userPriorityOverride,
    });
    if (signals.hasUnknownWeight && !priority.warnings.includes('GRADE_WEIGHT_UNKNOWN')) priority.warnings.push('GRADE_WEIGHT_UNKNOWN');
    priorityByTopic.set(topic.id, { ...priority, signals });
    for (const warning of priority.warnings) warnings.push({ code: warning, topicId: topic.id });
  }
  const ordered = topologicalPriorityOrder(schedulable, priorityByTopic, preferences.difficultyPreference);
  const dateStates = datesBetween(startDate, endDate).flatMap((date) => {
    const capacity = capacityForDate(date, preferences);
    return capacity && capacity.capacity > 0 ? [{ date, remaining: capacity.capacity, blocks: capacity.blocks, blockIndex: 0, cursor: capacity.blocks[0]?.start }] : [];
  });
  const totalAvailableMinutes = dateStates.reduce((sum, entry) => sum + entry.remaining, 0);
  if (!dateStates.length) warnings.push({ code: 'NO_AVAILABLE_TIME' });
  const sessions = [];
  const unscheduledTopics = blocked.map((topic) => ({ topicId: topic.id, remainingMinutes: topic.estimatedMinutes, reason: 'PREREQUISITE_SKIPPED' }));
  let dayIndex = 0;

  for (const topic of ordered) {
    let remaining = topic.estimatedMinutes;
    const priorityEntry = priorityByTopic.get(topic.id);
    while (remaining > 0 && dayIndex < dateStates.length && sessions.length < maxSessions) {
      const day = dateStates[dayIndex];
      if (day.remaining < preferences.minimumSessionMinutes && remaining > day.remaining) {
        dayIndex += 1;
        continue;
      }
      const target = Math.min(preferences.preferredSessionMinutes, preferences.maximumSessionMinutes, remaining, day.remaining);
      if (target < preferences.minimumSessionMinutes && remaining > target) {
        dayIndex += 1;
        continue;
      }
      const startTime = startTimeForSession(day, target);
      if (day.blocks.length && !startTime) {
        dayIndex += 1;
        continue;
      }
      const subject = subjectById.get(topic.subjectId);
      sessions.push({
        subjectId: topic.subjectId,
        topicId: topic.id,
        title: topic.title,
        scheduledDate: day.date,
        ...(startTime ? { startTime } : {}),
        plannedMinutes: target,
        priority: priorityEntry.score,
        priorityBreakdown: priorityEntry.breakdown,
        sourceReasons: reasonCodes(priorityEntry, priorityEntry.signals, (topic.prerequisiteTopicIds ?? []).length > 0),
        linkedActivityIds: priorityEntry.signals.activityIds,
        linkedGradeComponentIds: priorityEntry.signals.pendingComponentIds,
      });
      remaining -= target;
      day.remaining -= target;
      if (day.remaining === 0) dayIndex += 1;
    }
    if (remaining > 0) unscheduledTopics.push({ topicId: topic.id, remainingMinutes: remaining, reason: sessions.length >= maxSessions ? 'SESSION_LIMIT' : 'INSUFFICIENT_CAPACITY' });
  }
  const totalRequiredMinutes = candidates.reduce((sum, topic) => sum + topic.estimatedMinutes, 0);
  const totalScheduledMinutes = sessions.reduce((sum, session) => sum + session.plannedMinutes, 0);
  const unscheduledMinutes = unscheduledTopics.reduce((sum, topic) => sum + topic.remainingMinutes, 0);
  if (unscheduledMinutes > 0) warnings.push({ code: 'INSUFFICIENT_CAPACITY', unscheduledMinutes });
  if (sessions.length >= maxSessions && unscheduledMinutes > 0) warnings.push({ code: 'SESSION_LIMIT_REACHED', maxSessions });
  return { sessions, unscheduledTopics, warnings, summary: { totalAvailableMinutes, totalRequiredMinutes, totalScheduledMinutes, unscheduledMinutes } };
}
