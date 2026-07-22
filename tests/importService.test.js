import assert from 'node:assert/strict';
import test from 'node:test';
import { createGradeImportService } from '../src/grades/imports/importService.js';
import {
  GradeImportError,
  parseImportLimits,
} from '../src/grades/imports/importValidation.js';

function clone(value) {
  return structuredClone(value);
}

function createMemoryImportRepository() {
  const drafts = new Map();
  const rows = new Map();
  let sequence = 0;
  const key = (uid, gradebookId, draftId) =>
    `${uid}/${gradebookId}/${draftId}`;

  return {
    state: { drafts, rows },

    async listDrafts(uid, gradebookId, limit) {
      return [...drafts.entries()]
        .filter(([itemKey]) => itemKey.startsWith(`${uid}/${gradebookId}/`))
        .map(([, draft]) => clone(draft))
        .sort((left, right) => right.createdAt - left.createdAt)
        .slice(0, limit);
    },
    async getDraft(uid, gradebookId, draftId) {
      const draft = drafts.get(key(uid, gradebookId, draftId));
      return draft ? clone(draft) : null;
    },
    async createDraft(uid, gradebookId, metadata, candidateRows) {
      const id = `draft-${++sequence}`;
      const draft = {
        ...clone(metadata),
        id,
        uid,
        gradebookId,
        createdAt: new Date('2026-07-20T00:00:00.000Z'),
        updatedAt: new Date('2026-07-20T00:00:00.000Z'),
      };
      drafts.set(key(uid, gradebookId, id), draft);
      rows.set(
        key(uid, gradebookId, id),
        new Map(
          candidateRows.map((row) => [
            row.rowId,
            { ...clone(row), id: row.rowId, draftId: id, gradebookId },
          ])
        )
      );
      return clone(draft);
    },
    async updateDraft(uid, gradebookId, draftId, input) {
      const draft = drafts.get(key(uid, gradebookId, draftId));
      if (!draft) return null;
      Object.assign(draft, clone(input), {
        updatedAt: new Date('2026-07-20T01:00:00.000Z'),
      });
      return clone(draft);
    },
    async getRow(uid, gradebookId, draftId, rowId) {
      const row = rows.get(key(uid, gradebookId, draftId))?.get(rowId);
      return row ? clone(row) : null;
    },
    async updateRow(uid, gradebookId, draftId, rowId, input) {
      const row = rows.get(key(uid, gradebookId, draftId))?.get(rowId);
      if (!row) return null;
      Object.assign(row, clone(input));
      return clone(row);
    },
    async updateRows(uid, gradebookId, draftId, candidateRows) {
      const collection = rows.get(key(uid, gradebookId, draftId));
      for (const row of candidateRows) {
        const current = collection.get(row.rowId) ?? {};
        collection.set(row.rowId, { ...current, ...clone(row) });
      }
      return candidateRows.length;
    },
    async listRows(uid, gradebookId, draftId, { prefix, cursor, limit }) {
      return [...(rows.get(key(uid, gradebookId, draftId))?.values() ?? [])]
        .filter(
          (row) =>
            row.rowId.startsWith(`${prefix}_`) &&
            (!cursor || row.rowId > cursor)
        )
        .sort((left, right) => left.rowId.localeCompare(right.rowId))
        .slice(0, limit)
        .map(clone);
    },
    async listAllRows(uid, gradebookId, draftId, limit) {
      return [...(rows.get(key(uid, gradebookId, draftId))?.values() ?? [])]
        .sort((left, right) => left.rowId.localeCompare(right.rowId))
        .slice(0, limit)
        .map(clone);
    },
    async listAllRowsForPrefix(uid, gradebookId, draftId, prefix, limit) {
      return this.listRows(uid, gradebookId, draftId, { prefix, limit });
    },
    async lockDraftForCommit(
      uid,
      gradebookId,
      draftId,
      { expectedVersion, commitToken, now }
    ) {
      const draft = drafts.get(key(uid, gradebookId, draftId));
      if (!draft) {
        throw new GradeImportError(
          'IMPORT_DRAFT_NOT_FOUND',
          'not found',
          404
        );
      }
      if (draft.commitToken !== commitToken) {
        throw new GradeImportError('IMPORT_ACCESS_DENIED', 'denied', 403);
      }
      if (draft.status === 'committed') {
        if (
          draft.commitExpectedVersion !== undefined &&
          draft.commitExpectedVersion !== expectedVersion
        ) {
          throw new GradeImportError(
            'IMPORT_DRAFT_VERSION_CONFLICT',
            'stale committed request',
            409
          );
        }
        return { replay: true, draft: clone(draft) };
      }
      if (new Date(draft.expiresAt) <= now) {
        throw new GradeImportError('IMPORT_DRAFT_EXPIRED', 'expired', 410);
      }
      if (draft.status === 'committing') {
        throw new GradeImportError(
          'IMPORT_ALREADY_COMMITTING',
          'committing',
          409
        );
      }
      if (draft.version !== expectedVersion) {
        throw new GradeImportError(
          'IMPORT_DRAFT_VERSION_CONFLICT',
          'stale',
          409
        );
      }
      if (draft.summary?.commitTooLarge) {
        throw new GradeImportError(
          'IMPORT_COMMIT_TOO_LARGE',
          'too large',
          409
        );
      }
      if (draft.status !== 'ready_for_review') {
        throw new GradeImportError(
          'IMPORT_DRAFT_NOT_READY',
          'not ready',
          409
        );
      }
      draft.status = 'committing';
      draft.version += 1;
      return { replay: false, draft: clone(draft) };
    },
    async deleteDraft(uid, gradebookId, draftId) {
      const itemKey = key(uid, gradebookId, draftId);
      const deleted = rows.get(itemKey)?.size ?? 0;
      rows.delete(itemKey);
      drafts.delete(itemKey);
      return deleted;
    },
  };
}

