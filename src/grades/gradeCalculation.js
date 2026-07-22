const EPSILON = 1e-9;

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function warning(code, details = {}) {
  return { code, ...details };
}

function activeComponent(component) {
  return component.status !== 'archived';
}

function calculationEligible(component) {
  return (
    activeComponent(component) &&
    component.scoreStatus !== 'excluded' &&
    component.scoreStatus !== 'not_applicable'
  );
}

function scoreForComponent(component, gradingScale, assumedScore) {
  if (isFiniteNumber(assumedScore)) {
    return { score: assumedScore, source: 'assumed' };
  }
  if (component.scoreStatus !== 'known' || !isFiniteNumber(component.earnedScore)) {
    return { score: null, source: 'pending' };
  }
  return {
    score: normalizeComponentScore(component, { gradingScale }),
    source: 'actual',
  };
}

function collectDropState(category, components, gradingScale, assumptions = new Map()) {
  const warnings = [];
  const dropReasons = new Map();
  const eligible = components.filter(calculationEligible);

  for (const component of eligible) {
    if (component.isDropped) dropReasons.set(component.id, 'manual');
  }

  const candidates = eligible
    .filter((component) => !component.isBonus && !dropReasons.has(component.id))
    .map((component) => {
      try {
        const result = scoreForComponent(
          component,
          gradingScale,
          assumptions.get(component.id)
        );
        return result.score === null ? null : { component, score: result.score };
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort(
      (left, right) =>
        left.score - right.score || left.component.id.localeCompare(right.component.id)
    );

  const requestedDropCount = Number.isInteger(category.dropLowestCount)
    ? Math.max(0, category.dropLowestCount)
    : 0;
  if (requestedDropCount > 0 && candidates.length <= requestedDropCount) {
    warnings.push(
      warning('INSUFFICIENT_COMPONENTS_FOR_DROP', {
        categoryId: category.id,
        requested: requestedDropCount,
        available: candidates.length,
      })
    );
  }

  const safeDropCount = Math.min(
    requestedDropCount,
    Math.max(0, candidates.length - 1)
  );
  for (const candidate of candidates.slice(0, safeDropCount)) {
    if (!dropReasons.has(candidate.component.id)) {
      dropReasons.set(candidate.component.id, 'automatic');
    }
  }

  return { eligible, dropReasons, warnings };
}

function allocateFixedCategory(category, components, warnings) {
  const allocations = new Map();
  const categoryWeight = category.weight;
  if (!isFiniteNumber(categoryWeight)) {
    for (const component of components) allocations.set(component.id, null);
    warnings.push(warning('UNKNOWN_WEIGHT', { categoryId: category.id }));
    return { allocations, unresolvedWeight: 0, hasUnknownAmount: true };
  }
  if (components.length === 0) {
    warnings.push(
      warning('EMPTY_CATEGORY', {
        categoryId: category.id,
        weight: categoryWeight,
      })
    );
    return {
      allocations,
      unresolvedWeight: categoryWeight,
      hasUnknownAmount: false,
    };
  }

  if (category.aggregation === 'simple_mean') {
    const equalWeight = categoryWeight / components.length;
    for (const component of components) allocations.set(component.id, equalWeight);
    return { allocations, unresolvedWeight: 0, hasUnknownAmount: false };
  }

  if (category.aggregation === 'sum_points') {
    const invalid = components.filter(
      (component) => !isFiniteNumber(component.maxScore) || component.maxScore <= 0
    );
    if (invalid.length > 0) {
      for (const component of components) allocations.set(component.id, null);
      for (const component of invalid) {
        warnings.push(
          warning('INVALID_MAX_SCORE', {
            componentId: component.id,
            categoryId: category.id,
          })
        );
      }
      return { allocations, unresolvedWeight: categoryWeight, hasUnknownAmount: false };
    }

    const totalMax = components.reduce(
      (total, component) => total + component.maxScore,
      0
    );
    for (const component of components) {
      allocations.set(component.id, categoryWeight * (component.maxScore / totalMax));
    }
    return { allocations, unresolvedWeight: 0, hasUnknownAmount: false };
  }

  const fixed = components.filter(
    (component) =>
      component.weightMode === 'fixed' && isFiniteNumber(component.weight)
  );
  const equal = components.filter(
    (component) => component.weightMode === 'equal_in_category'
  );
  const unknown = components.filter(
    (component) =>
      component.weightMode === 'unknown' ||
      (component.weightMode === 'fixed' && !isFiniteNumber(component.weight))
  );
  const fixedShare = fixed.reduce((total, component) => total + component.weight, 0);

  for (const component of fixed) {
    allocations.set(component.id, categoryWeight * (component.weight / 100));
  }

  if (fixedShare > 100 + EPSILON) {
    warnings.push(
      warning('CATEGORY_COMPONENT_WEIGHT_ABOVE_100', {
        categoryId: category.id,
        total: fixedShare,
      })
    );
  }

  if (unknown.length > 0) {
    for (const component of [...equal, ...unknown]) {
      allocations.set(component.id, null);
      warnings.push(
        warning('UNKNOWN_WEIGHT', {
          componentId: component.id,
          categoryId: category.id,
        })
      );
    }
    const knownAllocated = fixed.reduce(
      (total, component) => total + allocations.get(component.id),
      0
    );
    return {
      allocations,
      unresolvedWeight: Math.max(0, categoryWeight - knownAllocated),
      hasUnknownAmount: unknown.length > 0 || equal.length > 0,
    };
  }

  const remainingShare = Math.max(0, 100 - fixedShare);
  if (equal.length > 0) {
    const equalShare = remainingShare / equal.length;
    for (const component of equal) {
      allocations.set(component.id, categoryWeight * (equalShare / 100));
    }
  }

  const allocated = [...allocations.values()].reduce(
    (total, value) => total + (value ?? 0),
    0
  );
  const unresolvedWeight = Math.max(0, categoryWeight - allocated);
  if (unresolvedWeight > EPSILON) {
    warnings.push(
      warning('CATEGORY_WEIGHT_UNALLOCATED', {
        categoryId: category.id,
        weight: unresolvedWeight,
      })
    );
  }
  return { allocations, unresolvedWeight, hasUnknownAmount: false };
}

function buildWeightPlan({
  gradebook,
  categories,
  components,
  assumptions,
}) {
  const warnings = [];
  const allocations = new Map();
  const dropReasons = new Map();
  let unresolvedWeight = 0;
  let hasUnknownAmount = false;
  const activeCategories = categories.filter(
    (category) => category.status !== 'archived'
  );
  const archivedCategoryIds = new Set(
    categories
      .filter((category) => category.status === 'archived')
      .map((category) => category.id)
  );
  const categoryById = new Map(
    activeCategories.map((category) => [category.id, category])
  );

  for (const category of activeCategories) {
    const categoryComponents = components.filter(
      (component) =>
        component.categoryId === category.id &&
        calculationEligible(component) &&
        !component.isBonus
    );
    const dropState = collectDropState(
      category,
      categoryComponents,
      gradebook.gradingScale,
      assumptions
    );
    warnings.push(...dropState.warnings);
    for (const [componentId, reason] of dropState.dropReasons) {
      dropReasons.set(componentId, reason);
      allocations.set(componentId, 0);
    }
    const included = dropState.eligible.filter(
      (component) => !dropState.dropReasons.has(component.id)
    );

    if (category.weightMode === 'fixed') {
      const result = allocateFixedCategory(category, included, warnings);
      for (const [componentId, weight] of result.allocations) {
        allocations.set(componentId, weight);
      }
      unresolvedWeight += result.unresolvedWeight;
      hasUnknownAmount ||= result.hasUnknownAmount;
      continue;
    }

    if (category.weightMode === 'derived') {
      for (const component of included) {
        if (
          component.weightMode === 'fixed' &&
          isFiniteNumber(component.weight)
        ) {
          allocations.set(component.id, component.weight);
        } else {
          allocations.set(component.id, null);
          hasUnknownAmount = true;
          warnings.push(
            warning('UNKNOWN_WEIGHT', {
              componentId: component.id,
              categoryId: category.id,
            })
          );
        }
      }
      continue;
    }

    hasUnknownAmount = true;
    warnings.push(warning('UNKNOWN_WEIGHT', { categoryId: category.id }));
    for (const component of included) allocations.set(component.id, null);
  }

  for (const component of components.filter(calculationEligible)) {
    if (component.isBonus || allocations.has(component.id)) continue;
    if (
      component.categoryId &&
      archivedCategoryIds.has(component.categoryId)
    ) {
      allocations.set(component.id, 0);
      dropReasons.set(component.id, 'archived_category');
      continue;
    }
    if (component.categoryId && !categoryById.has(component.categoryId)) {
      allocations.set(component.id, null);
      hasUnknownAmount = true;
      warnings.push(
        warning('UNKNOWN_CATEGORY', {
          componentId: component.id,
          categoryId: component.categoryId,
        })
      );
      continue;
    }
    if (
      component.weightMode === 'fixed' &&
      isFiniteNumber(component.weight)
    ) {
      allocations.set(component.id, component.weight);
    } else {
      allocations.set(component.id, null);
      hasUnknownAmount = true;
      warnings.push(
        warning('UNKNOWN_WEIGHT', { componentId: component.id })
      );
    }
  }

  for (const component of components.filter(
    (candidate) => calculationEligible(candidate) && candidate.isBonus
  )) {
    if (
      component.weightMode === 'fixed' &&
      isFiniteNumber(component.weight)
    ) {
      allocations.set(component.id, component.weight);
    } else {
      allocations.set(component.id, null);
      hasUnknownAmount = true;
      warnings.push(
        warning('UNKNOWN_WEIGHT', {
          componentId: component.id,
          bonus: true,
        })
      );
    }
  }

  return {
    allocations,
    dropReasons,
    warnings,
    unresolvedWeight,
    hasUnknownAmount,
  };
}

function applyFinalCap(value, capFinalScoreAt100) {
  return capFinalScoreAt100 ? Math.min(100, value) : value;
}

export function normalizeComponentScore(
  component,
  { gradingScale = 'percentage' } = {}
) {
  if (component.scoreStatus !== 'known') return null;
  if (!isFiniteNumber(component.earnedScore)) return null;

  if (gradingScale === 'points') {
    if (!isFiniteNumber(component.maxScore) || component.maxScore <= 0) {
      throw new RangeError('maxScore must be greater than zero.');
    }
    return (component.earnedScore / component.maxScore) * 100;
  }

  return component.earnedScore;
}

export function calculateRequiredScore({
  targetScore,
  earnedContribution,
  targetComponentWeight,
  hasUnknownWeight = false,
}) {
  if (![targetScore, earnedContribution].every(isFiniteNumber)) {
    throw new TypeError('Target and contribution must be finite numbers.');
  }
  if (earnedContribution >= targetScore - EPSILON) {
    return {
      status: 'already_achieved',
      requiredContribution: 0,
      requiredScore: 0,
      formula: `${earnedContribution} sudah mencapai target ${targetScore}.`,
    };
  }
  if (hasUnknownWeight || !isFiniteNumber(targetComponentWeight)) {
    return {
      status: 'indeterminate',
      requiredContribution: Math.max(0, targetScore - earnedContribution),
      requiredScore: null,
      formula:
        'Bobot belum lengkap; nilai minimum tidak dapat dipastikan tanpa mengarang bobot.',
    };
  }
  if (targetComponentWeight <= 0) {
    throw new RangeError('Target component weight must be greater than zero.');
  }

  const requiredContribution = targetScore - earnedContribution;
  const requiredScore = (requiredContribution / targetComponentWeight) * 100;
  let status = 'reachable';
  if (requiredScore > 100 + EPSILON) status = 'impossible';
  else if (Math.abs(requiredScore - 100) <= EPSILON) {
    status = 'requires_perfect_score';
  }

  return {
    status,
    requiredContribution,
    requiredScore,
    formula: `(${targetScore} - ${earnedContribution}) / ${targetComponentWeight} × 100 = ${requiredScore}`,
  };
}

export function evaluateTargetReachability({
  targetScore,
  earnedContribution,
  remainingKnownWeight,
  hasUnknownWeight = false,
}) {
  if (targetScore === undefined || targetScore === null) {
    return {
      targetStatus: 'not_set',
      requiredAverage: null,
      requiredContribution: null,
      formula: null,
      conditional: false,
    };
  }
  if (
    !hasUnknownWeight &&
    earnedContribution < targetScore - EPSILON &&
    remainingKnownWeight <= EPSILON
  ) {
    return {
      targetStatus: 'impossible',
      requiredAverage: null,
      requiredContribution: targetScore - earnedContribution,
      formula: `Tidak ada bobot tersisa untuk menutup ${targetScore - earnedContribution}.`,
      conditional: false,
    };
  }
  const result = calculateRequiredScore({
    targetScore,
    earnedContribution,
    targetComponentWeight: remainingKnownWeight,
    hasUnknownWeight,
  });
  return {
    targetStatus: result.status,
    requiredAverage: result.requiredScore,
    requiredContribution: result.requiredContribution,
    formula: result.formula,
    conditional: hasUnknownWeight,
  };
}

export function calculateCategoryResult(
  category,
  components,
  { gradingScale = 'percentage', assumptions = {} } = {}
) {
  const assumptionMap =
    assumptions instanceof Map ? assumptions : new Map(Object.entries(assumptions));
  const dropState = collectDropState(
    category,
    components,
    gradingScale,
    assumptionMap
  );
  const warnings = [...dropState.warnings];
  const included = dropState.eligible.filter(
    (component) =>
      !component.isBonus && !dropState.dropReasons.has(component.id)
  );
  const scored = [];
  let pendingCount = 0;

  for (const component of included) {
    try {
      const score = scoreForComponent(
        component,
        gradingScale,
        assumptionMap.get(component.id)
      );
      if (score.score === null) {
        pendingCount += 1;
        continue;
      }
      scored.push({ component, ...score });
    } catch {
      warnings.push(
        warning('INVALID_MAX_SCORE', {
          componentId: component.id,
          categoryId: category.id,
        })
      );
    }
  }

  let score = null;
  let earnedPoints = null;
  let maxPoints = null;

  if (category.aggregation === 'sum_points') {
    earnedPoints = 0;
    maxPoints = 0;
    for (const item of scored) {
      if (!isFiniteNumber(item.component.maxScore) || item.component.maxScore <= 0) {
        warnings.push(
          warning('INVALID_MAX_SCORE', {
            componentId: item.component.id,
            categoryId: category.id,
          })
        );
        continue;
      }
      const earned =
        item.source === 'assumed'
          ? (item.score / 100) * item.component.maxScore
          : item.component.earnedScore;
      earnedPoints += earned;
      maxPoints += item.component.maxScore;
    }
    if (maxPoints > 0) score = (earnedPoints / maxPoints) * 100;
  } else if (category.aggregation === 'weighted_mean') {
    const fixedTotal = included
      .filter(
        (component) =>
          component.weightMode === 'fixed' && isFiniteNumber(component.weight)
      )
      .reduce((total, component) => total + component.weight, 0);
    const equalComponents = included.filter(
      (component) => component.weightMode === 'equal_in_category'
    );
    const hasUnknown = included.some(
      (component) =>
        component.weightMode === 'unknown' ||
        (component.weightMode === 'fixed' && !isFiniteNumber(component.weight))
    );
    const equalWeight =
      !hasUnknown && equalComponents.length > 0
        ? Math.max(0, 100 - fixedTotal) / equalComponents.length
        : null;
    let weightedScore = 0;
    let gradedShare = 0;

    for (const item of scored) {
      const localWeight =
        item.component.weightMode === 'fixed'
          ? item.component.weight
          : item.component.weightMode === 'equal_in_category'
            ? equalWeight
            : null;
      if (!isFiniteNumber(localWeight)) {
        warnings.push(
          warning('UNKNOWN_WEIGHT', {
            componentId: item.component.id,
            categoryId: category.id,
          })
        );
        continue;
      }
      weightedScore += item.score * localWeight;
      gradedShare += localWeight;
    }
    if (gradedShare > 0) score = weightedScore / gradedShare;
  } else if (scored.length > 0) {
    score =
      scored.reduce((total, item) => total + item.score, 0) / scored.length;
  }

  return {
    categoryId: category.id,
    score,
    earnedPoints,
    maxPoints,
    gradedComponentCount: scored.length,
    pendingComponentCount: pendingCount,
    isComplete: pendingCount === 0 && warnings.every((item) => item.code !== 'UNKNOWN_WEIGHT'),
    dropped: [...dropState.dropReasons].map(([componentId, reason]) => ({
      componentId,
      reason,
    })),
    warnings,
  };
}

export function calculateGradebookResult({
  gradebook,
  categories,
  components,
  assumptions = [],
}) {
  const assumptionMap = new Map(
    assumptions.map((assumption) => [
      assumption.componentId,
      assumption.assumedScore,
    ])
  );
  const plan = buildWeightPlan({
    gradebook,
    categories,
    components,
    assumptions: assumptionMap,
  });
  const warnings = [...plan.warnings];
  const breakdown = [];
  let earnedContribution = 0;
  let bonusContribution = 0;
  let scenarioContribution = 0;
  let gradedWeight = 0;
  let assumedWeight = 0;
  let remainingKnownWeight = 0;
  let knownWeight = 0;
  let unknownWeightItemCount = 0;

  for (const component of components.filter(activeComponent)) {
    if (!calculationEligible(component)) {
      breakdown.push({
        componentId: component.id,
        name: component.name,
        included: false,
        reason: component.scoreStatus,
        contribution: 0,
      });
      continue;
    }

    const dropReason = plan.dropReasons.get(component.id);
    if (dropReason) {
      breakdown.push({
        componentId: component.id,
        categoryId: component.categoryId ?? null,
        name: component.name,
        included: false,
        reason: `${dropReason}_drop`,
        contribution: 0,
      });
      continue;
    }

    const effectiveWeight = plan.allocations.get(component.id);
    let scoreResult;
    try {
      scoreResult = scoreForComponent(
        component,
        gradebook.gradingScale,
        assumptionMap.get(component.id)
      );
    } catch {
      scoreResult = { score: null, source: 'invalid' };
      warnings.push(
        warning('INVALID_MAX_SCORE', { componentId: component.id })
      );
    }

    if (
      scoreResult.score !== null &&
      !component.isBonus &&
      scoreResult.score > 100 + EPSILON
    ) {
      warnings.push(
        warning('SCORE_ABOVE_MAX', {
          componentId: component.id,
          score: scoreResult.score,
        })
      );
    }

    if (!isFiniteNumber(effectiveWeight)) {
      unknownWeightItemCount += 1;
      breakdown.push({
        componentId: component.id,
        categoryId: component.categoryId ?? null,
        name: component.name,
        included: true,
        source: scoreResult.source,
        normalizedScore: scoreResult.score,
        effectiveWeight: null,
        contribution: null,
        isBonus: Boolean(component.isBonus),
      });
      continue;
    }

    if (!component.isBonus) knownWeight += effectiveWeight;
    let contribution = 0;
    if (scoreResult.score === null) {
      if (!component.isBonus) remainingKnownWeight += effectiveWeight;
      warnings.push(
        warning('PENDING_SCORE', { componentId: component.id })
      );
    } else {
      contribution = scoreResult.score * (effectiveWeight / 100);
      if (scoreResult.source === 'assumed') {
        scenarioContribution += contribution;
        if (!component.isBonus) assumedWeight += effectiveWeight;
      } else if (component.isBonus) {
        bonusContribution += contribution;
      } else {
        earnedContribution += contribution;
        gradedWeight += effectiveWeight;
      }
    }

    breakdown.push({
      componentId: component.id,
      categoryId: component.categoryId ?? null,
      name: component.name,
      included: true,
      source: scoreResult.source,
      normalizedScore: scoreResult.score,
      effectiveWeight,
      contribution,
      isBonus: Boolean(component.isBonus),
    });
  }

  const hasUnknownWeight =
    plan.hasUnknownAmount ||
    unknownWeightItemCount > 0 ||
    plan.unresolvedWeight > EPSILON;
  const totalKnownAndUnresolved = knownWeight + plan.unresolvedWeight;
  if (totalKnownAndUnresolved > 100 + EPSILON) {
    warnings.push(
      warning('TOTAL_WEIGHT_ABOVE_100', { total: totalKnownAndUnresolved })
    );
  } else if (!hasUnknownWeight && totalKnownAndUnresolved < 100 - EPSILON) {
    warnings.push(
      warning('TOTAL_WEIGHT_BELOW_100', { total: totalKnownAndUnresolved })
    );
  }

  const actualBeforeCap = earnedContribution + bonusContribution;
  const projectedBeforeCap = actualBeforeCap + scenarioContribution;
  const currentWeightedScore = applyFinalCap(
    actualBeforeCap,
    gradebook.capFinalScoreAt100
  );
  const projectedFinalScore =
    assumptions.length > 0
      ? applyFinalCap(projectedBeforeCap, gradebook.capFinalScoreAt100)
      : undefined;
  const targetBase =
    assumptions.length > 0 ? projectedFinalScore : currentWeightedScore;
  const target = evaluateTargetReachability({
    targetScore: gradebook.targetScore,
    earnedContribution: targetBase,
    remainingKnownWeight,
    hasUnknownWeight,
  });

  if (target.targetStatus === 'indeterminate') {
    warnings.push(warning('TARGET_INDETERMINATE'));
  } else if (target.targetStatus === 'impossible') {
    warnings.push(warning('TARGET_IMPOSSIBLE'));
  }

  const categoryResults = categories
    .filter((category) => category.status !== 'archived')
    .map((category) =>
      calculateCategoryResult(
        category,
        components.filter(
          (component) => component.categoryId === category.id
        ),
        {
          gradingScale: gradebook.gradingScale,
          assumptions: assumptionMap,
        }
      )
    );

  return {
    earnedContribution,
    bonusContribution,
    scenarioContribution,
    knownWeight,
    gradedWeight,
    assumedWeight,
    unknownWeight: plan.unresolvedWeight,
    unknownWeightItemCount,
    remainingKnownWeight,
    currentWeightedScore,
    currentAverageOnGradedWeight:
      gradedWeight > 0 ? (earnedContribution / gradedWeight) * 100 : null,
    ...(projectedFinalScore !== undefined ? { projectedFinalScore } : {}),
    targetScore: gradebook.targetScore ?? null,
    targetStatus: target.targetStatus,
    targetCalculation: {
      requiredContribution: target.requiredContribution,
      requiredAverage: target.requiredAverage,
      formula: target.formula,
      conditional: target.conditional,
    },
    isComplete:
      remainingKnownWeight <= EPSILON &&
      !hasUnknownWeight &&
      warnings.every((item) => item.code !== 'INVALID_MAX_SCORE'),
    capFinalScoreAt100: Boolean(gradebook.capFinalScoreAt100),
    warnings,
    breakdown,
    categoryResults,
  };
}

export function calculateScenario({
  gradebook,
  categories,
  components,
  scenario,
}) {
  return calculateGradebookResult({
    gradebook: {
      ...gradebook,
      ...(scenario.targetScore !== undefined
        ? { targetScore: scenario.targetScore }
        : {}),
    },
    categories,
    components,
    assumptions: scenario.assumptions,
  });
}

export function roundForDisplay(value, digits = 2) {
  if (!isFiniteNumber(value)) return null;
  const factor = 10 ** digits;
  return Math.round((value + Number.EPSILON) * factor) / factor;
}
