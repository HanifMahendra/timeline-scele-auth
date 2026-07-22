import { RESOURCE_CATALOG, RESOURCE_CATALOG_VERSION } from '../src/study/resourceCatalog.js';
import { SUBJECT_CATALOG, SUBJECT_CATALOG_VERSION } from '../src/study/catalog/subjects.js';
import { TOPIC_CATALOG, TOPIC_CATALOG_VERSION } from '../src/study/catalog/topics.js';

if (!RESOURCE_CATALOG.length || !SUBJECT_CATALOG.length || !TOPIC_CATALOG.length) {
  throw new Error('One or more curated catalogs are empty.');
}
console.log(`Catalog validation: ok (resources=${RESOURCE_CATALOG_VERSION}, subjects=${SUBJECT_CATALOG_VERSION}, topics=${TOPIC_CATALOG_VERSION}).`);
