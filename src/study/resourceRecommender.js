import { RESOURCE_CATALOG } from './resourceCatalog.js';
import { buildDirectedSearchLinks } from './directedSearch.js';

function difficultyMatches(resource, difficulty) {
  return !difficulty || resource.difficulty === 'all' || resource.difficulty === difficulty;
}

export function recommendResources({ subject, topic, difficulty, languagePreference, limit = 20 }) {
  const subjectKey = subject?.catalogSubjectKey ?? subject?.key;
  const topicKey = topic?.catalogTopicKey ?? topic?.key;
  const rank = (resource) => (topicKey && resource.topicKey === topicKey ? 0 : resource.topicKey ? 2 : 1);
  const curated = RESOURCE_CATALOG
    .filter((resource) => resource.subjectKey === subjectKey && (!resource.topicKey || resource.topicKey === topicKey))
    .filter((resource) => difficultyMatches(resource, difficulty))
    .sort((a, b) => rank(a) - rank(b) || (a.language === languagePreference ? -1 : 0) || a.title.localeCompare(b.title))
    .slice(0, limit)
    .map((resource) => ({ ...resource, label: 'Terkurasi' }));
  if (curated.length) return { curated, fallback: [], catalogVersion: 1 };
  const fallbackSubject = subjectKey ? String(subjectKey).replace(/_/g, ' ') : '';
  const fallback = buildDirectedSearchLinks({ topicTitle: topic?.title ?? 'study resources', subjectName: fallbackSubject }).map((entry) => ({ ...entry, label: 'Pencarian terarah' }));
  return { curated: [], fallback: fallback.slice(0, limit), catalogVersion: 1 };
}
