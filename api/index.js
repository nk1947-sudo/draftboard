// Vercel serverless entry point. The same Express app as server.js, exported instead of listening.
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db/index.js';
import { createLogger } from '../src/logger.js';

const config = loadConfig();
const logger = createLogger(config.logLevel);
if (config.ephemeralStorage) {
  logger.warn('ephemeral_storage', { hint: 'TURSO_DATABASE_URL is not set. Data will not survive a cold start.' });
}

export default createApp({ config, db: openDb(config, logger), logger });
