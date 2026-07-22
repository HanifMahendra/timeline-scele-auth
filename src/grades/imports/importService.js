import crypto from 'node:crypto';
import {
  detectColumnMapping,
  normalizeImportHeader,
} from './columnMapping.js';
import {
  normalizeImportedDate,
  normalizeImportRows,
} from './importNormalizer.js';
import { parseCsvBuffer } from './parsers/csvParser.js';
import { parseXlsxBuffer } from './parsers/xlsxParser.js';
import {
  assertNotExpired,
  GradeImportError,
  requireGradebookId,
  requireImportDocumentId,
  validateColumnMapping,
  validateCommitRequest,
  validateImportCandidate,
  validateMappingUpdate,
  validatePagination,
  validateRowPatch,
  validateUploadFile,
} from './importValidation.js';
import {
  GradeValidationError,
  validateCategoryInput,
} from '../gradeValidation.js';
import { GradebookError } from '../gradebookService.js';

const PARSER_VERSION = 'structured-grade-import-v1';

function hash(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function sheetPrefix(name) {
  return `sheet_${hash(String(name)).slice(0, 16)}`;
}

function rowIdFor(prefix, sourceRowNumber) {
  return `${prefix}_${String(sourceRowNumber).padStart(7, '0')}`;
}

function timestampIso(value) {
  if (value === undefined || value === null) return value;
  const date =
    value instanceof Date
      ? value
      : typeof value?.toDate === 'function'
        ? value.toDate()
        : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function publicValue(value) {
  if (Array.isArray(value)) return value.map(publicValue);
  if (value instanceof Date || typeof value?.toDate === 'function') {
    return timestampIso(value);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => key !== 'uid')
        .map(([key, item]) => [key, publicValue(item)])
    );
  }
  return value;
}

function publicDraft(draft, { includeToken = true } = {}) {
  if (!draft) return null;
  const value = publicValue(draft);
  if (!includeToken) delete value.commitToken;
  return value;
}

function publicRow(row) {
  const value = publicValue(row);
  delete value.draftId;
  delete value.gradebookId;
  delete value.sheetPrefix;
  return value;
}

function normalizedName(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .trim()
    .toLocaleLowerCase('id-ID')
    .replace(/\s+/g, ' ');
}

