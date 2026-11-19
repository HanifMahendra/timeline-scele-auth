import { createAppError } from './appError.js';

export function createBrowserPool({
  maxConcurrent = 2,
  queueTimeoutMs = 15_000,
  retryAfterSeconds = 10,
} = {}) {
  let active = 0;
  const queue = [];

  function dispatchNext() {
    while (active < maxConcurrent && queue.length > 0) {
      const waiter = queue.shift();
      if (waiter.settled) continue;
      waiter.settled = true;
      clearTimeout(waiter.timer);
      waiter.signal?.removeEventListener('abort', waiter.onAbort);
      active += 1;
      waiter.resolve();
    }
  }

  function acquire(signal) {
    if (signal?.aborted) {
      return Promise.reject(
        createAppError('REQUEST_ABORTED', 'Permintaan dibatalkan sebelum diproses.', {
          kind: 'unavailable',
          statusCode: 503,
        })
      );
    }
    if (active < maxConcurrent) {
      active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        settled: false,
        resolve,
        reject,
        signal,
        timer: null,
        onAbort: null,
      };
      const removeFromQueue = () => {
        const index = queue.indexOf(waiter);
        if (index >= 0) queue.splice(index, 1);
      };
      waiter.onAbort = () => {
        if (waiter.settled) return;
        waiter.settled = true;
        clearTimeout(waiter.timer);
        removeFromQueue();
        reject(
          createAppError('REQUEST_ABORTED', 'Permintaan dibatalkan saat menunggu giliran.', {
            kind: 'unavailable',
            statusCode: 503,
          })
        );
      };
      waiter.timer = setTimeout(() => {
        if (waiter.settled) return;
        waiter.settled = true;
        signal?.removeEventListener('abort', waiter.onAbort);
        removeFromQueue();
        reject(
          createAppError(
            'BROWSER_POOL_BUSY',
            'Server sedang sibuk memproses permintaan SCELE lain. Coba lagi sebentar lagi.',
            { kind: 'unavailable', statusCode: 503, retryAfterSeconds }
          )
        );
      }, queueTimeoutMs);
      signal?.addEventListener('abort', waiter.onAbort, { once: true });
      queue.push(waiter);
    });
  }

  const activeControllers = new Set();

  return {
    activeCount: () => active,
    queuedCount: () => queue.length,
    abortAll() {
      for (const controller of activeControllers) {
        controller.abort(new Error('server_shutdown'));
      }
      while (queue.length > 0) {
        const waiter = queue.shift();
        if (waiter.settled) continue;
        waiter.settled = true;
        clearTimeout(waiter.timer);
        waiter.signal?.removeEventListener('abort', waiter.onAbort);
        waiter.reject(
          createAppError('SERVER_SHUTTING_DOWN', 'Server sedang dimatikan.', {
            kind: 'unavailable',
            statusCode: 503,
          })
        );
      }
    },
    async run(fn, { signal } = {}) {
      await acquire(signal);
      const controller = new AbortController();
      activeControllers.add(controller);
      const onParentAbort = () => controller.abort(signal.reason);
      signal?.addEventListener('abort', onParentAbort, { once: true });
      try {
        return await fn(controller.signal);
      } finally {
        signal?.removeEventListener('abort', onParentAbort);
        activeControllers.delete(controller);
        active = Math.max(0, active - 1);
        dispatchNext();
      }
    },
  };
}
