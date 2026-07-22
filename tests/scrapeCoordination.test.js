import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DistributedScrapeGate,
  InMemoryScrapeGate,
  ScrapeControlError,
} from '../src/scrapeControl.js';

class FakeCoordinationRepository {
  constructor() {
    this.locks = new Map();
    this.controls = new Map();
  }

  async acquire({
    uid,
    ownerId,
    nowMs,
    expiresAtMs,
    cooldownUntilMs,
    bypassCooldown,
  }) {
    const lock = this.locks.get(uid);
    if (lock && lock.expiresAtMs > nowMs) {
      return { acquired: false, reason: 'lock' };
    }
    const control = this.controls.get(uid);
    if (
      !bypassCooldown &&
      control?.cooldownUntilMs > nowMs
    ) {
      return {
        acquired: false,
        reason: 'cooldown',
        retryAfterSeconds: Math.ceil((control.cooldownUntilMs - nowMs) / 1000),
      };
    }

    this.locks.set(uid, { ownerId, expiresAtMs });
    this.controls.set(uid, { cooldownUntilMs, lastStartedAtMs: nowMs });
    return { acquired: true };
  }

  async release({ uid, ownerId, completedAtMs }) {
    const lock = this.locks.get(uid);
    if (!lock || lock.ownerId !== ownerId) return false;
    this.locks.delete(uid);
    this.controls.set(uid, {
      ...this.controls.get(uid),
      lastCompletedAtMs: completedAtMs,
    });
    return true;
  }
}

function gate(repository, {
  now,
  ownerId,
  cooldownSeconds = 60,
  lockTtlSeconds = 900,
} = {}) {
  return new DistributedScrapeGate({
    localGate: new InMemoryScrapeGate({ cooldownSeconds: 0 }),
    repository,
    cooldownSeconds,
    lockTtlSeconds,
    now,
    ownerIdFactory: () => ownerId,
  });
}

test('process A acquires and process B cannot acquire the same UID', async () => {
  const repository = new FakeCoordinationRepository();
  const processA = gate(repository, { now: () => 1_000, ownerId: 'owner-a' });
  const processB = gate(repository, { now: () => 1_000, ownerId: 'owner-b' });
  const lease = await processA.acquire('user-1', { bypassCooldown: true });

  await assert.rejects(
    () => processB.acquire('user-1', { bypassCooldown: true }),
    (error) =>
      error instanceof ScrapeControlError &&
      error.code === 'SCRAPE_ALREADY_RUNNING' &&
      error.statusCode === 409
  );
  await lease.release();
});

test('expired distributed lock can be acquired by another owner', async () => {
  let nowMs = 1_000;
  const repository = new FakeCoordinationRepository();
  const processA = gate(repository, {
    now: () => nowMs,
    ownerId: 'owner-a',
    lockTtlSeconds: 30,
  });
  const processB = gate(repository, {
    now: () => nowMs,
    ownerId: 'owner-b',
    lockTtlSeconds: 30,
  });

  await processA.acquire('user-1', { bypassCooldown: true });
  nowMs += 31_000;
  const leaseB = await processB.acquire('user-1', { bypassCooldown: true });
  assert.equal(repository.locks.get('user-1').ownerId, 'owner-b');
  await leaseB.release();
});

test('only the matching owner can release a distributed lock', async () => {
  const repository = new FakeCoordinationRepository();
  await repository.acquire({
    uid: 'user-1',
    ownerId: 'owner-a',
    nowMs: 1_000,
    expiresAtMs: 31_000,
    cooldownUntilMs: 61_000,
    bypassCooldown: true,
  });

  assert.equal(
    await repository.release({
      uid: 'user-1',
      ownerId: 'owner-b',
      completedAtMs: 2_000,
    }),
    false
  );
  assert.equal(repository.locks.has('user-1'), true);
  assert.equal(
    await repository.release({
      uid: 'user-1',
      ownerId: 'owner-a',
      completedAtMs: 2_000,
    }),
    true
  );
  assert.equal(repository.locks.has('user-1'), false);
});

test('persisted cooldown applies across gate instances with Retry-After', async () => {
  let nowMs = 1_000;
  const repository = new FakeCoordinationRepository();
  const firstGate = gate(repository, { now: () => nowMs, ownerId: 'owner-a' });
  const secondGate = gate(repository, { now: () => nowMs, ownerId: 'owner-b' });
  const lease = await firstGate.acquire('user-1');
  await lease.release();

  await assert.rejects(
    () => secondGate.acquire('user-1'),
    (error) =>
      error instanceof ScrapeControlError &&
      error.code === 'SCRAPE_COOLDOWN' &&
      error.statusCode === 429 &&
      error.retryAfterSeconds === 60
  );

  nowMs += 61_000;
  const nextLease = await secondGate.acquire('user-1');
  await nextLease.release();
});

test('cooldown is isolated by UID', async () => {
  const repository = new FakeCoordinationRepository();
  const process = gate(repository, { now: () => 1_000, ownerId: 'owner-a' });
  const firstLease = await process.acquire('user-1');
  await firstLease.release();
  const secondLease = await process.acquire('user-2');
  await secondLease.release();
});
