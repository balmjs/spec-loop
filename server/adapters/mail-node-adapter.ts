/**
 * Node.js / Docker Mail Adapter (adds optional Intranet SMTP fallback via nodemailer for air-gapped login OTPs)
 */

import nodemailer from 'nodemailer';
import type { AppConfig } from '../types.js';
import {
  buildLoginEmailContent,
  createAuthMailAdapter,
  type AuthEmailPayload,
  type AuthMailAdapter,
  type AuthMailResult,
} from './mail-adapter.js';

export function createNodeAuthMailAdapter(config: AppConfig): AuthMailAdapter {
  const baseAdapter = createAuthMailAdapter(config);

  return {
    async sendLoginChallenge(payload: AuthEmailPayload): Promise<AuthMailResult> {
      const shouldUseSmtp =
        (config.mailProvider === 'smtp' && Boolean(config.smtpHost)) ||
        (config.mailProvider === 'auto' && !config.resendApiKey && Boolean(config.smtpHost));

      if (shouldUseSmtp) {
        const { subject, html, text } = buildLoginEmailContent(payload);
        const transporter = nodemailer.createTransport({
          host: config.smtpHost,
          port: config.smtpPort,
          secure: config.smtpSecure,
          auth: config.smtpUser ? { user: config.smtpUser, pass: config.smtpPass } : undefined,
        });
        const info = await transporter.sendMail({
          from: config.authEmailFrom,
          to: payload.to,
          subject,
          html,
          text,
        });
        return { provider: 'smtp', messageId: info.messageId };
      }

      return baseAdapter.sendLoginChallenge(payload);
    },
  };
}
