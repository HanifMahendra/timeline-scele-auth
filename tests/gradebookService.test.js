import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GradebookError,
  createGradebookService,
} from '../src/grades/gradebookService.js';

const LIMITS = {
  gradebooks: 3,
  categories: 3,
  components: 5,
  scenarios: 2,
};

function createFakeRepository() {
  const gradebooks = new Map();
  const categories = new Map();
  const components = new Map();
  const scenarios = new Map();
  const activities = new Set();
  let sequence = 0;
  const nextId = (prefix) => `${prefix}-${++sequence}`;
  const key = (uid, gradebookId) => `${uid}/${gradebookId}`;
  const active = (items) =>
    [...items.values()].filter((item) => item.status === 'active');

  return {
    activities,
    state: { gradebooks, categories, components, scenarios },

    async listGradebooks(uid, limit) {
      return [...gradebooks.values()]
        .filter((item) => item.uid === uid && item.status === 'active')
        .slice(0, limit);
    },
    async getGradebook(uid, gradebookId) {
      const item = gradebooks.get(key(uid, gradebookId));
      return item ? structuredClone(item) : null;
    },
    async createGradebook(uid, input) {
      const id = nextId('gradebook');
      const item = {
        ...structuredClone(input),
        id,
        uid,
        createdAt: new Date('2026-07-20T00:00:00.000Z'),
        updatedAt: new Date('2026-07-20T00:00:00.000Z'),
      };
      gradebooks.set(key(uid, id), item);
      return structuredClone(item);
    },
    async updateGradebook(uid, gradebookId, input) {
      const item = gradebooks.get(key(uid, gradebookId));
      if (!item) return null;
      Object.assign(item, structuredClone(input), {
        updatedAt: new Date('2026-07-21T00:00:00.000Z'),
      });
      return structuredClone(item);
    },

    async listCategories(uid, gradebookId, limit) {
      return active(categories.get(key(uid, gradebookId)) ?? new Map()).slice(
        0,
        limit
      );
    },
    async getCategory(uid, gradebookId, categoryId) {
      const item = categories.get(key(uid, gradebookId))?.get(categoryId);
      return item ? structuredClone(item) : null;
    },
    async createCategory(uid, gradebookId, input) {
      const collection = categories.get(key(uid, gradebookId)) ?? new Map();
      categories.set(key(uid, gradebookId), collection);
      const id = nextId('category');
      const item = { ...structuredClone(input), id, gradebookId };
      collection.set(id, item);
      return structuredClone(item);
    },
    async updateCategory(uid, gradebookId, categoryId, input) {
      const item = categories.get(key(uid, gradebookId))?.get(categoryId);
      if (!item) return null;
      Object.assign(item, structuredClone(input));
      return structuredClone(item);
    },

    async listComponents(uid, gradebookId, limit) {
      return active(components.get(key(uid, gradebookId)) ?? new Map()).slice(
        0,
        limit
      );
    },
    async getComponent(uid, gradebookId, componentId) {
      const item = components.get(key(uid, gradebookId))?.get(componentId);
      return item ? structuredClone(item) : null;
    },
    async createComponent(uid, gradebookId, input) {
      const collection = components.get(key(uid, gradebookId)) ?? new Map();
      components.set(key(uid, gradebookId), collection);
      const id = nextId('component');
      const item = { ...structuredClone(input), id, gradebookId };
      collection.set(id, item);
      return structuredClone(item);
    },
    async commitImportedEntities(
      uid,
      gradebookId,
      { categories: importedCategories, components: importedComponents }
    ) {
      const categoryCollection =
        categories.get(key(uid, gradebookId)) ?? new Map();
      const componentCollection =
        components.get(key(uid, gradebookId)) ?? new Map();
      categories.set(key(uid, gradebookId), categoryCollection);
      components.set(key(uid, gradebookId), componentCollection);
      for (const category of importedCategories) {
        categoryCollection.set(category.id, {
          ...structuredClone(category.data),
          id: category.id,
          gradebookId,
          importSource: structuredClone(category.importSource),
        });
      }
      for (const component of importedComponents) {
        componentCollection.set(component.id, {
          ...structuredClone(component.data),
          id: component.id,
          gradebookId,
          importSource: structuredClone(component.importSource),
        });
      }
      return {
        categoryIds: importedCategories.map((item) => item.id),
        componentIds: importedComponents.map((item) => item.id),
      };
    },
    async updateComponent(uid, gradebookId, componentId, input) {
      const item = components.get(key(uid, gradebookId))?.get(componentId);
      if (!item) return null;
      Object.assign(item, structuredClone(input));
      return structuredClone(item);
    },
    async archiveComponents(uid, gradebookId, componentIds) {
      const collection = components.get(key(uid, gradebookId)) ?? new Map();
      for (const componentId of componentIds) {
        const item = collection.get(componentId);
        if (item) item.status = 'archived';
      }
      return componentIds.length;
    },

    async listScenarios(uid, gradebookId, limit) {
      return active(scenarios.get(key(uid, gradebookId)) ?? new Map()).slice(
        0,
        limit
      );
    },
    async getScenario(uid, gradebookId, scenarioId) {
      const item = scenarios.get(key(uid, gradebookId))?.get(scenarioId);
      return item ? structuredClone(item) : null;
    },
    async createScenario(uid, gradebookId, input) {
      const collection = scenarios.get(key(uid, gradebookId)) ?? new Map();
      scenarios.set(key(uid, gradebookId), collection);
      const id = nextId('scenario');
      const item = { ...structuredClone(input), id, gradebookId };
      collection.set(id, item);
      return structuredClone(item);
    },
    async updateScenario(uid, gradebookId, scenarioId, input) {
      const item = scenarios.get(key(uid, gradebookId))?.get(scenarioId);
      if (!item) return null;
      Object.assign(item, structuredClone(input));
      return structuredClone(item);
    },
    async activityExists(uid, activityId) {
      return activities.has(`${uid}/${activityId}`);
    },
    async loadBundle(uid, gradebookId, limits) {
      return {
        gradebook: await this.getGradebook(uid, gradebookId),
        categories: await this.listCategories(
          uid,
          gradebookId,
          limits.categories + 1
        ),
        components: await this.listComponents(
          uid,
          gradebookId,
          limits.components + 1
        ),
        scenarios: await this.listScenarios(
          uid,
          gradebookId,
          limits.scenarios + 1
        ),
      };
    },
  };
}

