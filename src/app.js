import cookieParser from 'cookie-parser';
import express from 'express';
import helmet from 'helmet';
import { fileURLToPath } from 'node:url';
import { migrations } from './db/migrations.js';
import { errorHandler, notFoundHandler } from './http/errors.js';
import { csrfProtection, loadSession, requestContext, sessionCookie } from './http/middleware.js';
import { authRoutes } from './http/routes/auth.js';
import { documentRoutes } from './http/routes/documents.js';
import { createLogger } from './logger.js';
import { createAuthService } from './services/auth.js';
import { createDocumentService } from './services/documents.js';
import { createGoogleAuth } from './services/google.js';
import { createCollabService } from './services/collab.js';
import { createMailer } from './services/mailer.js';
import { createRateLimiter } from './services/rateLimiter.js';

const WEB_DIR = fileURLToPath(new URL('../web', import.meta.url));
const STARTED_AT = Date.now();

/**
 * Builds the Express app. Everything it depends on is passed in, so tests can run it against a
 * temporary database with an in-memory mailer, and serverless and long-running entry points share it.
 *
 * `db` may be a client or a promise of one: the serverless entry point has to export the app
 * synchronously while the database is still connecting.
 */
export function createApp({
  config,
  db,
  logger = createLogger(config.logLevel),
  mailer = createMailer(config, logger),
  googleFetch = fetch,
  collabFetch = fetch,
}) {
  const cookie = sessionCookie(config);

  // Services are built once the database is ready and reused for every request.
  const ready = Promise.resolve(db).then((client) => {
    const limiter = createRateLimiter(client);
    const authService = createAuthService({ db: client, config, mailer, limiter, logger });
    const docsService = createDocumentService({ db: client, config, mailer, limiter, logger });
    return {
      db: client,
      auth: authService,
      docs: docsService,
      collab: config.collab ? createCollabService({ config, docs: docsService, logger, fetchImpl: collabFetch }) : null,
      google: config.google
        ? createGoogleAuth({ db: client, config, auth: authService, limiter, logger, fetchImpl: googleFetch })
        : null,
    };
  });
  // A failed connection is reported by /api/ready and by the first request, not as an unhandled rejection.
  ready.catch((err) => logger.error('database_unavailable', { errorMessage: err.message }));
  const lazy = (name) =>
    new Proxy(
      {},
      {
        get:
          (_, method) =>
          async (...args) =>
            (await ready)[name][method](...args),
      },
    );
  const auth = lazy('auth');
  const docs = lazy('docs');
  const google = lazy('google');
  const collab = lazy('collab');

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use(requestContext(logger));
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          // The editor positions tooltips and sets list counters with inline style attributes.
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:'],
          // Live co-editing connects to Liveblocks over HTTPS and WebSocket.
          connectSrc: ["'self'", 'https://api.liveblocks.io', 'wss://api.liveblocks.io'],
          fontSrc: ["'self'"],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
        },
      },
      strictTransportSecurity: config.isProd ? { maxAge: 15552000, includeSubDomains: true } : false,
      referrerPolicy: { policy: 'same-origin' },
    }),
  );

  // Static front end. Files are not fingerprinted, so browsers must revalidate (cheap, via ETag).
  app.use(express.static(WEB_DIR, { setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));

  const api = express.Router();
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  // Liveness: the process is up. Readiness: it can also reach its database at the expected schema.
  api.get('/health', (req, res) => {
    res.json({ status: 'ok', uptimeSeconds: Math.round((Date.now() - STARTED_AT) / 1000) });
  });
  api.get('/ready', async (req, res) => {
    try {
      const { db: client } = await ready;
      const { rows } = await client.execute('SELECT MAX(id) AS version FROM schema_migrations');
      const expected = migrations.at(-1).id;
      const ok = rows[0].version === expected;
      res.status(ok ? 200 : 503).json({
        status: ok ? 'ready' : 'schema_out_of_date',
        schemaVersion: rows[0].version,
        expectedSchemaVersion: expected,
        persistentStorage: !config.ephemeralStorage,
      });
    } catch (err) {
      req.log.error('readiness_failed', { errorMessage: err.message });
      // The one cause worth naming publicly, because it is the common deployment mistake. Other
      // database errors stay in the log, where they cannot reveal anything about the setup.
      // Turso answers 400 for a malformed token and 401 or 403 for a missing, expired or wrong one.
      const authFailed = /HTTP status 40[013]\b/.test(err.message);
      res.status(503).json({
        status: 'database_unavailable',
        ...(authFailed ? { hint: 'The database rejected the credentials. Check TURSO_AUTH_TOKEN.' } : {}),
      });
    }
  });

  // Above the 500,000 character document limit even when the content is mostly multi-byte or escaped.
  api.use(express.json({ limit: '2mb' }));
  api.use(cookieParser());
  api.use(loadSession(auth, cookie));
  api.use(csrfProtection);
  api.use(authRoutes({ auth, google, config, cookie }));
  api.use('/documents', documentRoutes({ docs, collab, config }));

  app.use('/api', api);
  app.use('/api', notFoundHandler);
  app.use(errorHandler(logger));
  return app;
}
