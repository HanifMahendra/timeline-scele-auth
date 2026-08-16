import { chromium } from 'playwright';
import { filterCoursesForActiveAcademicYear } from './academicYear.js';
import { extractMoodleCourseId } from './identity.js';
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

export async function scrapeUserCourses(storageState, { signal, now = new Date() } = {}) {
  if (signal?.aborted) throw new Error('SCRAPE_ABORTED');
  const browser = await chromium.launch({ headless: true });
  const abort = () => browser.close().catch(() => undefined);
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const context = await browser.newContext({ storageState });
    const page = await context.newPage();

    await page.goto(SCELE_DASHBOARD_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });

    const isLoggedIn = await page.locator('#page-header').count().catch(() => 0);
    if (isLoggedIn === 0) {
      throw new Error('Sesi SCELE tidak valid atau sudah expired.');
    }

    // Ambil semua link course dari dashboard
    const courseLinks = await page.evaluate(() => {
      const links = [];
      document.querySelectorAll('a[href*="/course/view.php"]').forEach((a) => {
        const href = a.href;
        const name = a.textContent?.trim();
        if (href && name && name.length > 2) {
          links.push({ url: href, name });
        }
      });
      return links;
    });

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
        results.push({
          courseId: course.courseId,
          name: course.name,
          url: course.url,
          html,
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
