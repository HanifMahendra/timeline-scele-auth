import crypto from 'node:crypto';

export class ScrapeControlError extends Error {
  constructor(code, message, statusCode, retryAfterSeconds) {
    super(message);
    this.name = 'ScrapeControlError';
    this.code = code;
    this.statusCode = statusCode;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function parseScrapeCooldownSeconds(value, defaultSeconds = 60) {
  if (value === undefined || value === '') return defaultSeconds;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 86_400) {
    return defaultSeconds;
  }
  return parsed;
}

export function parseScrapeLockTtlSeconds(value, defaultSeconds = 900) {
  if (value === undefined || value === '') return defaultSeconds;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 30 || parsed > 3_600) {
    return defaultSeconds;
  }
  return parsed;
}

export class InMemoryScrapeGate {
  constructor({ cooldownSeconds = 60, now = () => Date.now() } = {}) {
    this.cooldownMs = cooldownSeconds * 1000;
    this.now = now;
    this.activeUids = new Set();
    this.lastStartedAt = new Map();
  }

  acquire(uid, { bypassCooldown = false } = {}) {
    if (this.activeUids.has(uid)) {
      throw new ScrapeControlError(
        'SCRAPE_ALREADY_RUNNING',
        'A scrape is already running for this user.',
        409
      );
    }

    const nowMs = this.now();
    const previousStart = this.lastStartedAt.get(uid);
    if (
      !bypassCooldown &&
      this.cooldownMs > 0 &&
      previousStart !== undefined &&
      nowMs - previousStart < this.cooldownMs
    ) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((this.cooldownMs - (nowMs - previousStart)) / 1000)
      );
      throw new ScrapeControlError(
        'SCRAPE_COOLDOWN',
        'Please wait before starting another scrape.',
        429,
        retryAfterSeconds
      );
    }

    this.activeUids.add(uid);
    this.lastStartedAt.set(uid, nowMs);

    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeUids.delete(uid);
    };
  }
}

export class DistributedScrapeGate {
  constructor({
    localGate = new InMemoryScrapeGate({ cooldownSeconds: 0 }),
    repository,
    cooldownSeconds = 60,
    lockTtlSeconds = 900,
    now = () => Date.now(),
    ownerIdFactory = () => crypto.randomUUID(),
  }) {
    this.localGate = localGate;
    this.repository = repository;
    this.cooldownMs = cooldownSeconds * 1000;
    this.lockTtlMs = lockTtlSeconds * 1000;
    this.now = now;
    this.ownerIdFactory = ownerIdFactory;
  }

  async acquire(uid, { bypassCooldown = false } = {}) {
    const localRelease = this.localGate.acquire(uid, { bypassCooldown: true });
    const ownerId = this.ownerIdFactory();
    const nowMs = this.now();

    try {
      const result = await this.repository.acquire({
        uid,
        ownerId,
        nowMs,
        expiresAtMs: nowMs + this.lockTtlMs,
        cooldownUntilMs: nowMs + this.cooldownMs,
        bypassCooldown,
      });

      if (!result.acquired && result.reason === 'cooldown') {
        throw new ScrapeControlError(
          'SCRAPE_COOLDOWN',
          'Please wait before starting another scrape.',
          429,
          result.retryAfterSeconds
        );
      }
      if (!result.acquired) {
        throw new ScrapeControlError(
          'SCRAPE_ALREADY_RUNNING',
          'A scrape is already running for this user.',
          409
        );
      }
    } catch (error) {
      localRelease();
      throw error;
    }

    let released = false;
    return {
      ownerId,
      release: async () => {
        if (released) return true;
        released = true;
        try {
          return await this.repository.release({
            uid,
            ownerId,
            completedAtMs: this.now(),
          });
        } finally {
          localRelease();
        }
      },
    };
  }
}
