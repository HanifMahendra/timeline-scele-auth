import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateLetterSummary, letterThresholds } from '../src/grades/gradeLetters.js';

const mins = (gradebook) => Object.fromEntries(letterThresholds(gradebook).map(({ letter, min }) => [letter, min]));

test('default bounds reproduce the standard 0-100 letter table', () => {
  assert.deepEqual(mins({}), { A: 85, 'A-': 80, 'B+': 75, B: 70, 'B-': 65, 'C+': 60, C: 55, D: 40, E: 0 });
});

test('lecturer A and C bounds are spread evenly across the letters between them', () => {
  assert.deepEqual(mins({ letterBounds: { aMin: 80, cMin: 50 } }), {
    A: 80, 'A-': 75, 'B+': 70, B: 65, 'B-': 60, 'C+': 55, C: 50, D: 40, E: 0,
  });
  // D never sits above C when C is lowered below the default D bound.
  assert.equal(mins({ letterBounds: { aMin: 70, cMin: 35 } }).D, 35);
});

test('decimal scale uses 0-4 bounds and converts to percent internally', () => {
  const thresholds = letterThresholds({ finalScale: 'four', letterBounds: { aMin: 3.2, cMin: 2 } });
  assert.deepEqual(thresholds.slice(0, 7).map(({ min }) => min), [3.2, 3, 2.8, 2.6, 2.4, 2.2, 2]);
  assert.equal(thresholds[0].minPercent, 80);
});

test('letter targets report the average needed on the remaining weight', () => {
  const summary = calculateLetterSummary({
    currentWeightedScore: 47,
    remainingKnownWeight: 40,
    unknownWeightItemCount: 0,
    unknownWeight: 0,
    isComplete: false,
  }, {});
  const byLetter = Object.fromEntries(summary.targets.map((target) => [target.letter, target]));

  assert.equal(byLetter.A.status, 'reachable');
  assert.equal(byLetter.A.requiredAverage, 95);
  assert.equal(byLetter['B+'].requiredAverage, 70);
  assert.equal(summary.guaranteedLetter, 'D');
  assert.equal(summary.bestPossibleLetter, 'A');
  assert.equal(summary.currentLetter, null);
  assert.deepEqual(summary.targets.map((target) => target.letter), ['A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'D']);
});

test('letter targets are impossible above 100, achieved when earned, indeterminate with unknown weight', () => {
  const tight = calculateLetterSummary({ currentWeightedScore: 30, remainingKnownWeight: 40, unknownWeightItemCount: 0, unknownWeight: 0 }, {});
  assert.equal(tight.targets.find((t) => t.letter === 'A').status, 'impossible');
  assert.equal(tight.targets.find((t) => t.letter === 'C').status, 'reachable');

  const done = calculateLetterSummary({ currentWeightedScore: 86, remainingKnownWeight: 0, unknownWeightItemCount: 0, unknownWeight: 0, isComplete: true }, {});
  assert.equal(done.currentLetter, 'A');
  assert.ok(done.targets.every((t) => t.status === 'already_achieved'));

  const unknown = calculateLetterSummary({ currentWeightedScore: 20, remainingKnownWeight: 30, unknownWeightItemCount: 2, unknownWeight: 0 }, {});
  assert.equal(unknown.targets.find((t) => t.letter === 'A').status, 'indeterminate');
  assert.equal(unknown.bestPossibleLetter, null);
});

test('decimal final score and required averages are reported in the 0-4 scale', () => {
  const summary = calculateLetterSummary(
    { currentWeightedScore: 45, remainingKnownWeight: 40, unknownWeightItemCount: 0, unknownWeight: 0 },
    { finalScale: 'four', letterBounds: { aMin: 3.2, cMin: 2 } }
  );
  assert.equal(summary.currentScore, 1.8);
  assert.equal(summary.scaleMax, 4);
  const a = summary.targets.find((t) => t.letter === 'A');
  assert.equal(a.requiredAverage, 87.5);
  assert.equal(a.requiredAverageInScale, 3.5);
});
