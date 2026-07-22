import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateCategoryResult,
  calculateGradebookResult,
  calculateRequiredScore,
  calculateScenario,
  normalizeComponentScore,
  roundForDisplay,
} from '../src/grades/gradeCalculation.js';

function gradebook(overrides = {}) {
  return {
    id: 'gradebook-1',
    courseName: 'Algoritma',
    gradingScale: 'percentage',
    status: 'active',
    capFinalScoreAt100: false,
    ...overrides,
  };
}

function component(id, weight, earnedScore, overrides = {}) {
  return {
    id,
    name: id,
    componentType: 'assignment',
    weightMode: 'fixed',
    weight,
    earnedScore,
    scoreStatus: earnedScore === undefined ? 'pending' : 'known',
    isBonus: false,
    isOptional: false,
    isDropped: false,
    status: 'active',
    ...overrides,
  };
}

function category(overrides = {}) {
  return {
    id: 'category-1',
    name: 'Tugas',
    weightMode: 'fixed',
    weight: 20,
    aggregation: 'simple_mean',
    dropLowestCount: 0,
    optional: false,
    status: 'active',
    ...overrides,
  };
}

function assertClose(actual, expected, epsilon = 1e-10) {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `Expected ${actual} to be within ${epsilon} of ${expected}`
  );
}

test('normalizes point score without premature rounding', () => {
  const score = normalizeComponentScore(
    component('points', undefined, 1, { maxScore: 3 }),
    { gradingScale: 'points' }
  );
  assertClose(score, 100 / 3);
  assert.equal(roundForDisplay(score), 33.33);
});

test('zero is a known score while pending remains absent', () => {
  const result = calculateGradebookResult({
    gradebook: gradebook(),
    categories: [],
    components: [
      component('quiz-zero', 10, 0),
      component('final-pending', 90, undefined),
    ],
  });
  assert.equal(result.earnedContribution, 0);
  assert.equal(result.gradedWeight, 10);
  assert.equal(result.remainingKnownWeight, 90);
  assert.equal(result.breakdown[0].source, 'actual');
  assert.equal(result.breakdown[1].source, 'pending');
});

test('single remaining component example is calculated exactly', () => {
  const result = calculateGradebookResult({
    gradebook: gradebook({ targetScore: 75 }),
    categories: [],
    components: [
      component('assignment', 20, 85),
      component('midterm', 30, 70),
      component('quiz', 10, 90),
      component('final', 40, undefined),
    ],
  });
  assert.equal(result.earnedContribution, 47);
  assert.equal(result.gradedWeight, 60);
  assert.equal(result.currentAverageOnGradedWeight, (47 / 60) * 100);
  assert.equal(result.remainingKnownWeight, 40);
  assert.equal(result.targetCalculation.requiredAverage, 70);
  assert.equal(result.targetStatus, 'reachable');
});

test('required score distinguishes impossible, perfect, and achieved targets', () => {
  assert.deepEqual(
    calculateRequiredScore({
      targetScore: 80,
      earnedContribution: 30,
      targetComponentWeight: 40,
    }).status,
    'impossible'
  );
  assert.equal(
    calculateRequiredScore({
      targetScore: 80,
      earnedContribution: 50,
      targetComponentWeight: 30,
    }).status,
    'requires_perfect_score'
  );
  assert.equal(
    calculateRequiredScore({
      targetScore: 80,
      earnedContribution: 82,
      targetComponentWeight: 0,
    }).status,
    'already_achieved'
  );
});

test('multiple remaining components use a uniform required average', () => {
  const result = calculateGradebookResult({
    gradebook: gradebook({ targetScore: 80 }),
    categories: [],
    components: [
      component('graded', 60, 100 * (50 / 60)),
      component('remaining-a', 20, undefined),
      component('remaining-b', 20, undefined),
    ],
  });
  assertClose(result.earnedContribution, 50);
  assert.equal(result.remainingKnownWeight, 40);
  assertClose(result.targetCalculation.requiredAverage, 75);
});

test('unknown weight is never guessed and makes target indeterminate', () => {
  const result = calculateGradebookResult({
    gradebook: gradebook({ targetScore: 80 }),
    categories: [],
    components: [
      component('midterm', undefined, 80, {
        weightMode: 'unknown',
        weight: undefined,
      }),
    ],
  });
  assert.equal(result.targetStatus, 'indeterminate');
  assert.equal(result.knownWeight, 0);
  assert.equal(result.unknownWeightItemCount, 1);
  assert.ok(result.warnings.some((item) => item.code === 'UNKNOWN_WEIGHT'));
});

test('an already earned target stays achieved even when another weight is unknown', () => {
  const result = calculateGradebookResult({
    gradebook: gradebook({ targetScore: 80 }),
    categories: [],
    components: [
      component('earned', 100, 82),
      component('unknown', undefined, undefined, {
        weightMode: 'unknown',
        weight: undefined,
      }),
    ],
  });
  assert.equal(result.targetStatus, 'already_achieved');
});

test('sum points category uses earned and max totals', () => {
  const result = calculateCategoryResult(
    category({ aggregation: 'sum_points' }),
    [
      component('assignment-1', undefined, 80, { maxScore: 100 }),
      component('assignment-2', undefined, 40, { maxScore: 50 }),
    ],
    { gradingScale: 'points' }
  );
  assert.equal(result.earnedPoints, 120);
  assert.equal(result.maxPoints, 150);
  assert.equal(result.score, 80);
});

