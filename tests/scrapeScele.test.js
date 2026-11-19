import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeCourseName,
  isAuthenticatedScelePage,
  normalizeDiscoveredCourse,
} from '../src/scrapeScele.js';

function fakePage({ url = 'https://scele.cs.ui.ac.id/my/', counts = {}, hasSesskey = false } = {}) {
  return {
    url: () => url,
    locator(selector) {
      return {
        async count() {
          return counts[selector] ?? 0;
        },
      };
    },
    async evaluate() {
      return hasSesskey;
    },
  };
}

test('AUD-09: multi-signal session detection catches /login/ URL and login form even if page has header', async () => {
  assert.equal(
    await isAuthenticatedScelePage(fakePage({ url: 'https://scele.cs.ui.ac.id/login/index.php', counts: { '#page-header': 1 }, hasSesskey: true })),
    false
  );
  assert.equal(
    await isAuthenticatedScelePage(fakePage({ counts: { 'input[name="password"]': 1, '#page-header': 1 }, hasSesskey: true })),
    false
  );
  assert.equal(
    await isAuthenticatedScelePage(fakePage({ counts: { '#login': 1 }, hasSesskey: true })),
    false
  );
});

test('AUD-09: multi-signal session detection accepts valid authenticated page even without #page-header', async () => {
  assert.equal(
    await isAuthenticatedScelePage(fakePage({ counts: { '.usermenu': 1 }, hasSesskey: true })),
    true
  );
  assert.equal(
    await isAuthenticatedScelePage(fakePage({ counts: { '#page-header': 1 } })),
    true
  );
  assert.equal(
    await isAuthenticatedScelePage(fakePage({ counts: {} })),
    false
  );
});

test('AUD-12: normalizeDiscoveredCourse and decodeCourseName handle valid, invalid, and HTML-encoded inputs', () => {
  assert.equal(decodeCourseName('Basis &amp; Data &quot;A&quot; &#039;26&#39;'), 'Basis & Data "A" \'26\'');
  const valid = normalizeDiscoveredCourse({ name: '  Aljabar  Linier ', url: 'https://scele.cs.ui.ac.id/course/view.php?id=42#top' });
  assert.deepEqual(valid, {
    courseId: '42',
    name: 'Aljabar Linier',
    url: 'https://scele.cs.ui.ac.id/course/view.php?id=42',
  });
  const badHost = normalizeDiscoveredCourse({ name: 'Evil', url: 'https://evil.example/course/view.php?id=42' });
  assert.equal(badHost.success, false);
  assert.equal(badHost.errorCode, 'URL_HOST_NOT_ALLOWED');
  const badId = normalizeDiscoveredCourse({ name: 'No ID', url: 'https://scele.cs.ui.ac.id/my/' });
  assert.equal(badId.success, false);
  assert.equal(badId.errorCode, 'COURSE_ID_INVALID');
});
