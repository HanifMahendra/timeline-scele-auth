import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createFirebaseAuthMiddleware } from '../src/authMiddleware.js';
import { createGradeRouter } from '../src/grades/gradeRoutes.js';
import { GradebookError } from '../src/grades/gradebookService.js';
import { requireGradeDocumentId } from '../src/grades/gradeValidation.js';
import { createHttpErrorMiddleware } from '../src/httpErrorMiddleware.js';

function createServiceStub(overrides = {}) {
  const calls = [];
  const handler = (name, response) => async (input) => {
    calls.push({ name, input });
    return response;
  };
  return {
    calls,
    service: {
      listGradebooks: handler('listGradebooks', { gradebooks: [] }),
      createGradebook: handler('createGradebook', {
        gradebook: { id: 'gradebook-1' },
      }),
      getGradebook: handler('getGradebook', {
        gradebook: { id: 'gradebook-1' },
        categories: [],
        components: [],
        scenarios: [],
        result: {},
      }),
      updateGradebook: handler('updateGradebook', {
        gradebook: { id: 'gradebook-1', targetScore: 80 },
      }),
      archiveGradebook: handler('archiveGradebook', {
        gradebook: { id: 'gradebook-1', status: 'archived' },
      }),
      createCategory: handler('createCategory', {
        category: { id: 'category-1' },
      }),
      updateCategory: handler('updateCategory', {
        category: { id: 'category-1' },
      }),
      archiveCategory: handler('archiveCategory', {
        category: { id: 'category-1', status: 'archived' },
      }),
      createComponent: handler('createComponent', {
        component: { id: 'component-1' },
      }),
      updateComponent: handler('updateComponent', {
        component: { id: 'component-1' },
      }),
      archiveComponent: handler('archiveComponent', {
        component: { id: 'component-1', status: 'archived' },
      }),
      calculateResult: handler('calculateResult', {
        result: { targetStatus: 'impossible' },
      }),
      createScenario: handler('createScenario', {
        scenario: { id: 'scenario-1' },
      }),
      updateScenario: handler('updateScenario', {
        scenario: { id: 'scenario-1' },
      }),
      archiveScenario: handler('archiveScenario', {
        scenario: { id: 'scenario-1', status: 'archived' },
      }),
      calculateScenario: handler('calculateScenario', {
        scenario: { id: 'scenario-1' },
        result: { projectedFinalScore: 79 },
      }),
      ...overrides,
    },
  };
}

async function createHarness(t, { service, jsonLimit = '20kb' }) {
  const app = express();
  app.use(express.json({ limit: jsonLimit }));
  const auth = createFirebaseAuthMiddleware(() => ({
    async verifyIdToken(token) {
      if (token === 'token-a') return { uid: 'user-a' };
      if (token === 'token-b') return { uid: 'user-b' };
      throw new Error('invalid');
    },
  }));
  app.use(
    '/gradebooks',
    createGradeRouter({
      service,
      requireFirebaseUser: auth,
      logger: { error() {} },
    })
  );
  app.use(createHttpErrorMiddleware({ error() {} }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  return `http://127.0.0.1:${address.port}`;
}

async function request(baseUrl, path, { token, method = 'GET', body } = {}) {
  return fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined
      ? { body: typeof body === 'string' ? body : JSON.stringify(body) }
      : {}),
  });
}

test('every grade route requires a Firebase ID token', async (t) => {
  const stub = createServiceStub();
  const baseUrl = await createHarness(t, stub);
  const response = await request(baseUrl, '/gradebooks');
  assert.equal(response.status, 401);
  assert.equal(stub.calls.length, 0);
});

test('authenticated UID comes from the verified token, never the body', async (t) => {
  const stub = createServiceStub();
  const baseUrl = await createHarness(t, stub);
  const response = await request(baseUrl, '/gradebooks', {
    token: 'token-a',
    method: 'POST',
    body: { uid: 'user-b', courseName: 'Algoritma' },
  });
  assert.equal(response.status, 201);
  assert.deepEqual(stub.calls[0], {
    name: 'createGradebook',
    input: {
      uid: 'user-a',
      input: { uid: 'user-b', courseName: 'Algoritma' },
    },
  });
});

test('gradebook CRUD routes dispatch IDs and bodies consistently', async (t) => {
  const stub = createServiceStub();
  const baseUrl = await createHarness(t, stub);
  const options = { token: 'token-a' };

  assert.equal(
    (await request(baseUrl, '/gradebooks', options)).status,
    200
  );
  assert.equal(
    (await request(baseUrl, '/gradebooks/gradebook-1', options)).status,
    200
  );
  assert.equal(
    (
      await request(baseUrl, '/gradebooks/gradebook-1', {
        ...options,
        method: 'PATCH',
        body: { targetScore: 80 },
      })
    ).status,
    200
  );
  assert.equal(
    (
      await request(baseUrl, '/gradebooks/gradebook-1', {
        ...options,
        method: 'DELETE',
      })
    ).status,
    200
  );
  assert.deepEqual(
    stub.calls.map((call) => call.name),
    ['listGradebooks', 'getGradebook', 'updateGradebook', 'archiveGradebook']
  );
  assert.equal(stub.calls[2].input.uid, 'user-a');
  assert.equal(stub.calls[2].input.gradebookId, 'gradebook-1');
});

