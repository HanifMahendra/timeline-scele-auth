import crypto from 'node:crypto';
import {
  calculateGradebookResult,
  calculateScenario,
} from './gradeCalculation.js';
import { calculateLetterSummary } from './gradeLetters.js';
import {
  GradeValidationError,
  requireGradeDocumentId,
  validateCategoryInput,
  validateComponentInput,
  validateGradebookInput,
  validateScenarioInput,
} from './gradeValidation.js';

const GRADEBOOK_FIELDS = new Set([
  'courseId',
  'courseName',
  'courseCode',
  'semester',
  'gradingScale',
  'targetScore',
  'capFinalScoreAt100',
  'status',
  'credits',
  'finalScale',
  'letterBounds',
]);
const CATEGORY_FIELDS = new Set([
  'name',
  'description',
  'weightMode',
  'weight',
  'aggregation',
  'dropLowestCount',
  'optional',
  'order',
  'status',
]);
const COMPONENT_FIELDS = new Set([
  'categoryId',
  'name',
  'description',
  'componentType',
  'weightMode',
  'weight',
  'maxScore',
  'earnedScore',
  'scoreStatus',
  'isBonus',
  'isOptional',
  'isDropped',
  'replacementForComponentId',
  'linkedActivityId',
  'dueDate',
  'order',
  'status',
]);
const SCENARIO_FIELDS = new Set([
  'name',
  'targetScore',
  'assumptions',
  'status',
]);

export class GradebookError extends Error {
  constructor(code, message, statusCode = 400, details = undefined) {
    super(message);
    this.name = 'GradebookError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

function hasAllowedPatch(input, allowedFields, code) {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !Object.keys(input).some((field) => allowedFields.has(field))
  ) {
    throw new GradebookError(code, 'Tidak ada field yang dapat diperbarui.', 400);
  }
}

function timestampIso(value) {
  if (value === undefined || value === null) return value;
  const date =
    value instanceof Date
      ? value
      : typeof value.toDate === 'function'
        ? value.toDate()
        : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function publicValue(value) {
  if (Array.isArray(value)) return value.map(publicValue);
  if (value instanceof Date || (value && typeof value.toDate === 'function')) {
    return timestampIso(value);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => key !== 'uid')
        .map(([key, item]) => [key, publicValue(item)])
    );
  }
  return value;
}

function activeOrNotFound(document, code, label) {
  if (!document || document.status === 'archived') {
    throw new GradebookError(code, `${label} tidak ditemukan.`, 404);
  }
  return document;
}

function assertWithinLimit(items, limit, code, label) {
  if (items.length >= limit) {
    throw new GradebookError(
      code,
      `Batas maksimal ${limit} ${label} telah tercapai.`,
      409
    );
  }
}

function assertBundleLimits(bundle, limits) {
  if (bundle.categories.length > limits.categories) {
    throw new GradebookError(
      'GRADEBOOK_DATA_LIMIT_EXCEEDED',
      'Jumlah kategori melewati safety limit.',
      409
    );
  }
  if (bundle.components.length > limits.components) {
    throw new GradebookError(
      'GRADEBOOK_DATA_LIMIT_EXCEEDED',
      'Jumlah komponen melewati safety limit.',
      409
    );
  }
  if (bundle.scenarios.length > limits.scenarios) {
    throw new GradebookError(
      'GRADEBOOK_DATA_LIMIT_EXCEEDED',
      'Jumlah skenario melewati safety limit.',
      409
    );
  }
}

function sortByOrder(items) {
  return [...items].sort(
    (left, right) =>
      (left.order ?? 0) - (right.order ?? 0) ||
      String(left.name ?? '').localeCompare(String(right.name ?? ''))
  );
}

function resultForBundle(bundle) {
  const result = calculateGradebookResult({
    gradebook: bundle.gradebook,
    categories: bundle.categories,
    components: bundle.components,
  });
  return { ...result, letters: calculateLetterSummary(result, bundle.gradebook) };
}

