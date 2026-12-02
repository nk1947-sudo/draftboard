import nodemailer from 'nodemailer';

/**
 * Outbound email behind one small interface: send({ kind, to, subject, text }).
 * send() never throws: a mail outage must not fail the request that triggered it, and must not
 * make requests for existing accounts behave differently from requests for unknown ones.
 * Logs carry only the kind of message, never the subject, recipient or body.
 *
 * Transports, first match wins:
 * - SMTP_USER + SMTP_PASS: delivered over SMTP (Gmail with an app password by default).
 * - RESEND_API_KEY + MAIL_FROM: delivered through the Resend HTTP API.
 * - Production without either: nothing is sent and a warning is logged.
 * - Development: the message is printed to the log so reset links can be followed locally.
 * - Tests: pass `createMemoryMailer()` and read `outbox`.
 */
export function createMailer(config, logger) {
  const { resendApiKey, smtp, from } = config.mail;

  const safely = (deliver) => ({
    async send(message) {
      try {
        await deliver(message);
        logger.info('mail_sent', { kind: message.kind });
      } catch (err) {
        logger.error('mail_send_failed', { kind: message.kind, errorMessage: err.message });
      }
    },
  });

  if (smtp) {
    const transport = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.port === 465,
      // On other ports the connection starts plain and must upgrade, or credentials would go out unencrypted.
      requireTLS: smtp.port !== 465,
      auth: { user: smtp.user, pass: smtp.pass },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 10_000,
    });
    return safely(({ to, subject, text }) => transport.sendMail({ from, to, subject, text }));
  }

  if (resendApiKey) {
    return safely(async ({ to, subject, text }) => {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${resendApiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to, subject, text }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error(`Resend answered ${res.status}`);
    });
  }

  if (config.isProd) {
    return {
      async send({ kind }) {
        logger.warn('mail_not_configured', {
          kind,
          hint: 'Set SMTP_USER and SMTP_PASS (or RESEND_API_KEY) to send email',
        });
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
