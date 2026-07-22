import { RESOURCE_CATALOG, RESOURCE_CATALOG_VERSION } from './catalog/resources.js';
import { validateResourceCatalog } from './resourceValidator.js';

const validation = validateResourceCatalog(RESOURCE_CATALOG);
if (!validation.valid) throw new Error(`Invalid learning resource catalog: ${JSON.stringify(validation.errors)}`);

export { RESOURCE_CATALOG, RESOURCE_CATALOG_VERSION };
