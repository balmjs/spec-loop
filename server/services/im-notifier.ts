/**
 * Global IM Bot Notification Engine (Dual-Runtime: Node.js + Cloudflare Workers)
 * Supports Slack, Discord, Telegram, Feishu/Lark, DingTalk, WeCom, and Generic JSON Webhook
 * with native rich formatting, Web Crypto HMAC-SHA256 signing, SSRF protection,
 * bilingual event rendering (en / zh-CN), and credential redaction.
 */

import type { DbAdapter } from '../adapters/db-adapter.js';
import type {
  ImLocale,
  ImProvider,
  NotificationEventType,
  ProjectImConfig,
  RedactedProjectImConfig,
  TaskStage,
} from '../types.js';
import { bytesToBase64 } from '../utils/crypto.js';

export const ALL_IM_EVENTS: NotificationEventType[] = [
  'prd_finalized',
  'design_ready',
  'submitted_to_qa',
  'qa_rejected',
  'qa_approved_for_release',
  'release_branch_ready',
  'release_triggered',
  'release_deployed',
];

export const VALID_IM_PROVIDERS = new Set<ImProvider>([
  'none',
  'slack',
  'discord',
  'telegram',
  'feishu',
  'dingtalk',
  'wecom',
  'generic',
]);

const VALID_IM_EVENTS = new Set<NotificationEventType>(ALL_IM_EVENTS);

export interface ImEventMeta {
  taskTitle?: string;
  actorName?: string;
  skipDesign?: boolean;
  branchSummary?: string;
  qaItemTitle?: string;
  testerNote?: string;
  branch?: string;
  commitSha?: string;
  provider?: string;
  releasedUrl?: string;
}

export interface ImDispatchMessage {
  eventType: NotificationEventType | 'test';
  projectId: string;
  projectName?: string;
  taskId?: string;
  targetStage?: TaskStage;
  fallbackTitle: string;
  fallbackContent: string;
  taskUrl?: string;
  releasedUrl?: string;
  meta?: ImEventMeta;
}

export interface ImWebhookSendResult {
  ok: boolean;
  status?: number;
  error?: string;
}

export function createDefaultImConfig(locale: ImLocale = 'en'): ProjectImConfig {
  return {
    provider: 'none',
    webhookUrl: '',
    botToken: '',
    chatId: '',
    topicId: '',
    signingSecret: '',
    locale,
    events: [...ALL_IM_EVENTS],
  };
}

export function inferProviderFromUrl(rawUrl?: string): ImProvider {
  const url = (rawUrl || '').trim().toLowerCase();
  if (!url) return 'none';
  if (url.includes('hooks.slack.com')) return 'slack';
  if (url.includes('discord.com/api/webhooks') || url.includes('discordapp.com/api/webhooks')) {
    return 'discord';
  }
  if (url.includes('api.telegram.org')) return 'telegram';
  if (url.includes('open.feishu.cn') || url.includes('open.larksuite.com')) return 'feishu';
  if (url.includes('oapi.dingtalk.com')) return 'dingtalk';
  if (url.includes('qyapi.weixin.qq.com')) return 'wecom';
  return 'generic';
}

export function normalizeImLocale(raw: unknown, fallback: ImLocale = 'en'): ImLocale {
  return raw === 'zh-CN' ? 'zh-CN' : raw === 'en' ? 'en' : fallback;
}

export function normalizeImEvents(raw: unknown): NotificationEventType[] {
  if (!Array.isArray(raw)) return [...ALL_IM_EVENTS];
  const filtered = raw.filter((item): item is NotificationEventType =>
    typeof item === 'string' && VALID_IM_EVENTS.has(item as NotificationEventType)
  );
  return Array.from(new Set(filtered));
}