function createGradebookServiceStub({
  existingCategories = [],
  existingComponents = [],
  commitError = null,
} = {}) {
  const commits = [];
  return {
    commits,
    service: {
      async getGradebook({ uid, gradebookId }) {
        if (uid !== 'user-a' || gradebookId !== 'gradebook-1') {
          throw new Error('GRADEBOOK_NOT_FOUND');
        }
        return {
          gradebook: {
            id: gradebookId,
            courseName: 'Algoritma',
            gradingScale: 'percentage',
            status: 'active',
          },
          categories: clone(existingCategories),
          components: clone(existingComponents),
          scenarios: [],
          result: {},
        };
      },
      async commitImportPlan(input) {
        if (commitError) throw commitError;
        commits.push(clone(input));
        return {
          categoryIds: input.categories.map(
            (_, index) => `category-${index + 1}`
          ),
          componentIds: input.components.map(
            (_, index) => `component-${index + 1}`
          ),
          createdCategoryCount: input.categories.length,
          createdComponentCount: input.components.length,
        };
      },
    },
  };
}

function importFile(csv) {
  const buffer = Buffer.from(csv, 'utf8');
  return {
    originalname: 'grades.csv',
    mimetype: 'text/csv',
    size: buffer.length,
    buffer,
  };
}

function createHarness(options = {}) {
  const repository = createMemoryImportRepository();
  const grade = createGradebookServiceStub(options);
  const limits = {
    ...parseImportLimits({}),
    drafts: 5,
    retention: 5,
    commitEntities: options.commitEntities ?? 300,
  };
  const service = createGradeImportService({
    repository,
    gradebookService: grade.service,
    limits,
    logger: { info() {}, error() {} },
    now: () => new Date('2026-07-20T00:00:00.000Z'),
  });
  return { repository, grade, service, limits };
}

const CSV = [
  'Category,Component,Weight,Score',
  'Quiz,Kuis 1,10%,0',
  'Quiz,Kuis 2,10%,',
].join('\n');

test('draft creation parses candidates without authoritative writes', async () => {
  const harness = createHarness();
  const created = await harness.service.createImport({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    file: importFile(CSV),
  });
  assert.equal(created.draft.status, 'ready_for_review');
  assert.equal(created.rows.length, 2);
  assert.equal(created.rows[0].earnedScore, 0);
  assert.equal(created.rows[0].scoreStatus, 'known');
  assert.equal(created.rows[1].earnedScore, null);
  assert.equal(created.rows[1].scoreStatus, 'pending');
  assert.equal(harness.grade.commits.length, 0);
  assert.equal(created.draft.categoryResolutions.length, 1);
});