async function createGradebook(service, uid = 'user-a', overrides = {}) {
  return (
    await service.createGradebook({
      uid,
      input: { courseName: 'Algoritma', ...overrides },
    })
  ).gradebook;
}

test('gradebook CRUD is scoped to authenticated UID and deletion archives', async () => {
  const repository = createFakeRepository();
  const service = createGradebookService({ repository, limits: LIMITS });
  const created = await createGradebook(service);
  assert.equal(created.courseName, 'Algoritma');
  assert.equal('uid' in created, false);

  const updated = await service.updateGradebook({
    uid: 'user-a',
    gradebookId: created.id,
    input: { targetScore: 80 },
  });
  assert.equal(updated.gradebook.targetScore, 80);

  await assert.rejects(
    () =>
      service.getGradebook({
        uid: 'user-b',
        gradebookId: created.id,
      }),
    (error) =>
      error instanceof GradebookError &&
      error.code === 'GRADEBOOK_NOT_FOUND' &&
      error.statusCode === 404
  );

  const archived = await service.archiveGradebook({
    uid: 'user-a',
    gradebookId: created.id,
  });
  assert.equal(archived.gradebook.status, 'archived');
  assert.deepEqual(await service.listGradebooks({ uid: 'user-a' }), {
    gradebooks: [],
  });
});

