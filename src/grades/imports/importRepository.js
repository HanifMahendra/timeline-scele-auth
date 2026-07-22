import crypto from 'node:crypto';
import { FieldPath, FieldValue } from 'firebase-admin/firestore';
import { GradeImportError } from './importValidation.js';

function draftsCollection(db, uid, gradebookId) {
  return db
    .collection('users')
    .doc(uid)
    .collection('gradebooks')
    .doc(gradebookId)
    .collection('importDrafts');
}

function rowsCollection(db, uid, gradebookId, draftId) {
  return draftsCollection(db, uid, gradebookId)
    .doc(draftId)
    .collection('rows');
}

function documentData(document) {
  return document.exists
    ? {
        ...document.data(),
        id: document.id,
      }
    : null;
}

function cleanForFirestore(value) {
  if (Array.isArray(value)) return value.map(cleanForFirestore);
  if (
    value &&
    typeof value === 'object' &&
    !(value instanceof FieldValue) &&
    !(value instanceof Date) &&
    typeof value.toDate !== 'function'
  ) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .map(([key, item]) => [key, cleanForFirestore(item)])
    );
  }
  return value;
}

function secureEqual(left, right) {
  const first = Buffer.from(String(left ?? ''));
  const second = Buffer.from(String(right ?? ''));
  return (
    first.length === second.length &&
    crypto.timingSafeEqual(first, second)
  );
}

function dateValue(value) {
  if (value instanceof Date) return value;
  if (typeof value?.toDate === 'function') return value.toDate();
  return new Date(value);
}

