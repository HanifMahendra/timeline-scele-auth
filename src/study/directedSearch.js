const PROVIDERS = {
  geeksforgeeks: { title: 'Cari di GeeksforGeeks', provider: 'Google · GeeksforGeeks', site: 'geeksforgeeks.org' },
  youtube: { title: 'Cari video tutorial', provider: 'YouTube' },
  mdn: { title: 'Cari di MDN', provider: 'Google · MDN', site: 'developer.mozilla.org' },
};

function safeTerms(value) {
  return String(value ?? '').normalize('NFKC').replace(/[^\p{Letter}\p{Number}\s+#.-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
}

export function buildDirectedSearchLinks({ topicTitle, subjectName, preferredProviders = ['geeksforgeeks', 'youtube'] }) {
  const query = [safeTerms(topicTitle), safeTerms(subjectName)].filter(Boolean).join(' ').slice(0, 180);
  if (!query) return [];
  return [...new Set(preferredProviders)].flatMap((key) => {
    const provider = PROVIDERS[key];
    if (!provider) return [];
    const url = key === 'youtube'
      ? `https://www.youtube.com/results?search_query=${encodeURIComponent(`${query} tutorial`)}`
      : `https://www.google.com/search?q=${encodeURIComponent(`site:${provider.site} ${query}`)}`;
    return [{ title: provider.title, provider: provider.provider, url, isFallback: true }];
  });
}
