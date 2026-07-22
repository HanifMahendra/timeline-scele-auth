import { validateSceleUrl } from './urlValidator.js';

export function sanitizeErrorMessage(value) {
  const raw = value instanceof Error ? value.message : String(value || 'Unknown scrape error.');
  return raw
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(
      /\b(password|cookie|authorization|token|storageState)\s*[:=]\s*\S+/gi,
      '$1=[redacted]'
    )
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

function sanitizeErrorCode(value, fallback = 'COURSE_SCRAPE_FAILED') {
  const code = String(value || '').toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 80);
  return code || fallback;
}

export function buildCourseRunResults(scrapeResults, assignments = []) {
  const taskCountByCourse = new Map();
  for (const task of assignments) {
    taskCountByCourse.set(
      task.courseId,
      (taskCountByCourse.get(task.courseId) || 0) + 1
    );
  }

  return scrapeResults.map((result) => {
    const output = {
      success: Boolean(result.success),
    };
    if (result.courseId) output.courseId = String(result.courseId);
    if (result.name) output.courseName = String(result.name).replace(/\s+/g, ' ').trim().slice(0, 200);

    const urlValidation = validateSceleUrl(result.url);
    if (urlValidation.valid) output.url = urlValidation.normalizedUrl;

    if (result.success) {
      output.taskCount = taskCountByCourse.get(String(result.courseId)) || 0;
    } else {
      output.errorCode = sanitizeErrorCode(result.errorCode);
      output.errorMessage = sanitizeErrorMessage(result.error);
    }
    return output;
  });
}