test('drop lowest excludes only the lowest known score', () => {
  const result = calculateCategoryResult(
    category({ dropLowestCount: 1 }),
    [
      component('quiz-80', undefined, 80),
      component('quiz-50', undefined, 50),
      component('quiz-90', undefined, 90),
    ]
  );
  assert.equal(result.score, 85);
  assert.deepEqual(result.dropped, [
    { componentId: 'quiz-50', reason: 'automatic' },
  ]);
});

test('pending component is not selected as drop lowest', () => {
  const result = calculateCategoryResult(
    category({ dropLowestCount: 1 }),
    [
      component('quiz-80', undefined, 80),
      component('quiz-pending', undefined, undefined),
      component('quiz-90', undefined, 90),
    ]
  );
  assert.deepEqual(result.dropped, [
    { componentId: 'quiz-80', reason: 'automatic' },
  ]);
  assert.equal(result.pendingComponentCount, 1);
});

test('manual and automatic drops do not double-drop', () => {
  const result = calculateCategoryResult(
    category({ dropLowestCount: 1 }),
    [
      component('manual', undefined, 20, { isDropped: true }),
      component('auto', undefined, 50),
      component('kept', undefined, 90),
    ]
  );
  assert.deepEqual(result.dropped, [
    { componentId: 'manual', reason: 'manual' },
    { componentId: 'auto', reason: 'automatic' },
  ]);
});

test('fixed category with equal components allocates category weight equally', () => {
  const result = calculateGradebookResult({
    gradebook: gradebook(),
    categories: [category({ weight: 20, aggregation: 'simple_mean' })],
    components: [
      component('one', undefined, 80, {
        categoryId: 'category-1',
        weightMode: 'equal_in_category',
      }),
      component('two', undefined, 100, {
        categoryId: 'category-1',
        weightMode: 'equal_in_category',
      }),
    ],
  });
  assert.equal(result.knownWeight, 20);
  assert.equal(result.earnedContribution, 18);
});

test('pending inside fixed category keeps its share as remaining weight', () => {
  const result = calculateGradebookResult({
    gradebook: gradebook(),
    categories: [category({ weight: 20, aggregation: 'simple_mean' })],
    components: [
      component('known', undefined, 80, {
        categoryId: 'category-1',
        weightMode: 'equal_in_category',
      }),
      component('pending', undefined, undefined, {
        categoryId: 'category-1',
        weightMode: 'equal_in_category',
      }),
    ],
  });
  assert.equal(result.earnedContribution, 8);
  assert.equal(result.gradedWeight, 10);
  assert.equal(result.remainingKnownWeight, 10);
});

test('bonus contribution is separate and can exceed 100', () => {
  const result = calculateGradebookResult({
    gradebook: gradebook(),
    categories: [],
    components: [
      component('base', 100, 78),
      component('bonus', 3, 100, {
        isBonus: true,
        componentType: 'bonus',
      }),
    ],
  });
  assert.equal(result.earnedContribution, 78);
  assert.equal(result.bonusContribution, 3);
  assert.equal(result.currentWeightedScore, 81);
  assert.equal(result.knownWeight, 100);
});

test('gradebook cap at 100 is explicit and does not change contribution detail', () => {
  const result = calculateGradebookResult({
    gradebook: gradebook({ capFinalScoreAt100: true }),
    categories: [],
    components: [
      component('base', 100, 100),
      component('bonus', 10, 100, { isBonus: true }),
    ],
  });
  assert.equal(result.currentWeightedScore, 100);
  assert.equal(result.bonusContribution, 10);
});

test('scenario assumption changes projection without changing actual score', () => {
  const components = [
    component('graded', 60, 100 * (47 / 60)),
    component('final', 40, undefined),
  ];
  const result = calculateScenario({
    gradebook: gradebook(),
    categories: [],
    components,
    scenario: {
      assumptions: [{ componentId: 'final', assumedScore: 80 }],
    },
  });
  assertClose(result.currentWeightedScore, 47);
  assertClose(result.projectedFinalScore, 79);
  assert.equal(result.scenarioContribution, 32);
  assert.equal(components[1].earnedScore, undefined);
  assert.equal(components[1].scoreStatus, 'pending');
});

test('total weights below and above 100 produce explicit warnings', () => {
  const below = calculateGradebookResult({
    gradebook: gradebook(),
    categories: [],
    components: [component('only', 80, 90)],
  });
  const above = calculateGradebookResult({
    gradebook: gradebook(),
    categories: [],
    components: [
      component('one', 60, 90),
      component('two', 60, 90),
    ],
  });
  assert.ok(below.warnings.some((item) => item.code === 'TOTAL_WEIGHT_BELOW_100'));
  assert.ok(above.warnings.some((item) => item.code === 'TOTAL_WEIGHT_ABOVE_100'));
});

test('archived, excluded, and not-applicable components do not contribute', () => {
  const result = calculateGradebookResult({
    gradebook: gradebook(),
    categories: [],
    components: [
      component('active', 20, 80),
      component('archived', 30, 100, { status: 'archived' }),
      component('excluded', 30, 100, { scoreStatus: 'excluded' }),
      component('na', 20, 100, { scoreStatus: 'not_applicable' }),
    ],
  });
  assert.equal(result.earnedContribution, 16);
  assert.equal(result.knownWeight, 20);
});