function dedupeWarnings(warnings) {
  const seen = new Set();
  return warnings.filter((warning) => {
    const key = JSON.stringify(warning);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function sourceSheetFromStored(catalog, rows) {
  return {
    headers: catalog.sourceColumns.map((column) => ({
      value: column.header,
    })),
    rows: rows.map((row) => ({
      sourceRowNumber: row.sourceRowNumber,
      cells: catalog.sourceColumns.map((column) => ({
        value: row.sourceValues?.[column.id] ?? '',
        formula: row.formulaColumns?.includes(column.id) ?? false,
        formulaHasCachedValue:
          row.formulaCachedColumns?.includes(column.id) ?? false,
        externalFormulaReference:
          row.externalFormulaColumns?.includes(column.id) ?? false,
      })),
    })),
  };
}

function prepareCandidates(candidates, gradebook, existingComponents) {
  const withoutOldConflicts = candidates.map((candidate) => ({
    ...candidate,
    warnings: (candidate.warnings ?? []).filter(
      (item) =>
        item.code !== 'DUPLICATE_COMPONENT_NAME' &&
        item.code !== 'POSSIBLE_EXISTING_COMPONENT_MATCH'
    ),
    conflictSuggestion: undefined,
  }));
  const validated = withoutOldConflicts.map((candidate) =>
    validateImportCandidate(candidate, {
      gradingScale: gradebook.gradingScale,
    })
  );
  const candidateCounts = new Map();
  for (const candidate of validated) {
    if (
      candidate.candidateKind !== 'component' ||
      candidate.action === 'skip'
    ) {
      continue;
    }
    const key = `${normalizedName(candidate.categoryName)}:${normalizedName(candidate.componentName)}`;
    candidateCounts.set(key, (candidateCounts.get(key) ?? 0) + 1);
  }
  const existingByName = new Map();
  for (const component of existingComponents) {
    const key = normalizedName(component.name);
    const list = existingByName.get(key) ?? [];
    list.push(component);
    existingByName.set(key, list);
  }
  return validated.map((candidate) => {
    if (candidate.candidateKind !== 'component') return candidate;
    const warnings = [...candidate.warnings];
    const duplicateKey = `${normalizedName(candidate.categoryName)}:${normalizedName(candidate.componentName)}`;
    if ((candidateCounts.get(duplicateKey) ?? 0) > 1) {
      warnings.push({
        code: 'DUPLICATE_COMPONENT_NAME',
        row: candidate.sourceRowNumber,
      });
    }
    const existing = existingByName.get(normalizedName(candidate.componentName));
    let conflictSuggestion;
    if (existing?.length) {
      const exact = existing.find(
        (component) => component.name === candidate.componentName
      );
      const match = exact ?? existing[0];
      warnings.push({
        code: 'POSSIBLE_EXISTING_COMPONENT_MATCH',
        row: candidate.sourceRowNumber,
        componentId: match.id,
      });
      conflictSuggestion = {
        candidateRowId: candidate.rowId,
        conflictType: exact ? 'exact_name' : 'normalized_name',
        existingComponentId: match.id,
        suggestedAction: 'skip',
        confidence: exact ? 'high' : 'medium',
      };
    }
    const uniqueWarnings = dedupeWarnings(warnings);
    return {
      ...candidate,
      warnings: uniqueWarnings,
      conflictSuggestion,
      validationStatus:
        candidate.validationStatus === 'invalid'
          ? 'invalid'
          : uniqueWarnings.length > 0
            ? 'warning'
            : 'valid',
    };
  });
}

function requiredCategoryNames(rows) {
  const names = new Map();
  for (const row of rows) {
    if (
      row.action === 'skip' ||
      row.validationStatus === 'invalid' ||
      !row.categoryName
    ) {
      continue;
    }
    const key = normalizedName(row.categoryName);
    if (!names.has(key)) {
      names.set(key, {
        importedCategoryName: row.categoryName,
        aggregation: row.aggregation ?? 'simple_mean',
        dropLowestCount: row.dropLowestCount ?? 0,
        optional: Boolean(row.isOptional),
      });
    }
    if (names.size > 500) {
      throw new GradeImportError(
        'IMPORT_VALIDATION_FAILED',
        'Import draft maksimal memiliki 500 kategori unik.'
      );
    }
  }
  return names;
}

function buildCategoryResolutions(
  rows,
  existingCategories,
  previousResolutions = []
) {
  const required = requiredCategoryNames(rows);
  const previousByName = new Map(
    previousResolutions.map((resolution) => [
      normalizedName(resolution.importedCategoryName),
      resolution,
    ])
  );
  const existingByName = new Map(
    existingCategories.map((category) => [
      normalizedName(category.name),
      category,
    ])
  );
  return [...required.entries()].map(([key, value]) => {
    const previous = previousByName.get(key);
    if (previous) return previous;
    const existing = existingByName.get(key);
    if (existing) {
      return {
        importedCategoryName: value.importedCategoryName,
        action: 'unresolved',
        existingCategoryId: existing.id,
        conflictType:
          existing.name === value.importedCategoryName
            ? 'exact_name'
            : 'normalized_name',
      };
    }
    return {
      importedCategoryName: value.importedCategoryName,
      action: 'create',
      createData: {
        name: value.importedCategoryName,
        weightMode: 'unknown',
        weight: null,
        aggregation: value.aggregation,
        dropLowestCount: value.dropLowestCount,
        optional: value.optional,
        order: 0,
      },
    };
  });
}

function applySubmittedCategoryResolutions(
  generated,
  submitted,
  existingCategories
) {
  if (!submitted) return generated;
  const submittedByName = new Map(
    submitted.map((resolution) => [
      normalizedName(resolution?.importedCategoryName),
      resolution,
    ])
  );
  const existingById = new Map(
    existingCategories.map((category) => [category.id, category])
  );
  return generated.map((fallback) => {
    const resolution = submittedByName.get(
      normalizedName(fallback.importedCategoryName)
    );
    if (!resolution) return fallback;
    if (resolution.action === 'use_existing') {
      const existing = existingById.get(resolution.existingCategoryId);
      if (!existing) {
        throw new GradeImportError(
          'IMPORT_VALIDATION_FAILED',
          `Kategori existing untuk ${fallback.importedCategoryName} tidak ditemukan.`
        );
      }
      return {
        importedCategoryName: fallback.importedCategoryName,
        action: 'use_existing',
        existingCategoryId: existing.id,
      };
    }
    if (resolution.action === 'create') {
      const createData = validateCategoryInput({
        ...resolution.createData,
        name:
          resolution.createData?.name ??
          fallback.importedCategoryName,
      });
      const conflictingExisting = existingCategories.find(
        (category) =>
          normalizedName(category.name) ===
          normalizedName(fallback.importedCategoryName)
      );
      if (
        conflictingExisting &&
        normalizedName(createData.name) ===
          normalizedName(conflictingExisting.name)
      ) {
        throw new GradeImportError(
          'IMPORT_VALIDATION_FAILED',
          `Kategori baru untuk ${fallback.importedCategoryName} harus memakai nama berbeda.`
        );
      }
      return {
        importedCategoryName: fallback.importedCategoryName,
        action: 'create',
        createData,
      };
    }
    throw new GradeImportError(
      'IMPORT_VALIDATION_FAILED',
      `Resolusi kategori ${fallback.importedCategoryName} belum dipilih.`
    );
  });
}

function summaryForRows(rows) {
  const summary = {
    rowCount: rows.length,
    valid: 0,
    warning: 0,
    invalid: 0,
    skipped: 0,
    acceptedCandidateCount: 0,
    rejectedCandidateCount: 0,
    totalImportedWeight: 0,
    componentCreateCount: 0,
    categoryCandidateCount: 0,
    commitEntityCount: 0,
    commitTooLarge: false,
  };
  for (const row of rows) {
    if (row.action === 'skip') summary.skipped += 1;
    if (row.validationStatus === 'valid') summary.valid += 1;
    if (row.validationStatus === 'warning') summary.warning += 1;
    if (row.validationStatus === 'invalid') summary.invalid += 1;
    if (row.action === 'create' && row.validationStatus !== 'invalid') {
      summary.acceptedCandidateCount += 1;
      if (row.candidateKind === 'component') {
        summary.componentCreateCount += 1;
      }
      if (row.candidateKind === 'category') {
        summary.categoryCandidateCount += 1;
      }
    }
    if (row.action === 'create' && row.validationStatus === 'invalid') {
      summary.rejectedCandidateCount += 1;
    }
    if (
      row.action === 'create' &&
      row.candidateKind === 'component' &&
      row.weightMode === 'fixed' &&
      Number.isFinite(row.weight) &&
      !row.isBonus
    ) {
      summary.totalImportedWeight += row.weight;
    }
  }
  return summary;
}

function applyCommitSummary(summary, resolutions, maximum) {
  const categoryCreateCount = resolutions.filter(
    (resolution) => resolution.action === 'create'
  ).length;
  summary.categoryCandidateCount = categoryCreateCount;
  summary.commitEntityCount =
    categoryCreateCount + summary.componentCreateCount;
  summary.commitTooLarge = summary.commitEntityCount > maximum;
  return summary;
}

function draftWarnings(mappingWarnings, rows, summary) {
  const warnings = [...(mappingWarnings ?? [])];
  if (rows.length > 0 && summary.totalImportedWeight < 100) {
    warnings.push({
      code: 'TOTAL_WEIGHT_BELOW_100',
      total: summary.totalImportedWeight,
    });
  }
  if (summary.totalImportedWeight > 100) {
    warnings.push({
      code: 'TOTAL_WEIGHT_ABOVE_100',
      total: summary.totalImportedWeight,
    });
  }
  if (summary.commitTooLarge) {
    warnings.push({
      code: 'IMPORT_COMMIT_TOO_LARGE',
      total: summary.commitEntityCount,
    });
  }
  return dedupeWarnings(warnings);
}

function draftStatus({
  selectedSheet,
  mappingComplete,
  mappingAmbiguous,
  rows,
  commitTooLarge = false,
}) {
  if (!selectedSheet || !mappingComplete || mappingAmbiguous) {
    return 'needs_mapping';
  }
  if (
    commitTooLarge ||
    rows.some(
      (row) => row.action === 'create' && row.validationStatus === 'invalid'
    )
  ) {
    return 'validation_failed';
  }
  return 'ready_for_review';
}

function assertMutableDraft(draft, currentTime) {
  if (!draft) {
    throw new GradeImportError(
      'IMPORT_DRAFT_NOT_FOUND',
      'Import draft tidak ditemukan.',
      404
    );
  }
  assertNotExpired(draft, currentTime);
  if (draft.status === 'committing') {
    throw new GradeImportError(
      'IMPORT_ALREADY_COMMITTING',
      'Import draft sedang di-commit.',
      409
    );
  }
  if (['committed', 'cancelled', 'expired'].includes(draft.status)) {
    throw new GradeImportError(
      'IMPORT_DRAFT_NOT_READY',
      'Import draft tidak dapat diubah.',
      409
    );
  }
}

function catalogForSheet(draft, selectedSheet) {
  const catalog = draft.sheetCatalog?.find(
    (item) => item.name === selectedSheet
  );
  if (!catalog) {
    throw new GradeImportError(
      'IMPORT_SHEET_NOT_FOUND',
      'Sheet tidak ditemukan pada import draft.',
      404
    );
  }
  return catalog;
}

export function createGradeImportService({
  repository,
  gradebookService,
  limits,
  parsers = {
    csv: parseCsvBuffer,
    xlsx: parseXlsxBuffer,
  },
  logger = console,
  now = () => new Date(),
}) {
  async function loadGradebook(uid, gradebookId) {
    requireGradebookId(gradebookId);
    return gradebookService.getGradebook({ uid, gradebookId });
  }

  async function requireDraft(uid, gradebookId, draftId) {
    requireImportDocumentId(draftId);
    const draft = await repository.getDraft(uid, gradebookId, draftId);
    if (!draft) {
      throw new GradeImportError(
        'IMPORT_DRAFT_NOT_FOUND',
        'Import draft tidak ditemukan.',
        404
      );
    }
    const expiresAt =
      draft.expiresAt instanceof Date
        ? draft.expiresAt
        : typeof draft.expiresAt?.toDate === 'function'
          ? draft.expiresAt.toDate()
          : new Date(draft.expiresAt);
    if (
      draft.status !== 'committing' &&
      !['committed', 'cancelled', 'expired'].includes(draft.status) &&
      Number.isFinite(expiresAt.getTime()) &&
      expiresAt <= now()
    ) {
      return repository.updateDraft(uid, gradebookId, draftId, {
        status: 'expired',
        version: draft.version + 1,
      });
    }
    return draft;
  }

  async function selectedRows(uid, gradebookId, draft, plusOne = false) {
    if (!draft.selectedSheetPrefix) return [];
    const rows = await repository.listAllRowsForPrefix(
      uid,
      gradebookId,
      draft.id,
      draft.selectedSheetPrefix,
      limits.rows + (plusOne ? 1 : 0)
    );
    if (rows.length > limits.rows) {
      throw new GradeImportError(
        'IMPORT_TOO_MANY_ROWS',
        'Jumlah candidate row melewati safety limit.',
        409
      );
    }
    return rows;
  }

  async function updateDerivedDraft({
    uid,
    gradebookId,
    draft,
    rows,
    gradeDetail,
    categoryResolutions,
    status,
    mappingWarnings,
    extra = {},
  }) {
    const prepared = prepareCandidates(
      rows,
      gradeDetail.gradebook,
      gradeDetail.components
    );
    const generatedResolutions = buildCategoryResolutions(
      prepared,
      gradeDetail.categories,
      draft.categoryResolutions
    );
    const resolved = applySubmittedCategoryResolutions(
      generatedResolutions,
      categoryResolutions,
      gradeDetail.categories
    );
    const summary = applyCommitSummary(
      summaryForRows(prepared),
      resolved,
      limits.commitEntities
    );
    const warnings = draftWarnings(mappingWarnings, prepared, summary);
    const nextStatus =
      status ??
      draftStatus({
        selectedSheet: draft.selectedSheet,
        mappingComplete: Boolean(draft.columnMapping?.componentName),
        mappingAmbiguous: false,
        rows: prepared,
        commitTooLarge: summary.commitTooLarge,
      });
    const nextVersion = draft.version + 1;
    await repository.updateDraft(uid, gradebookId, draft.id, {
      status: 'parsing',
      version: nextVersion,
    });
    await repository.updateRows(uid, gradebookId, draft.id, prepared);
    const updated = await repository.updateDraft(
      uid,
      gradebookId,
      draft.id,
      {
        ...extra,
        status: nextStatus,
        version: nextVersion,
        warnings,
        errors: [],
        rowCount: summary.rowCount,
        acceptedCandidateCount: summary.acceptedCandidateCount,
        rejectedCandidateCount: summary.rejectedCandidateCount,
        summary,
        categoryResolutions: resolved,
      }
    );
    return { draft: updated, rows: prepared };
  }

  async function cleanupDrafts(uid, gradebookId, drafts) {
    const keep = drafts.slice(0, limits.retention);
    const cleanup = drafts.slice(limits.retention);
    const current = now();
    for (const draft of drafts) {
      const expiresAt =
        draft.expiresAt instanceof Date
          ? draft.expiresAt
          : typeof draft.expiresAt?.toDate === 'function'
            ? draft.expiresAt.toDate()
            : new Date(draft.expiresAt);
      if (
        draft.status !== 'committing' &&
        Number.isFinite(expiresAt.getTime()) &&
        expiresAt <= current &&
        !cleanup.includes(draft)
      ) {
        try {
          await repository.updateDraft(uid, gradebookId, draft.id, {
            status: 'expired',
            version: draft.version + 1,
          });
        } catch {
          // Cleanup is best effort and never blocks another import.
        }
      }
    }
    for (const draft of cleanup) {
      if (draft.status === 'committing') continue;
      try {
        await repository.deleteDraft(
          uid,
          gradebookId,
          draft.id,
          limits.rows + 1
        );
      } catch {
        // Cleanup is bounded and best effort.
      }
    }
    return keep;
  }

  return {
    async createImport({ uid, gradebookId, file }) {
      const startedAt = Date.now();
      const gradeDetail = await loadGradebook(uid, gradebookId);
      const fileInfo = validateUploadFile(file, limits);
      const contentFingerprint = hash(file.buffer);
      const existingDrafts = await repository.listDrafts(
        uid,
        gradebookId,
        Math.max(limits.drafts, limits.retention) + 1
      );
      await cleanupDrafts(uid, gradebookId, existingDrafts);
      const reusable = existingDrafts.find(
        (draft) =>
          draft.contentFingerprint === contentFingerprint &&
          draft.sourceType === fileInfo.sourceType &&
          ['needs_mapping', 'ready_for_review', 'validation_failed'].includes(
            draft.status
          ) &&
          new Date(
            typeof draft.expiresAt?.toDate === 'function'
              ? draft.expiresAt.toDate()
              : draft.expiresAt
          ) > now()
      );
      if (reusable) {
        return this.getImport({
          uid,
          gradebookId,
          draftId: reusable.id,
          query: {},
          reused: true,
        });
      }
      const activeCount = existingDrafts.filter(
        (draft) =>
          !['committed', 'cancelled', 'expired'].includes(draft.status) &&
          new Date(
            typeof draft.expiresAt?.toDate === 'function'
              ? draft.expiresAt.toDate()
              : draft.expiresAt
          ) > now()
      ).length;
      if (activeCount >= limits.drafts) {
        throw new GradeImportError(
          'IMPORT_DRAFT_LIMIT_REACHED',
          `Batas ${limits.drafts} import draft aktif telah tercapai.`,
          409
        );
      }
      const parsed = await parsers[fileInfo.sourceType](file.buffer, limits);
      const sheetCatalog = parsed.sheets.map((sheet) => {
        const detectedHeaders = sheet.headers.map((cell) =>
          String(cell.value ?? '').slice(0, 120)
        );
        const detection = detectColumnMapping(detectedHeaders);
        return {
          name: sheet.name,
          prefix: sheetPrefix(sheet.name),
          visibility: sheet.visibility,
          detectedHeaders,
          sourceColumns: detection.sourceColumns,
          detectedMapping: detection.mapping,
          confidenceByField: detection.confidenceByField,
          mappingWarnings: detection.warnings,
          mappingComplete: detection.isComplete,
          mappingAmbiguous: detection.isAmbiguous,
        };
      });
      const selectedCatalog = parsed.selectedSheet
        ? sheetCatalog.find((item) => item.name === parsed.selectedSheet)
        : null;
      const storedRows = [];
      for (const sheet of parsed.sheets) {
        const catalog = sheetCatalog.find((item) => item.name === sheet.name);
        const normalized = normalizeImportRows({
          sheet,
          columnMapping: catalog.detectedMapping,
          confidenceByField: catalog.confidenceByField,
        });
        for (const [index, sourceRow] of sheet.rows.entries()) {
          const candidate = normalized[index];
          const rowId = rowIdFor(catalog.prefix, sourceRow.sourceRowNumber);
          storedRows.push({
            ...candidate,
            rowId,
            sheetName: sheet.name,
            sheetPrefix: catalog.prefix,
            selected: sheet.name === parsed.selectedSheet,
            formulaCachedColumns: sourceRow.cells.flatMap((cell, cellIndex) =>
              cell.formulaHasCachedValue ? [`column_${cellIndex}`] : []
            ),
            externalFormulaColumns: sourceRow.cells.flatMap(
              (cell, cellIndex) =>
                cell.externalFormulaReference
                  ? [`column_${cellIndex}`]
                  : []
            ),
          });
        }
      }
      const selectedCandidates = prepareCandidates(
        storedRows.filter((row) => row.selected),
        gradeDetail.gradebook,
        gradeDetail.components
      );
      const preparedById = new Map(
        selectedCandidates.map((candidate) => [candidate.rowId, candidate])
      );
      const rows = storedRows.map(
        (row) => preparedById.get(row.rowId) ?? row
      );
      const categoryResolutions = buildCategoryResolutions(
        selectedCandidates,
        gradeDetail.categories
      );
      const summary = applyCommitSummary(
        summaryForRows(selectedCandidates),
        categoryResolutions,
        limits.commitEntities
      );
      const status = draftStatus({
        selectedSheet: parsed.selectedSheet,
        mappingComplete: selectedCatalog?.mappingComplete ?? false,
        mappingAmbiguous: selectedCatalog?.mappingAmbiguous ?? false,
        rows: selectedCandidates,
        commitTooLarge: summary.commitTooLarge,
      });
      const expiresAt = new Date(
        now().getTime() + limits.ttlHours * 60 * 60 * 1_000
      );
      const draft = await repository.createDraft(
        uid,
        gradebookId,
        {
          sourceType: fileInfo.sourceType,
          originalFilename: fileInfo.originalFilename,
          sanitizedFilename: fileInfo.sanitizedFilename,
          status,
          parserVersion: PARSER_VERSION,
          selectedSheet: parsed.selectedSheet,
          selectedSheetPrefix: selectedCatalog?.prefix ?? null,
          availableSheets: parsed.sheets.map((sheet) => ({
            name: sheet.name,
            visibility: sheet.visibility,
            rowCount: sheet.rowCount,
            columnCount: sheet.columnCount,
          })),
          sheetCatalog,
          detectedHeaders: selectedCatalog?.detectedHeaders ?? [],
          sourceColumns: selectedCatalog?.sourceColumns ?? [],
          columnMapping: selectedCatalog?.detectedMapping ?? {},
          categoryResolutions,
          warnings: draftWarnings(
            selectedCatalog?.mappingWarnings ?? [],
            selectedCandidates,
            summary
          ),
          errors: [],
          rowCount: summary.rowCount,
          totalSourceRowCount: rows.length,
          acceptedCandidateCount: summary.acceptedCandidateCount,
          rejectedCandidateCount: summary.rejectedCandidateCount,
          summary,
          contentFingerprint,
          commitToken: crypto.randomBytes(32).toString('base64url'),
          version: 1,
          expiresAt,
        },
        rows
      );
      logger.info?.('grade_import_parsed', {
        draftId: draft.id,
        gradebookRef: gradebookId.slice(0, 12),
        sourceType: fileInfo.sourceType,
        sanitizedFilename: fileInfo.sanitizedFilename,
        fileSize: file.size,
        rowCount: rows.length,
        warningCount: draft.warnings?.length ?? 0,
        errorCount: draft.errors?.length ?? 0,
        parseDurationMs: Date.now() - startedAt,
      });
      return this.getImport({
        uid,
        gradebookId,
        draftId: draft.id,
        query: {},
      });
    },

    async listImports({ uid, gradebookId }) {
      await loadGradebook(uid, gradebookId);
      const drafts = await repository.listDrafts(
        uid,
        gradebookId,
        Math.max(limits.drafts, limits.retention) + 1
      );
      await cleanupDrafts(uid, gradebookId, drafts);
      return {
        drafts: drafts
          .slice(0, limits.retention)
          .map((draft) => publicDraft(draft, { includeToken: false })),
      };
    },

    async getImport({ uid, gradebookId, draftId, query, reused = false }) {
      await loadGradebook(uid, gradebookId);
      const draft = await requireDraft(uid, gradebookId, draftId);
      const pagination = validatePagination(query, limits);
      const requestedSheet =
        typeof query?.sheet === 'string' && query.sheet
          ? catalogForSheet(draft, query.sheet)
          : null;
      const rowPrefix = requestedSheet?.prefix ?? draft.selectedSheetPrefix;
      if (
        pagination.cursor &&
        (!rowPrefix || !pagination.cursor.startsWith(`${rowPrefix}_`))
      ) {
        throw new GradeImportError(
          'INVALID_PAGINATION',
          'Cursor tidak sesuai dengan sheet terpilih.'
        );
      }
      const rows = rowPrefix
        ? await repository.listRows(uid, gradebookId, draft.id, {
            prefix: rowPrefix,
            cursor: pagination.cursor,
            limit: pagination.limit + 1,
          })
        : [];
      const hasMore = rows.length > pagination.limit;
      const pageRows = rows.slice(0, pagination.limit);
      return {
        draft: publicDraft(draft),
        rows: pageRows.map(publicRow),
        pagination: {
          limit: pagination.limit,
          nextCursor: hasMore ? pageRows.at(-1)?.rowId ?? null : null,
        },
        ...(reused ? { reused: true } : {}),
      };
    },

    async updateMapping({ uid, gradebookId, draftId, input }) {
      const gradeDetail = await loadGradebook(uid, gradebookId);
      const draft = await requireDraft(uid, gradebookId, draftId);
      assertMutableDraft(draft, now());
      const update = validateMappingUpdate(input);
      const selectedSheet = update.selectedSheet ?? draft.selectedSheet;
      if (!selectedSheet) {
        throw new GradeImportError(
          'IMPORT_SHEET_NOT_FOUND',
          'Pilih sheet sebelum memperbarui mapping.'
        );
      }
      const catalog = catalogForSheet(draft, selectedSheet);
      const columnMapping = validateColumnMapping(
        update.columnMapping ??
          (selectedSheet === draft.selectedSheet
            ? draft.columnMapping
            : catalog.detectedMapping),
        catalog.sourceColumns
      );
      const rawRows = await repository.listAllRowsForPrefix(
        uid,
        gradebookId,
        draft.id,
        catalog.prefix,
        limits.rows + 1
      );
      if (rawRows.length > limits.rows) {
        throw new GradeImportError(
          'IMPORT_TOO_MANY_ROWS',
          'Jumlah baris sheet melewati safety limit.'
        );
      }
      const normalized = normalizeImportRows({
        sheet: sourceSheetFromStored(catalog, rawRows),
        columnMapping,
        confidenceByField: Object.fromEntries(
          Object.keys(columnMapping).map((field) => [field, 'high'])
        ),
      }).map((candidate, index) => ({
        ...candidate,
        rowId: rawRows[index].rowId,
        sheetName: selectedSheet,
        sheetPrefix: catalog.prefix,
        selected: true,
        formulaCachedColumns: rawRows[index].formulaCachedColumns ?? [],
      }));
      const workingDraft = {
        ...draft,
        selectedSheet,
        selectedSheetPrefix: catalog.prefix,
        detectedHeaders: catalog.detectedHeaders,
        sourceColumns: catalog.sourceColumns,
        columnMapping,
      };
      const result = await updateDerivedDraft({
        uid,
        gradebookId,
        draft: workingDraft,
        rows: normalized,
        gradeDetail,
        categoryResolutions: update.categoryResolutions,
        mappingWarnings: [],
        extra: {
          selectedSheet,
          selectedSheetPrefix: catalog.prefix,
          detectedHeaders: catalog.detectedHeaders,
          sourceColumns: catalog.sourceColumns,
          columnMapping,
        },
      });
      return this.getImport({
        uid,
        gradebookId,
        draftId: result.draft.id,
        query: {},
      });
    },

    async updateRow({ uid, gradebookId, draftId, rowId, input }) {
      requireImportDocumentId(rowId, 'rowId');
      const gradeDetail = await loadGradebook(uid, gradebookId);
      const draft = await requireDraft(uid, gradebookId, draftId);
      assertMutableDraft(draft, now());
      const patch = validateRowPatch(input);
      let patchWarnings = [];
      if (Object.prototype.hasOwnProperty.call(patch, 'dueDate')) {
        const normalizedDate = normalizeImportedDate(patch.dueDate);
        patch.dueDate = normalizedDate.value;
        patchWarnings = normalizedDate.warnings.map((warning) => ({
          ...warning,
          row: null,
        }));
      }
      const rows = await selectedRows(uid, gradebookId, draft, true);
      const index = rows.findIndex((row) => row.rowId === rowId);
      if (index < 0) {
        throw new GradeImportError(
          'IMPORT_ROW_NOT_FOUND',
          'Candidate row tidak ditemukan.',
          404
        );
      }
      const warningCodesByField = {
        dueDate: new Set(['AMBIGUOUS_DATE', 'INVALID_DATE']),
        weight: new Set(['AMBIGUOUS_PERCENTAGE', 'UNKNOWN_WEIGHT', 'ZERO_WEIGHT']),
        componentType: new Set(['UNKNOWN_COMPONENT_TYPE']),
        earnedScore: new Set(['INVALID_NUMBER', 'KNOWN_SCORE_MISSING']),
        maxScore: new Set(['INVALID_NUMBER']),
        componentName: new Set(['MISSING_COMPONENT_NAME']),
      };
      const clearedCodes = new Set(
        Object.keys(patch).flatMap((field) => [
          ...(warningCodesByField[field] ?? []),
        ])
      );
      const merged = {
        ...rows[index],
        ...patch,
        warnings: [
          ...(rows[index].warnings ?? []).filter(
            (item) => !clearedCodes.has(item.code)
          ),
          ...patchWarnings.map((warning) => ({
            ...warning,
            row: rows[index].sourceRowNumber,
          })),
        ],
      };
      merged.candidateKind =
        merged.componentName || rows[index].candidateKind === 'component'
        ? 'component'
        : merged.categoryName
          ? 'category'
          : 'unknown';
      rows[index] = merged;
      const result = await updateDerivedDraft({
        uid,
        gradebookId,
        draft,
        rows,
        gradeDetail,
        mappingWarnings: [],
      });
      return {
        draft: publicDraft(result.draft),
        row: publicRow(result.rows.find((row) => row.rowId === rowId)),
      };
    },

    async revalidateImport({ uid, gradebookId, draftId }) {
      const gradeDetail = await loadGradebook(uid, gradebookId);
      const draft = await requireDraft(uid, gradebookId, draftId);
      assertMutableDraft(draft, now());
      if (!draft.columnMapping?.componentName || !draft.selectedSheet) {
        throw new GradeImportError(
          'IMPORT_MAPPING_REQUIRED',
          'Mapping Component Name dan sheet wajib dipilih.'
        );
      }
      const rows = await selectedRows(uid, gradebookId, draft, true);
      const result = await updateDerivedDraft({
        uid,
        gradebookId,
        draft,
        rows,
        gradeDetail,
        mappingWarnings: [],
      });
      return {
        draft: publicDraft(result.draft),
        summary: publicValue(result.draft.summary),
      };
    },

    async commitImport({ uid, gradebookId, draftId, input }) {
      await loadGradebook(uid, gradebookId);
      const commit = validateCommitRequest(input);
      const locked = await repository.lockDraftForCommit(
        uid,
        gradebookId,
        draftId,
        {
          expectedVersion: commit.expectedDraftVersion,
          commitToken: commit.commitToken,
          now: now(),
        }
      );
      if (locked.replay) {
        return {
          status: 'already_committed',
          committedCategoryIds: locked.draft.committedCategoryIds ?? [],
          committedComponentIds: locked.draft.committedComponentIds ?? [],
          createdCategoryCount: locked.draft.createdCategoryCount ?? 0,
          createdComponentCount: locked.draft.createdComponentCount ?? 0,
          skipped: locked.draft.summary?.skipped ?? 0,
        };
      }
      const draft = locked.draft;
      try {
        const gradeDetail = await loadGradebook(uid, gradebookId);
        const rows = prepareCandidates(
          await selectedRows(uid, gradebookId, draft, true),
          gradeDetail.gradebook,
          gradeDetail.components
        );
        if (
          rows.some(
            (row) =>
              row.action === 'create' && row.validationStatus === 'invalid'
          )
        ) {
          await repository.updateDraft(uid, gradebookId, draftId, {
            status: 'validation_failed',
            version: draft.version + 1,
          });
          throw new GradeImportError(
            'IMPORT_VALIDATION_FAILED',
            'Candidate invalid harus diperbaiki atau dilewati sebelum commit.'
          );
        }
        const resolutions = buildCategoryResolutions(
          rows,
          gradeDetail.categories,
          draft.categoryResolutions
        );
        if (resolutions.some((resolution) => resolution.action === 'unresolved')) {
          await repository.updateDraft(uid, gradebookId, draftId, {
            status: 'validation_failed',
            version: draft.version + 1,
            categoryResolutions: resolutions,
          });
          throw new GradeImportError(
            'IMPORT_VALIDATION_FAILED',
            'Konflik kategori harus diselesaikan sebelum commit.'
          );
        }
        const categoryPlans = [];
        const resolutionByName = new Map();
        for (const resolution of resolutions) {
          const importKey = normalizedName(resolution.importedCategoryName);
          resolutionByName.set(importKey, { ...resolution, importKey });
          if (resolution.action === 'create') {
            categoryPlans.push({
              importKey,
              data: validateCategoryInput(resolution.createData),
            });
          }
        }
        const componentPlans = rows
          .filter(
            (row) =>
              row.action === 'create' && row.candidateKind === 'component'
          )
          .map((row) => {
            const resolution = row.categoryName
              ? resolutionByName.get(normalizedName(row.categoryName))
              : null;
            return {
              importKey: row.rowId,
              categoryImportKey:
                resolution?.action === 'create' ? resolution.importKey : null,
              existingCategoryId:
                resolution?.action === 'use_existing'
                  ? resolution.existingCategoryId
                  : null,
              data: row.normalizedPreview,
            };
          });
        const entityCount = categoryPlans.length + componentPlans.length;
        if (entityCount > limits.commitEntities) {
          await repository.updateDraft(uid, gradebookId, draftId, {
            status: 'validation_failed',
            version: draft.version + 1,
          });
          throw new GradeImportError(
            'IMPORT_COMMIT_TOO_LARGE',
            `Commit maksimal membuat ${limits.commitEntities} entity.`,
            409
          );
        }
        const committed = await gradebookService.commitImportPlan({
          uid,
          gradebookId,
          draftId,
          categories: categoryPlans,
          components: componentPlans,
        });
        const finalDraft = await repository.updateDraft(
          uid,
          gradebookId,
          draftId,
          {
            status: 'committed',
            version: draft.version + 1,
            committedAt: now(),
            commitExpectedVersion: commit.expectedDraftVersion,
            committedCategoryIds: committed.categoryIds,
            committedComponentIds: committed.componentIds,
            createdCategoryCount: committed.createdCategoryCount,
            createdComponentCount: committed.createdComponentCount,
          }
        );
        logger.info?.('grade_import_committed', {
          draftId,
          gradebookRef: gradebookId.slice(0, 12),
          createdCategoryCount: committed.createdCategoryCount,
          createdComponentCount: committed.createdComponentCount,
          skipped: finalDraft.summary?.skipped ?? 0,
        });
        return {
          status: 'committed',
          committedCategoryIds: committed.categoryIds,
          committedComponentIds: committed.componentIds,
          createdCategoryCount: committed.createdCategoryCount,
          createdComponentCount: committed.createdComponentCount,
          skipped: finalDraft.summary?.skipped ?? 0,
        };
      } catch (error) {
        if (
          error instanceof GradeImportError &&
          ['IMPORT_VALIDATION_FAILED', 'IMPORT_COMMIT_TOO_LARGE'].includes(
            error.code
          )
        ) {
          throw error;
        }
        if (
          error instanceof GradeValidationError ||
          (error instanceof GradebookError &&
            error.code !== 'IMPORT_COMMIT_WRITE_FAILED')
        ) {
          await repository.updateDraft(uid, gradebookId, draftId, {
            status: 'validation_failed',
            version: draft.version + 1,
            errors: [
              {
                code: 'IMPORT_VALIDATION_FAILED',
                validationCode: error.code,
              },
            ],
          });
          throw new GradeImportError(
            error.code === 'IMPORT_COMMIT_TOO_LARGE'
              ? 'IMPORT_COMMIT_TOO_LARGE'
              : 'IMPORT_VALIDATION_FAILED',
            error.message,
            error.statusCode
          );
        }
        try {
          await repository.updateDraft(uid, gradebookId, draftId, {
            status: 'commit_failed',
            version: draft.version + 1,
            recovery: {
              errorCode:
                typeof error?.code === 'string'
                  ? error.code
                  : 'IMPORT_COMMIT_PARTIAL_FAILURE',
              deterministicIds: true,
            },
          });
        } catch {
          // The deterministic IDs still prevent duplicates on recovery.
        }
        throw new GradeImportError(
          'IMPORT_COMMIT_PARTIAL_FAILURE',
          'Commit gagal. Draft ditandai untuk recovery aman.',
          500
        );
      }
    },

    async cancelImport({ uid, gradebookId, draftId }) {
      await loadGradebook(uid, gradebookId);
      const draft = await requireDraft(uid, gradebookId, draftId);
      assertMutableDraft(draft, now());
      const updated = await repository.updateDraft(
        uid,
        gradebookId,
        draftId,
        {
          status: 'cancelled',
          version: draft.version + 1,
          cancelledAt: now(),
        }
      );
      return { draft: publicDraft(updated) };
    },

    async deleteImport({ uid, gradebookId, draftId }) {
      await loadGradebook(uid, gradebookId);
      const draft = await requireDraft(uid, gradebookId, draftId);
      if (draft.status === 'committing') {
        throw new GradeImportError(
          'IMPORT_ALREADY_COMMITTING',
          'Draft committing tidak dapat dihapus.',
          409
        );
      }
      const deletedRows = await repository.deleteDraft(
        uid,
        gradebookId,
        draftId,
        limits.rows + 1
      );
      return { ok: true, deletedRows };
    },
  };
}

export function mapGradeImportError(error) {
  if (error instanceof GradeImportError) {
    return {
      statusCode: error.statusCode,
      body: {
        error: error.code,
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
      },
    };
  }
  return null;
}