test('category and component create, update, and archive are deterministic', async () => {
  const repository = createFakeRepository();
  const service = createGradebookService({ repository, limits: LIMITS });
  const gradebook = await createGradebook(service);
  const category = (
    await service.createCategory({
      uid: 'user-a',
      gradebookId: gradebook.id,
      input: {
        name: 'Quiz',
        weightMode: 'fixed',
        weight: 20,
        aggregation: 'simple_mean',
      },
    })
  ).category;
  const component = (
    await service.createComponent({
      uid: 'user-a',
      gradebookId: gradebook.id,
      input: {
        name: 'Quiz 1',
        categoryId: category.id,
        weightMode: 'equal_in_category',
        scoreStatus: 'known',
        earnedScore: 0,
      },
    })
  ).component;
  assert.equal(component.earnedScore, 0);

  const updated = await service.updateComponent({
    uid: 'user-a',
    gradebookId: gradebook.id,
    componentId: component.id,
    input: { earnedScore: 75 },
  });
  assert.equal(updated.component.earnedScore, 75);

  const result = await service.calculateResult({
    uid: 'user-a',
    gradebookId: gradebook.id,
  });
  assert.equal(result.result.earnedContribution, 15);

  await service.archiveCategory({
    uid: 'user-a',
    gradebookId: gradebook.id,
    categoryId: category.id,
  });
  assert.equal(
    repository.state.components
      .get(`user-a/${gradebook.id}`)
      .get(component.id).status,
    'archived'
  );
});

test('linked SCELE activity must exist under the same UID', async () => {
  const repository = createFakeRepository();
  const service = createGradebookService({ repository, limits: LIMITS });
  const gradebook = await createGradebook(service);
  const activityId = '123:assign:456';
  repository.activities.add(`user-b/${activityId}`);

  await assert.rejects(
    () =>
      service.createComponent({
        uid: 'user-a',
        gradebookId: gradebook.id,
        input: {
          name: 'SCELE task',
          linkedActivityId: activityId,
        },
      }),
    (error) =>
      error instanceof GradebookError &&
      error.code === 'LINKED_ACTIVITY_NOT_FOUND'
  );

  repository.activities.add(`user-a/${activityId}`);
  const result = await service.createComponent({
    uid: 'user-a',
    gradebookId: gradebook.id,
    input: {
      name: 'SCELE task',
      linkedActivityId: activityId,
    },
  });
  assert.equal(result.component.linkedActivityId, activityId);
});

test('scenario validates component ownership and never mutates actual score', async () => {
  const repository = createFakeRepository();
  const service = createGradebookService({ repository, limits: LIMITS });
  const first = await createGradebook(service);
  const second = await createGradebook(service, 'user-a', {
    courseName: 'Struktur Data',
  });
  const actual = (
    await service.createComponent({
      uid: 'user-a',
      gradebookId: first.id,
      input: {
        name: 'Tugas',
        weightMode: 'fixed',
        weight: 60,
        scoreStatus: 'known',
        earnedScore: 100 * (47 / 60),
      },
    })
  ).component;
  const pending = (
    await service.createComponent({
      uid: 'user-a',
      gradebookId: first.id,
      input: {
        name: 'UAS',
        weightMode: 'fixed',
        weight: 40,
        scoreStatus: 'pending',
      },
    })
  ).component;
  const otherGradebookComponent = (
    await service.createComponent({
      uid: 'user-a',
      gradebookId: second.id,
      input: { name: 'Other' },
    })
  ).component;

  await assert.rejects(
    () =>
      service.createScenario({
        uid: 'user-a',
        gradebookId: first.id,
        input: {
          name: 'Cross gradebook',
          assumptions: [
            {
              componentId: otherGradebookComponent.id,
              assumedScore: 80,
            },
          ],
        },
      }),
    (error) =>
      error instanceof GradebookError &&
      error.code === 'SCENARIO_COMPONENT_NOT_FOUND'
  );

  await assert.rejects(
    () =>
      service.createScenario({
        uid: 'user-a',
        gradebookId: first.id,
        input: {
          name: 'Known component',
          assumptions: [{ componentId: actual.id, assumedScore: 90 }],
        },
      }),
    (error) =>
      error instanceof GradebookError &&
      error.code === 'SCENARIO_COMPONENT_NOT_PENDING'
  );

  const scenario = (
    await service.createScenario({
      uid: 'user-a',
      gradebookId: first.id,
      input: {
        name: 'UAS 80',
        assumptions: [{ componentId: pending.id, assumedScore: 80 }],
      },
    })
  ).scenario;
  const projection = await service.calculateScenario({
    uid: 'user-a',
    gradebookId: first.id,
    scenarioId: scenario.id,
  });
  assert.ok(Math.abs(projection.result.currentWeightedScore - 47) < 1e-10);
  assert.ok(Math.abs(projection.result.projectedFinalScore - 79) < 1e-10);
  assert.equal(
    repository.state.components
      .get(`user-a/${first.id}`)
      .get(pending.id).earnedScore,
    null
  );
});

