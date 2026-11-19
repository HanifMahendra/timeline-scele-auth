const ASSIGN_VIEW_RE = /\/mod\/assign\/view\.php\?(?:[^"'#\s]*&)?id=(\d+)/i;
const ASSIGN_VIEW_GLOBAL_RE = /https?:\/\/scele\.cs\.ui\.ac\.id\/mod\/assign\/view\.php\?(?:[^"'#\s]*&)?id=(\d+)|\/mod\/assign\/view\.php\?(?:[^"'#\s]*&)?id=(\d+)/gi;

function decodeBasicEntities(value) {
  return String(value || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;/g, "'");
}

function stripTags(html) {
  return decodeBasicEntities(String(html || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractAssignCmid(url) {
  const match = String(url || '').match(ASSIGN_VIEW_RE);
  return match ? match[1] : null;
}

export function extractAssignCmidsFromCourseHtml(courseHtml) {
  const html = String(courseHtml || '');
  const seen = new Set();
  for (const match of html.matchAll(ASSIGN_VIEW_GLOBAL_RE)) {
    const cmid = match[1] || match[2];
    if (cmid) seen.add(cmid);
  }
  return [...seen];
}

export function classifySubmissionStatusText(text, cellClass = '') {
  const cleanText = String(text || '').replace(/\s+/g, ' ').trim();
  const lower = cleanText.toLowerCase();
  const classLower = String(cellClass || '').toLowerCase();

  // Order matters: check draft before generic "submitted" because "Draft (not submitted)" contains "submitted".
  if (
    classLower.includes('submissionstatusdraft') ||
    /\bdraft\b/i.test(lower) ||
    /\bdraf\b/i.test(lower) ||
    /not submitted/i.test(lower) ||
    /belum dikirim/i.test(lower)
  ) {
    return { submissionStatus: 'draft', submissionStatusText: cleanText || 'Draft (not submitted)' };
  }

  if (
    classLower.includes('submissionstatussubmitted') ||
    /submitted for grading/i.test(lower) ||
    /telah dikumpulkan/i.test(lower) ||
    /sudah dikumpulkan/i.test(lower) ||
    /terkumpul untuk dinilai/i.test(lower) ||
    /assignment was submitted/i.test(lower)
  ) {
    return { submissionStatus: 'submitted', submissionStatusText: cleanText || 'Submitted for grading' };
  }

  if (
    /no attempt/i.test(lower) ||
    /no submission/i.test(lower) ||
    /have not made a submission/i.test(lower) ||
    /nothing has been submitted/i.test(lower) ||
    /belum ada pengiriman/i.test(lower) ||
    /belum mengumpulkan/i.test(lower) ||
    /tidak ada upaya/i.test(lower)
  ) {
    return { submissionStatus: 'not_submitted', submissionStatusText: cleanText || 'No attempt' };
  }

  return { submissionStatus: 'unknown', submissionStatusText: cleanText || null };
}

/**
 * Parses Moodle's `/mod/assign/view.php?id=<cmid>` HTML for the student's
 * submission status row ("Submission status" / "Status pengajuan").
 */
export function parseAssignmentSubmissionStatus(html) {
  const source = String(html || '');
  if (!source.trim()) {
    return { submissionStatus: 'unknown', submissionStatusText: null };
  }

  // Match the table row whose header cell is "Submission status" (EN) or "Status pengajuan/pengumpulan" (ID).
  const rowMatch = source.match(
    /<tr\b[^>]*>[\s\S]*?<(?:th|td)\b[^>]*>[\s\S]*?(?:submission\s+status|status\s+(?:pengajuan|pengumpulan|pengiriman))[\s\S]*?<\/(?:th|td)>\s*<td\b([^>]*)>([\s\S]*?)<\/td>[\s\S]*?<\/tr>/i
  );
  if (rowMatch) {
    const attrText = rowMatch[1] || '';
    const classMatch = attrText.match(/\bclass\s*=\s*["']([^"']+)["']/i);
    const cellClass = classMatch ? classMatch[1] : '';
    const cellText = stripTags(rowMatch[2]);
    const classified = classifySubmissionStatusText(cellText, cellClass);
    if (classified.submissionStatus !== 'unknown') return classified;
  }

  // Fallback: inspect explicit Moodle submission status classes anywhere on the page.
  const classCellMatch = source.match(
    /<td\b[^>]*class\s*=\s*["']([^"']*submissionstatus(?:submitted|draft)[^"']*)["'][^>]*>([\s\S]*?)<\/td>/i
  );
  if (classCellMatch) {
    const classified = classifySubmissionStatusText(stripTags(classCellMatch[2]), classCellMatch[1]);
    if (classified.submissionStatus !== 'unknown') return classified;
  }

  // Fallback: explicit empty-submission message shown below the status table.
  if (/you have not made a submission yet/i.test(source)) {
    return { submissionStatus: 'not_submitted', submissionStatusText: 'No attempt' };
  }

  return { submissionStatus: 'unknown', submissionStatusText: null };
}

/**
 * Parses Moodle's `/mod/assign/index.php?id=<courseId>` overview table, which
 * lists every assignment in a course alongside its submission status in a
 * single server-rendered page.
 */
export function parseAssignIndexStatuses(html) {
  const source = String(html || '');
  const statuses = {};
  if (!source.trim()) return statuses;

  const rowMatches = source.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi);
  for (const rowMatch of rowMatches) {
    const rowHtml = rowMatch[1];
    const cmidMatch =
      rowHtml.match(ASSIGN_VIEW_RE) ||
      rowHtml.match(/href\s*=\s*["']view\.php\?(?:[^"'#\s]*&)?id=(\d+)/i);
    if (!cmidMatch) continue;
    const cmid = cmidMatch[1];

    const cells = [...rowHtml.matchAll(/<td\b([^>]*)>([\s\S]*?)<\/td>/gi)];
    for (const cell of cells) {
      const attrText = cell[1] || '';
      const classMatch = attrText.match(/\bclass\s*=\s*["']([^"']+)["']/i);
      const cellClass = classMatch ? classMatch[1] : '';
      const text = stripTags(cell[2]);
      const classified = classifySubmissionStatusText(text, cellClass);
      if (classified.submissionStatus !== 'unknown') {
        statuses[cmid] = classified;
        break;
      }
    }
  }

  return statuses;
}

/**
 * Merges scraped submission statuses onto extracted assignment objects without
 * mutating tasks that have no matching `/mod/assign/view.php?id=<cmid>` entry.
 */
export function attachSubmissionStatuses(assignments, courseResults) {
  const byCmid = new Map();
  for (const result of courseResults || []) {
    const map = result?.submissionStatuses;
    if (!map || typeof map !== 'object') continue;
    for (const [cmid, info] of Object.entries(map)) {
      if (info && info.submissionStatus && info.submissionStatus !== 'unknown') {
        byCmid.set(String(cmid), info);
      }
    }
  }

  if (byCmid.size === 0) return assignments;

  return assignments.map((task) => {
    const cmid = extractAssignCmid(task?.url);
    if (!cmid) return task;
    const status = byCmid.get(cmid);
    if (!status) return task;
    return {
      ...task,
      submissionStatus: status.submissionStatus,
      ...(status.submissionStatusText ? { submissionStatusText: status.submissionStatusText } : {}),
    };
  });
}
