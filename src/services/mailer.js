/**
 * Outbound email behind one small interface: send({ kind, to, subject, text }).
 * send() never throws: a mail outage must not fail the request that triggered it, and must not
 * make requests for existing accounts behave differently from requests for unknown ones.
 * Logs carry only the kind of message, never the subject, recipient or body.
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
      async send({ kind, to, subject, text }) {
        try {
          const res = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: { Authorization: `Bearer ${resendApiKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ from, to, subject, text }),
            signal: AbortSignal.timeout(8000),
          });
          if (!res.ok) logger.error('mail_send_failed', { kind, status: res.status });
          else logger.info('mail_sent', { kind });
        } catch (err) {
          logger.error('mail_send_failed', { kind, errorMessage: err.message });
        }
      },
    };
  }

  if (config.isProd) {
    return {
      async send({ kind }) {
        logger.warn('mail_not_configured', { kind, hint: 'Set RESEND_API_KEY and MAIL_FROM to deliver email' });
      },
    };
  }

  return {
    // Development only: prints the whole message, including its link, so flows can be followed locally.
    async send({ kind, to, subject, text }) {
      logger.info('mail_dev_preview', { kind, to, subject, text });
    },
  };
}

export function createMemoryMailer() {
  const outbox = [];
  return { outbox, send: async (message) => void outbox.push(message) };
}
