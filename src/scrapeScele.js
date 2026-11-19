import { chromium } from 'playwright';
import { filterCoursesForActiveAcademicYear } from './academicYear.js';
import { extractMoodleCourseId } from './identity.js';
import {
  extractAssignCmidsFromCourseHtml,
  parseAssignIndexStatuses,
  parseAssignmentSubmissionStatus,
} from './submissionStatus.js';
import { validateSceleUrl } from './urlValidator.js';

const SCELE_DASHBOARD_URL = 'https://scele.cs.ui.ac.id/my/';

export function normalizeDiscoveredCourse({ name, url }) {
  const validation = validateSceleUrl(url);
  const courseName = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!validation.valid) {
    return {
      courseId: null,
      name: courseName,
      url: '',
      html: '',
      success: false,
      errorCode: validation.reason,
      error: 'Course URL is not an allowed SCELE URL.',
    };
  }

  const courseId = extractMoodleCourseId(validation.normalizedUrl);
  if (!courseId) {
    return {
      courseId: null,
      name: courseName,
      url: validation.normalizedUrl,
      html: '',
      success: false,
      errorCode: 'COURSE_ID_INVALID',
      error: 'Course URL does not contain a valid Moodle course ID.',
    };
  }

  return {
    courseId,
    name: courseName,
    url: validation.normalizedUrl,
  };
}

// The stored SCELE cookie expires on SCELE's side; only a fresh login fixes it.
export function sceleSessionExpiredError() {
  const error = new Error('Sesi SCELE tidak valid atau sudah expired.');
  error.code = 'SCELE_SESSION_EXPIRED';
  return error;
}

export function decodeCourseName(value) {
  return String(value || '')
    .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#0*39;/g, "'")
    .replace(/\s+/g, ' ').trim();
}

