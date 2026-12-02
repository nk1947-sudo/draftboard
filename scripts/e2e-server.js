// Starts the app for Playwright: a fresh throwaway database on every run, demo users seeded,
// and rate limits raised because the whole suite signs in from one IP address.
import { rmSync } from 'node:fs';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db/index.js';
import { createLogger } from '../src/logger.js';

rmSync('.e2e', { recursive: true, force: true });

const generous = { limit: 10_000, windowSec: 60 };
const config = loadConfig(
  { NODE_ENV: 'test', PORT: process.env.PORT || '3100', DATABASE_FILE: '.e2e/e2e.db', SEED_DEMO_DATA: 'true' },
  {
    limits: { loginPerIp: generous, loginPerEmail: generous, registerPerIp: generous },
    // Shows the Google button. The flow itself is covered by test/integration/google.test.js;
    // the browser tests never leave this site.
    google: { clientId: 'e2e-client.apps.googleusercontent.com', clientSecret: 'e2e-secret' },
  },
);
const logger = createLogger('warn');
const db = await openDb(config, logger);
createApp({ config, db, logger }).listen(config.port, '127.0.0.1');
