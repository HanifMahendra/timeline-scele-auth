import assert from 'node:assert/strict';
import test from 'node:test';
import { createFirestoreGradeImportRepository } from '../src/grades/imports/importRepository.js';

function createFakeFirestore({ failBatchNumber = null } = {}) {
  const documents = new Map();
  const batchSizes = [];
  let sequence = 0;
  let batchCommitCount = 0;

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
      async delete() {
        documents.delete(path);
      },
    };
  }

  function queryReference(
    path,
    {
      maximum = Infinity,
      start = null,
      after = null,
      end = null,
      descending = false,
    } = {}
  ) {
    const options = { maximum, start, after, end, descending };
    return {
      orderBy(_field, direction) {
        return queryReference(path, {
          ...options,
          descending: direction === 'desc',
        });
      },
      startAt(value) {
        return queryReference(path, { ...options, start: value });
      },
      startAfter(value) {
        return queryReference(path, { ...options, after: value });
      },
      endAt(value) {
        return queryReference(path, { ...options, end: value });
      },
      limit(value) {
        return queryReference(path, { ...options, maximum: value });
      },
      async get() {
        let items = descendants(path)
          .filter(({ id }) => (start ? id >= start : true))
          .filter(({ id }) => (after ? id > after : true))
          .filter(({ id }) => (end ? id <= end : true));
        items.sort((left, right) => left.id.localeCompare(right.id));
        if (descending) items.reverse();
        const docs = items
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
      orderBy(field, direction) {
        return queryReference(path).orderBy(field, direction);
      },
    };
  }

  return {
    documents,
    batchSizes,
    collection(name) {
      return collectionReference(name);
    },
    batch() {
      const operations = [];
      return {
        set(reference, data, options) {
          operations.push({ type: 'set', reference, data, options });
        },
        delete(reference) {
          operations.push({ type: 'delete', reference });
        },
        async commit() {
          batchCommitCount += 1;
          batchSizes.push(operations.length);
          if (batchCommitCount === failBatchNumber) {
            throw new Error('synthetic batch failure');
          }
          for (const operation of operations) {
            if (operation.type === 'set') {
              await operation.reference.set(
                operation.data,
                operation.options
              );
            } else {
              await operation.reference.delete();
            }
          }
        },
      };
    },
    async runTransaction(handler) {
      return handler({
        async get(reference) {
          return reference.get();
        },
        set(reference, data, options) {
          const previous = documents.get(reference.path) ?? {};
          documents.set(
            reference.path,
            options?.merge ? { ...previous, ...data } : data
          );
        },
      });
    },
  };
}

function row(index, prefix = 'sheet_abc') {
  const rowId = `${prefix}_${String(index).padStart(7, '0')}`;
  return {
    rowId,
    sheetPrefix: prefix,
    sheetName: 'CSV',
    sourceRowNumber: index,
    candidateKind: 'component',
    componentName: `Quiz ${index}`,
    action: 'create',
    validationStatus: 'valid',
    warnings: [],
    sourceValues: { column_0: `Quiz ${index}` },
  };
}

test('draft metadata and rows are UID-scoped with server timestamps', async () => {
  const db = createFakeFirestore();
  const repository = createFirestoreGradeImportRepository(db);
  const created = await repository.createDraft(
    'user-a',
    'gradebook-1',
    {
      status: 'ready_for_review',
      version: 1,
      commitToken: 'x'.repeat(32),
      expiresAt: new Date('2026-07-21T00:00:00.000Z'),
    },
    [row(2)]
  );
  assert.equal(created.uid, 'user-a');
  assert.equal(created.gradebookId, 'gradebook-1');
  assert.ok(created.createdAt);
  assert.ok(created.updatedAt);
  assert.equal(
    await repository.getDraft('user-b', 'gradebook-1', created.id),
    null
  );
  const storedRow = await repository.getRow(
    'user-a',
    'gradebook-1',
    created.id,
    row(2).rowId
  );
  assert.equal(storedRow.draftId, created.id);
  assert.ok(storedRow.createdAt);
});

