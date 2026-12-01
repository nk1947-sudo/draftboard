// Vercel serverless entry point. The same Express app as server.js, exported instead of listening.
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db/index.js';
import { createLogger } from '../src/logger.js';

/**
 * Builds the app. If the configuration is invalid, the function still starts and answers every
 * request with a 503 that names the problem (a missing or malformed variable, never its value),
 * instead of crashing with Vercel's opaque FUNCTION_INVOCATION_FAILED page.
 */
function build() {
  try {
    const config = loadConfig();
    const logger = createLogger(config.logLevel);
    if (config.ephemeralStorage) {
      logger.warn('ephemeral_storage', { hint: 'TURSO_DATABASE_URL is not set. Data will not survive a cold start.' });
    }
    return createApp({ config, db: openDb(config, logger), logger });
  } catch (err) {
    const line = { time: new Date().toISOString(), level: 'error', event: 'startup_failed', errorMessage: err.message };
    process.stderr.write(JSON.stringify(line) + '\n');
    return (req, res) => {
      res.statusCode = 503;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify({ error: { code: 'misconfigured', message: err.message } }));
    };
  }
}

export default build();
