// Letter grades and UI grade points. Thresholds are entered by the user as the
// minimum for A and the minimum for C (lecturers move them); A-, B+, B, B-,
// and C+ are spaced evenly between those two. With the defaults (A 85, C 55)
// this reproduces the standard table: A 85, A- 80, B+ 75, B 70, B- 65,
// C+ 60, C 55.
//
// Calculation runs on the 0-100 scale. A "four" scale gradebook (decimal
// courses: category scores and the final grade are 0.0-4.0) stores its
// bounds in 0-4 units; they are converted with x * 25.

export const FINAL_SCALES = new Set(['hundred', 'four']);

export const LETTER_POINTS = [
  { letter: 'A', points: 4.0 },
  { letter: 'A-', points: 3.7 },
  { letter: 'B+', points: 3.3 },
  { letter: 'B', points: 3.0 },
  { letter: 'B-', points: 2.7 },
  { letter: 'C+', points: 2.3 },
  { letter: 'C', points: 2.0 },
  { letter: 'D', points: 1.0 },
  { letter: 'E', points: 0.0 },
];

const PASSING_STEPS = 6; // A..C are 7 letters, i.e. 6 equal gaps.
const EPSILON = 1e-9;

export const DEFAULT_LETTER_BOUNDS = {
  hundred: { aMin: 85, cMin: 55, dMin: 40 },
  // Linear 2.0 = 55 and 4.0 = 100 mapping of the 0-100 defaults.
  four: { aMin: 3.33, cMin: 2.0, dMin: 1.33 },
};

export function scaleMax(finalScale) {
  return finalScale === 'four' ? 4 : 100;
}

export function toPercent(value, finalScale) {
  return finalScale === 'four' ? value * 25 : value;
}

export function fromPercent(value, finalScale) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return finalScale === 'four' ? value / 25 : value;
}

export function resolveLetterBounds(gradebook = {}) {
  const finalScale = FINAL_SCALES.has(gradebook.finalScale) ? gradebook.finalScale : 'hundred';
  const defaults = DEFAULT_LETTER_BOUNDS[finalScale];
  const bounds = gradebook.letterBounds || {};
  const aMin = Number.isFinite(bounds.aMin) ? bounds.aMin : defaults.aMin;
  const cMin = Number.isFinite(bounds.cMin) ? bounds.cMin : defaults.cMin;
  const dMin = Number.isFinite(bounds.dMin) ? bounds.dMin : Math.min(defaults.dMin, cMin);
  return { finalScale, aMin, cMin, dMin };
}

/** Minimum score per letter, highest first, in the gradebook's own scale. */
export function letterThresholds(gradebook = {}) {
  const { finalScale, aMin, cMin, dMin } = resolveLetterBounds(gradebook);
  const step = (aMin - cMin) / PASSING_STEPS;
  return LETTER_POINTS.map(({ letter, points }, index) => {
    let min;
    if (index <= PASSING_STEPS) min = aMin - step * index;
    else if (letter === 'D') min = dMin;
    else min = 0;
    return { letter, points, min: roundBound(min), minPercent: toPercent(roundBound(min), finalScale) };
  });
}

function roundBound(value) {
  return Math.round(value * 1000) / 1000;
}

export function letterForPercent(percent, thresholds) {
  if (!Number.isFinite(percent)) return null;
  return thresholds.find((threshold) => percent >= threshold.minPercent - EPSILON) ?? thresholds.at(-1);
}

/**
 * Letter-grade view of a calculated gradebook result: final score in the
 * gradebook's scale, the guaranteed and best-possible letters, and the
 * average needed on the remaining known weight for each passing letter.
 */
export function calculateLetterSummary(result, gradebook = {}) {
  const thresholds = letterThresholds(gradebook);
  const { finalScale } = resolveLetterBounds(gradebook);
  const current = result.currentWeightedScore;
  const remaining = result.remainingKnownWeight;
  const hasUnknownWeight = result.unknownWeightItemCount > 0 || result.unknownWeight > EPSILON;
  const best = hasUnknownWeight ? null : current + remaining;

  const guaranteed = letterForPercent(current, thresholds);
  const bestPossible = best === null ? null : letterForPercent(best, thresholds);

  const targets = thresholds.filter((threshold) => threshold.points >= 1).map((threshold) => {
    const target = threshold.minPercent;
    let status;
    let requiredAverage = null;
    if (current >= target - EPSILON) status = 'already_achieved';
    else if (hasUnknownWeight) status = 'indeterminate';
    else if (remaining <= EPSILON) status = 'impossible';
    else {
      requiredAverage = ((target - current) / remaining) * 100;
      status = requiredAverage > 100 + EPSILON
        ? 'impossible'
        : Math.abs(requiredAverage - 100) <= EPSILON ? 'requires_perfect_score' : 'reachable';
    }
    return {
      letter: threshold.letter,
      points: threshold.points,
      min: threshold.min,
      status,
      requiredAverage,
      requiredAverageInScale: fromPercent(requiredAverage, finalScale),
    };
  });

  return {
    finalScale,
    scaleMax: scaleMax(finalScale),
    thresholds: thresholds.map(({ letter, points, min }) => ({ letter, points, min })),
    currentScore: fromPercent(current, finalScale),
    currentLetter: result.isComplete ? guaranteed?.letter ?? null : null,
    guaranteedLetter: guaranteed?.letter ?? null,
    bestPossibleLetter: bestPossible?.letter ?? null,
    hasUnknownWeight,
    targets,
  };
}
