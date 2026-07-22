import { SUBJECT_CATALOG } from './catalog/subjects.js';
import { normalizeSubjectName } from './subjectNormalizer.js';

function normalized(value) {
  return normalizeSubjectName(value).normalizedKey;
}

function tokenScore(leftTokens, rightTokens) {
  const left = new Set(leftTokens);
  const right = new Set(rightTokens);
  const intersection = [...left].filter((token) => right.has(token)).length;
  if (!intersection) return 0;
  const coverage = intersection / Math.min(left.size, right.size);
  const union = new Set([...left, ...right]).size;
  return Number((coverage * 0.7 + (intersection / union) * 0.3).toFixed(4));
}

export function matchSubjectToCatalog({ displayName, normalizedKey }, catalog = SUBJECT_CATALOG) {
  const input = normalizedKey || normalized(displayName || '');
  const tokens = input.split('_').filter(Boolean);
  if (!tokens.length) return { matchType: 'none', confidence: 'low', candidates: [] };

  for (const subject of catalog) {
    if (subject.names.some((name) => normalized(name) === input)) {
      return { catalogSubjectKey: subject.key, matchType: 'exact', confidence: 'high', candidates: [{ catalogSubjectKey: subject.key, score: 1 }] };
    }
  }
  for (const subject of catalog) {
    if (subject.aliases.some((alias) => normalized(alias) === input)) {
      return { catalogSubjectKey: subject.key, matchType: 'alias', confidence: 'high', candidates: [{ catalogSubjectKey: subject.key, score: 1 }] };
    }
  }

  const candidates = catalog
    .map((subject) => {
      const variants = [...subject.names, ...subject.aliases];
      const score = Math.max(...variants.map((variant) => tokenScore(tokens, normalizeSubjectName(variant).tokens)));
      return { catalogSubjectKey: subject.key, score };
    })
    .filter((candidate) => candidate.score > 0)
    .sort((a, b) => b.score - a.score || a.catalogSubjectKey.localeCompare(b.catalogSubjectKey))
    .slice(0, 5);
  const first = candidates[0];
  const second = candidates[1];
  if (first && first.score >= 0.82 && (!second || first.score - second.score >= 0.15)) {
    return { catalogSubjectKey: first.catalogSubjectKey, matchType: 'token', confidence: 'medium', candidates };
  }
  return { matchType: 'none', confidence: 'low', candidates };
}
