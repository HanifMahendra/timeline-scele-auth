import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import { createFirebaseAuthMiddleware } from '../src/authMiddleware.js';
import { createGradeImportRouter } from '../src/grades/imports/importRoutes.js';
import { GradeImportError } from '../src/grades/imports/importValidation.js';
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
      createImport: handler('createImport', {
        draft: { id: 'draft-1', status: 'ready_for_review' },
        rows: [],
        pagination: { limit: 50, nextCursor: null },
      }),
      listImports: handler('listImports', { drafts: [] }),
      getImport: handler('getImport', {
        draft: { id: 'draft-1' },
        rows: [],
        pagination: { limit: 50, nextCursor: null },
      }),
      updateMapping: handler('updateMapping', {
        draft: { id: 'draft-1', version: 2 },
        rows: [],
      }),
      updateRow: handler('updateRow', {
        draft: { id: 'draft-1', version: 2 },
        row: { rowId: 'row-1' },
      }),
      revalidateImport: handler('revalidateImport', {
        draft: { id: 'draft-1', status: 'ready_for_review' },
      }),
      commitImport: handler('commitImport', { status: 'committed' }),
      cancelImport: handler('cancelImport', {
        draft: { id: 'draft-1', status: 'cancelled' },
      }),
      deleteImport: handler('deleteImport', { ok: true, deletedRows: 2 }),
      ...overrides,
    },
  };
}

const limits = {
  fileBytes: 1_024,
  pageDefault: 50,
  pageMaximum: 100,
};

