import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GradeValidationError,
  parseGradeLimits,
  requireGradeDocumentId,
  validateCategoryInput,
  validateComponentInput,
  validateGradebookInput,
  validateScenarioInput,
} from '../src/grades/gradeValidation.js';

function validationCode(callback, code) {
  assert.throws(
    callback,
    (error) => error instanceof GradeValidationError && error.code === code
  );
}

test('valid gradebook defaults to percentage, active, and uncapped bonus', () => {
  assert.deepEqual(validateGradebookInput({ courseName: 'Kalkulus' }), {
    courseName: 'Kalkulus',
    gradingScale: 'percentage',
    capFinalScoreAt100: false,
    status: 'active',
    finalScale: 'hundred',
  });
});

test('gradebook credits, decimal scale, and letter bounds are validated', () => {
  assert.deepEqual(
    validateGradebookInput({ courseName: 'DDP 2', credits: 4, finalScale: 'four', letterBounds: { aMin: 3.5, cMin: 2 } }),
    {
      courseName: 'DDP 2',
      gradingScale: 'points',
      capFinalScoreAt100: false,
      status: 'active',
      credits: 4,
      finalScale: 'four',
      letterBounds: { aMin: 3.5, cMin: 2 },
    }
  );
  validationCode(() => validateGradebookInput({ courseName: 'X', credits: 3.5 }), 'INVALID_INTEGER');
  validationCode(() => validateGradebookInput({ courseName: 'X', credits: 0 }), 'NUMBER_TOO_SMALL');
  validationCode(() => validateGradebookInput({ courseName: 'X', letterBounds: { aMin: 55, cMin: 85 } }), 'INVALID_LETTER_BOUNDS');
  validationCode(() => validateGradebookInput({ courseName: 'X', letterBounds: { aMin: 85 } }), 'INVALID_LETTER_BOUNDS');
  validationCode(() => validateGradebookInput({ courseName: 'X', finalScale: 'four', letterBounds: { aMin: 85, cMin: 55 } }), 'NUMBER_TOO_LARGE');
});

test('gradebook target must stay between zero and one hundred', () => {
  validationCode(
    () => validateGradebookInput({ courseName: 'Kalkulus', targetScore: 101 }),
    'NUMBER_TOO_LARGE'
  );
});

test('gradebook name is required and bounded', () => {
  validationCode(
    () => validateGradebookInput({ courseName: '   ' }),
    'FIELD_REQUIRED'
  );
  validationCode(
    () => validateGradebookInput({ courseName: 'x'.repeat(121) }),
    'STRING_TOO_LONG'
  );
});

test('fixed category requires explicit weight', () => {
  validationCode(
    () => validateCategoryInput({ name: 'Quiz', weightMode: 'fixed' }),
    'FIXED_WEIGHT_REQUIRED'
  );
});

test('unknown category weight is accepted without inventing a value', () => {
  const result = validateCategoryInput({
    name: 'Quiz',
    weightMode: 'unknown',
  });
  assert.equal(result.weightMode, 'unknown');
  assert.equal(result.weight, null);
});

test('pending component explicitly clears any authoritative earned score', () => {
  const result = validateComponentInput({
    name: 'Quiz',
    scoreStatus: 'pending',
    earnedScore: 90,
  });
  assert.equal(result.scoreStatus, 'pending');
  assert.equal(result.earnedScore, null);
});

test('drop lowest must be a non-negative integer', () => {
  validationCode(
    () => validateCategoryInput({ name: 'Quiz', dropLowestCount: 1.5 }),
    'INVALID_INTEGER'
  );
});

test('zero earned score remains present for a known component', () => {
  const result = validateComponentInput({
    name: 'Quiz',
    weightMode: 'fixed',
    weight: 10,
    scoreStatus: 'known',
    earnedScore: 0,
  });
  assert.equal(result.earnedScore, 0);
  assert.equal(result.scoreStatus, 'known');
});

