/**
 * Outbound email behind one small interface: send({ to, subject, text }).
 *
 * - Production with RESEND_API_KEY + MAIL_FROM: delivered through the Resend HTTP API.
 * - Production without them: nothing is sent and a warning is logged (without the message body,
 *   because it contains a single-use link).
 * - Development: the message is printed to the log so reset links can be followed locally.
 * - Tests: pass `createMemoryMailer()` and read `outbox`.
 */
export function createMailer(config, logger) {
  const { resendApiKey, from } = config.mail;

  if (resendApiKey) {
    return {
      async send({ to, subject, text }) {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${resendApiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from, to, subject, text }),
        });
        if (!res.ok) logger.error('mail_send_failed', { status: res.status, subject });
        else logger.info('mail_sent', { subject });
      },
    };
  }

  if (config.isProd) {
    return {
      async send({ subject }) {
        logger.warn('mail_not_configured', { subject, hint: 'Set RESEND_API_KEY and MAIL_FROM to deliver email' });
      },
    };
  }

  return {
    async send({ to, subject, text }) {
      logger.info('mail_dev_preview', { to, subject, text });
    },
  };
}

export function createMemoryMailer() {
  const outbox = [];
  return { outbox, send: async (message) => void outbox.push(message) };
}
