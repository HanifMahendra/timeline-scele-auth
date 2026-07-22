function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

export function calculateStudyPriority(input = {}) {
  const warnings = [];
  const breakdown = { deadlineUrgency: 0, gradeWeight: 0, targetGap: 0, prerequisite: 0, manualOverride: 0 };
  if (Number.isFinite(input.daysUntilDeadline)) {
    if (input.daysUntilDeadline < 0) {
      breakdown.deadlineUrgency = 40;
      warnings.push('DEADLINE_ALREADY_PASSED');
    } else {
      breakdown.deadlineUrgency = Number((40 * clamp((14 - input.daysUntilDeadline) / 14, 0, 1)).toFixed(2));
    }
  }
  if (input.gradeComponentPending && Number.isFinite(input.gradeComponentWeight)) {
    breakdown.gradeWeight = Number((25 * clamp(input.gradeComponentWeight / 30, 0, 1)).toFixed(2));
  } else if (input.gradeComponentPending && input.gradeComponentWeight == null) {
    warnings.push('GRADE_WEIGHT_UNKNOWN');
  }
  if (Number.isFinite(input.currentGrade) && Number.isFinite(input.targetGrade)) {
    breakdown.targetGap = Number((20 * clamp((input.targetGrade - input.currentGrade) / 30, 0, 1)).toFixed(2));
  }
  if (input.prerequisiteBlocked) breakdown.prerequisite = 10;
  if (Number.isFinite(input.userPriorityOverride)) {
    breakdown.manualOverride = Number((20 * clamp(input.userPriorityOverride / 100, 0, 1)).toFixed(2));
  }
  const score = Number(clamp(Object.values(breakdown).reduce((sum, value) => sum + value, 0), 0, 100).toFixed(2));
  const reasons = Object.entries(breakdown).filter(([, value]) => value > 0).map(([key]) => key);
  if (!reasons.length) reasons.push('catalogOrder');
  return { score, reasons, warnings, breakdown };
}