async function createHarness(t, { service, routerLimits = limits }) {
  const app = express();
  app.use(express.json({ limit: '1kb' }));
  const auth = createFirebaseAuthMiddleware(() => ({
    async verifyIdToken(token) {
      if (token === 'token-a') return { uid: 'user-a' };
      throw new Error('invalid');
    },
  }));
  app.use(
    '/gradebooks/:gradebookId/imports',
    createGradeImportRouter({
      service,
      limits: routerLimits,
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

function authHeaders(extra = {}) {
  return { Authorization: 'Bearer token-a', ...extra };
}

test('every import route requires Firebase authentication', async (t) => {
  const stub = createServiceStub();
  const baseUrl = await createHarness(t, stub);
  const response = await fetch(
    `${baseUrl}/gradebooks/gradebook-1/imports`
  );
  assert.equal(response.status, 401);
  assert.equal(stub.calls.length, 0);
});

test('multipart upload is memory-backed, bounded, and UID-scoped', async (t) => {
  const stub = createServiceStub();
  const baseUrl = await createHarness(t, stub);
  const form = new FormData();
  form.append(
    'file',
    new Blob(['Component,Score\nQuiz,0'], { type: 'text/csv' }),
    'grades.csv'
  );
  const response = await fetch(
    `${baseUrl}/gradebooks/gradebook-1/imports`,
    {
      method: 'POST',
      headers: authHeaders(),
      body: form,
    }
  );
  assert.equal(response.status, 201);
  assert.equal(stub.calls[0].input.uid, 'user-a');
  assert.equal(stub.calls[0].input.gradebookId, 'gradebook-1');
  assert.equal(stub.calls[0].input.file.originalname, 'grades.csv');
  assert.equal(Buffer.isBuffer(stub.calls[0].input.file.buffer), true);
});

test('upload size and malformed multipart return sanitized errors', async (t) => {
  const stub = createServiceStub();
  const baseUrl = await createHarness(t, {
    ...stub,
    routerLimits: { ...limits, fileBytes: 10 },
  });
  const form = new FormData();
  form.append(
    'file',
    new Blob(['x'.repeat(20)], { type: 'text/csv' }),
    'large.csv'
  );
  const tooLarge = await fetch(
    `${baseUrl}/gradebooks/gradebook-1/imports`,
    {
      method: 'POST',
      headers: authHeaders(),
      body: form,
    }
  );
  assert.equal(tooLarge.status, 413);
  assert.equal((await tooLarge.json()).error, 'IMPORT_FILE_TOO_LARGE');

  const malformed = await fetch(
    `${baseUrl}/gradebooks/gradebook-1/imports`,
    {
      method: 'POST',
      headers: authHeaders({
        'Content-Type': 'multipart/form-data; boundary=broken',
      }),
      body: '--broken\r\nbad',
    }
  );
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).error, 'IMPORT_INVALID_MULTIPART');
});

test('draft workflow routes dispatch IDs and authenticated ownership', async (t) => {
  const stub = createServiceStub();
  const baseUrl = await createHarness(t, stub);
  const root = `${baseUrl}/gradebooks/gradebook-1/imports`;
  const json = (body) => ({
    method: 'PATCH',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  assert.equal(
    (await fetch(root, { headers: authHeaders() })).status,
    200
  );
  assert.equal(
    (await fetch(`${root}/draft-1?limit=10`, { headers: authHeaders() }))
      .status,
    200
  );
  assert.equal(
    (
      await fetch(
        `${root}/draft-1/mapping`,
        json({ columnMapping: { componentName: 'column_0' } })
      )
    ).status,
    200
  );
  assert.equal(
    (
      await fetch(
        `${root}/draft-1/rows/row-1`,
        json({ action: 'skip' })
      )
    ).status,
    200
  );
  for (const action of ['revalidate', 'commit', 'cancel']) {
    const response = await fetch(`${root}/draft-1/${action}`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body:
        action === 'commit'
          ? JSON.stringify({
              confirmation: true,
              expectedDraftVersion: 1,
              commitToken: 'x'.repeat(32),
            })
          : '{}',
    });
    assert.equal(response.status, 200);
  }
  assert.equal(
    (
      await fetch(`${root}/draft-1`, {
        method: 'DELETE',
        headers: authHeaders(),
      })
    ).status,
    200
  );
  assert.equal(stub.calls.every((call) => call.input.uid === 'user-a'), true);
  assert.equal(
    stub.calls.every(
      (call) => call.input.gradebookId === 'gradebook-1'
    ),
    true
  );
});

test('structured domain errors never expose parser stack or paths', async (t) => {
  const stub = createServiceStub({
    getImport: async () => {
      throw new GradeImportError(
        'IMPORT_DRAFT_NOT_FOUND',
        'Import draft tidak ditemukan.',
        404
      );
    },
  });
  const baseUrl = await createHarness(t, stub);
  const response = await fetch(
    `${baseUrl}/gradebooks/gradebook-1/imports/missing`,
    { headers: authHeaders() }
  );
  const body = await response.json();
  assert.equal(response.status, 404);
  assert.deepEqual(body, {
    error: 'IMPORT_DRAFT_NOT_FOUND',
    message: 'Import draft tidak ditemukan.',
  });
  assert.doesNotMatch(JSON.stringify(body), /stack|node_modules|C:\\/i);
});

test('invalid draft identifiers return a sanitized API error', async (t) => {
  const stub = createServiceStub({
    getImport: async ({ draftId }) => {
      if (draftId.includes('.')) {
        throw new GradeImportError(
          'INVALID_DOCUMENT_ID',
          'draftId tidak valid.'
        );
      }
      return { draft: { id: draftId }, rows: [], pagination: {} };
    },
  });
  const baseUrl = await createHarness(t, stub);
  const response = await fetch(
    `${baseUrl}/gradebooks/gradebook-1/imports/bad.id`,
    { headers: authHeaders() }
  );
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), {
    error: 'INVALID_DOCUMENT_ID',
    message: 'draftId tidak valid.',
  });
});

test('invalid JSON and oversized JSON patches are bounded', async (t) => {
  const stub = createServiceStub();
  const baseUrl = await createHarness(t, stub);
  const url =
    `${baseUrl}/gradebooks/gradebook-1/imports/draft-1/mapping`;
  const invalid = await fetch(url, {
    method: 'PATCH',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: '{invalid',
  });
  const large = await fetch(url, {
    method: 'PATCH',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ mapping: 'x'.repeat(2_000) }),
  });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error, 'INVALID_JSON');
  assert.equal(large.status, 413);
  assert.equal((await large.json()).error, 'PAYLOAD_TOO_LARGE');
});