export function createFirestoreGradeImportRepository(db) {
  return {
    async listDrafts(uid, gradebookId, limit) {
      const snapshot = await draftsCollection(db, uid, gradebookId)
        .orderBy('createdAt', 'desc')
        .limit(limit)
        .get();
      return snapshot.docs.map(documentData);
    },

    async getDraft(uid, gradebookId, draftId) {
      return documentData(
        await draftsCollection(db, uid, gradebookId).doc(draftId).get()
      );
    },

    async createDraft(uid, gradebookId, metadata, rows) {
      const reference = draftsCollection(db, uid, gradebookId).doc();
      const readyStatus = metadata.status;
      await reference.set(
        cleanForFirestore({
          ...metadata,
          status: 'parsing',
          id: reference.id,
          uid,
          gradebookId,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        })
      );
      try {
        const collection = reference.collection('rows');
        for (let index = 0; index < rows.length; index += 400) {
          const batch = db.batch();
          for (const row of rows.slice(index, index + 400)) {
            batch.set(
              collection.doc(row.rowId),
              cleanForFirestore({
                ...row,
                id: row.rowId,
                rowId: row.rowId,
                gradebookId,
                draftId: reference.id,
                createdAt: FieldValue.serverTimestamp(),
                updatedAt: FieldValue.serverTimestamp(),
              })
            );
          }
          await batch.commit();
        }
        await reference.set(
          {
            status: readyStatus,
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
      } catch (error) {
        try {
          await reference.set(
            {
              status: 'cancelled',
              errors: [{ code: 'IMPORT_DRAFT_WRITE_FAILED' }],
              updatedAt: FieldValue.serverTimestamp(),
            },
            { merge: true }
          );
        } catch {
          // A remaining "parsing" draft is non-committable and cleaned by retention.
        }
        throw error;
      }
      return documentData(await reference.get());
    },

    async updateDraft(uid, gradebookId, draftId, input) {
      const reference = draftsCollection(db, uid, gradebookId).doc(draftId);
      await reference.set(
        cleanForFirestore({
          ...input,
          id: draftId,
          gradebookId,
          updatedAt: FieldValue.serverTimestamp(),
        }),
        { merge: true }
      );
      return documentData(await reference.get());
    },

    async getRow(uid, gradebookId, draftId, rowId) {
      return documentData(
        await rowsCollection(db, uid, gradebookId, draftId).doc(rowId).get()
      );
    },

    async updateRow(uid, gradebookId, draftId, rowId, input) {
      const reference = rowsCollection(db, uid, gradebookId, draftId).doc(rowId);
      await reference.set(
        cleanForFirestore({
          ...input,
          id: rowId,
          rowId,
          gradebookId,
          draftId,
          updatedAt: FieldValue.serverTimestamp(),
        }),
        { merge: true }
      );
      return documentData(await reference.get());
    },

    async updateRows(uid, gradebookId, draftId, rows) {
      const collection = rowsCollection(db, uid, gradebookId, draftId);
      for (let index = 0; index < rows.length; index += 400) {
        const batch = db.batch();
        for (const row of rows.slice(index, index + 400)) {
          batch.set(
            collection.doc(row.rowId),
            cleanForFirestore({
              ...row,
              id: row.rowId,
              rowId: row.rowId,
              gradebookId,
              draftId,
              updatedAt: FieldValue.serverTimestamp(),
            }),
            { merge: true }
          );
        }
        await batch.commit();
      }
      return rows.length;
    },

    async listRows(uid, gradebookId, draftId, {
      prefix,
      cursor = null,
      limit,
    }) {
      const collection = rowsCollection(db, uid, gradebookId, draftId);
      let query = collection.orderBy(FieldPath.documentId());
      query = cursor
        ? query.startAfter(cursor)
        : query.startAt(`${prefix}_`);
      query = query.endAt(`${prefix}_\uf8ff`);
      const snapshot = await query.limit(limit).get();
      return snapshot.docs.map(documentData);
    },

    async listAllRows(uid, gradebookId, draftId, limit) {
      const snapshot = await rowsCollection(db, uid, gradebookId, draftId)
        .orderBy(FieldPath.documentId())
        .limit(limit)
        .get();
      return snapshot.docs.map(documentData);
    },

    async listAllRowsForPrefix(uid, gradebookId, draftId, prefix, limit) {
      return this.listRows(uid, gradebookId, draftId, {
        prefix,
        limit,
      });
    },

    async lockDraftForCommit(
      uid,
      gradebookId,
      draftId,
      { expectedVersion, commitToken, now = new Date() }
    ) {
      const reference = draftsCollection(db, uid, gradebookId).doc(draftId);
      const outcome = await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(reference);
        const draft = documentData(snapshot);
        if (!draft) {
          throw new GradeImportError(
            'IMPORT_DRAFT_NOT_FOUND',
            'Import draft tidak ditemukan.',
            404
          );
        }
        if (!secureEqual(draft.commitToken, commitToken)) {
          throw new GradeImportError(
            'IMPORT_ACCESS_DENIED',
            'Commit token tidak valid.',
            403
          );
        }
        if (draft.status === 'committed') {
          if (
            draft.commitExpectedVersion !== undefined &&
            draft.commitExpectedVersion !== expectedVersion
          ) {
            throw new GradeImportError(
              'IMPORT_DRAFT_VERSION_CONFLICT',
              'Versi commit tidak sama dengan request yang telah selesai.',
              409
            );
          }
          return { replay: true, draft };
        }
        const expiresAt = dateValue(draft.expiresAt);
        if (!Number.isFinite(expiresAt.getTime()) || expiresAt <= now) {
          throw new GradeImportError(
            'IMPORT_DRAFT_EXPIRED',
            'Import draft sudah kedaluwarsa.',
            410
          );
        }
        if (draft.status === 'committing') {
          throw new GradeImportError(
            'IMPORT_ALREADY_COMMITTING',
            'Import draft sedang di-commit.',
            409
          );
        }
        if (draft.version !== expectedVersion) {
          throw new GradeImportError(
            'IMPORT_DRAFT_VERSION_CONFLICT',
            'Draft telah berubah. Muat ulang sebelum commit.',
            409
          );
        }
        if (draft.summary?.commitTooLarge) {
          throw new GradeImportError(
            'IMPORT_COMMIT_TOO_LARGE',
            'Jumlah entity melewati batas commit aman.',
            409
          );
        }
        if (draft.status !== 'ready_for_review') {
          throw new GradeImportError(
            'IMPORT_DRAFT_NOT_READY',
            'Import draft belum siap di-commit.',
            409
          );
        }
        transaction.set(
          reference,
          {
            status: 'committing',
            version: draft.version + 1,
            commitStartedAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
        return { replay: false };
      });
      if (outcome.replay) return outcome;
      return {
        replay: false,
        draft: documentData(await reference.get()),
      };
    },

    async deleteDraft(uid, gradebookId, draftId, maxRows) {
      const collection = rowsCollection(db, uid, gradebookId, draftId);
      let deleted = 0;
      let cursor = null;
      while (deleted <= maxRows) {
        let query = collection
          .orderBy(FieldPath.documentId())
          .limit(Math.min(400, maxRows + 1 - deleted));
        if (cursor) query = query.startAfter(cursor);
        const snapshot = await query.get();
        if (snapshot.empty) break;
        const batch = db.batch();
        for (const document of snapshot.docs) batch.delete(document.ref);
        await batch.commit();
        deleted += snapshot.size;
        cursor = snapshot.docs.at(-1).id;
        if (snapshot.size < 400) break;
      }
      if (deleted > maxRows) {
        throw new GradeImportError(
          'IMPORT_VALIDATION_FAILED',
          'Jumlah candidate row melewati cleanup safety limit.',
          409
        );
      }
      await draftsCollection(db, uid, gradebookId).doc(draftId).delete();
      return deleted;
    },
  };
}
