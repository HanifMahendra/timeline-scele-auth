const ADMIN_PATTERNS = [
  /^(?:mata\s+kuliah|course)\s*[:\-]\s*/iu,
  /\s*[\[(]?kelas\s+[a-z0-9-]+[\])]?\s*$/iu,
  /\s*[\[(]?(?:semester|sem)\s+(?:gasal|ganjil|genap|pendek|[1-8])(?:\s+\d{4}(?:\s*[\/-]\s*\d{4})?)?[\])]?\s*$/iu,
  /\s*[\[(]?(?:reguler|paralel)\s*[a-z0-9-]*[\])]?\s*$/iu,
];

export function normalizeSubjectName(input) {
  if (typeof input !== 'string') return { normalizedKey: '', tokens: [], removedTokens: [] };
  let value = input.normalize('NFKD').replace(/\p{Mark}/gu, '').trim().toLocaleLowerCase('id-ID');
  const removedTokens = [];
  for (const pattern of ADMIN_PATTERNS) {
    let match = value.match(pattern);
    while (match?.[0]) {
      const removed = match[0].replace(/[()[\]]/g, ' ').trim();
      if (removed) removedTokens.push(...removed.split(/\s+/));
      value = value.replace(pattern, ' ').trim();
      match = value.match(pattern);
    }
  }
  value = value
    .replace(/[–—_:]+/g, ' ')
    .replace(/\s+-\s+/g, ' ')
    .replace(/[^\p{Letter}\p{Number}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    normalizedKey: value.replace(/\s+/g, '_'),
    tokens: value ? value.split(' ') : [],
    removedTokens: [...new Set(removedTokens)],
  };
}