test('same active content fingerprint reuses the existing draft', async () => {
  const harness = createHarness();
  const first = await harness.service.createImport({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    file: importFile(CSV),
  });
  const second = await harness.service.createImport({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    file: importFile(CSV),
  });
  assert.equal(second.reused, true);
  assert.equal(second.draft.id, first.draft.id);
  assert.equal(harness.repository.state.drafts.size, 1);
});

test('row edit preserves zero versus pending and increments draft version', async () => {
  const harness = createHarness();
  const created = await harness.service.createImport({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    file: importFile(CSV),
  });
  const updated = await harness.service.updateRow({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    draftId: created.draft.id,
    rowId: created.rows[0].rowId,
    input: {
      earnedScore: null,
      scoreStatus: 'pending',
      dueDate: '2026-07-21',
      aggregation: 'weighted_mean',
      dropLowestCount: 1,
    },
  });
  assert.equal(updated.row.earnedScore, null);
  assert.equal(updated.row.scoreStatus, 'pending');
  assert.equal(updated.row.dueDate, '2026-07-21T00:00:00+07:00');
  assert.equal(updated.row.aggregation, 'weighted_mean');
  assert.equal(updated.row.dropLowestCount, 1);
  assert.equal(updated.draft.version, created.draft.version + 1);
});

test('invalid candidate blocks commit until fixed or skipped', async () => {
  const harness = createHarness();
  const created = await harness.service.createImport({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    file: importFile(CSV),
  });
  const invalid = await harness.service.updateRow({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    draftId: created.draft.id,
    rowId: created.rows[0].rowId,
    input: { componentName: '' },
  });
  assert.equal(invalid.row.validationStatus, 'invalid');
  assert.equal(invalid.draft.status, 'validation_failed');
  await assert.rejects(
    () =>
      harness.service.commitImport({
        uid: 'user-a',
        gradebookId: 'gradebook-1',
        draftId: created.draft.id,
        input: {
          confirmation: true,
          expectedDraftVersion: invalid.draft.version,
          commitToken: invalid.draft.commitToken,
        },
      }),
    (error) => error.code === 'IMPORT_DRAFT_NOT_READY'
  );
  assert.equal(harness.grade.commits.length, 0);
});

test('candidate rows are paginated and ownership-scoped', async () => {
  const harness = createHarness();
  const created = await harness.service.createImport({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    file: importFile(CSV),
  });
  const first = await harness.service.getImport({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    draftId: created.draft.id,
    query: { limit: '1' },
  });
  assert.equal(first.rows.length, 1);
  assert.ok(first.pagination.nextCursor);
  const second = await harness.service.getImport({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    draftId: created.draft.id,
    query: { limit: '1', cursor: first.pagination.nextCursor },
  });
  assert.equal(second.rows.length, 1);
  await assert.rejects(
    () =>
      harness.service.getImport({
        uid: 'user-b',
        gradebookId: 'gradebook-1',
        draftId: created.draft.id,
        query: {},
      }),
    /GRADEBOOK_NOT_FOUND/
  );
});

test('explicit commit deduplicates category plans and replay is idempotent', async () => {
  const harness = createHarness();
  const created = await harness.service.createImport({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    file: importFile(CSV),
  });
  const request = {
    confirmation: true,
    expectedDraftVersion: created.draft.version,
    commitToken: created.draft.commitToken,
  };
  const committed = await harness.service.commitImport({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    draftId: created.draft.id,
    input: request,
  });
  assert.equal(committed.status, 'committed');
  assert.equal(harness.grade.commits.length, 1);
  assert.equal(harness.grade.commits[0].categories.length, 1);
  assert.equal(harness.grade.commits[0].components.length, 2);

  const replay = await harness.service.commitImport({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    draftId: created.draft.id,
    input: request,
  });
  assert.equal(replay.status, 'already_committed');
  assert.equal(harness.grade.commits.length, 1);
  await assert.rejects(
    () =>
      harness.service.commitImport({
        uid: 'user-a',
        gradebookId: 'gradebook-1',
        draftId: created.draft.id,
        input: {
          ...request,
          expectedDraftVersion: request.expectedDraftVersion + 1,
        },
      }),
    (error) => error.code === 'IMPORT_DRAFT_VERSION_CONFLICT'
  );
});