// The dashboard navigation truncates long course names ("... Gasa..."),
// which hides the academic-year label. Moodle's own "My courses" web service
// returns full names and is not capped by the navigation course limit.
async function discoverCourseLinks(page) {
  const fromService = await page.evaluate(async () => {
    const sesskey = window.M?.cfg?.sesskey;
    if (!sesskey) return null;
    try {
      const methodname = 'core_course_get_enrolled_courses_by_timeline_classification';
      const response = await fetch(`/lib/ajax/service.php?sesskey=${encodeURIComponent(sesskey)}&info=${methodname}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify([{ index: 0, methodname, args: { offset: 0, limit: 0, classification: 'all', sort: 'fullname' } }]),
      });
      const [result] = await response.json();
      if (result?.error || !Array.isArray(result?.data?.courses)) return null;
      return result.data.courses.map((course) => ({ url: course.viewurl, name: course.fullname }));
    } catch {
      return null;
    }
  }).catch(() => null);

  if (Array.isArray(fromService) && fromService.length > 0) {
    return fromService.map((course) => ({ url: course.url, name: decodeCourseName(course.name) }));
  }

  const fromLinks = await page.evaluate(() => [...document.querySelectorAll('a[href*="/course/view.php"]')]
    .map((a) => ({ url: a.href, name: a.getAttribute('title') || a.textContent || '' })));
  return fromLinks
    .map((link) => ({ url: link.url, name: decodeCourseName(link.name) }))
    .filter((link) => link.url && link.name.length > 2);
}

// Released grades live in Moodle's user report. It is server-rendered, so a
// plain authenticated request is enough. Grades are best-effort: a failure
// here must never fail the deadline scrape, so it yields ''.
async function fetchGradeReport(context, courseId) {
  try {
    const response = await context.request.get(
      `https://scele.cs.ui.ac.id/grade/report/user/index.php?id=${encodeURIComponent(courseId)}`,
      { timeout: 30000 }
    );
    if (!response.ok() || response.url().includes('/login/')) return '';
    return await response.text();
  } catch {
    return '';
  }
}

// Best-effort fetch of Moodle assignment submission statuses.
// Tries the single course-wide `/mod/assign/index.php?id=<courseId>` table first,
// then falls back to individual `/mod/assign/view.php?id=<cmid>` pages for any
// unresolved assignment links (capped and concurrency-limited so scraping stays fast).
async function fetchCourseSubmissionStatuses(context, courseId, courseHtml, { signal } = {}) {
  const statuses = {};
  const cmids = extractAssignCmidsFromCourseHtml(courseHtml);
  if (cmids.length === 0) return statuses;

  try {
    const indexResponse = await context.request.get(
      `https://scele.cs.ui.ac.id/mod/assign/index.php?id=${encodeURIComponent(courseId)}`,
      { timeout: 15000 }
    );
    if (indexResponse.ok() && !indexResponse.url().includes('/login/')) {
      const indexHtml = await indexResponse.text();
      Object.assign(statuses, parseAssignIndexStatuses(indexHtml));
    }
  } catch {
    // Fall through to individual assignment view fallback.
  }

  const unresolved = cmids.filter((cmid) => !statuses[cmid]).slice(0, 15);
  const concurrency = 3;
  for (let i = 0; i < unresolved.length; i += concurrency) {
    if (signal?.aborted) break;
    const batch = unresolved.slice(i, i + concurrency);
    await Promise.all(
      batch.map(async (cmid) => {
        try {
          const response = await context.request.get(
            `https://scele.cs.ui.ac.id/mod/assign/view.php?id=${encodeURIComponent(cmid)}`,
            { timeout: 12000 }
          );
          if (!response.ok() || response.url().includes('/login/')) return;
          const viewHtml = await response.text();
          const parsed = parseAssignmentSubmissionStatus(viewHtml);
          if (parsed.submissionStatus !== 'unknown') {
            statuses[cmid] = parsed;
          }
        } catch {
          // Best-effort: never fail the course scrape on a single assignment status lookup.
        }
      })
    );
  }

  return statuses;
}

export async function isAuthenticatedScelePage(page) {
  const currentUrl = String(page.url?.() || '');
  if (currentUrl.includes('/login/')) return false;
  const hasPasswordInput = await page.locator('input[name="password"]').count().catch(() => 0);
  if (hasPasswordInput > 0) return false;
  const hasLoginForm = await page.locator('#login').count().catch(() => 0);
  if (hasLoginForm > 0) return false;

  const hasSesskey = await page.evaluate(() => Boolean(window.M?.cfg?.sesskey)).catch(() => false);
  if (hasSesskey) return true;
  for (const selector of ['#page-header', '.usermenu', '[data-region="drawer"]']) {
    const count = await page.locator(selector).count().catch(() => 0);
    if (count > 0) return true;
  }
  return false;
}

export async function scrapeUserCourses(storageState, { signal, now = new Date() } = {}) {
  if (signal?.aborted) throw new Error('SCRAPE_ABORTED');
  const browser = await chromium.launch({ headless: true });
  const abort = () => browser.close().catch(() => undefined);
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const context = await browser.newContext({ storageState });
    const page = await context.newPage();

    await page.goto(SCELE_DASHBOARD_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });

    if (!(await isAuthenticatedScelePage(page))) {
      throw sceleSessionExpiredError();
    }

    const courseLinks = await discoverCourseLinks(page);
    const activeCourseLinks = filterCoursesForActiveAcademicYear(courseLinks, { now });

    if (activeCourseLinks.length === 0) {
      return [];
    }

    const results = [];
    const courses = [];
    const seenCourseIds = new Set();
    const seenInvalid = new Set();

    for (const link of activeCourseLinks) {
      if (signal?.aborted) throw new Error('SCRAPE_ABORTED');
      const normalized = normalizeDiscoveredCourse(link);
      if (!normalized.success && normalized.errorCode) {
        const invalidKey = `${normalized.errorCode}|${normalized.name}|${normalized.url}`;
        if (!seenInvalid.has(invalidKey)) {
          seenInvalid.add(invalidKey);
          results.push(normalized);
        }
        continue;
      }
      if (seenCourseIds.has(normalized.courseId)) continue;
      seenCourseIds.add(normalized.courseId);
      courses.push(normalized);
    }

    // Scrape HTML tiap course secara sequential agar tidak agresif ke SCELE.
    for (const course of courses) {
      if (signal?.aborted) throw new Error('SCRAPE_ABORTED');
      let coursePage;
      try {
        coursePage = await context.newPage();
        await coursePage.goto(course.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
        const finalUrl = validateSceleUrl(coursePage.url());
        if (!finalUrl.valid || coursePage.url().includes('/login/')) {
          throw new Error('Course navigation left the authenticated SCELE course page.');
        }
        const html = await coursePage.content();
        const [gradeReportHtml, submissionStatuses] = await Promise.all([
          fetchGradeReport(context, course.courseId),
          fetchCourseSubmissionStatuses(context, course.courseId, html, { signal }),
        ]);
        results.push({
          courseId: course.courseId,
          name: course.name,
          url: course.url,
          html,
          gradeReportHtml,
          submissionStatuses,
          success: true,
        });
      } catch (err) {
        results.push({
          courseId: course.courseId,
          name: course.name,
          url: course.url,
          html: '',
          success: false,
          errorCode: 'COURSE_SCRAPE_FAILED',
          error: err instanceof Error ? err.message : 'Course scrape failed.',
        });
      } finally {
        await coursePage?.close().catch(() => undefined);
      }
    }

    return results;
  } finally {
    signal?.removeEventListener('abort', abort);
    await browser.close();
  }
}
