import crypto from 'node:crypto';
import { parseUserGradeReport } from './sceleGradeReport.js';
import { validateComponentInput, validateGradebookInput } from './gradeValidation.js';

// Keeps one gradebook per active SCELE course and mirrors released SCELE
// grades into it. The user owns everything else: categories, weights,
// component names, and any score they typed by hand (scoreOrigin "manual"
// stops further overwrites). Archived gradebooks/components are left alone.

const COMPONENT_TYPE_BY_MODULE = {
  assign: 'assignment',
  workshop: 'assignment',
  quiz: 'quiz',
  forum: 'participation',
  lesson: 'quiz',
  h5pactivity: 'quiz',
};

export function sceleGradebookId(courseId) {
  return `scele_${courseId}`;
}

export function sceleComponentId(courseId, itemId) {
  const digest = crypto.createHash('sha256').update(`${courseId}:${itemId}`).digest('hex').slice(0, 40);
  return `scele_${digest}`;
}

export function semesterLabel(courseName) {
  const match = String(courseName || '').match(/\b(Gasal|Ganjil|Genap)\s+((?:19|20)\d{2})\s*[/-]\s*((?:19|20)\d{2})\b/i);
  if (!match) return undefined;
  const term = match[1].toLowerCase() === 'genap' ? 'Genap' : 'Gasal';
  return `${term} ${match[2]}/${match[3]}`;
}

// Returns null when a released grade has no readable range: guessing "out of
// 100" would silently turn 2/10 into 2%.
function scoreFields(item, gradingScale) {
  const hasRange = Number.isFinite(item.rangeMax) && item.rangeMax > 0;
  if (item.grade !== null && !hasRange) return null;
  const rangeMax = hasRange ? item.rangeMax : 100;
  if (item.grade === null) {
    return { scoreStatus: 'pending', earnedScore: null, ...(gradingScale === 'points' ? { maxScore: rangeMax } : {}) };
  }
  if (gradingScale === 'points') return { scoreStatus: 'known', earnedScore: item.grade, maxScore: rangeMax };
  return { scoreStatus: 'known', earnedScore: (item.grade / rangeMax) * 100 };
}

function sameScore(component, fields) {
  return component.scoreStatus === fields.scoreStatus &&
    (component.earnedScore ?? null) === (fields.earnedScore ?? null) &&
    (fields.maxScore === undefined || component.maxScore === fields.maxScore);
}

export function createSceleGradeSync({ repository, limits, logger = {} }) {
  async function gradebookForCourse(uid, course, activeGradebooks) {
    const userOwned = activeGradebooks.find((gradebook) => gradebook.courseId === course.courseId && !gradebook.id.startsWith('scele_'));
    if (userOwned) return userOwned;

    const id = sceleGradebookId(course.courseId);
    const existing = await repository.getGradebook(uid, id);
    if (existing) return existing.status === 'archived' ? null : existing;
    if (activeGradebooks.length >= limits.gradebooks) return null;

    const input = validateGradebookInput({
      courseId: course.courseId,
      courseName: String(course.name || '').slice(0, 120),
      semester: semesterLabel(course.name),
      gradingScale: 'points',
    });
    const created = await repository.createGradebookWithId(uid, id, input);
    activeGradebooks.push(created);
    return created;
  }

  return async function syncGrades({ uid, scrapeResults, assignments = [] }) {
    const visibleActivityIds = new Set(assignments.map((task) => task.activityId));
    const summary = { status: 'success', gradebooks: 0, createdComponents: 0, updatedComponents: 0, skippedItems: 0 };
    const activeGradebooks = await repository.listGradebooks(uid, limits.gradebooks + 1);

    for (const course of scrapeResults) {
      if (!course.success || !course.courseId) continue;
      const gradebook = await gradebookForCourse(uid, course, activeGradebooks);
      if (!gradebook) continue;
      summary.gradebooks += 1;
      if (!course.gradeReportHtml) continue;

      const { items } = parseUserGradeReport(course.gradeReportHtml);
      let activeComponentCount = (await repository.listComponents(uid, gradebook.id, limits.components + 1)).length;

      for (const [order, item] of items.entries()) {
        // Another class group's activity: never released to this student.
        if (item.inaccessibleActivity && item.grade === null) { summary.skippedItems += 1; continue; }

        const id = sceleComponentId(course.courseId, item.itemId);
        const fields = scoreFields(item, gradebook.gradingScale);
        if (!fields) { summary.skippedItems += 1; continue; }
        const sceleSource = { itemId: item.itemId, grade: item.grade, rangeMax: item.rangeMax, syncedAt: new Date() };
        try {
          const existing = await repository.getComponent(uid, gradebook.id, id);
          if (existing) {
            if (existing.status === 'archived') continue;
            const update = { sceleSource };
            if (existing.scoreOrigin !== 'manual' && !sameScore(existing, fields)) {
              Object.assign(update, validateComponentInput({ ...existing, ...fields }, { gradingScale: gradebook.gradingScale, componentId: id }));
              summary.updatedComponents += 1;
            }
            await repository.updateComponent(uid, gradebook.id, id, update);
            continue;
          }
          if (activeComponentCount >= limits.components) { summary.skippedItems += 1; continue; }

          const activityId = item.cmid && item.moduleType ? `${course.courseId}:${item.moduleType}:${item.cmid}` : null;
          const validated = validateComponentInput({
            name: item.name,
            componentType: COMPONENT_TYPE_BY_MODULE[item.moduleType] || 'other',
            // Uncategorized until the user files it; inside a category it
            // takes an equal share (or the category's own aggregation).
            weightMode: 'equal_in_category',
            ...fields,
            linkedActivityId: activityId && visibleActivityIds.has(activityId) ? activityId : null,
            order: 1000 + order,
          }, { gradingScale: gradebook.gradingScale });
          await repository.createComponentWithId(uid, gradebook.id, id, { ...validated, sceleSource, scoreOrigin: 'scele' });
          activeComponentCount += 1;
          summary.createdComponents += 1;
        } catch (error) {
          summary.skippedItems += 1;
          logger.warn?.('grade_item_sync_skipped', { courseId: course.courseId, itemId: item.itemId, error: error?.code || 'SYNC_ITEM_FAILED' });
        }
      }
    }
    return summary;
  };
}
