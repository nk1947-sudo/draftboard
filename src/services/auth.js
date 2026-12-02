import { randomUUID } from 'node:crypto';
import { deleteDocumentStatements, nowIso } from '../db/index.js';
import { fail } from '../http/errors.js';
import { hashPassword, needsRehash, verifyPassword } from '../security/passwords.js';
import { hashToken, randomToken } from '../security/tokens.js';

const RESET_TTL_MS = 60 * 60 * 1000;
const VERIFY_TTL_MS = 24 * 60 * 60 * 1000;
// Stored as the password hash of accounts that sign in with Google only. It is not a valid hash
// in any supported format, so password sign-in always fails for them.
export const NO_PASSWORD = '!';

export const publicUser = (u) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  emailVerified: Boolean(u.email_verified_at),
  hasPassword: u.pw_hash !== NO_PASSWORD,
  googleLinked: Boolean(u.google_sub),
  createdAt: u.created_at,
});

export function createAuthService({ db, config, mailer, limiter, logger }) {
  // Verified against when the email is unknown, so "no such user" takes as long as "wrong password".
  let dummyHash;
  const getDummyHash = async () => (dummyHash ??= await hashPassword(randomToken(), config.password));

  const linkFor = (path, token) => `${config.appUrl || `http://localhost:${config.port}`}/#/${path}?token=${token}`;

  async function findUserByEmail(email) {
    return (await db.execute({ sql: 'SELECT * FROM users WHERE email = ?', args: [email] })).rows[0];
  }

  async function createSession(userId, { userAgent, ip }) {
    const token = randomToken();
    const csrfToken = randomToken();
    const now = new Date();
    await db.execute({
      sql: `INSERT INTO sessions (id, public_id, user_id, csrf_token, created_at, last_seen_at, expires_at, user_agent, ip)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        hashToken(token),
        randomUUID(),
        userId,
        csrfToken,
        now.toISOString(),
        now.toISOString(),
        new Date(now.getTime() + config.sessionTtlMs).toISOString(),
        (userAgent || '').slice(0, 300),
        ip || null,
      ],
    });
    return { token, csrfToken };
  }

  /** Resolves a cookie value to { user, session }, or null when it is missing, unknown or expired. */
  async function resolveSession(token) {
    if (!token) return null;
    const { rows } = await db.execute({
      sql: `SELECT s.id AS session_id, s.public_id, s.csrf_token, s.last_seen_at, s.expires_at, u.*
            FROM sessions s JOIN users u ON u.id = s.user_id
            WHERE s.id = ? AND s.expires_at > ?`,
      args: [hashToken(token), nowIso()],
    });
    const row = rows[0];
    if (!row) return null;
    // Refresh last_seen_at at most every five minutes to avoid a write on every request.
    if (Date.now() - Date.parse(row.last_seen_at) > 5 * 60 * 1000) {
      await db.execute({ sql: 'UPDATE sessions SET last_seen_at = ? WHERE id = ?', args: [nowIso(), row.session_id] });
    }
    return { user: row, session: { id: row.session_id, publicId: row.public_id, csrfToken: row.csrf_token } };
  }

  async function issueToken(userId, purpose, ttlMs) {
    const token = randomToken();
    const now = Date.now();
    await db.batch(
      [
        // One live token per purpose: requesting a new link invalidates the previous one.
        { sql: 'DELETE FROM auth_tokens WHERE user_id = ? AND purpose = ?', args: [userId, purpose] },
        {
          sql: 'INSERT INTO auth_tokens (token_hash, user_id, purpose, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
          args: [hashToken(token), userId, purpose, new Date(now).toISOString(), new Date(now + ttlMs).toISOString()],
        },
      ],
      'write',
    );
    return token;
  }

  /** Atomically marks a token used and returns its user id, or null if it is invalid, expired or spent. */
  async function consumeToken(token, purpose) {
    const { rows } = await db.execute({
      sql: `UPDATE auth_tokens SET used_at = :now
            WHERE token_hash = :hash AND purpose = :purpose AND used_at IS NULL AND expires_at > :now
            RETURNING user_id`,
      args: { now: nowIso(), hash: hashToken(token), purpose },
    });
    return rows[0]?.user_id ?? null;
  }

  /**
   * Turns pending invitations for an email address into real shares. When email delivery is
   * configured this only happens after the address is confirmed, so registering someone else's
   * invited address does not hand over their access.
   */
  async function acceptInvitations(userId, email) {
    await db.batch(
      [
        {
          // WHERE true lets SQLite parse the upsert clause after INSERT ... SELECT.
          sql: `INSERT INTO shares (doc_id, user_id, role)
                SELECT doc_id, ?, role FROM invitations WHERE email = ? AND true
                ON CONFLICT (doc_id, user_id) DO UPDATE SET role = excluded.role`,
          args: [userId, email],
        },
        { sql: 'DELETE FROM invitations WHERE email = ?', args: [email] },
      ],
      'write',
    );
  }

  // Stops a hijacked session from being used to guess the account password without limit.
  const limitPasswordChecks = (userId) => limiter.enforce(`pwcheck:user:${userId}`, config.limits.passwordCheckPerUser);

  async function sendVerification(user) {
    const token = await issueToken(user.id, 'email_verify', VERIFY_TTL_MS);
    await mailer.send({
      kind: 'email_verify',
      to: user.email,
      subject: 'Confirm your Draftboard email address',
      text: `Hi ${user.name},\n\nConfirm your email address by opening this link (valid for 24 hours):\n${linkFor('verify', token)}\n`,
    });
  }

  return {
    resolveSession,

    /**
     * Signs in (or up) with an identity Google has already verified. Matching order: the Google
     * account id, then the email address, then a new account. Google proved the address, so
     * pending invitations for it become access straight away.
     */
    async signInWithGoogle({ sub, email, name }, client) {
      const now = nowIso();
      let user = (await db.execute({ sql: 'SELECT * FROM users WHERE google_sub = ?', args: [sub] })).rows[0];

      if (!user) {
        const existing = await findUserByEmail(email);
        if (existing && existing.google_sub)
          fail(409, 'google_account_mismatch', 'This email is linked to a different Google account');
        if (existing && existing.email_verified_at) {
          await db.execute({ sql: 'UPDATE users SET google_sub = ? WHERE id = ?', args: [sub, existing.id] });
        } else if (existing) {
          // Nobody ever proved control of this address, so the account may have been registered by
          // someone else ahead of its real owner. The Google user takes it over: the unproven
          // password stops working and every session and pending token is revoked.
          await db.batch(
            [
              {
                sql: 'UPDATE users SET google_sub = ?, email_verified_at = ?, pw_hash = ?, password_changed_at = ? WHERE id = ?',
                args: [sub, now, NO_PASSWORD, now, existing.id],
              },
              { sql: 'DELETE FROM sessions WHERE user_id = ?', args: [existing.id] },
              { sql: 'DELETE FROM auth_tokens WHERE user_id = ?', args: [existing.id] },
            ],
            'write',
          );
          logger.warn('unverified_account_claimed_by_google', { userId: existing.id });
        } else {
          await db.execute({
            sql: `INSERT INTO users (email, name, pw_hash, created_at, email_verified_at, password_changed_at, google_sub)
                  VALUES (?, ?, ?, ?, ?, ?, ?)`,
            args: [email, (name || email.split('@')[0]).trim().slice(0, 80), NO_PASSWORD, now, now, now, sub],
          });
          logger.info('user_registered', { method: 'google' });
        }
        user = (await db.execute({ sql: 'SELECT * FROM users WHERE google_sub = ?', args: [sub] })).rows[0];
      }

      await acceptInvitations(user.id, user.email);
      logger.info('login_succeeded', { userId: user.id, method: 'google' });
      return { user, ...(await createSession(user.id, client)) };
    },

    async register({ name, email, password }, client) {
      await limiter.enforce(`register:ip:${client.ip}`, config.limits.registerPerIp);
      if (password.toLowerCase() === email) fail(400, 'validation_error', 'Password cannot be your email address');
      if (await findUserByEmail(email)) fail(409, 'email_taken', 'An account with that email already exists');

      const now = nowIso();
      const hash = await hashPassword(password, config.password);
      let userId;
      try {
        const result = await db.execute({
          sql: `INSERT INTO users (email, name, pw_hash, created_at, password_changed_at) VALUES (?, ?, ?, ?, ?)`,
          args: [email, name, hash, now, now],
        });
        userId = Number(result.lastInsertRowid);
      } catch (err) {
        // Two simultaneous registrations for one email: the UNIQUE constraint decides.
        if (/UNIQUE/i.test(err.message)) fail(409, 'email_taken', 'An account with that email already exists');
        throw err;
      }
      if (!config.invitesRequireVerifiedEmail) await acceptInvitations(userId, email);
      const user = await findUserByEmail(email);
      await sendVerification(user);
      logger.info('user_registered', { userId });
      return { user, ...(await createSession(userId, client)) };
    },

    async login({ email, password }, client) {
      await limiter.enforce(`login:ip:${client.ip}`, config.limits.loginPerIp);
      const emailKey = `login:email:${email}`;
      await limiter.enforce(
        emailKey,
        config.limits.loginPerEmail,
        'Too many sign-in attempts for this account. Please wait a few minutes and try again.',
      );
      const user = await findUserByEmail(email);
      // Accounts without a password (Google-only) are checked against the dummy hash too, so the
      // response time does not reveal which kind of account an email belongs to.
      const hasPassword = user && user.pw_hash !== NO_PASSWORD;
      const ok = await verifyPassword(password, hasPassword ? user.pw_hash : await getDummyHash());
      if (!user || !ok) {
        logger.warn('login_failed', { userId: user?.id ?? null });
        fail(401, 'invalid_credentials', 'Wrong email or password');
      }
      await limiter.reset(emailKey);
      if (needsRehash(user.pw_hash, config.password)) {
        await db.execute({
          sql: 'UPDATE users SET pw_hash = ? WHERE id = ?',
          args: [await hashPassword(password, config.password), user.id],
        });
      }
      logger.info('login_succeeded', { userId: user.id });
      return { user, ...(await createSession(user.id, client)) };
    },

    logout: (sessionId) => db.execute({ sql: 'DELETE FROM sessions WHERE id = ?', args: [sessionId] }),

    async listSessions(userId, currentSessionId) {
      const { rows } = await db.execute({
        sql: `SELECT id, public_id, created_at, last_seen_at, expires_at, user_agent, ip
              FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC`,
        args: [userId, nowIso()],
      });
      return rows.map((s) => ({
        id: s.public_id,
        createdAt: s.created_at,
        lastSeenAt: s.last_seen_at,
        expiresAt: s.expires_at,
        userAgent: s.user_agent,
        ip: s.ip,
        current: s.id === currentSessionId,
      }));
    },

    async revokeSession(userId, publicId) {
      const result = await db.execute({
        sql: 'DELETE FROM sessions WHERE user_id = ? AND public_id = ?',
        args: [userId, publicId],
      });
      if (!result.rowsAffected) fail(404, 'not_found', 'Session not found');
    },

    revokeOtherSessions: (userId, currentSessionId) =>
      db.execute({ sql: 'DELETE FROM sessions WHERE user_id = ? AND id != ?', args: [userId, currentSessionId] }),

    async updateProfile(userId, { name }) {
      await db.execute({ sql: 'UPDATE users SET name = ? WHERE id = ?', args: [name, userId] });
      return (await db.execute({ sql: 'SELECT * FROM users WHERE id = ?', args: [userId] })).rows[0];
    },

    async changePassword(user, currentSessionId, { currentPassword, newPassword }) {
      await limitPasswordChecks(user.id);
      if (!(await verifyPassword(currentPassword, user.pw_hash))) {
        fail(403, 'invalid_credentials', 'Current password is incorrect');
      }
      if (newPassword.toLowerCase() === user.email)
        fail(400, 'validation_error', 'Password cannot be your email address');
      await db.batch(
        [
          {
            sql: 'UPDATE users SET pw_hash = ?, password_changed_at = ? WHERE id = ?',
            args: [await hashPassword(newPassword, config.password), nowIso(), user.id],
          },
          // A password change signs out every other device.
          { sql: 'DELETE FROM sessions WHERE user_id = ? AND id != ?', args: [user.id, currentSessionId] },
          { sql: 'DELETE FROM auth_tokens WHERE user_id = ?', args: [user.id] },
        ],
        'write',
      );
      logger.info('password_changed', { userId: user.id });
    },

    /** Always resolves the same way, whether or not the email has an account, so it cannot be used to probe. */
    async requestPasswordReset({ email }, client) {
      await limiter.enforce(`reset:ip:${client.ip}`, config.limits.resetPerIp);
      const perEmail = await limiter.hit(`reset:email:${email}`, config.limits.resetPerEmail);
      const user = await findUserByEmail(email);
      if (!user || !perEmail.allowed) return;
      const token = await issueToken(user.id, 'password_reset', RESET_TTL_MS);
      await mailer.send({
        kind: 'password_reset',
        to: user.email,
        subject: 'Reset your Draftboard password',
        text: `Hi ${user.name},\n\nSet a new password by opening this link (valid for 1 hour, single use):\n${linkFor('reset', token)}\n\nIf you did not ask for this, you can ignore this email.\n`,
      });
      logger.info('password_reset_requested', { userId: user.id });
    },

    async confirmPasswordReset({ token, password }) {
      const userId = await consumeToken(token, 'password_reset');
      if (!userId) fail(400, 'invalid_token', 'This reset link is invalid or has expired. Request a new one.');
      await db.batch(
        [
          {
            sql: 'UPDATE users SET pw_hash = ?, password_changed_at = ? WHERE id = ?',
            args: [await hashPassword(password, config.password), nowIso(), userId],
          },
          // Whoever knew the old password is signed out everywhere.
          { sql: 'DELETE FROM sessions WHERE user_id = ?', args: [userId] },
        ],
        'write',
      );
      logger.info('password_reset_completed', { userId });
    },

    async resendVerification(user) {
      if (user.email_verified_at) return;
      await limiter.enforce(`verify:user:${user.id}`, config.limits.verificationPerUser);
      await sendVerification(user);
    },

    async verifyEmail({ token }) {
      const userId = await consumeToken(token, 'email_verify');
      if (!userId) fail(400, 'invalid_token', 'This confirmation link is invalid or has expired.');
      await db.execute({
        sql: 'UPDATE users SET email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ?',
        args: [nowIso(), userId],
      });
      const user = (await db.execute({ sql: 'SELECT email FROM users WHERE id = ?', args: [userId] })).rows[0];
      await acceptInvitations(userId, user.email);
    },

    /** Deletes the account, the documents it owns and every trace of its access to other documents. */
    async deleteAccount(user, { password, confirmEmail }) {
      await limitPasswordChecks(user.id);
      if (user.pw_hash === NO_PASSWORD) {
        // Google-only accounts have no password to re-enter, so they confirm by typing their email.
        if ((confirmEmail || '').trim().toLowerCase() !== user.email) {
          fail(403, 'invalid_credentials', 'Type your email address exactly to confirm');
        }
      } else if (!(await verifyPassword(password || '', user.pw_hash))) {
        fail(403, 'invalid_credentials', 'Password is incorrect');
      }
      const owned = 'SELECT id FROM documents WHERE owner_id = ?';
      await db.batch(
        [
          ...deleteDocumentStatements(owned, [user.id]),
          { sql: 'DELETE FROM shares WHERE user_id = ?', args: [user.id] },
          { sql: 'DELETE FROM document_user_state WHERE user_id = ?', args: [user.id] },
          { sql: 'DELETE FROM invitations WHERE email = ?', args: [user.email] },
          // History written by this user in other people's documents is kept but no longer attributed.
          { sql: 'UPDATE invitations SET invited_by = NULL WHERE invited_by = ?', args: [user.id] },
          { sql: 'UPDATE document_versions SET created_by = NULL WHERE created_by = ?', args: [user.id] },
          { sql: 'UPDATE activity SET actor_id = NULL WHERE actor_id = ?', args: [user.id] },
          { sql: 'UPDATE documents SET updated_by = NULL WHERE updated_by = ?', args: [user.id] },
          { sql: 'DELETE FROM auth_tokens WHERE user_id = ?', args: [user.id] },
          { sql: 'DELETE FROM sessions WHERE user_id = ?', args: [user.id] },
          { sql: 'DELETE FROM users WHERE id = ?', args: [user.id] },
        ],
        'write',
      );
      logger.info('account_deleted', { userId: user.id });
    },
  };
}