test('configured limits reject additional active entities', async () => {
  const repository = createFakeRepository();
  const service = createGradebookService({
    repository,
    limits: { ...LIMITS, gradebooks: 1 },
  });
  await createGradebook(service);
  await assert.rejects(
    () => createGradebook(service, 'user-a', { courseName: 'Second' }),
    (error) =>
      error instanceof GradebookError &&
      error.code === 'GRADEBOOK_LIMIT_REACHED' &&
      error.statusCode === 409
  );
});

test('list endpoint returns calculated summaries without authoritative result storage', async () => {
  const repository = createFakeRepository();
  const service = createGradebookService({ repository, limits: LIMITS });
  const gradebook = await createGradebook(service);
  await service.createComponent({
    uid: 'user-a',
    gradebookId: gradebook.id,
    input: {
      name: 'Quiz',
      weightMode: 'fixed',
      weight: 10,
      scoreStatus: 'known',
      earnedScore: 0,
    },
  });
  const list = await service.listGradebooks({ uid: 'user-a' });
  assert.equal(list.gradebooks[0].summary.currentWeightedScore, 0);
  assert.equal(list.gradebooks[0].summary.gradedWeight, 10);
  assert.equal(
    'result' in repository.state.gradebooks.get(`user-a/${gradebook.id}`),
    false
  );
});

test('import plan uses grade validation and deterministic idempotent entity IDs', async () => {
  const repository = createFakeRepository();
  const service = createGradebookService({ repository, limits: LIMITS });
  const gradebook = await createGradebook(service);
  const plan = {
    uid: 'user-a',
    gradebookId: gradebook.id,
    draftId: 'draft-1',
    categories: [
      {
        importKey: 'quiz',
        data: {
          name: 'Quiz',
          weightMode: 'unknown',
          aggregation: 'simple_mean',
          dropLowestCount: 0,
          optional: false,
          order: 0,
        },
      },
    ],
    components: [
      {
        importKey: 'row-1',
        categoryImportKey: 'quiz',
        data: {
          name: 'Quiz 1',
          componentType: 'quiz',
          weightMode: 'fixed',
          weight: 10,
          earnedScore: 0,
          scoreStatus: 'known',
          isBonus: false,
          isOptional: false,
          isDropped: false,
          order: 1,
        },
      },
    ],
  };
  const first = await service.commitImportPlan(plan);
  assert.equal(first.createdCategoryCount, 1);
  assert.equal(first.createdComponentCount, 1);
  assert.match(first.categoryIds[0], /^import_[a-f0-9]{48}$/);
  assert.match(first.componentIds[0], /^import_[a-f0-9]{48}$/);

  const second = await service.commitImportPlan(plan);
  assert.deepEqual(second.categoryIds, first.categoryIds);
  assert.deepEqual(second.componentIds, first.componentIds);
  assert.equal(second.createdCategoryCount, 0);
  assert.equal(second.createdComponentCount, 0);
});