export function sanitizeImConfig(
  raw: Record<string, any> | null | undefined,
  legacyWebhookUrl?: string | null
): ProjectImConfig {
  const input = raw && typeof raw === 'object' ? raw : {};
  const hasExplicitProvider =
    typeof input.provider === 'string' && VALID_IM_PROVIDERS.has(input.provider as ImProvider);

  const fallbackUrl = (legacyWebhookUrl || '').trim();
  const webhookUrl =
    typeof input.webhookUrl === 'string' ? input.webhookUrl.trim() : hasExplicitProvider ? '' : fallbackUrl;
  const botToken = typeof input.botToken === 'string' ? input.botToken.trim() : '';
  const chatId = typeof input.chatId === 'string' ? input.chatId.trim() : '';
  const topicId = typeof input.topicId === 'string' ? input.topicId.trim() : '';
  const signingSecret = typeof input.signingSecret === 'string' ? input.signingSecret.trim() : '';

  let provider: ImProvider = hasExplicitProvider
    ? (input.provider as ImProvider)
    : inferProviderFromUrl(webhookUrl);

  if (!hasExplicitProvider && !webhookUrl && botToken && chatId) {
    provider = 'telegram';
  }

  const locale = normalizeImLocale(
    input.locale,
    provider === 'feishu' || provider === 'dingtalk' || provider === 'wecom' ? 'zh-CN' : 'en'
  );
  const events = input.events !== undefined ? normalizeImEvents(input.events) : [...ALL_IM_EVENTS];

  return {
    provider,
    webhookUrl,
    botToken,
    chatId,
    topicId,
    signingSecret,
    locale,
    events,
  };
}

export function parseProjectImConfig(
  imConfigJson?: string | null,
  legacyImWebhookUrl?: string | null
): ProjectImConfig {
  let parsed: Record<string, any> | null = null;
  if (imConfigJson) {
    try {
      const obj = JSON.parse(imConfigJson);
      if (obj && typeof obj === 'object' && Object.keys(obj).length > 0) {
        parsed = obj as Record<string, any>;
      }
    } catch {
      parsed = null;
    }
  }
  return sanitizeImConfig(parsed, legacyImWebhookUrl);
}

export function isImConfigConfigured(config: ProjectImConfig): boolean {
  if (config.provider === 'none') return false;
  if (config.provider === 'telegram') {
    return Boolean(config.botToken && config.chatId);
  }
  return Boolean(config.webhookUrl);
}

export function redactImConfig(config: ProjectImConfig): RedactedProjectImConfig {
  return {
    provider: config.provider,
    configured: isImConfigConfigured(config),
    locale: config.locale,
    events: [...config.events],
  };
}

export async function ensureImConfigColumn(db: DbAdapter): Promise<void> {
  const cols = await db.all<{ name: string }>('PRAGMA table_info(projects)');
  if (!cols.some((c) => c.name === 'im_config_json')) {
    await db.exec("ALTER TABLE projects ADD COLUMN im_config_json TEXT NOT NULL DEFAULT '{}'");
    const rows = await db.all<{ id: string; im_webhook_url: string }>(
      "SELECT id, im_webhook_url FROM projects WHERE trim(COALESCE(im_webhook_url, '')) != ''"
    );
    for (const row of rows) {
      const migrated = sanitizeImConfig(null, row.im_webhook_url);
      await db.run('UPDATE projects SET im_config_json = ? WHERE id = ?', [
        JSON.stringify(migrated),
        row.id,
      ]);
    }
  }
}

export function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local & cloud metadata (AWS/GCP/Azure/Alibaba)
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // RFC 6598 CGNAT
  return false;
}

function isPrivateOrRestrictedHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!host) return true;

  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::' ||
    host === '::1' ||
    host === 'metadata' ||
    host === 'metadata.goog' ||
    host === 'metadata.google.internal' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa')
  ) {
    return true;
  }

  // Raw decimal integer IP bypass guard
  if (/^\d+$/.test(host)) return true;

  // Standard IPv4 literal
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    return isPrivateIpv4(host);
  }

  // IPv6 private/loopback/link-local & IPv4-mapped/translated IPv6
  if (host.includes(':')) {
    if (host.startsWith('::ffff:0:') || host.startsWith('64:ff9b:')) {
      return true;
    }
    if (host.startsWith('::ffff:')) {
      const mapped = host.slice('::ffff:'.length);
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(mapped)) {
        return isPrivateIpv4(mapped);
      }
      const hexParts = mapped.split(':');
      if (hexParts.length === 2 && /^[0-9a-f]{1,4}$/.test(hexParts[0]!) && /^[0-9a-f]{1,4}$/.test(hexParts[1]!)) {
        const hi = parseInt(hexParts[0]!, 16);
        const lo = parseInt(hexParts[1]!, 16);
        const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
        return isPrivateIpv4(ipv4);
      }
    }
    if (
      host === '::' ||
      host === '::1' ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      /^fe[89ab]/.test(host)
    ) {
      return true;
    }
  }

  return false;
}

export function validateOutboundWebhookUrl(
  raw: string,
  allowPrivateWebhooks = false
): { ok: true; url: string } | { ok: false; error: string } {
  const url = (raw || '').trim();
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, error: 'Invalid webhook URL (must start with http:// or https://)' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: 'Invalid webhook URL (only http:// and https:// are allowed)' };
  }

  if (!allowPrivateWebhooks && isPrivateOrRestrictedHost(parsed.hostname)) {
    return {
      ok: false,
      error:
        'Blocked private, loopback, or cloud-metadata webhook target (SSRF protection). Set ALLOW_PRIVATE_WEBHOOKS=true for intranet self-hosting.',
    };
  }

  return { ok: true, url };
}

export function validateImConfig(
  config: ProjectImConfig,
  allowPrivateWebhooks = false
): { ok: true } | { ok: false; error: string } {
  if (config.provider === 'none') return { ok: true };

  if (config.provider === 'telegram') {
    if (!config.botToken || !/^[A-Za-z0-9:_-]{10,200}$/.test(config.botToken) || !config.botToken.includes(':')) {
      return { ok: false, error: 'Invalid Telegram Bot Token format (expected <id>:<secret>)' };
    }
    if (!config.chatId || !/^-?[A-Za-z0-9_@.-]{2,128}$/.test(config.chatId)) {
      return { ok: false, error: 'Invalid Telegram Chat ID (expected numeric group ID like -100... or @channel)' };
    }
    if (config.topicId && !/^\d{1,12}$/.test(config.topicId)) {
      return { ok: false, error: 'Invalid Telegram Topic ID (must be a positive integer message_thread_id)' };
    }
    return { ok: true };
  }

  const check = validateOutboundWebhookUrl(config.webhookUrl, allowPrivateWebhooks);
  if (!check.ok) return check;
  return { ok: true };
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function hmacSha256Bytes(keyStr: string, messageStr: string): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(keyStr),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(messageStr));
  return new Uint8Array(sig);
}

export async function signFeishuWebhook(timestampSeconds: string, secret: string): Promise<string> {
  // Per Feishu/Lark Custom Bot official spec: HMAC-SHA256 with key = `${timestamp}\n${secret}`, data = ""
  const sig = await hmacSha256Bytes(`${timestampSeconds}\n${secret}`, '');
  return bytesToBase64(sig);
}

export async function signDingTalkWebhook(timestampMs: string, secret: string): Promise<string> {
  // Per DingTalk Custom Bot official spec: HMAC-SHA256 with key = secret, data = `${timestamp}\n${secret}`
  const sig = await hmacSha256Bytes(secret, `${timestampMs}\n${secret}`);
  return encodeURIComponent(bytesToBase64(sig));
}

