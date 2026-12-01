const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

/**
 * Minimal structured logger: one JSON object per line on stdout/stderr, which is what log
 * collectors (Vercel, Docker, CloudWatch) expect. Callers pass an event name and plain fields.
 * Never pass document content, passwords or tokens as fields.
 */
export function createLogger(level = 'info', bound = {}) {
  const threshold = LEVELS[level] ?? LEVELS.info;
  const write = (name, event, fields) => {
    if (LEVELS[name] < threshold) return;
    const line = JSON.stringify({ time: new Date().toISOString(), level: name, event, ...bound, ...fields });
    (name === 'error' || name === 'warn' ? process.stderr : process.stdout).write(line + '\n');
  };
  return {
    debug: (event, fields) => write('debug', event, fields),
    info: (event, fields) => write('info', event, fields),
    warn: (event, fields) => write('warn', event, fields),
    error: (event, fields) => write('error', event, fields),
    child: (fields) => createLogger(level, { ...bound, ...fields }),
  };
}

/** Turns an Error into loggable fields without leaking it to clients. */
export const errorFields = (err) => ({ errorName: err?.name, errorMessage: err?.message, stack: err?.stack });
