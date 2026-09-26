// Parses Moodle's "User report" (grade/report/user/index.php?id=<course>)
// into grade items. Only numeric grades are trusted; "-" and non-numeric
// displays (letters, "Not submitted") are treated as not yet released.

function decodeEntities(text) {
  return String(text || '')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#0*39;/g, "'")
    // Raw report HTML writes ranges as "0&ndash;10".
    .replace(/&ndash;/gi, '–').replace(/&mdash;/gi, '—').replace(/&minus;/gi, '-')
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCharCode(parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

function textOf(html) {
  return decodeEntities(String(html || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

// Moodle prints grades with the site's decimal separator; SCELE uses ".".
export function parseGradeNumber(text) {
  const cleaned = textOf(text).replace(/\s*%$/, '');
  if (!/^-?\d+(?:[.,]\d+)?$/.test(cleaned)) return null;
  const value = Number(cleaned.replace(',', '.'));
  return Number.isFinite(value) ? value : null;
}

function parseRange(text) {
  const match = textOf(text).match(/^(-?\d+(?:[.,]\d+)?)\s*[–—-]\s*(-?\d+(?:[.,]\d+)?)$/);
  if (!match) return { rangeMin: null, rangeMax: null };
  return { rangeMin: Number(match[1].replace(',', '.')), rangeMax: Number(match[2].replace(',', '.')) };
}

function cell(rowHtml, column) {
  const match = rowHtml.match(new RegExp(`<td\\b[^>]*class=["'][^"']*\\bcolumn-${column}\\b[^"']*["'][^>]*>([\\s\\S]*?)</td>`, 'i'));
  return match ? match[1] : '';
}

export function parseUserGradeReport(html) {
  const items = [];
  let courseTotal = null;
  const rowPattern = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let row;
  while ((row = rowPattern.exec(String(html || ''))) !== null) {
    const rowHtml = row[1];
    const header = rowHtml.match(/<th\b([^>]*\bid=["']row_(\d+)_\d+["'][^>]*)>([\s\S]*?)<\/th>/i);
    if (!header) continue;
    const [, attributes, itemId, headerHtml] = header;
    const classes = attributes.match(/\bclass=["']([^"']*)["']/i)?.[1] || '';
    const grade = parseGradeNumber(cell(rowHtml, 'grade'));
    const { rangeMin, rangeMax } = parseRange(cell(rowHtml, 'range'));

    // Aggregate rows (course/category totals) are not gradable items.
    if (/\bbaggt\b|\bbaggb\b/.test(classes) || !/\bitem\b/.test(classes)) {
      if (/course\s+total/i.test(textOf(headerHtml))) courseTotal = { grade, rangeMin, rangeMax };
      continue;
    }

    const href = decodeEntities(headerHtml.match(/<a\b[^>]*href=["']([^"']+)["']/i)?.[1] || '');
    const module = href.match(/\/mod\/([a-z0-9_]+)\/(?:view|grade)\.php\?(?:[^#]*&)?id=(\d+)/i);
    const name = textOf(headerHtml.replace(/<div\b[^>]*gradeitemdescription[\s\S]*$/i, ''));
    if (!name) continue;
    // An activity the student cannot open (e.g. another class group's quiz)
    // keeps its module icon but loses the link; manual items use core icons.
    const iconComponent = headerHtml.match(/\/theme\/image\.php\/[^/]+\/([a-z0-9_]+)\/\d+\/icon\b/i)?.[1]?.toLowerCase();
    const inaccessibleActivity = !href && Boolean(iconComponent) && iconComponent !== 'core';

    items.push({
      itemId,
      name: name.slice(0, 120),
      moduleType: module ? module[1].toLowerCase() : null,
      cmid: module ? module[2] : null,
      grade,
      rangeMin,
      rangeMax,
      inaccessibleActivity,
    });
  }
  return { items, courseTotal };
}
