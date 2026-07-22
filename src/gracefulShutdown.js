export function createGracefulShutdown({ server, logger = console, graceMs = 20_000, closeResources = async () => {}, setTimer = setTimeout }) {
  let stopping = false;
  return async function shutdown(signal = 'manual') {
    if (stopping) return { alreadyStopping: true };
    stopping = true;
    logger.info?.('shutdown_started', { signal });
    let forceTimer;
    const forced = new Promise((resolve) => {
      forceTimer = setTimer(() => {
        server.closeAllConnections?.();
        resolve({ forced: true });
      }, graceMs);
      forceTimer.unref?.();
    });
    const graceful = (async () => {
      await new Promise((resolve) => server.close(() => resolve()));
      await closeResources();
      return { forced: false };
    })();
    const result = await Promise.race([graceful, forced]);
    clearTimeout(forceTimer);
    logger.info?.('shutdown_completed', result);
    return result;
  };
}

export function registerShutdownSignals({ shutdown, processRef = process }) {
  const handler = (signal) => {
    shutdown(signal).then(() => {
      processRef.exitCode = 0;
    }).catch(() => {
      processRef.exitCode = 1;
    });
  };
  processRef.once('SIGTERM', handler);
  processRef.once('SIGINT', handler);
  return () => {
    processRef.off('SIGTERM', handler);
    processRef.off('SIGINT', handler);
  };
}