test('category and component CRUD routes return create status 201', async (t) => {
  const stub = createServiceStub();
  const baseUrl = await createHarness(t, stub);
  const options = { token: 'token-a', method: 'POST', body: { name: 'Quiz' } };
  const category = await request(
    baseUrl,
    '/gradebooks/gradebook-1/categories',
    options
  );
  const component = await request(
    baseUrl,
    '/gradebooks/gradebook-1/components',
    options
  );
  const updatedCategory = await request(
    baseUrl,
    '/gradebooks/gradebook-1/categories/category-1',
    { token: 'token-a', method: 'PATCH', body: { name: 'Quiz updated' } }
  );
  const archivedCategory = await request(
    baseUrl,
    '/gradebooks/gradebook-1/categories/category-1',
    { token: 'token-a', method: 'DELETE' }
  );
  const updatedComponent = await request(
    baseUrl,
    '/gradebooks/gradebook-1/components/component-1',
    { token: 'token-a', method: 'PATCH', body: { earnedScore: 0 } }
  );
  const archivedComponent = await request(
    baseUrl,
    '/gradebooks/gradebook-1/components/component-1',
    { token: 'token-a', method: 'DELETE' }
  );
  assert.equal(category.status, 201);
  assert.equal(component.status, 201);
  assert.equal(updatedCategory.status, 200);
  assert.equal(archivedCategory.status, 200);
  assert.equal(updatedComponent.status, 200);
  assert.equal(archivedComponent.status, 200);
  assert.equal(stub.calls[0].input.gradebookId, 'gradebook-1');
  assert.equal(stub.calls[1].input.uid, 'user-a');
  assert.deepEqual(
    stub.calls.map((call) => call.name),
    [
      'createCategory',
      'createComponent',
      'updateCategory',
      'archiveCategory',
      'updateComponent',
      'archiveComponent',
    ]
  );
});

test('mathematically impossible target remains a successful domain response', async (t) => {
  const stub = createServiceStub();
  const baseUrl = await createHarness(t, stub);
  const response = await request(
    baseUrl,
    '/gradebooks/gradebook-1/result',
    { token: 'token-a' }
  );
  assert.equal(response.status, 200);
  assert.equal((await response.json()).result.targetStatus, 'impossible');
});

test('scenario CRUD and calculation routes stay distinct from actual scores', async (t) => {
  const stub = createServiceStub();
  const baseUrl = await createHarness(t, stub);
  const created = await request(
    baseUrl,
    '/gradebooks/gradebook-1/scenarios',
    {
      token: 'token-a',
      method: 'POST',
      body: { name: 'UAS 80', assumptions: [] },
    }
  );
  const calculated = await request(
    baseUrl,
    '/gradebooks/gradebook-1/scenarios/scenario-1/calculate',
    { token: 'token-a', method: 'POST' }
  );
  const updated = await request(
    baseUrl,
    '/gradebooks/gradebook-1/scenarios/scenario-1',
    {
      token: 'token-a',
      method: 'PATCH',
      body: { name: 'UAS 85' },
    }
  );
  const archived = await request(
    baseUrl,
    '/gradebooks/gradebook-1/scenarios/scenario-1',
    { token: 'token-a', method: 'DELETE' }
  );
  assert.equal(created.status, 201);
  assert.equal(calculated.status, 200);
  assert.equal(updated.status, 200);
  assert.equal(archived.status, 200);
  assert.equal((await calculated.json()).result.projectedFinalScore, 79);
});

test('invalid route IDs produce a structured validation response', async (t) => {
  const stub = createServiceStub({
    getGradebook: async ({ gradebookId }) => {
      requireGradeDocumentId(gradebookId, 'gradebookId');
      return {};
    },
  });
  const baseUrl = await createHarness(t, stub);
  const response = await request(baseUrl, '/gradebooks/bad.id', {
    token: 'token-a',
  });
  const body = await response.json();
  assert.equal(response.status, 400);
  assert.equal(body.error, 'INVALID_DOCUMENT_ID');
  assert.equal(body.issues[0].field, 'gradebookId');
});

test('domain errors are structured and do not leak stack traces', async (t) => {
  const stub = createServiceStub({
    getGradebook: async () => {
      throw new GradebookError(
        'GRADEBOOK_NOT_FOUND',
        'Gradebook tidak ditemukan.',
        404
      );
    },
  });
  const baseUrl = await createHarness(t, stub);
  const response = await request(
    baseUrl,
    '/gradebooks/not-found',
    { token: 'token-a' }
  );
  const body = await response.json();
  assert.equal(response.status, 404);
  assert.deepEqual(body, {
    error: 'GRADEBOOK_NOT_FOUND',
    message: 'Gradebook tidak ditemukan.',
  });
  assert.doesNotMatch(JSON.stringify(body), /stack|at file:/i);
});

test('invalid JSON and oversized payloads receive sanitized bounded errors', async (t) => {
  const stub = createServiceStub();
  const baseUrl = await createHarness(t, {
    ...stub,
    jsonLimit: '1kb',
  });
  const invalid = await request(baseUrl, '/gradebooks', {
    token: 'token-a',
    method: 'POST',
    body: '{invalid',
  });
  const large = await request(baseUrl, '/gradebooks', {
    token: 'token-a',
    method: 'POST',
    body: { courseName: 'x'.repeat(2_000) },
  });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error, 'INVALID_JSON');
  assert.equal(large.status, 413);
  assert.equal((await large.json()).error, 'PAYLOAD_TOO_LARGE');
});
