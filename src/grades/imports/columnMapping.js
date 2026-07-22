export const COLUMN_ALIASES = Object.freeze({
  categoryName: [
    'category',
    'category_name',
    'kategori',
    'nama_kategori',
  ],
  componentName: [
    'component',
    'component_name',
    'assessment',
    'nama_komponen',
    'komponen',
  ],
  componentType: ['type', 'component_type', 'jenis', 'jenis_komponen'],
  weight: [
    'weight',
    'weight_percent',
    'bobot',
    'persentase',
    'weight_percentage',
  ],
  maxScore: [
    'max_score',
    'max_points',
    'nilai_maksimum',
    'maksimum',
    'maximum_score',
  ],
  earnedScore: [
    'earned_score',
    'score',
    'nilai',
    'nilai_diperoleh',
    'points_earned',
  ],
  scoreStatus: ['status', 'score_status', 'status_nilai'],
  isBonus: ['bonus', 'is_bonus', 'tambahan'],
  isOptional: ['optional', 'is_optional', 'opsional'],
  dueDate: ['due_date', 'deadline', 'tanggal', 'tanggal_pengumpulan'],
  aggregation: ['aggregation', 'agregasi', 'calculation'],
  dropLowestCount: [
    'drop_lowest',
    'drop_lowest_count',
    'hapus_terendah',
  ],
});

const CANONICAL_NAMES = Object.freeze({
  categoryName: 'category_name',
  componentName: 'component_name',
  componentType: 'component_type',
  weight: 'weight',
  maxScore: 'max_score',
  earnedScore: 'earned_score',
  scoreStatus: 'score_status',
  isBonus: 'is_bonus',
  isOptional: 'is_optional',
  dueDate: 'due_date',
  aggregation: 'aggregation',
  dropLowestCount: 'drop_lowest_count',
});

export function normalizeImportHeader(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[%/\\|:]+/g, ' ')
    .replace(/[()[\]{}]+/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_');
}

function headerConfidence(targetField, normalizedHeader) {
  if (normalizedHeader === CANONICAL_NAMES[targetField]) return 'high';
  if (COLUMN_ALIASES[targetField].includes(normalizedHeader)) return 'medium';
  const tokens = new Set(normalizedHeader.split('_').filter(Boolean));
  const aliases = COLUMN_ALIASES[targetField].map((alias) => alias.split('_'));
  if (
    aliases.some(
      (aliasTokens) =>
        aliasTokens.length > 0 &&
        aliasTokens.every((token) => tokens.has(token))
    )
  ) {
    return 'low';
  }
  return null;
}

export function createSourceColumns(headers) {
  return headers.map((header, index) => {
    const displayHeader = String(header ?? '').trim().slice(0, 120);
    return {
      id: `column_${index}`,
      index,
      header: displayHeader,
      normalizedHeader: normalizeImportHeader(displayHeader).slice(0, 120),
    };
  });
}

export function detectColumnMapping(headers) {
  const sourceColumns = createSourceColumns(headers);
  const warnings = [];
  const mapping = {};
  const confidenceByField = {};

  const collisions = new Map();
  for (const column of sourceColumns) {
    if (!column.normalizedHeader) continue;
    const matches = collisions.get(column.normalizedHeader) ?? [];
    matches.push(column);
    collisions.set(column.normalizedHeader, matches);
  }
  for (const [normalizedHeader, columns] of collisions) {
    if (columns.length > 1) {
      warnings.push({
        code: 'AMBIGUOUS_COLUMN_MAPPING',
        column: normalizedHeader,
      });
    }
  }

  for (const targetField of Object.keys(COLUMN_ALIASES)) {
    const candidates = sourceColumns
      .map((column) => ({
        column,
        confidence: headerConfidence(targetField, column.normalizedHeader),
      }))
      .filter((candidate) => candidate.confidence);
    const rank = { high: 3, medium: 2, low: 1 };
    const bestRank = Math.max(
      0,
      ...candidates.map((candidate) => rank[candidate.confidence])
    );
    const best = candidates.filter(
      (candidate) => rank[candidate.confidence] === bestRank
    );
    if (best.length === 1) {
      mapping[targetField] = best[0].column.id;
      confidenceByField[targetField] = best[0].confidence;
    } else if (best.length > 1) {
      warnings.push({
        code: 'AMBIGUOUS_COLUMN_MAPPING',
        column: targetField,
      });
    }
  }

  return {
    sourceColumns,
    mapping,
    confidenceByField,
    warnings,
    isComplete: Boolean(mapping.componentName),
    isAmbiguous: warnings.some(
      (warning) => warning.code === 'AMBIGUOUS_COLUMN_MAPPING'
    ),
  };
}

export function mappingConfidence(confidenceByField) {
  const values = Object.values(confidenceByField);
  if (values.length === 0 || values.includes('low')) return 'low';
  if (values.includes('medium')) return 'medium';
  return 'high';
}