function deterministicImportId(draftId, kind, importKey) {
  const digest = crypto
    .createHash('sha256')
    .update(`${draftId}:${kind}:${importKey}`)
    .digest('hex')
    .slice(0, 48);
  return `import_${digest}`;
}

export function createGradebookService({ repository, limits }) {
  async function requireGradebook(uid, gradebookId) {
    requireGradeDocumentId(gradebookId, 'gradebookId');
    return activeOrNotFound(
      await repository.getGradebook(uid, gradebookId),
      'GRADEBOOK_NOT_FOUND',
      'Gradebook'
    );
  }

  async function loadBundle(uid, gradebookId, { enforceLimits = false } = {}) {
    await requireGradebook(uid, gradebookId);
    const bundle = await repository.loadBundle(uid, gradebookId, limits);
    bundle.gradebook = activeOrNotFound(
      bundle.gradebook,
      'GRADEBOOK_NOT_FOUND',
      'Gradebook'
    );
    if (enforceLimits) assertBundleLimits(bundle, limits);
    return bundle;
  }

  async function assertCategory(uid, gradebookId, categoryId) {
    if (!categoryId) return null;
    requireGradeDocumentId(categoryId, 'categoryId');
    return activeOrNotFound(
      await repository.getCategory(uid, gradebookId, categoryId),
      'CATEGORY_NOT_FOUND',
      'Kategori'
    );
  }

  async function assertComponentReferences(uid, gradebookId, component, componentId) {
    if (component.categoryId) {
      await assertCategory(uid, gradebookId, component.categoryId);
    }
    if (component.replacementForComponentId) {
      if (component.replacementForComponentId === componentId) {
        throw new GradebookError(
          'SELF_REPLACEMENT',
          'Komponen tidak boleh menggantikan dirinya sendiri.',
          400
        );
      }
      activeOrNotFound(
        await repository.getComponent(
          uid,
          gradebookId,
          component.replacementForComponentId
        ),
        'REPLACEMENT_COMPONENT_NOT_FOUND',
        'Komponen pengganti'
      );
    }
    if (
      component.linkedActivityId &&
      !(await repository.activityExists(uid, component.linkedActivityId))
    ) {
      throw new GradebookError(
        'LINKED_ACTIVITY_NOT_FOUND',
        'Activity SCELE tidak ditemukan untuk pengguna ini.',
        400
      );
    }
  }

  async function validateScenarioReferences(uid, gradebookId, scenario) {
    for (const assumption of scenario.assumptions) {
      const component = activeOrNotFound(
        await repository.getComponent(
          uid,
          gradebookId,
          assumption.componentId
        ),
        'SCENARIO_COMPONENT_NOT_FOUND',
        'Komponen skenario'
      );
      if (component.scoreStatus !== 'pending' || component.isDropped) {
        throw new GradebookError(
          'SCENARIO_COMPONENT_NOT_PENDING',
          'Asumsi hanya dapat diberikan pada komponen pending yang tidak dropped.',
          400
        );
      }
      if (assumption.assumedScore > 100 && !component.isBonus) {
        throw new GradebookError(
          'SCENARIO_SCORE_OUT_OF_RANGE',
          'Asumsi di atas 100 hanya diperbolehkan untuk bonus.',
          400
        );
      }
    }
  }

  return {
    async commitImportPlan({
      uid,
      gradebookId,
      draftId,
      categories,
      components,
    }) {
      requireGradeDocumentId(draftId, 'draftId');
      if (
        !Array.isArray(categories) ||
        !Array.isArray(components) ||
        categories.length + components.length > 400
      ) {
        throw new GradebookError(
          'IMPORT_COMMIT_TOO_LARGE',
          'Import plan melewati safety limit grade service.',
          409
        );
      }
      const bundle = await loadBundle(uid, gradebookId);
      const categoryIdsByKey = new Map();
      const preparedCategories = [];
      const allCategoryIds = [];
      const seenCategoryKeys = new Set();

      for (const category of categories) {
        if (
          !category ||
          typeof category.importKey !== 'string' ||
          seenCategoryKeys.has(category.importKey)
        ) {
          throw new GradebookError(
            'IMPORT_VALIDATION_FAILED',
            'Import category key tidak valid atau duplicate.',
            400
          );
        }
        seenCategoryKeys.add(category.importKey);
        const id = deterministicImportId(
          draftId,
          'category',
          category.importKey
        );
        const validated = validateCategoryInput(category.data);
        const existing = await repository.getCategory(uid, gradebookId, id);
        if (existing && existing.importSource?.draftId !== draftId) {
          throw new GradebookError(
            'IMPORT_ENTITY_ID_CONFLICT',
            'Deterministic category ID mengalami konflik.',
            409
          );
        }
        categoryIdsByKey.set(category.importKey, id);
        allCategoryIds.push(id);
        if (!existing) {
          preparedCategories.push({
            id,
            data: validated,
            importSource: {
              type: 'structured_grade_import',
              draftId,
              resolutionKey: category.importKey,
            },
          });
        }
      }

      const preparedComponents = [];
      const allComponentIds = [];
      const seenComponentKeys = new Set();
      for (const component of components) {
        if (
          !component ||
          typeof component.importKey !== 'string' ||
          seenComponentKeys.has(component.importKey)
        ) {
          throw new GradebookError(
            'IMPORT_VALIDATION_FAILED',
            'Import component key tidak valid atau duplicate.',
            400
          );
        }
        seenComponentKeys.add(component.importKey);
        let categoryId = component.existingCategoryId ?? null;
        if (component.categoryImportKey) {
          categoryId = categoryIdsByKey.get(component.categoryImportKey);
          if (!categoryId) {
            throw new GradebookError(
              'IMPORT_VALIDATION_FAILED',
              'Import component merujuk category plan yang tidak ada.',
              400
            );
          }
        } else if (categoryId) {
          await assertCategory(uid, gradebookId, categoryId);
        }
        const id = deterministicImportId(
          draftId,
          'component',
          component.importKey
        );
        const validated = validateComponentInput(
          {
            ...component.data,
            categoryId,
          },
          { gradingScale: bundle.gradebook.gradingScale }
        );
        if (component.categoryImportKey) {
          if (
            validated.replacementForComponentId ||
            validated.linkedActivityId
          ) {
            throw new GradebookError(
              'IMPORT_VALIDATION_FAILED',
              'Import tidak menerima replacement atau activity reference.',
              400
            );
          }
        } else {
          await assertComponentReferences(uid, gradebookId, validated, id);
        }
        const existing = await repository.getComponent(uid, gradebookId, id);
        if (existing && existing.importSource?.draftId !== draftId) {
          throw new GradebookError(
            'IMPORT_ENTITY_ID_CONFLICT',
            'Deterministic component ID mengalami konflik.',
            409
          );
        }
        allComponentIds.push(id);
        if (!existing) {
          preparedComponents.push({
            id,
            data: validated,
            importSource: {
              type: 'structured_grade_import',
              draftId,
              rowId: component.importKey,
            },
          });
        }
      }

      if (
        bundle.categories.length + preparedCategories.length >
        limits.categories
      ) {
        throw new GradebookError(
          'CATEGORY_LIMIT_REACHED',
          'Import akan melewati batas kategori aktif.',
          409
        );
      }
      if (
        bundle.components.length + preparedComponents.length >
        limits.components
      ) {
        throw new GradebookError(
          'COMPONENT_LIMIT_REACHED',
          'Import akan melewati batas komponen aktif.',
          409
        );
      }
      try {
        await repository.commitImportedEntities(uid, gradebookId, {
          categories: preparedCategories,
          components: preparedComponents,
        });
      } catch {
        throw new GradebookError(
          'IMPORT_COMMIT_WRITE_FAILED',
          'Authoritative import batch gagal ditulis.',
          500
        );
      }
      return {
        categoryIds: allCategoryIds,
        componentIds: allComponentIds,
        createdCategoryCount: preparedCategories.length,
        createdComponentCount: preparedComponents.length,
      };
    },

    async listGradebooks({ uid }) {
      const gradebooks = await repository.listGradebooks(
        uid,
        limits.gradebooks + 1
      );
      const summaries = [];
      for (const gradebook of gradebooks) {
        const bundle = await repository.loadBundle(uid, gradebook.id, limits);
        const result = resultForBundle(bundle);
        summaries.push({
          ...publicValue(gradebook),
          summary: {
            currentWeightedScore: result.currentWeightedScore,
            currentAverageOnGradedWeight: result.currentAverageOnGradedWeight,
            gradedWeight: result.gradedWeight,
            remainingKnownWeight: result.remainingKnownWeight,
            unknownWeightItemCount: result.unknownWeightItemCount,
            targetStatus: result.targetStatus,
            warningCount: result.warnings.length,
            letters: {
              finalScale: result.letters.finalScale,
              currentScore: result.letters.currentScore,
              currentLetter: result.letters.currentLetter,
              guaranteedLetter: result.letters.guaranteedLetter,
              bestPossibleLetter: result.letters.bestPossibleLetter,
              hasUnknownWeight: result.letters.hasUnknownWeight,
              targets: result.letters.targets,
            },
          },
        });
      }
      summaries.sort((left, right) =>
        String(right.updatedAt ?? '').localeCompare(String(left.updatedAt ?? ''))
      );
      return { gradebooks: summaries };
    },

    async createGradebook({ uid, input }) {
      const existing = await repository.listGradebooks(uid, limits.gradebooks);
      assertWithinLimit(
        existing,
        limits.gradebooks,
        'GRADEBOOK_LIMIT_REACHED',
        'gradebook aktif'
      );
      const validated = validateGradebookInput(input);
      return { gradebook: publicValue(await repository.createGradebook(uid, validated)) };
    },

    async getGradebook({ uid, gradebookId }) {
      const bundle = await loadBundle(uid, gradebookId);
      return {
        gradebook: publicValue(bundle.gradebook),
        categories: publicValue(sortByOrder(bundle.categories)),
        components: publicValue(sortByOrder(bundle.components)),
        scenarios: publicValue(bundle.scenarios),
        result: publicValue(resultForBundle(bundle)),
      };
    },

    async updateGradebook({ uid, gradebookId, input }) {
      const current = await requireGradebook(uid, gradebookId);
      hasAllowedPatch(input, GRADEBOOK_FIELDS, 'INVALID_GRADEBOOK_INPUT');
      const validated = validateGradebookInput({ ...current, ...input });
      if (current.gradingScale === 'percentage' && validated.gradingScale === 'points') {
        const components = await repository.listComponents(uid, gradebookId, limits.components + 1);
        const missingMax = components.filter(
          (component) =>
            component.scoreStatus === 'known' &&
            !(typeof component.maxScore === 'number' && Number.isFinite(component.maxScore) && component.maxScore > 0)
        );
        if (missingMax.length > 0) {
          throw new GradebookError(
            'GRADING_SCALE_CHANGE_BLOCKED',
            `Tidak dapat mengubah ke mode poin: masih ada ${missingMax.length} komponen bernilai yang belum memiliki nilai maksimum (maxScore).`,
            409
          );
        }
      }
      return {
        gradebook: publicValue(
          await repository.updateGradebook(uid, gradebookId, validated)
        ),
      };
    },

    async archiveGradebook({ uid, gradebookId }) {
      await requireGradebook(uid, gradebookId);
      const gradebook = await repository.updateGradebook(uid, gradebookId, {
        status: 'archived',
        archivedAt: new Date(),
      });
      return { gradebook: publicValue(gradebook) };
    },

    async createCategory({ uid, gradebookId, input }) {
      await requireGradebook(uid, gradebookId);
      const existing = await repository.listCategories(
        uid,
        gradebookId,
        limits.categories
      );
      assertWithinLimit(
        existing,
        limits.categories,
        'CATEGORY_LIMIT_REACHED',
        'kategori aktif'
      );
      const validated = validateCategoryInput(input);
      return {
        category: publicValue(
          await repository.createCategory(uid, gradebookId, validated)
        ),
      };
    },

    async updateCategory({ uid, gradebookId, categoryId, input }) {
      await requireGradebook(uid, gradebookId);
      requireGradeDocumentId(categoryId, 'categoryId');
      const current = activeOrNotFound(
        await repository.getCategory(uid, gradebookId, categoryId),
        'CATEGORY_NOT_FOUND',
        'Kategori'
      );
      hasAllowedPatch(input, CATEGORY_FIELDS, 'INVALID_CATEGORY_INPUT');
      const validated = validateCategoryInput({ ...current, ...input });
      return {
        category: publicValue(
          await repository.updateCategory(
            uid,
            gradebookId,
            categoryId,
            validated
          )
        ),
      };
    },

    async archiveCategory({ uid, gradebookId, categoryId }) {
      await requireGradebook(uid, gradebookId);
      await assertCategory(uid, gradebookId, categoryId);
      const components = await repository.listComponents(
        uid,
        gradebookId,
        limits.components + 1
      );
      await repository.archiveComponents(
        uid,
        gradebookId,
        components
          .filter((component) => component.categoryId === categoryId)
          .map((component) => component.id)
      );
      const category = await repository.updateCategory(
        uid,
        gradebookId,
        categoryId,
        { status: 'archived', archivedAt: new Date() }
      );
      return { category: publicValue(category) };
    },

    async createComponent({ uid, gradebookId, input }) {
      const gradebook = await requireGradebook(uid, gradebookId);
      const existing = await repository.listComponents(
        uid,
        gradebookId,
        limits.components
      );
      assertWithinLimit(
        existing,
        limits.components,
        'COMPONENT_LIMIT_REACHED',
        'komponen aktif'
      );
      const validated = validateComponentInput(input, {
        gradingScale: gradebook.gradingScale,
      });
      await assertComponentReferences(uid, gradebookId, validated);
      return {
        component: publicValue(
          await repository.createComponent(uid, gradebookId, validated)
        ),
      };
    },

    async updateComponent({ uid, gradebookId, componentId, input }) {
      const gradebook = await requireGradebook(uid, gradebookId);
      requireGradeDocumentId(componentId, 'componentId');
      const current = activeOrNotFound(
        await repository.getComponent(uid, gradebookId, componentId),
        'COMPONENT_NOT_FOUND',
        'Komponen'
      );
      // "useSceleScore": drop a manual override and return to SCELE's grade.
      const { useSceleScore, ...patch } = input || {};
      if (useSceleScore !== undefined && (useSceleScore !== true || !current.sceleSource)) {
        throw new GradebookError('INVALID_COMPONENT_INPUT', 'Komponen ini tidak memiliki nilai SCELE.', 400);
      }
      if (useSceleScore) {
        const { grade, rangeMax } = current.sceleSource;
        const max = Number.isFinite(rangeMax) && rangeMax > 0 ? rangeMax : 100;
        Object.assign(patch, grade === null || grade === undefined
          ? { scoreStatus: 'pending', earnedScore: null }
          : gradebook.gradingScale === 'points'
            ? { scoreStatus: 'known', earnedScore: grade, maxScore: max }
            : { scoreStatus: 'known', earnedScore: (grade / max) * 100 });
      } else {
        hasAllowedPatch(patch, COMPONENT_FIELDS, 'INVALID_COMPONENT_INPUT');
      }
      const validated = validateComponentInput(
        { ...current, ...patch },
        {
          gradingScale: gradebook.gradingScale,
          componentId,
        }
      );
      if (current.sceleSource) {
        // Forms resend every field; only an actual score change is an override.
        const touchesScore = ['earnedScore', 'scoreStatus', 'maxScore'].some(
          (field) => field in patch && (validated[field] ?? null) !== (current[field] ?? null)
        );
        if (useSceleScore) validated.scoreOrigin = 'scele';
        else if (touchesScore) validated.scoreOrigin = 'manual';
      }
      await assertComponentReferences(
        uid,
        gradebookId,
        validated,
        componentId
      );
      return {
        component: publicValue(
          await repository.updateComponent(
            uid,
            gradebookId,
            componentId,
            validated
          )
        ),
      };
    },

    async archiveComponent({ uid, gradebookId, componentId }) {
      await requireGradebook(uid, gradebookId);
      requireGradeDocumentId(componentId, 'componentId');
      activeOrNotFound(
        await repository.getComponent(uid, gradebookId, componentId),
        'COMPONENT_NOT_FOUND',
        'Komponen'
      );
      const component = await repository.updateComponent(
        uid,
        gradebookId,
        componentId,
        { status: 'archived', archivedAt: new Date() }
      );
      return { component: publicValue(component) };
    },

    async calculateResult({ uid, gradebookId }) {
      const bundle = await loadBundle(uid, gradebookId);
      return { result: publicValue(resultForBundle(bundle)) };
    },

    async createScenario({ uid, gradebookId, input }) {
      await requireGradebook(uid, gradebookId);
      const existing = await repository.listScenarios(
        uid,
        gradebookId,
        limits.scenarios
      );
      assertWithinLimit(
        existing,
        limits.scenarios,
        'SCENARIO_LIMIT_REACHED',
        'skenario aktif'
      );
      const validated = validateScenarioInput(input);
      await validateScenarioReferences(uid, gradebookId, validated);
      return {
        scenario: publicValue(
          await repository.createScenario(uid, gradebookId, validated)
        ),
      };
    },

    async updateScenario({ uid, gradebookId, scenarioId, input }) {
      await requireGradebook(uid, gradebookId);
      requireGradeDocumentId(scenarioId, 'scenarioId');
      const current = activeOrNotFound(
        await repository.getScenario(uid, gradebookId, scenarioId),
        'SCENARIO_NOT_FOUND',
        'Skenario'
      );
      hasAllowedPatch(input, SCENARIO_FIELDS, 'INVALID_SCENARIO_INPUT');
      const validated = validateScenarioInput({ ...current, ...input });
      await validateScenarioReferences(uid, gradebookId, validated);
      return {
        scenario: publicValue(
          await repository.updateScenario(
            uid,
            gradebookId,
            scenarioId,
            validated
          )
        ),
      };
    },

    async archiveScenario({ uid, gradebookId, scenarioId }) {
      await requireGradebook(uid, gradebookId);
      requireGradeDocumentId(scenarioId, 'scenarioId');
      activeOrNotFound(
        await repository.getScenario(uid, gradebookId, scenarioId),
        'SCENARIO_NOT_FOUND',
        'Skenario'
      );
      const scenario = await repository.updateScenario(
        uid,
        gradebookId,
        scenarioId,
        { status: 'archived', archivedAt: new Date() }
      );
      return { scenario: publicValue(scenario) };
    },

    async calculateScenario({ uid, gradebookId, scenarioId }) {
      const bundle = await loadBundle(uid, gradebookId);
      requireGradeDocumentId(scenarioId, 'scenarioId');
      const scenario = activeOrNotFound(
        await repository.getScenario(uid, gradebookId, scenarioId),
        'SCENARIO_NOT_FOUND',
        'Skenario'
      );
      await validateScenarioReferences(uid, gradebookId, scenario);
      return {
        scenario: publicValue(scenario),
        result: publicValue(
          calculateScenario({
            gradebook: bundle.gradebook,
            categories: bundle.categories,
            components: bundle.components,
            scenario,
          })
        ),
      };
    },
  };
}

export function mapGradebookError(error) {
  if (error instanceof GradebookError || error instanceof GradeValidationError) {
    return {
      statusCode: error.statusCode,
      body: {
        error: error.code,
        message: error.message,
        ...(error.issues?.length ? { issues: error.issues } : {}),
        ...(error.details ? { details: error.details } : {}),
      },
    };
  }
  return null;
}