test('known point score requires positive maxScore', () => {
  validationCode(
    () =>
      validateComponentInput(
        {
          name: 'Quiz',
          scoreStatus: 'known',
          earnedScore: 8,
        },
        { gradingScale: 'points' }
      ),
    'INVALID_MAX_SCORE'
  );
  validationCode(
    () =>
      validateComponentInput(
        {
          name: 'Quiz',
          scoreStatus: 'known',
          earnedScore: 8,
          maxScore: 0,
        },
        { gradingScale: 'points' }
      ),
    'NUMBER_TOO_SMALL'
  );
});

test('non-bonus percentage cannot silently exceed one hundred', () => {
  validationCode(
    () =>
      validateComponentInput({
        name: 'Quiz',
        scoreStatus: 'known',
        earnedScore: 101,
      }),
    'SCORE_OUT_OF_RANGE'
  );
});

test('bonus may explicitly exceed one hundred', () => {
  const result = validateComponentInput({
    name: 'Bonus',
    scoreStatus: 'known',
    earnedScore: 120,
    isBonus: true,
  });
  assert.equal(result.earnedScore, 120);
});

test('non-bonus point score cannot exceed maxScore', () => {
  validationCode(
    () =>
      validateComponentInput(
        {
          name: 'Quiz',
          scoreStatus: 'known',
          earnedScore: 11,
          maxScore: 10,
        },
        { gradingScale: 'points' }
      ),
    'SCORE_ABOVE_MAX'
  );
});

test('invalid linked activity IDs are rejected', () => {
  validationCode(
    () =>
      validateComponentInput({
        name: 'Quiz',
        linkedActivityId: '../../other-user',
      }),
    'INVALID_LINKED_ACTIVITY'
  );
});

test('component cannot replace itself', () => {
  validationCode(
    () =>
      validateComponentInput(
        {
          name: 'Quiz',
          replacementForComponentId: 'component-1',
        },
        { componentId: 'component-1' }
      ),
    'SELF_REPLACEMENT'
  );
});

test('scenario rejects duplicate component assumptions', () => {
  validationCode(
    () =>
      validateScenarioInput({
        name: 'Optimistis',
        assumptions: [
          { componentId: 'component-1', assumedScore: 80 },
          { componentId: 'component-1', assumedScore: 90 },
        ],
      }),
    'DUPLICATE_SCENARIO_ASSUMPTION'
  );
});

test('scenario assumption rejects NaN and infinity', () => {
  validationCode(
    () =>
      validateScenarioInput({
        name: 'Invalid',
        assumptions: [
          { componentId: 'component-1', assumedScore: Number.NaN },
        ],
      }),
    'INVALID_NUMBER'
  );
});

test('scenario assumption requires an explicit score', () => {
  validationCode(
    () =>
      validateScenarioInput({
        name: 'Missing score',
        assumptions: [{ componentId: 'component-1' }],
      }),
    'FIELD_REQUIRED'
  );
});

test('route document IDs reject path traversal', () => {
  validationCode(
    () => requireGradeDocumentId('../gradebook', 'gradebookId'),
    'INVALID_DOCUMENT_ID'
  );
});

test('grade limits use safe defaults and bounded overrides', () => {
  assert.deepEqual(parseGradeLimits({}), {
    gradebooks: 50,
    categories: 50,
    components: 500,
    scenarios: 20,
  });
  assert.deepEqual(
    parseGradeLimits({
      MAX_GRADEBOOKS_PER_USER: '5000',
      MAX_CATEGORIES_PER_GRADEBOOK: '3',
      MAX_COMPONENTS_PER_GRADEBOOK: 'invalid',
      MAX_SCENARIOS_PER_GRADEBOOK: '2',
    }),
    {
      gradebooks: 200,
      categories: 3,
      components: 500,
      scenarios: 2,
    }
  );
});