test('commit requires confirmation and rejects stale versions', async () => {
  const harness = createHarness();
  const created = await harness.service.createImport({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    file: importFile(CSV),
  });
  await assert.rejects(
    () =>
      harness.service.commitImport({
        uid: 'user-a',
        gradebookId: 'gradebook-1',
        draftId: created.draft.id,
        input: {
          confirmation: false,
          expectedDraftVersion: created.draft.version,
          commitToken: created.draft.commitToken,
        },
      }),
    (error) => error.code === 'IMPORT_CONFIRMATION_REQUIRED'
  );
  await harness.service.updateRow({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    draftId: created.draft.id,
    rowId: created.rows[0].rowId,
    input: { action: 'skip' },
  });
  await assert.rejects(
    () =>
      harness.service.commitImport({
        uid: 'user-a',
        gradebookId: 'gradebook-1',
        draftId: created.draft.id,
        input: {
          confirmation: true,
          expectedDraftVersion: created.draft.version,
          commitToken: created.draft.commitToken,
        },
      }),
    (error) => error.code === 'IMPORT_DRAFT_VERSION_CONFLICT'
  );
});

test('a committing draft rejects another concurrent commit', async () => {
  const harness = createHarness();
  const created = await harness.service.createImport({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    file: importFile(CSV),
  });
  const stored = harness.repository.state.drafts.get(
    `user-a/gradebook-1/${created.draft.id}`
  );
  stored.status = 'committing';
  await assert.rejects(
    () =>
      harness.service.commitImport({
        uid: 'user-a',
        gradebookId: 'gradebook-1',
        draftId: created.draft.id,
        input: {
          confirmation: true,
          expectedDraftVersion: stored.version,
          commitToken: stored.commitToken,
        },
      }),
    (error) => error.code === 'IMPORT_ALREADY_COMMITTING'
  );
  assert.equal(harness.grade.commits.length, 0);
});

test('expired draft and entity limit block commit', async () => {
  const expiredHarness = createHarness();
  const expired = await expiredHarness.service.createImport({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    file: importFile(CSV),
  });
  const stored = expiredHarness.repository.state.drafts.get(
    `user-a/gradebook-1/${expired.draft.id}`
  );
  stored.expiresAt = new Date('2026-07-19T00:00:00.000Z');
  await assert.rejects(
    () =>
      expiredHarness.service.commitImport({
        uid: 'user-a',
        gradebookId: 'gradebook-1',
        draftId: expired.draft.id,
        input: {
          confirmation: true,
          expectedDraftVersion: expired.draft.version,
          commitToken: expired.draft.commitToken,
        },
      }),
    (error) => error.code === 'IMPORT_DRAFT_EXPIRED'
  );

  const limitedHarness = createHarness({ commitEntities: 1 });
  const limited = await limitedHarness.service.createImport({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    file: importFile(CSV),
  });
  assert.equal(limited.draft.status, 'validation_failed');
  assert.equal(limited.draft.summary.commitTooLarge, true);
  await assert.rejects(
    () =>
      limitedHarness.service.commitImport({
        uid: 'user-a',
        gradebookId: 'gradebook-1',
        draftId: limited.draft.id,
        input: {
          confirmation: true,
          expectedDraftVersion: limited.draft.version,
          commitToken: limited.draft.commitToken,
        },
      }),
    (error) => error.code === 'IMPORT_COMMIT_TOO_LARGE'
  );
  assert.equal(limitedHarness.grade.commits.length, 0);
});

test('existing category remains unresolved until the user chooses an action', async () => {
  const harness = createHarness({
    existingCategories: [
      {
        id: 'category-existing',
        name: 'Quiz',
        status: 'active',
        weightMode: 'unknown',
        aggregation: 'simple_mean',
        dropLowestCount: 0,
        optional: false,
      },
    ],
  });
  const created = await harness.service.createImport({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    file: importFile(CSV),
  });
  assert.equal(created.draft.categoryResolutions[0].action, 'unresolved');
  await assert.rejects(
    () =>
      harness.service.commitImport({
        uid: 'user-a',
        gradebookId: 'gradebook-1',
        draftId: created.draft.id,
        input: {
          confirmation: true,
          expectedDraftVersion: created.draft.version,
          commitToken: created.draft.commitToken,
        },
      }),
    (error) => error.code === 'IMPORT_VALIDATION_FAILED'
  );
  assert.equal(harness.grade.commits.length, 0);
});

