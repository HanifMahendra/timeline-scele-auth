import { redactSensitive } from './redaction.js';

function write(baseLogger, level, payload) {
  const method = baseLogger[level] || baseLogger.log;
  method?.call(baseLogger, JSON.stringify(redactSensitive(payload)));
}

export function createLogger({ baseLogger = console, environment = 'development', serviceVersion = 'unknown', clock = () => new Date() } = {}) {
  const emit = (level, event, data = {}) => write(baseLogger, level, {
    timestamp: clock().toISOString(),
    level,
    event: String(event).slice(0, 100),
    environment,
    serviceVersion,
    ...data,
  });
  return {
    info: (event, data) => emit('info', event, data),
    warn: (event, data) => emit('warn', event, data),
    error: (event, data) => emit('error', event, data),
  };
}