test('editing a SCELE-sourced score marks it manual; useSceleScore restores the SCELE grade', async () => {
  const repository = createFakeRepository();
  const service = createGradebookService({ repository, limits: LIMITS });
  const gradebook = (await service.createGradebook({ uid: 'user-a', input: { courseName: 'Basis Data', gradingScale: 'points' } })).gradebook;
  const created = (await service.createComponent({
    uid: 'user-a', gradebookId: gradebook.id,
    input: { name: 'Mini Quiz', scoreStatus: 'known', earnedScore: 6, maxScore: 10, weightMode: 'equal_in_category' },
  })).component;
  await repository.updateComponent('user-a', gradebook.id, created.id, { sceleSource: { itemId: '1', grade: 6, rangeMax: 10 }, scoreOrigin: 'scele' });

  const renamed = (await service.updateComponent({ uid: 'user-a', gradebookId: gradebook.id, componentId: created.id, input: { name: 'Kuis Mini' } })).component;
  assert.equal(renamed.scoreOrigin, 'scele', 'non-score edits keep syncing');

  const resent = (await service.updateComponent({ uid: 'user-a', gradebookId: gradebook.id, componentId: created.id, input: { name: 'Kuis Mini', earnedScore: 6, maxScore: 10, scoreStatus: 'known' } })).component;
  assert.equal(resent.scoreOrigin, 'scele', 'a form resending the unchanged score is not an override');

  const edited = (await service.updateComponent({ uid: 'user-a', gradebookId: gradebook.id, componentId: created.id, input: { earnedScore: 9 } })).component;
  assert.equal(edited.scoreOrigin, 'manual');
  assert.equal(edited.earnedScore, 9);

  const restored = (await service.updateComponent({ uid: 'user-a', gradebookId: gradebook.id, componentId: created.id, input: { useSceleScore: true } })).component;
  assert.equal(restored.scoreOrigin, 'scele');
  assert.equal(restored.earnedScore, 6);

  const plain = (await service.createComponent({ uid: 'user-a', gradebookId: gradebook.id, input: { name: 'Manual', weightMode: 'equal_in_category' } })).component;
  await assert.rejects(
    service.updateComponent({ uid: 'user-a', gradebookId: gradebook.id, componentId: plain.id, input: { useSceleScore: true } }),
    (error) => error instanceof GradebookError && error.code === 'INVALID_COMPONENT_INPUT'
  );
});

test('gradebook result includes letter-grade targets and summaries expose credits and letters', async () => {
  const repository = createFakeRepository();
  const service = createGradebookService({ repository, limits: LIMITS });
  const gradebook = (await service.createGradebook({ uid: 'user-a', input: { courseName: 'Alin', credits: 4 } })).gradebook;
  const category = (await service.createCategory({ uid: 'user-a', gradebookId: gradebook.id, input: { name: 'UTS', weightMode: 'fixed', weight: 60, aggregation: 'simple_mean' } })).category;
  await service.createCategory({ uid: 'user-a', gradebookId: gradebook.id, input: { name: 'UAS', weightMode: 'fixed', weight: 40, aggregation: 'simple_mean' } });
  await service.createComponent({ uid: 'user-a', gradebookId: gradebook.id, input: { name: 'UTS', categoryId: category.id, scoreStatus: 'known', earnedScore: 80, weightMode: 'equal_in_category' } });

  const detail = await service.getGradebook({ uid: 'user-a', gradebookId: gradebook.id });
  const a = detail.result.letters.targets.find((target) => target.letter === 'A');
  // 80 × 60% = 48 earned; A needs (85 − 48) / 40 × 100 = 92.5 on the empty UAS weight.
  assert.equal(a.status, 'indeterminate', 'empty UAS category has no component yet');

  const listed = (await service.listGradebooks({ uid: 'user-a' })).gradebooks[0];
  assert.equal(listed.credits, 4);
  assert.equal(listed.summary.letters.guaranteedLetter, 'D', '48 earned so far is already at least a D');
});