export async function signGenericWebhook(
  timestampSeconds: string,
  secret: string,
  rawBody: string
): Promise<string> {
  const sig = await hmacSha256Bytes(secret, `${timestampSeconds}.${rawBody}`);
  return `sha256=${bytesToHex(sig)}`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderLocalizedImCopy(
  locale: ImLocale,
  msg: ImDispatchMessage
): { title: string; content: string; actionLabel: string; liveLabel: string } {
  const isZh = locale === 'zh-CN';
  const actionLabel = isZh ? '在 SpecLoop 中查看任务' : 'Open Task in SpecLoop';
  const liveLabel = isZh ? '访问线上地址' : 'Open Live Site';
  const m = msg.meta || {};
  const taskTitle = m.taskTitle || '';
  const actor = m.actorName || (isZh ? '成员' : 'A teammate');
  const liveUrl = msg.releasedUrl || m.releasedUrl || '';

  if (msg.eventType === 'test') {
    const proj = msg.projectName || msg.projectId;
    return isZh
      ? {
          title: `Webhook 连通性测试 · ${proj}`,
          content: `由 ${actor} 发起测试。后续该项目的角色流转通知将按配置推送到此群。`,
          actionLabel,
          liveLabel,
        }
      : {
          title: `Webhook Test · ${proj}`,
          content: `Triggered by ${actor}. Subscribed workflow notifications from this project will deliver here.`,
          actionLabel,
          liveLabel,
        };
  }

  if (!taskTitle) {
    return { title: msg.fallbackTitle, content: msg.fallbackContent, actionLabel, liveLabel };
  }

  switch (msg.eventType) {
    case 'prd_finalized':
      return isZh
        ? {
            title: `📝 需求已定稿：${taskTitle}`,
            content: m.skipDesign
              ? `${actor} 已完成 PRD 定稿（跳过设计阶段），请开发同学立即同步 specs/ 开始开发。`
              : `${actor} 已完成 PRD 定稿，请 UI 设计师上传/同步设计稿并完成规范绑定。`,
            actionLabel,
            liveLabel,
          }
        : {
            title: `📝 PRD Finalized: ${taskTitle}`,
            content: m.skipDesign
              ? `${actor} finalized the PRD (Design skipped). Developers can sync specs/ and start implementation.`
              : `${actor} finalized the PRD. UI designers can now attach design artboards and spec annotations.`,
            actionLabel,
            liveLabel,
          };

    case 'design_ready':
      return isZh
        ? {
            title: `🎨 设计资源已就绪：${taskTitle}`,
            content: `${actor} 已完成设计稿与视觉规范绑定，请开发同学同步 specs/ 开始开发。`,
            actionLabel,
            liveLabel,
          }
        : {
            title: `🎨 Design Ready: ${taskTitle}`,
            content: `${actor} finished attaching design artboards and specs. Developers can now sync specs/ and start coding.`,
            actionLabel,
            liveLabel,
          };

    case 'submitted_to_qa':
      return isZh
        ? {
            title: `🧪 待测试验收：${taskTitle}`,
            content: `开发 ${actor} 已提交分支${m.branchSummary ? ` ${m.branchSummary}` : ''}，请 QA 生成或核对测试清单并开始验收。`,
            actionLabel,
            liveLabel,
          }
        : {
            title: `🧪 Ready for QA: ${taskTitle}`,
            content: `${actor} submitted code for verification${m.branchSummary ? ` (${m.branchSummary})` : ''}. QA can now review and run the checklist.`,
            actionLabel,
            liveLabel,
          };

    case 'qa_rejected':
      return isZh
        ? {
            title: `🔴 测试打回：${taskTitle}`,
            content: `${actor} 标记「${m.qaItemTitle || '检验项'}」未通过${m.testerNote ? `：${m.testerNote}` : ''}，请查看截图修复后复测。`,
            actionLabel,
            liveLabel,
          }
        : {
            title: `🔴 QA Rejected: ${taskTitle}`,
            content: `${actor} marked "${m.qaItemTitle || 'Checklist item'}" as failed${m.testerNote ? `: ${m.testerNote}` : ''}. Please inspect the evidence and re-submit.`,
            actionLabel,
            liveLabel,
          };

    case 'qa_approved_for_release':
      return isZh
        ? {
            title: `🚀 测试 100% 通过·准予发布：${taskTitle}`,
            content: `测试 ${actor} 已全部验收通过！请开发在本地将代码推送至发布分支${m.branchSummary ? `（${m.branchSummary}）` : ''}触发上线。`,
            actionLabel,
            liveLabel,
          }
        : {
            title: `🚀 QA Approved for Release: ${taskTitle}`,
            content: `${actor} signed off 100% of QA checks! Developers can now merge & push${m.branchSummary ? ` (${m.branchSummary})` : ''} to trigger deployment.`,
            actionLabel,
            liveLabel,
          };

    case 'release_branch_ready':
      return isZh
        ? {
            title: `📦 正式发布分支已备齐·待确认发版：${taskTitle}`,
            content: `开发 ${actor} 已将正式代码分支更新完毕${m.branchSummary ? `（${m.branchSummary}）` : ''}，请 PM / QA 在 Stage 5 复核后点击最终发布按钮。`,
            actionLabel,
            liveLabel,
          }
        : {
            title: `📦 Release Branch Ready · Awaiting Final Launch: ${taskTitle}`,
            content: `${actor} prepared the target release branch${m.branchSummary ? ` (${m.branchSummary})` : ''}. PM / QA can now review Stage 5 and trigger the final release.`,
            actionLabel,
            liveLabel,
          };

    case 'release_triggered':
      return isZh
        ? {
            title: `⚡ 已触发自动发布部署：${taskTitle}`,
            content: `${actor} 已在 Stage 5 二次确认并触发自动部署${m.branchSummary ? `（${m.branchSummary}）` : ''}，正在等待服务器/CI 回执生效。`,
            actionLabel,
            liveLabel,
          }
        : {
            title: `⚡ Auto-Release Triggered: ${taskTitle}`,
            content: `${actor} confirmed and triggered automated deployment${m.branchSummary ? ` (${m.branchSummary})` : ''}. Waiting for server/CI callback.`,
            actionLabel,
            liveLabel,
          };

    case 'release_deployed':
      return isZh
        ? {
            title: `🎉 已发布上线：${taskTitle}`,
            content: m.provider
              ? `分支 ${m.branch || 'release'} (Commit ${(m.commitSha || 'latest').slice(0, 8)}) 已通过 ${m.provider} 完成自动发布${liveUrl ? `：${liveUrl}` : ''}。`
              : `${actor} 已确认发布分支上线生效${liveUrl ? `：${liveUrl}` : ''}。`,
            actionLabel,
            liveLabel,
          }
        : {
            title: `🎉 Released to Production: ${taskTitle}`,
            content: m.provider
              ? `Branch ${m.branch || 'release'} (commit ${(m.commitSha || 'latest').slice(0, 8)}) deployed via ${m.provider}${liveUrl ? `: ${liveUrl}` : ''}.`
              : `${actor} confirmed production release${liveUrl ? `: ${liveUrl}` : ''}.`,
            actionLabel,
            liveLabel,
          };

    case 'spec_changed_in_flight':
    case 'stage_returned':
    case 'task_comment':
    case 'task_lifecycle_changed':
    default:
      return {
        title: msg.fallbackTitle,
        content: msg.fallbackContent,
        actionLabel,
        liveLabel,
      };
  }
}

const DISCORD_COLORS: Record<NotificationEventType | 'test', number> = {
  prd_finalized: 0x6366f1, // indigo
  design_ready: 0x8b5cf6, // violet
  submitted_to_qa: 0xf59e0b, // amber
  qa_rejected: 0xef4444, // red
  qa_approved_for_release: 0x0ea5e9, // sky
  release_branch_ready: 0x14b8a6, // teal
  release_triggered: 0x6366f1, // indigo
  release_deployed: 0x10b981, // emerald
  spec_changed_in_flight: 0xf59e0b, // amber
  stage_returned: 0xef4444, // red
  task_comment: 0x6366f1, // indigo
  task_lifecycle_changed: 0x64748b, // slate
  test: 0x4f46e5, // brand indigo
};

const FEISHU_TEMPLATES: Record<NotificationEventType | 'test', string> = {
  prd_finalized: 'indigo',
  design_ready: 'purple',
  submitted_to_qa: 'orange',
  qa_rejected: 'red',
  qa_approved_for_release: 'turquoise',
  release_branch_ready: 'wathet',
  release_triggered: 'indigo',
  release_deployed: 'green',
  spec_changed_in_flight: 'orange',
  stage_returned: 'red',
  task_comment: 'indigo',
  task_lifecycle_changed: 'grey',
  test: 'blue',
};

export interface BuiltImRequest {
  url: string;
  headers: Record<string, string>;
  rawBody: string;
  bodyObj: Record<string, any>;
}

export async function buildImWebhookRequest(
  config: ProjectImConfig,
  msg: ImDispatchMessage,
  nowMs = Date.now()
): Promise<BuiltImRequest> {
  const copy = renderLocalizedImCopy(config.locale, msg);
  const brandedTitle = copy.title.includes('SpecLoop') ? copy.title : `[SpecLoop] ${copy.title}`;
  const taskUrl = (msg.taskUrl || '').trim();
  const releasedUrl = (msg.releasedUrl || msg.meta?.releasedUrl || '').trim();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };

  if (config.provider === 'slack') {
    const linkLines: string[] = [];
    if (taskUrl) linkLines.push(`<${taskUrl}|${copy.actionLabel}>`);
    if (releasedUrl) linkLines.push(`<${releasedUrl}|${copy.liveLabel}>`);
    const bodyMd = linkLines.length ? `${copy.content}\n\n${linkLines.join('  ·  ')}` : copy.content;
    const bodyObj = {
      text: `${brandedTitle}\n${copy.content}${taskUrl ? `\n${taskUrl}` : ''}`,
      blocks: [
        {
          type: 'header',
          text: { type: 'plain_text', text: brandedTitle.slice(0, 150), emoji: true },
        },
        {
          type: 'section',
          text: { type: 'mrkdwn', text: bodyMd },
        },
        {
          type: 'context',
          elements: [{ type: 'mrkdwn', text: `SpecLoop · \`${msg.eventType}\`` }],
        },
      ],
    };
    return { url: config.webhookUrl, headers, bodyObj, rawBody: JSON.stringify(bodyObj) };
  }

  if (config.provider === 'discord') {
    const descLines = [copy.content];
    if (releasedUrl) descLines.push(`\n🌐 [${copy.liveLabel}](${releasedUrl})`);
    if (taskUrl) descLines.push(`🔗 [${copy.actionLabel}](${taskUrl})`);
    const embed: Record<string, any> = {
      title: brandedTitle.slice(0, 256),
      description: descLines.join('\n').slice(0, 4096),
      color: DISCORD_COLORS[msg.eventType] ?? 0x4f46e5,
      footer: { text: `SpecLoop · ${msg.eventType}` },
      timestamp: new Date(nowMs).toISOString(),
    };
    if (taskUrl) embed.url = taskUrl;
    const bodyObj = { embeds: [embed] };
    return { url: config.webhookUrl, headers, bodyObj, rawBody: JSON.stringify(bodyObj) };
  }

  if (config.provider === 'telegram') {
    const htmlParts = [`<b>${escapeHtml(brandedTitle)}</b>`, escapeHtml(copy.content)];
    const htmlLinks: string[] = [];
    if (taskUrl) htmlLinks.push(`<a href="${escapeHtml(taskUrl)}">${escapeHtml(copy.actionLabel)}</a>`);
    if (releasedUrl) htmlLinks.push(`<a href="${escapeHtml(releasedUrl)}">${escapeHtml(copy.liveLabel)}</a>`);
    if (htmlLinks.length) htmlParts.push(htmlLinks.join(' · '));

    const bodyObj: Record<string, any> = {
      chat_id: config.chatId,
      text: htmlParts.join('\n\n'),
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    };
    if (config.topicId) {
      bodyObj.message_thread_id = Number(config.topicId);
    }
    const url = `https://api.telegram.org/bot${config.botToken}/sendMessage`;
    return { url, headers, bodyObj, rawBody: JSON.stringify(bodyObj) };
  }

  if (config.provider === 'feishu') {
    const elements: Array<Record<string, any>> = [
      {
        tag: 'markdown',
        content: copy.content,
      },
    ];
    const actions: Array<Record<string, any>> = [];
    if (taskUrl) {
      actions.push({
        tag: 'button',
        text: { tag: 'plain_text', content: copy.actionLabel },
        type: 'primary',
        url: taskUrl,
      });
    }
    if (releasedUrl) {
      actions.push({
        tag: 'button',
        text: { tag: 'plain_text', content: copy.liveLabel },
        type: 'default',
        url: releasedUrl,
      });
    }
    if (actions.length > 0) {
      elements.push({ tag: 'action', actions });
    }

    const bodyObj: Record<string, any> = {
      msg_type: 'interactive',
      card: {
        config: { wide_screen_mode: true },
        header: {
          title: { tag: 'plain_text', content: brandedTitle },
          template: FEISHU_TEMPLATES[msg.eventType] || 'blue',
        },
        elements,
      },
    };

    if (config.signingSecret) {
      const ts = String(Math.floor(nowMs / 1000));
      bodyObj.timestamp = ts;
      bodyObj.sign = await signFeishuWebhook(ts, config.signingSecret);
    }

    return { url: config.webhookUrl, headers, bodyObj, rawBody: JSON.stringify(bodyObj) };
  }

  if (config.provider === 'dingtalk') {
    const mdLines = [`### ${brandedTitle}`, '', copy.content];
    const links: string[] = [];
    if (taskUrl) links.push(`[${copy.actionLabel}](${taskUrl})`);
    if (releasedUrl) links.push(`[${copy.liveLabel}](${releasedUrl})`);
    if (links.length) mdLines.push('', links.join(' · '));

    const bodyObj = {
      msgtype: 'markdown',
      markdown: {
        title: brandedTitle,
        text: mdLines.join('\n'),
      },
    };

    let targetUrl = config.webhookUrl;
    if (config.signingSecret) {
      const tsMs = String(nowMs);
      const sign = await signDingTalkWebhook(tsMs, config.signingSecret);
      const sep = targetUrl.includes('?') ? '&' : '?';
      targetUrl = `${targetUrl}${sep}timestamp=${tsMs}&sign=${sign}`;
    }

    return { url: targetUrl, headers, bodyObj, rawBody: JSON.stringify(bodyObj) };
  }

  if (config.provider === 'wecom') {
    const lines = [`**${brandedTitle}**`, `> ${copy.content}`];
    if (taskUrl) lines.push(`[${copy.actionLabel}](${taskUrl})`);
    if (releasedUrl) lines.push(`[${copy.liveLabel}](${releasedUrl})`);
    const bodyObj = {
      msgtype: 'markdown',
      markdown: { content: lines.join('\n') },
    };
    return { url: config.webhookUrl, headers, bodyObj, rawBody: JSON.stringify(bodyObj) };
  }

  // Generic JSON webhook (n8n, Zapier, Make, ServerChan, WhatsApp/Teams relays, custom webhooks)
  const bodyObj: Record<string, any> = {
    source: 'specloop',
    eventType: msg.eventType,
    projectId: msg.projectId,
    taskId: msg.taskId || null,
    stage: msg.targetStage || null,
    locale: config.locale,
    title: brandedTitle,
    content: copy.content,
    taskUrl: taskUrl || null,
    releasedUrl: releasedUrl || null,
    text: `${brandedTitle}\n${copy.content}${taskUrl ? `\n${taskUrl}` : ''}`,
    timestamp: new Date(nowMs).toISOString(),
  };
  const rawBody = JSON.stringify(bodyObj);
  headers['X-SpecLoop-Event'] = msg.eventType;
  if (config.signingSecret) {
    const ts = String(Math.floor(nowMs / 1000));
    headers['X-SpecLoop-Timestamp'] = ts;
    headers['X-SpecLoop-Signature-256'] = await signGenericWebhook(ts, config.signingSecret, rawBody);
  }
  return { url: config.webhookUrl, headers, bodyObj, rawBody };
}

