import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSceleUrl } from '../src/urlValidator.js';

const invalidCases = [
  ['suffix domain', 'https://scele.cs.ui.ac.id.evil.com/course/view.php?id=1'],
  ['HTTP', 'http://scele.cs.ui.ac.id/course/view.php?id=1'],
  ['credentials', 'https://user:pass@scele.cs.ui.ac.id/course/view.php?id=1'],
  ['localhost', 'https://localhost/course/view.php?id=1'],
  ['private IPv4', 'https://192.168.1.2/course/view.php?id=1'],
  ['non-default port', 'https://scele.cs.ui.ac.id:8443/course/view.php?id=1'],
  ['JavaScript', 'javascript:alert(1)'],
  ['data URL', 'data:text/plain,hello'],
  ['malformed', 'not a url'],
];

test('accepts an exact HTTPS SCELE URL', () => {
  const result = validateSceleUrl('https://scele.cs.ui.ac.id/course/view.php?id=12345');
  assert.equal(result.valid, true);
  assert.equal(result.hostname, 'scele.cs.ui.ac.id');
});

for (const [label, value] of invalidCases) {
  test(`rejects ${label}`, () => {
    assert.equal(validateSceleUrl(value).valid, false);
  });
}
