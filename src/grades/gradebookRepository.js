import { FieldValue } from 'firebase-admin/firestore';

function gradebooksCollection(db, uid) {
  return db.collection('users').doc(uid).collection('gradebooks');
}

function childCollection(db, uid, gradebookId, name) {
  return gradebooksCollection(db, uid).doc(gradebookId).collection(name);
}

function documentData(document) {
  return document.exists
    ? {
        ...document.data(),
        id: document.id,
      }
    : null;
}

function activeQuery(collection, limit) {
  return collection.where('status', '==', 'active').limit(limit);
}

async function listActive(collection, limit) {
  const snapshot = await activeQuery(collection, limit).get();
  return snapshot.docs.map((document) => ({
    ...document.data(),
    id: document.id,
  }));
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

export function createFirestoreGradebookRepository(db) {
  return {
    async listGradebooks(uid, limit) {
      return listActive(gradebooksCollection(db, uid), limit);
    },

    async getGradebook(uid, gradebookId) {
      const snapshot = await gradebooksCollection(db, uid).doc(gradebookId).get();
      return documentData(snapshot);
    },

    async createGradebook(uid, input) {
      const reference = gradebooksCollection(db, uid).doc();
      await reference.set(
        cleanForFirestore({
          ...input,
          id: reference.id,
          uid,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        })
      );
      return documentData(await reference.get());
    },

    // Deterministic ids let SCELE grade sync stay idempotent across scrapes.
    async createGradebookWithId(uid, gradebookId, input) {
      const reference = gradebooksCollection(db, uid).doc(gradebookId);
      await reference.set(
        cleanForFirestore({
          ...input,
          id: gradebookId,
          uid,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        })
      );
      return documentData(await reference.get());
    },

    async createComponentWithId(uid, gradebookId, componentId, input) {
      const reference = childCollection(db, uid, gradebookId, 'components').doc(componentId);
      await reference.set(
        cleanForFirestore({
          ...input,
          id: componentId,
          gradebookId,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        })
      );
      return documentData(await reference.get());
    },

    async updateGradebook(uid, gradebookId, input) {
      const reference = gradebooksCollection(db, uid).doc(gradebookId);
      await reference.set(
        cleanForFirestore({
          ...input,
          id: gradebookId,
          uid,
          updatedAt: FieldValue.serverTimestamp(),
        }),
        { merge: true }
      );
      return documentData(await reference.get());
    },

    async listCategories(uid, gradebookId, limit) {
      return listActive(
        childCollection(db, uid, gradebookId, 'categories'),
        limit
      );
    },

    async getCategory(uid, gradebookId, categoryId) {
      const snapshot = await childCollection(
        db,
        uid,
        gradebookId,
        'categories'
      )
        .doc(categoryId)
        .get();
      return documentData(snapshot);
    },

    async createCategory(uid, gradebookId, input) {
      const reference = childCollection(
        db,
        uid,
        gradebookId,
        'categories'
      ).doc();
      await reference.set(
        cleanForFirestore({
          ...input,
          id: reference.id,
          gradebookId,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        })
      );
      return documentData(await reference.get());
    },

    async updateCategory(uid, gradebookId, categoryId, input) {
      const reference = childCollection(
        db,
        uid,
        gradebookId,
        'categories'
      ).doc(categoryId);
      await reference.set(
        cleanForFirestore({
          ...input,
          id: categoryId,
          gradebookId,
          updatedAt: FieldValue.serverTimestamp(),
        }),
        { merge: true }
      );
      return documentData(await reference.get());
    },

    async listComponents(uid, gradebookId, limit) {
      return listActive(
        childCollection(db, uid, gradebookId, 'components'),
        limit
      );
    },

    async getComponent(uid, gradebookId, componentId) {
      const snapshot = await childCollection(
        db,
        uid,
        gradebookId,
        'components'
      )
        .doc(componentId)
        .get();
      return documentData(snapshot);
    },

    async createComponent(uid, gradebookId, input) {
      const reference = childCollection(
        db,
        uid,
        gradebookId,
        'components'
      ).doc();
      await reference.set(
        cleanForFirestore({
          ...input,
          id: reference.id,
          gradebookId,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        })
      );
      return documentData(await reference.get());
    },

    async commitImportedEntities(
      uid,
      gradebookId,
      { categories, components }
    ) {
      if (categories.length + components.length > 400) {
        throw new Error('Import batch exceeds repository safety limit.');
      }
      const batch = db.batch();
      const categoryCollection = childCollection(
        db,
        uid,
        gradebookId,
        'categories'
      );
      const componentCollection = childCollection(
        db,
        uid,
        gradebookId,
        'components'
      );
      for (const category of categories) {
        batch.set(
          categoryCollection.doc(category.id),
          cleanForFirestore({
            ...category.data,
            id: category.id,
            gradebookId,
            importSource: category.importSource,
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          })
        );
      }
      for (const component of components) {
        batch.set(
          componentCollection.doc(component.id),
          cleanForFirestore({
            ...component.data,
            id: component.id,
            gradebookId,
            importSource: component.importSource,
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          })
        );
      }
      if (categories.length + components.length > 0) {
        await batch.commit();
      }
      return {
        categoryIds: categories.map((category) => category.id),
        componentIds: components.map((component) => component.id),
      };
    },

    async updateComponent(uid, gradebookId, componentId, input) {
      const reference = childCollection(
        db,
        uid,
        gradebookId,
        'components'
      ).doc(componentId);
      await reference.set(
        cleanForFirestore({
          ...input,
          id: componentId,
          gradebookId,
          updatedAt: FieldValue.serverTimestamp(),
        }),
        { merge: true }
      );
      return documentData(await reference.get());
    },

    async archiveComponents(uid, gradebookId, componentIds, maxBatchSize = 400) {
      const collection = childCollection(db, uid, gradebookId, 'components');
      for (let index = 0; index < componentIds.length; index += maxBatchSize) {
        const batch = db.batch();
        for (const componentId of componentIds.slice(index, index + maxBatchSize)) {
          batch.set(
            collection.doc(componentId),
            {
              status: 'archived',
              archivedAt: FieldValue.serverTimestamp(),
              updatedAt: FieldValue.serverTimestamp(),
            },
            { merge: true }
          );
        }
        await batch.commit();
      }
      return componentIds.length;
    },

    async listScenarios(uid, gradebookId, limit) {
      return listActive(
        childCollection(db, uid, gradebookId, 'scenarios'),
        limit
      );
    },

    async getScenario(uid, gradebookId, scenarioId) {
      const snapshot = await childCollection(
        db,
        uid,
        gradebookId,
        'scenarios'
      )
        .doc(scenarioId)
        .get();
      return documentData(snapshot);
    },

    async createScenario(uid, gradebookId, input) {
      const reference = childCollection(
        db,
        uid,
        gradebookId,
        'scenarios'
      ).doc();
      await reference.set(
        cleanForFirestore({
          ...input,
          id: reference.id,
          gradebookId,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        })
      );
      return documentData(await reference.get());
    },

    async updateScenario(uid, gradebookId, scenarioId, input) {
      const reference = childCollection(
        db,
        uid,
        gradebookId,
        'scenarios'
      ).doc(scenarioId);
      await reference.set(
        cleanForFirestore({
          ...input,
          id: scenarioId,
          gradebookId,
          updatedAt: FieldValue.serverTimestamp(),
        }),
        { merge: true }
      );
      return documentData(await reference.get());
    },

    async activityExists(uid, activityId) {
      const snapshot = await db
        .collection('users')
        .doc(uid)
        .collection('activities')
        .doc(activityId)
        .get();
      return snapshot.exists;
    },

    async loadBundle(uid, gradebookId, limits) {
      const [gradebook, categories, components, scenarios] = await Promise.all([
        this.getGradebook(uid, gradebookId),
        this.listCategories(uid, gradebookId, limits.categories + 1),
        this.listComponents(uid, gradebookId, limits.components + 1),
        this.listScenarios(uid, gradebookId, limits.scenarios + 1),
      ]);
      return { gradebook, categories, components, scenarios };
    },
  };
}
