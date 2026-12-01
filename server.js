import { createApp } from './src/app.js';
import { loadConfig } from './src/config.js';
import { openDb, purgeExpired } from './src/db/index.js';
import { createLogger } from './src/logger.js';

const config = loadConfig();
const logger = createLogger(config.logLevel);

const db = await openDb(config, logger);
const server = createApp({ config, db, logger }).listen(config.port, () => {
  logger.info('server_started', { port: config.port, env: config.env, url: `http://localhost:${config.port}` });
});

// Retention housekeeping also runs at startup. A long-lived process repeats it every six hours.
const housekeeping = setInterval(
  () => purgeExpired(db, config).catch((err) => logger.error('housekeeping_failed', { errorMessage: err.message })),
  6 * 60 * 60 * 1000,
);
housekeeping.unref();

// Graceful shutdown: stop accepting connections, let in-flight requests finish, close the database.
function shutdown(signal) {
  logger.info('shutdown_started', { signal });
  const force = setTimeout(() => {
    logger.error('shutdown_forced');
    process.exit(1);
  }, 10_000);
  force.unref();
  server.close(() => {
    db.close();
    logger.info('shutdown_complete');
    process.exit(0);
  });
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
