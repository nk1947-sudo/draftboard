import { z } from 'zod';

const flag = z.enum(['true', 'false']).transform((v) => v === 'true');

// Every environment variable the app reads is declared here. Anything else is ignored.
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  APP_URL: z.string().url().optional(),
  TURSO_DATABASE_URL: z.string().optional(),
  TURSO_AUTH_TOKEN: z.string().optional(),
  DATABASE_FILE: z.string().optional(),
  SEED_DEMO_DATA: flag.optional(),
  TRUST_PROXY: z.coerce.number().int().min(0).max(10).optional(),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).optional(),
  SESSION_TTL_HOURS: z.coerce
    .number()
    .int()
    .min(1)
    .max(24 * 90)
    .default(24 * 7),
  RESEND_API_KEY: z.string().optional(),
  MAIL_FROM: z.string().optional(),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  LIVEBLOCKS_SECRET_KEY: z.string().startsWith('sk_', 'must be a Liveblocks secret key (sk_...)').optional(),
  VERCEL: z.string().optional(),
  VERCEL_PROJECT_PRODUCTION_URL: z.string().optional(),
});

/**
 * Parses and validates the environment once at startup. Throws a readable error listing every
 * invalid variable, so a bad deployment fails immediately instead of at the first request.
 */
export function loadConfig(env = process.env, overrides = {}) {
  // An empty value in a .env file means "not set".
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== '' && v !== undefined));
  const parsed = envSchema.safeParse(cleaned);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${problems}`);
  }
  const e = parsed.data;
  const isProd = e.NODE_ENV === 'production' || Boolean(e.VERCEL);
  const isTest = e.NODE_ENV === 'test';
  const onVercel = Boolean(e.VERCEL);

  if (e.TURSO_DATABASE_URL && !e.TURSO_DATABASE_URL.startsWith('file:') && !e.TURSO_AUTH_TOKEN) {
    throw new Error('Invalid environment configuration: TURSO_AUTH_TOKEN is required with a remote TURSO_DATABASE_URL');
  }
  if (e.RESEND_API_KEY && !e.MAIL_FROM) {
    throw new Error('Invalid environment configuration: MAIL_FROM is required with RESEND_API_KEY');
  }
  const pairs = [
    ['SMTP_USER', 'SMTP_PASS'],
    ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'],
  ];
  for (const [a, b] of pairs) {
    if (Boolean(e[a]) !== Boolean(e[b])) {
      throw new Error(`Invalid environment configuration: ${a} and ${b} must be set together`);
    }
  }
  const smtp = e.SMTP_USER
    ? { host: e.SMTP_HOST || 'smtp.gmail.com', port: e.SMTP_PORT || 465, user: e.SMTP_USER, pass: e.SMTP_PASS }
    : null;

  // Serverless file systems are read-only except /tmp, and /tmp does not survive a cold start.
  const fileUrl = `file:${e.DATABASE_FILE || (onVercel ? '/tmp/draftboard.db' : 'data/draftboard.db')}`;
  const appUrl =
    e.APP_URL || (e.VERCEL_PROJECT_PRODUCTION_URL ? `https://${e.VERCEL_PROJECT_PRODUCTION_URL}` : undefined);

  const config = {
    env: e.NODE_ENV,
    isProd,
    isTest,
    onVercel,
    port: e.PORT,
    appUrl: appUrl?.replace(/\/$/, ''),
    db: { url: e.TURSO_DATABASE_URL || fileUrl, authToken: e.TURSO_AUTH_TOKEN },
    ephemeralStorage: onVercel && !e.TURSO_DATABASE_URL,
    // Demo accounts use a published password, so they are opt-in outside development.
    seedDemo: e.SEED_DEMO_DATA ?? !isProd,
    trustProxy: e.TRUST_PROXY ?? (onVercel ? 1 : 0),
    logLevel: e.LOG_LEVEL ?? (isTest ? 'silent' : 'info'),
    sessionTtlMs: e.SESSION_TTL_HOURS * 3600 * 1000,
    mail: { resendApiKey: e.RESEND_API_KEY, smtp, from: e.MAIL_FROM || e.SMTP_USER },
    // With real email delivery, an invitation only turns into access once the invited address is
    // confirmed. Without it nobody could confirm, so access is granted at registration instead.
    invitesRequireVerifiedEmail: Boolean(e.RESEND_API_KEY || smtp),
    // "Continue with Google". Off unless both values are set.
    google: e.GOOGLE_CLIENT_ID ? { clientId: e.GOOGLE_CLIENT_ID, clientSecret: e.GOOGLE_CLIENT_SECRET } : null,
    // Live co-editing through Liveblocks. Off unless the secret key is set.
    collab: e.LIVEBLOCKS_SECRET_KEY ? { secret: e.LIVEBLOCKS_SECRET_KEY } : null,
    // scrypt cost. N=2^15, r=8, p=3 is one of the OWASP-recommended parameter sets.
    password: { N: 2 ** 15, r: 8, p: 3 },
    limits: {
      loginPerIp: { limit: 30, windowSec: 15 * 60 },
      loginPerEmail: { limit: 8, windowSec: 15 * 60 },
      registerPerIp: { limit: 10, windowSec: 60 * 60 },
      resetPerIp: { limit: 10, windowSec: 60 * 60 },
      resetPerEmail: { limit: 3, windowSec: 60 * 60 },
      sharePerUser: { limit: 60, windowSec: 60 * 60 },
      verificationPerUser: { limit: 5, windowSec: 60 * 60 },
      passwordCheckPerUser: { limit: 10, windowSec: 15 * 60 },
      googlePerIp: { limit: 30, windowSec: 15 * 60 },
    },
    uploads: { maxFileBytes: 2 * 1024 * 1024, maxExpandedBytes: 50 * 1024 * 1024 },
    documents: { maxContentChars: 500_000, maxVersions: 50, versionWindowMs: 5 * 60 * 1000, trashRetentionDays: 30 },
  };
  return deepMerge(config, overrides);
}

function deepMerge(base, extra) {
  const out = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    out[key] =
      value && typeof value === 'object' && !Array.isArray(value) && typeof base[key] === 'object'
        ? deepMerge(base[key], value)
        : value;
  }
  return out;
}
