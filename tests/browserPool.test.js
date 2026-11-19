import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserPool } from '../src/browserPool.js';

test('AUD-03: browser pool enforces global concurrency, queues with timeout, returns 503 Retry-After, and releases on error', async () => {
  const pool = createBrowserPool({ maxConcurrent: 2, queueTimeoutMs: 50, retryAfterSeconds: 15 });
  const resolvers = [];
  const hold = () => new Promise((resolve) => resolvers.push(resolve));

  const first = pool.run(() => hold());
  const second = pool.run(() => hold());
  assert.equal(pool.activeCount(), 2);

  // Third request waits in queue and times out with 503 + retryAfterSeconds.
  await assert.rejects(
    () => pool.run(async () => 'should-not-run'),
    (error) =>
      error.code === 'BROWSER_POOL_BUSY' &&
      error.statusCode === 503 &&
      error.retryAfterSeconds === 15
  );

  // Release first slot -> queued fourth request succeeds.
  const fourth = pool.run(async () => 'ok-after-release');
  resolvers[0]();
  await first;
  assert.equal(await fourth, 'ok-after-release');

  // Error inside task still releases its slot.
  await assert.rejects(
    () => pool.run(async () => { throw new Error('boom'); }),
    /boom/
  );
  resolvers[1]();
  await second;
  assert.equal(pool.activeCount(), 0);
});