test('candidate writes are chunked to at most 400 operations', async () => {
  const db = createFakeFirestore();
  const repository = createFirestoreGradeImportRepository(db);
  await repository.createDraft(
    'user-a',
    'gradebook-1',
    {
      status: 'needs_mapping',
      version: 1,
      commitToken: 'x'.repeat(32),
      expiresAt: new Date('2026-07-21T00:00:00.000Z'),
    },
    Array.from({ length: 401 }, (_, index) => row(index + 2))
  );
  assert.deepEqual(db.batchSizes, [400, 1]);
});

test('partial draft row failure remains non-committable', async () => {
  const db = createFakeFirestore({ failBatchNumber: 2 });
  const repository = createFirestoreGradeImportRepository(db);
  await assert.rejects(
    () =>
      repository.createDraft(
        'user-a',
        'gradebook-1',
        {
          status: 'ready_for_review',
          version: 1,
          commitToken: 'x'.repeat(32),
          expiresAt: new Date('2026-07-21T00:00:00.000Z'),
        },
        Array.from({ length: 401 }, (_, index) => row(index + 2))
      ),
    /synthetic batch failure/
  );
  const partial = await repository.getDraft(
    'user-a',
    'gradebook-1',
    'auto-1'
  );
  assert.equal(partial.status, 'cancelled');
  await assert.rejects(
    () =>
      repository.lockDraftForCommit(
        'user-a',
        'gradebook-1',
        partial.id,
        {
          expectedVersion: 1,
          commitToken: 'x'.repeat(32),
          now: new Date('2026-07-20T00:00:00.000Z'),
        }
      ),
    (error) => error.code === 'IMPORT_DRAFT_NOT_READY'
  );
});

test('row pagination remains inside the selected sheet prefix', async () => {
  const db = createFakeFirestore();
  const repository = createFirestoreGradeImportRepository(db);
  const created = await repository.createDraft(
    'user-a',
    'gradebook-1',
    {
      status: 'ready_for_review',
      version: 1,
      commitToken: 'x'.repeat(32),
      expiresAt: new Date('2026-07-21T00:00:00.000Z'),
    },
    [row(2), row(3), row(2, 'sheet_other')]
  );
  const first = await repository.listRows(
    'user-a',
    'gradebook-1',
    created.id,
    { prefix: 'sheet_abc', limit: 1 }
  );
  const second = await repository.listRows(
    'user-a',
    'gradebook-1',
    created.id,
    { prefix: 'sheet_abc', cursor: first[0].rowId, limit: 2 }
  );
  assert.equal(first.length, 1);
  assert.equal(second.length, 1);
  assert.equal(second[0].sourceRowNumber, 3);
});

test('commit lock checks version/token and committed replay is idempotent', async () => {
  const db = createFakeFirestore();
  const repository = createFirestoreGradeImportRepository(db);
  const created = await repository.createDraft(
    'user-a',
    'gradebook-1',
    {
      status: 'ready_for_review',
      version: 1,
      commitToken: 'x'.repeat(32),
      expiresAt: new Date('2026-07-21T00:00:00.000Z'),
    },
    []
  );
  const locked = await repository.lockDraftForCommit(
    'user-a',
    'gradebook-1',
    created.id,
    {
      expectedVersion: 1,
      commitToken: 'x'.repeat(32),
      now: new Date('2026-07-20T00:00:00.000Z'),
    }
  );
  assert.equal(locked.replay, false);
  assert.equal(locked.draft.status, 'committing');
  assert.equal(locked.draft.version, 2);
  await repository.updateDraft(
    'user-a',
    'gradebook-1',
    created.id,
    {
      status: 'committed',
      commitExpectedVersion: 1,
      committedCategoryIds: ['category-1'],
      committedComponentIds: ['component-1'],
    }
  );
  const replay = await repository.lockDraftForCommit(
    'user-a',
    'gradebook-1',
    created.id,
    {
      expectedVersion: 1,
      commitToken: 'x'.repeat(32),
      now: new Date('2026-07-20T00:00:00.000Z'),
    }
  );
  assert.equal(replay.replay, true);
  assert.deepEqual(replay.draft.committedComponentIds, ['component-1']);
  await assert.rejects(
    () =>
      repository.lockDraftForCommit(
        'user-a',
        'gradebook-1',
        created.id,
        {
          expectedVersion: 2,
          commitToken: 'x'.repeat(32),
          now: new Date('2026-07-20T00:00:00.000Z'),
        }
      ),
    (error) => error.code === 'IMPORT_DRAFT_VERSION_CONFLICT'
  );
});
