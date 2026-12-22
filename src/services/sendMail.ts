import nodemailer, { Transporter } from 'nodemailer';
import { env } from '../config/env';
import { logger } from '../observability/logger';

let transporter: Transporter | undefined;

function getTransporter(): Transporter | undefined {
  if (!env.SMTP_USER || !env.SMTP_PASS) return undefined;
  transporter ??= nodemailer.createTransport({
    service: 'gmail',
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
  });
  return transporter;
}

export const sendMail = async (email: string, subject: string, text: string): Promise<void> => {
  const mailer = getTransporter();
  if (!mailer) {
    if (env.NODE_ENV === 'production') {
      throw new Error('Email is not configured: set SMTP_USER and SMTP_PASS');
    }
    // Local development without SMTP: print the mail instead of sending it.
    logger.info(`[mail:dev] to=${email} subject="${subject}"\n${text}`);
    return;
  }
  await mailer.sendMail({ from: env.SMTP_USER, to: email, subject, text });
};