test('existing component match warns without overwrite and can be skipped', async () => {
  const harness = createHarness({
    existingComponents: [
      {
        id: 'component-existing',
        name: 'Kuis 1',
        categoryId: null,
        status: 'active',
      },
    ],
  });
  const created = await harness.service.createImport({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    file: importFile(CSV),
  });
  assert.equal(created.rows[0].action, 'create');
  assert.equal(
    created.rows[0].conflictSuggestion.existingComponentId,
    'component-existing'
  );
  assert.equal(
    created.rows[0].warnings.some(
      (warning) => warning.code === 'POSSIBLE_EXISTING_COMPONENT_MATCH'
    ),
    true
  );
  const skipped = await harness.service.updateRow({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    draftId: created.draft.id,
    rowId: created.rows[0].rowId,
    input: { action: 'skip' },
  });
  await harness.service.commitImport({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    draftId: created.draft.id,
    input: {
      confirmation: true,
      expectedDraftVersion: skipped.draft.version,
      commitToken: skipped.draft.commitToken,
    },
  });
  assert.equal(harness.grade.commits[0].components.length, 1);
});

test('explicit use-existing category resolution commits without creating a duplicate', async () => {
  const harness = createHarness({
    existingCategories: [
      {
        id: 'category-existing',
        name: 'Quiz',
        status: 'active',
        weightMode: 'unknown',
        aggregation: 'simple_mean',
        dropLowestCount: 0,
        optional: false,
      },
    ],
  });
  const created = await harness.service.createImport({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    file: importFile(CSV),
  });
  const mapped = await harness.service.updateMapping({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    draftId: created.draft.id,
    input: {
      columnMapping: created.draft.columnMapping,
      categoryResolutions: [
        {
          importedCategoryName: 'Quiz',
          action: 'use_existing',
          existingCategoryId: 'category-existing',
        },
      ],
    },
  });
  const committed = await harness.service.commitImport({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    draftId: created.draft.id,
    input: {
      confirmation: true,
      expectedDraftVersion: mapped.draft.version,
      commitToken: mapped.draft.commitToken,
    },
  });
  assert.equal(committed.status, 'committed');
  assert.equal(harness.grade.commits[0].categories.length, 0);
  assert.equal(
    harness.grade.commits[0].components[0].existingCategoryId,
    'category-existing'
  );
});

test('commit failure records recoverable state without automatic retry', async () => {
  const harness = createHarness({ commitError: new Error('write failed') });
  const created = await harness.service.createImport({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    file: importFile(CSV),
  });
  await assert.rejects(
    () =>
      harness.service.commitImport({
        uid: 'user-a',
        gradebookId: 'gradebook-1',
        draftId: created.draft.id,
        input: {
          confirmation: true,
          expectedDraftVersion: created.draft.version,
          commitToken: created.draft.commitToken,
        },
      }),
    (error) => error.code === 'IMPORT_COMMIT_PARTIAL_FAILURE'
  );
  const draft = await harness.repository.getDraft(
    'user-a',
    'gradebook-1',
    created.draft.id
  );
  assert.equal(draft.status, 'commit_failed');
  assert.equal(draft.recovery.deterministicIds, true);
});

test('cancel and retention cleanup remain draft-only and bounded', async () => {
  const harness = createHarness();
  harness.limits.retention = 1;
  const first = await harness.service.createImport({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    file: importFile(CSV),
  });
  const cancelled = await harness.service.cancelImport({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    draftId: first.draft.id,
  });
  assert.equal(cancelled.draft.status, 'cancelled');

  await harness.service.createImport({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    file: importFile(`${CSV}\nQuiz,Kuis 3,10%,90`),
  });
  await harness.service.createImport({
    uid: 'user-a',
    gradebookId: 'gradebook-1',
    file: importFile(`${CSV}\nQuiz,Kuis 4,10%,80`),
  });
  assert.equal(harness.repository.state.drafts.size, 2);
  assert.equal(harness.grade.commits.length, 0);
});
