import test from 'node:test';
import assert from 'node:assert/strict';
import { createFirestoreGradebookRepository } from '../src/grades/gradebookRepository.js';

function createFakeFirestore() {
  const documents = new Map();
  const batchSizes = [];
  let sequence = 0;

  function descendants(collectionPath) {
    const prefix = `${collectionPath}/`;
    const expectedSegments = collectionPath.split('/').length + 1;
    return [...documents.entries()]
      .filter(
        ([path]) =>
          path.startsWith(prefix) &&
          path.split('/').length === expectedSegments
      )
      .map(([path, data]) => ({
        id: path.slice(prefix.length),
        path,
        data,
      }));
  }

  function snapshot(id, path, data) {
    return {
      id,
      exists: data !== undefined,
      data() {
        return data;
      },
      ref: documentReference(path),
    };
  }

  function documentReference(path) {
    return {
      id: path.split('/').at(-1),
      path,
      collection(name) {
        return collectionReference(`${path}/${name}`);
      },
      async get() {
        return snapshot(this.id, path, documents.get(path));
      },
      async set(data, options) {
        const previous = documents.get(path) ?? {};
        documents.set(path, options?.merge ? { ...previous, ...data } : data);
      },
    };
  }

  function queryReference(path, filters = [], maximum = Infinity) {
    return {
      where(field, operator, value) {
        assert.equal(operator, '==');
        return queryReference(path, [...filters, { field, value }], maximum);
      },
      limit(value) {
        return queryReference(path, filters, value);
      },
      async get() {
        const docs = descendants(path)
          .filter(({ data }) =>
            filters.every(({ field, value }) => data[field] === value)
          )
          .slice(0, maximum)
          .map(({ id, path: documentPath, data }) =>
            snapshot(id, documentPath, data)
          );
        return { docs, size: docs.length, empty: docs.length === 0 };
      },
    };
  }

  function collectionReference(path) {
    return {
      path,
      doc(id = `auto-${++sequence}`) {
        return documentReference(`${path}/${id}`);
      },
      where(field, operator, value) {
        return queryReference(path).where(field, operator, value);
      },
      limit(value) {
        return queryReference(path).limit(value);
      },
    };
  }

  return {
    documents,
    batchSizes,
    seed(path, data) {
      documents.set(path, data);
    },
    collection(name) {
      return collectionReference(name);
    },
    batch() {
      const operations = [];
      return {
        set(reference, data, options) {
          operations.push({ reference, data, options });
        },
        async commit() {
          batchSizes.push(operations.length);
          for (const operation of operations) {
            await operation.reference.set(operation.data, operation.options);
          }
        },
      };
    },
  };
}

test('repository paths isolate gradebooks and linked activities per UID', async () => {
  const db = createFakeFirestore();
  const repository = createFirestoreGradebookRepository(db);
  const first = await repository.createGradebook('user-a', {
    courseName: 'Algoritma',
    gradingScale: 'percentage',
    capFinalScoreAt100: false,
    status: 'active',
  });
  await repository.createGradebook('user-b', {
    courseName: 'Basis Data',
    gradingScale: 'percentage',
    capFinalScoreAt100: false,
    status: 'active',
  });
  const userA = await repository.listGradebooks('user-a', 10);
  const userB = await repository.listGradebooks('user-b', 10);
  assert.deepEqual(userA.map((item) => item.courseName), ['Algoritma']);
  assert.deepEqual(userB.map((item) => item.courseName), ['Basis Data']);
  assert.ok(first.createdAt);
  assert.ok(first.updatedAt);

  db.seed('users/user-b/activities/123:assign:456', {
    activityId: '123:assign:456',
  });
  assert.equal(
    await repository.activityExists('user-a', '123:assign:456'),
    false
  );
  assert.equal(
    await repository.activityExists('user-b', '123:assign:456'),
    true
  );
});

test('repository child documents retain gradebook ownership and server timestamps', async () => {
  const db = createFakeFirestore();
  const repository = createFirestoreGradebookRepository(db);
  const gradebook = await repository.createGradebook('user-a', {
    courseName: 'Algoritma',
    gradingScale: 'percentage',
    capFinalScoreAt100: false,
    status: 'active',
  });
  const category = await repository.createCategory('user-a', gradebook.id, {
    name: 'Quiz',
    weightMode: 'fixed',
    weight: 20,
    aggregation: 'simple_mean',
    dropLowestCount: 0,
    optional: false,
    order: 0,
    status: 'active',
  });
  const component = await repository.createComponent('user-a', gradebook.id, {
    name: 'Quiz 1',
    categoryId: category.id,
    weightMode: 'equal_in_category',
    scoreStatus: 'pending',
    status: 'active',
  });
  assert.equal(category.gradebookId, gradebook.id);
  assert.equal(component.gradebookId, gradebook.id);
  assert.ok(component.createdAt);
  assert.equal(
    (await repository.listComponents('user-b', gradebook.id, 10)).length,
    0
  );
});

test('category cascade archive helper chunks more than 400 component writes', async () => {
  const db = createFakeFirestore();
  const repository = createFirestoreGradebookRepository(db);
  const componentIds = [];
  for (let index = 0; index < 401; index += 1) {
    const id = `component-${index}`;
    componentIds.push(id);
    db.seed(`users/user-a/gradebooks/gradebook-1/components/${id}`, {
      id,
      gradebookId: 'gradebook-1',
      name: id,
      status: 'active',
    });
  }
  const archived = await repository.archiveComponents(
    'user-a',
    'gradebook-1',
    componentIds
  );
  assert.equal(archived, 401);
  assert.deepEqual(db.batchSizes, [400, 1]);
  assert.equal(
    db.documents.get(
      'users/user-a/gradebooks/gradebook-1/components/component-400'
    ).status,
    'archived'
  );
});

test('active queries are bounded by the requested limit', async () => {
  const db = createFakeFirestore();
  const repository = createFirestoreGradebookRepository(db);
  for (let index = 0; index < 5; index += 1) {
    db.seed(`users/user-a/gradebooks/gradebook-${index}`, {
      id: `gradebook-${index}`,
      uid: 'user-a',
      courseName: `Course ${index}`,
      status: 'active',
    });
  }
  const gradebooks = await repository.listGradebooks('user-a', 3);
  assert.equal(gradebooks.length, 3);
});