test('AUD-08: over-limit gradebooks and components remain readable and archivable while create stays blocked', async () => {
  const repository = createFakeRepository();
  const service = createGradebookService({
    repository,
    limits: { gradebooks: 2, categories: 2, components: 2, scenarios: 2 },
  });
  // Seed 3 active gradebooks directly (simulating a TOCTOU over-limit state).
  const gb1 = await repository.createGradebook('user-a', { courseName: 'MK 1', gradingScale: 'percentage', status: 'active' });
  await repository.createGradebook('user-a', { courseName: 'MK 2', gradingScale: 'percentage', status: 'active' });
  await repository.createGradebook('user-a', { courseName: 'MK 3', gradingScale: 'percentage', status: 'active' });
  const cat = await repository.createCategory('user-a', gb1.id, { name: 'Tugas', weightMode: 'fixed', weight: 100, aggregation: 'simple_mean', status: 'active' });
  await repository.createComponent('user-a', gb1.id, { name: 'T1', categoryId: cat.id, weightMode: 'equal_in_category', scoreStatus: 'pending', status: 'active' });
  await repository.createComponent('user-a', gb1.id, { name: 'T2', categoryId: cat.id, weightMode: 'equal_in_category', scoreStatus: 'pending', status: 'active' });
  await repository.createComponent('user-a', gb1.id, { name: 'T3', categoryId: cat.id, weightMode: 'equal_in_category', scoreStatus: 'pending', status: 'active' });

  // Read & archive must NOT fail with GRADEBOOK_DATA_LIMIT_EXCEEDED.
  const listed = await service.listGradebooks({ uid: 'user-a' });
  assert.equal(listed.gradebooks.length, 3);
  const detail = await service.getGradebook({ uid: 'user-a', gradebookId: gb1.id });
  assert.equal(detail.components.length, 3);
  await service.archiveCategory({ uid: 'user-a', gradebookId: gb1.id, categoryId: cat.id });
  await service.archiveGradebook({ uid: 'user-a', gradebookId: gb1.id });

  // Create still rejects when at/above limit.
  await assert.rejects(
    () => service.createGradebook({ uid: 'user-a', input: { courseName: 'MK 4' } }),
    (error) => error instanceof GradebookError && error.code === 'GRADEBOOK_LIMIT_REACHED'
  );
});

test('AUD-01: changing gradingScale from percentage to points is rejected when known components lack maxScore', async () => {
  const repository = createFakeRepository();
  const service = createGradebookService({ repository, limits: LIMITS });
  const gradebook = await createGradebook(service, 'user-a', {
    courseName: 'Sistem Operasi',
    gradingScale: 'percentage',
  });
  const component = (await service.createComponent({
    uid: 'user-a',
    gradebookId: gradebook.id,
    input: {
      name: 'UTS',
      weightMode: 'fixed',
      weight: 50,
      scoreStatus: 'known',
      earnedScore: 85,
    },
  })).component;

  await assert.rejects(
    () =>
      service.updateGradebook({
        uid: 'user-a',
        gradebookId: gradebook.id,
        input: { gradingScale: 'points' },
      }),
    (error) =>
      error instanceof GradebookError &&
      error.code === 'GRADING_SCALE_CHANGE_BLOCKED' &&
      error.statusCode === 409
  );

  // Also blocked when finalScale switches to 'four' (which forces gradingScale: 'points').
  await assert.rejects(
    () =>
      service.updateGradebook({
        uid: 'user-a',
        gradebookId: gradebook.id,
        input: { finalScale: 'four' },
      }),
    (error) =>
      error instanceof GradebookError &&
      error.code === 'GRADING_SCALE_CHANGE_BLOCKED' &&
      error.statusCode === 409
  );

  // Once the component has a valid maxScore, switching to points succeeds without mutating scores.
  await service.updateComponent({
    uid: 'user-a',
    gradebookId: gradebook.id,
    componentId: component.id,
    input: { maxScore: 100 },
  });
  const switched = await service.updateGradebook({
    uid: 'user-a',
    gradebookId: gradebook.id,
    input: { gradingScale: 'points' },
  });
  assert.equal(switched.gradebook.gradingScale, 'points');
  const result = await service.calculateResult({ uid: 'user-a', gradebookId: gradebook.id });
  assert.equal(result.result.earnedContribution, 42.5);
});