export async function sendImNotification(
  config: ProjectImConfig,
  msg: ImDispatchMessage,
  options?: { allowPrivateWebhooks?: boolean; bypassEventFilter?: boolean }
): Promise<ImWebhookSendResult> {
  if (config.provider === 'none') {
    return { ok: false, error: 'IM notifications are disabled for this project' };
  }

  if (
    !options?.bypassEventFilter &&
    msg.eventType !== 'test' &&
    !config.events.includes(msg.eventType)
  ) {
    return { ok: true };
  }

  const valid = validateImConfig(config, options?.allowPrivateWebhooks ?? false);
  if (!valid.ok) {
    return { ok: false, error: valid.error };
  }

  const built = await buildImWebhookRequest(config, msg);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const resp = await fetch(built.url, {
      method: 'POST',
      headers: built.headers,
      body: built.rawBody,
      redirect: 'error',
      signal: controller.signal,
    });

    // Discord returns 204 No Content; Slack returns plain text "ok"
    const rawText = resp.status === 204 ? '' : await resp.text().catch(() => '');
    if (!resp.ok) {
      let detail = rawText.slice(0, 200);
      if (rawText) {
        try {
          const errJson = JSON.parse(rawText) as Record<string, any>;
          if (errJson.description) detail = String(errJson.description);
          else if (errJson.message) detail = String(errJson.message);
          else if (errJson.errmsg) detail = String(errJson.errmsg);
        } catch {
          // keep plain text snippet
        }
      }
      return {
        ok: false,
        status: resp.status,
        error: `HTTP ${resp.status}${detail ? `: ${detail}` : ''}`,
      };
    }

    // Parse JSON bot-level errors on HTTP 200 (Telegram ok:false, Feishu code/StatusCode, DingTalk/WeCom errcode)
    if (rawText) {
      try {
        const json = JSON.parse(rawText) as Record<string, any>;
        if (config.provider === 'telegram' && json.ok === false) {
          return {
            ok: false,
            status: resp.status,
            error: `Telegram API error (${json.error_code || 'unknown'}): ${json.description || 'rejected'}`,
          };
        }
        if (typeof json.errcode === 'number' && json.errcode !== 0) {
          return {
            ok: false,
            status: resp.status,
            error: `Bot rejected message (errcode ${json.errcode}: ${json.errmsg || 'unknown error'})`,
          };
        }
        if (typeof json.code === 'number' && json.code !== 0) {
          return {
            ok: false,
            status: resp.status,
            error: `Bot rejected message (code ${json.code}: ${json.msg || 'unknown error'})`,
          };
        }
        if (typeof json.StatusCode === 'number' && json.StatusCode !== 0) {
          return {
            ok: false,
            status: resp.status,
            error: `Bot rejected message (StatusCode ${json.StatusCode}: ${json.StatusMessage || 'unknown error'})`,
          };
        }
      } catch {
        // Plain-text 2xx (e.g. Slack "ok") is valid
      }
    }

    return { ok: true, status: resp.status };
  } catch (err: any) {
    return {
      ok: false,
      error: err?.name === 'AbortError' ? 'Webhook request timed out (8s)' : err?.message || String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}
