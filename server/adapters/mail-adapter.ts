/**
 * Dual-Runtime Passwordless Auth Mail Adapter (Workers-pure: Resend HTTPS API & Console)
 * Dedicated strictly to sending 6-digit OTP + Magic Link authentication emails.
 */

import type { AppConfig } from '../types.js';

export interface AuthEmailPayload {
  to: string;
  otpCode: string;
  magicLinkUrl: string;
  ttlMinutes: number;
}

export interface AuthMailResult {
  provider: 'resend' | 'smtp' | 'console';
  messageId?: string;
  devOtpCode?: string;
}

export interface AuthMailAdapter {
  sendLoginChallenge(payload: AuthEmailPayload): Promise<AuthMailResult>;
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildLoginEmailContent(payload: AuthEmailPayload): {
  subject: string;
  html: string;
  text: string;
} {
  const safeOtp = escapeHtml(payload.otpCode);
  const safeUrl = escapeHtml(payload.magicLinkUrl);
  const subject = `[SpecLoop] 您的登录验证码：${payload.otpCode}`;
  const text = `您的 SpecLoop 无密码登录验证码为：${payload.otpCode}（${payload.ttlMinutes} 分钟内有效）。一键登录链接：${payload.magicLinkUrl}`;
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<body style="margin:0;padding:24px;background:#f4f6fb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#1e293b;">
  <div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:16px;padding:32px;border:1px solid #e2e8f0;box-shadow:0 4px 20px rgba(15,23,42,0.06);">
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px;">
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="32" height="32" fill="none" style="display:block;flex-shrink:0;">
        <rect x="1" y="1" width="62" height="62" rx="16" fill="#1e1b4b" />
        <path d="M27.4 38.5H9.5L24.5 12.5L39.5 38.5H36.6" stroke="#e0e7ff" stroke-width="4.6" stroke-linecap="round" stroke-linejoin="round" />
        <path d="M36.6 25.5H54.5L39.5 51.5L24.5 25.5H27.4" stroke="#22d3ee" stroke-width="4.6" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
      <span style="font-size:16px;font-weight:800;letter-spacing:-0.02em;color:#0f172a;">SpecLoop</span>
    </div>
    <h1 style="margin:0 0 12px;font-size:20px;color:#0f172a;">无密码登录验证码</h1>
    <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#475569;">
      您正在通过无密码方式登录 SpecLoop。请在原浏览器中输入以下 6 位验证码，或直接点击下方按钮一键登录（${payload.ttlMinutes} 分钟内有效）：
    </p>
    <div style="background:#f8fafc;border:1px dashed #cbd5e1;border-radius:12px;padding:18px;text-align:center;margin-bottom:22px;">
      <span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:32px;font-weight:800;letter-spacing:10px;color:#1e1b4b;">${safeOtp}</span>
    </div>
    <div style="text-align:center;margin-bottom:24px;">
      <a href="${safeUrl}" style="display:inline-block;background:#4f46e5;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;padding:12px 28px;border-radius:10px;">
        一键登录 SpecLoop
      </a>
    </div>
    <p style="margin:0;font-size:12px;color:#94a3b8;line-height:1.5;">
      如果非本人操作请忽略本邮件。在企业微信或手机端查看邮件时，建议直接将上方 6 位数字输入电脑浏览器即可完成登录。
    </p>
  </div>
</body>
</html>`;
  return { subject, html, text };
}

export function createAuthMailAdapter(config: AppConfig): AuthMailAdapter {
  return {
    async sendLoginChallenge(payload: AuthEmailPayload): Promise<AuthMailResult> {
      const { subject, html, text } = buildLoginEmailContent(payload);
      const useResend =
        config.mailProvider === 'resend' ||
        (config.mailProvider === 'auto' && Boolean(config.resendApiKey));

      if (useResend && config.resendApiKey) {
        const resp = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.resendApiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: config.authEmailFrom,
            to: [payload.to],
            subject,
            html,
            text,
          }),
        });
        if (!resp.ok) {
          const errText = await resp.text();
          throw new Error(`Resend 邮件发送失败 (HTTP ${resp.status}): ${errText}`);
        }
        const data = (await resp.json()) as { id?: string };
        return { provider: 'resend', messageId: data.id };
      }

      console.log('');
      console.log('====================================================');
      console.log(`📧 [SpecLoop DEV AUTH] To: ${payload.to}`);
      console.log(`🔑 6位验证码 (OTP): ${payload.otpCode}`);
      console.log(`🔗 Magic Link: ${payload.magicLinkUrl}`);
      console.log('====================================================');
      console.log('');

      return {
        provider: 'console',
        devOtpCode:
          config.runtime !== 'cloudflare' && config.nodeEnv !== 'production'
            ? payload.otpCode
            : undefined,
      };
    },
  };
}
