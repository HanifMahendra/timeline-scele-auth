export function parseRetentionCount(value, defaultCount = 50, maxCount = 500) {
  if (value === undefined || value === '') return defaultCount;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > maxCount) {
    return defaultCount;
  }
  return parsed;
}

export function selectOverflowDocuments(
  documents,
  {
    keepCount,
    maxDeletes,
    isProtected = () => false,
  }
) {
  return documents
    .slice(keepCount)
    .filter((document) => !isProtected(document))
    .slice(0, maxDeletes);
}
