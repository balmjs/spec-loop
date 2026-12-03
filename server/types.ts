import type { DbAdapter } from './adapters/db-adapter.js';
import type { StorageAdapter } from './adapters/storage-adapter.js';
import type { AuthMailAdapter } from './adapters/mail-adapter.js';
import type { SpecLoopServerPlugin } from './plugin/types.js';

export type RuntimeKind = 'node' | 'cloudflare';
export type ProjectRole = 'owner' | 'pm' | 'designer' | 'dev' | 'qa';
export type PromptStageKey = 'pm' | 'design' | 'dev' | 'qa';
export interface ProjectStagePrompts {
  pm: string;
  design: string;
  dev: string;
  qa: string;
}
export type WorkflowMode = 'agile' | 'compliance';
export type ProjectCreationPolicy = 'members' | 'admins_only';
export type TaskLifecycleStatus = 'active' | 'on_hold' | 'cancelled' | 'rolled_back';
export type TaskType = 'feature' | 'bugfix' | 'hotfix';
export type TaskPriority = 'P0' | 'P1' | 'P2';
export type TaskStage =
  | 'pm_draft'
  | 'design_review'
  | 'dev_coding'
  | 'qa_testing'
  | 'ready_to_release'
  | 'released';

export type NotificationEventType =
  | 'prd_finalized'
  | 'design_ready'
  | 'submitted_to_qa'
  | 'qa_rejected'
  | 'qa_approved_for_release'
  | 'release_branch_ready'
  | 'release_triggered'
  | 'release_deployed'
  | 'spec_changed_in_flight'
  | 'stage_returned'
  | 'task_comment'
  | 'task_lifecycle_changed';

export type NotificationCategory = 'action' | 'fyi';

export interface NotificationMeta {
  taskTitle?: string;
  actorName?: string;
  skipDesign?: boolean;
  branchSummary?: string;
  previewUrls?: string[];
  qaItemTitle?: string;
  qaPriority?: 'P0' | 'P1' | 'P2';
  testerNote?: string;
  failCount?: number;
  failTitles?: string[];
  designUpdatedInFlight?: boolean;
  artboardCount?: number;
  platform?: string;
  branch?: string;
  commitSha?: string;
  provider?: string;
  releasedUrl?: string;
  audienceRole?: 'designer' | 'pm' | 'dev' | 'qa' | 'owner' | 'all';
  specType?: 'prd' | 'api';
  specVersion?: number;
  changedSections?: string[];
  staleMarkedCount?: number;
  fromStage?: TaskStage;
  toStage?: TaskStage;
  returnReason?: string;
  qaRound?: number;
  commentPreview?: string;
  lifecycleStatus?: TaskLifecycleStatus;
  lifecycleReason?: string;
}

export type ImProvider =
  | 'none'
  | 'slack'
  | 'discord'
  | 'telegram'
  | 'feishu'
  | 'dingtalk'
  | 'wecom'
  | 'generic';

export type ImLocale = 'en' | 'zh-CN';

export interface ProjectImConfig {
  provider: ImProvider;
  webhookUrl: string;
  botToken: string;
  chatId: string;
  topicId: string;
  signingSecret: string;
  locale: ImLocale;
  events: NotificationEventType[];
}

export interface RedactedProjectImConfig {
  provider: ImProvider;
  configured: boolean;
  locale: ImLocale;
  events: NotificationEventType[];
}

export type DeployTriggerProvider =
  | 'none'
  | 'generic'
  | 'gitlab_trigger'
  | 'github_workflow'
  | 'github_dispatch';

export type TaskRepoReleaseState =
  | 'testing'
  | 'approved_waiting_push'
  | 'branch_ready'
  | 'deploying'
  | 'released';

export interface ProjectDeployTriggerConfig {
  provider: DeployTriggerProvider;
  webhookUrl: string;
  authHeaderName: string;
  authToken: string;
  signingSecret: string;
  gitlabProjectId: string;
  githubOwner: string;
  githubRepo: string;
  githubWorkflowId: string;
  githubEventType: string;
  defaultBranch: string;
}

export interface RedactedProjectDeployTriggerConfig {
  provider: DeployTriggerProvider;
  configured: boolean;
  targetSummary: string;
  defaultBranch: string;
}

export interface ProjectPluginFlags {
  badgeTag?: string;
  canSendOutboundIm: boolean;
  excludeFromGlobalWebhook: boolean;
  pluginMeta?: Record<string, unknown>;
}

export interface AppConfig {
  runtime: RuntimeKind;
  nodeEnv: string;
  port: number;
  dataDir: string;
  appBaseUrl: string;
  authJwtSecret: string;
  authEmailFrom: string;
  authAllowedEmails: string[];
  adminGrants: string[];
  projectCreationPolicy: ProjectCreationPolicy;
  authOtpTtlSeconds: number;
  authSessionTtlDays: number;
  notificationPollEnabled: boolean;
  notificationPollIntervalSeconds: number;
  allowPrivateWebhooks: boolean;
  globalReleaseWebhookSecret: string;
  mailProvider: 'auto' | 'resend' | 'smtp' | 'console';
  resendApiKey: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPass: string;
  llmBaseUrl: string;
  llmApiKey: string;
  llmDefaultModel: string;
  llmModels: string[];
}

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  isSystemAdmin: boolean;
  isEnvAdmin?: boolean;
  authMethod: 'cookie' | 'pat' | 'plugin';
  canCreateProject?: boolean;
  canSearchUsers?: boolean;
  canIssueApiToken?: boolean;
  badgeTag?: string;
  badgeTone?: 'primary' | 'warning' | 'neutral';
  pluginMeta?: Record<string, unknown>;
}

export interface AppServices {
  config: AppConfig;
  env: Record<string, string | undefined>;
  db: DbAdapter;
  storage: StorageAdapter;
  mailer: AuthMailAdapter;
  plugin: SpecLoopServerPlugin;
}

export interface HonoAppEnv {
  Variables: {
    services: AppServices;
    user: AuthUser | null;
  };
}

export function parseCsvList(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function parseCaseSensitiveCsvList(raw?: string): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(',')) {
    const val = part.trim();
    if (val && !seen.has(val)) {
      seen.add(val);
      result.push(val);
    }
  }
  return result;
}

export function parseAuthAllowedEmails(raw: string | undefined): string[] {
  if (raw === undefined) return ['*'];
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'none') return [];
  return parseCsvList(trimmed).filter((item) => item.toLowerCase() !== 'none');
}

export function buildAppConfig(env: Record<string, string | undefined>, runtime: RuntimeKind): AppConfig {
  const rawPollEnabled = String(env.NOTIFICATION_POLL_ENABLED ?? 'false').trim().toLowerCase() === 'true';
  const rawPollIntervalStr = (env.NOTIFICATION_POLL_INTERVAL_SECONDS ?? '').trim();
  const parsedPollInterval = rawPollIntervalStr === '' ? 30 : Number(rawPollIntervalStr);
  const pollDisabledByInterval = Number.isFinite(parsedPollInterval) && parsedPollInterval <= 0;
  const notificationPollIntervalSeconds =
    Number.isFinite(parsedPollInterval) && parsedPollInterval > 0
      ? Math.max(10, Math.round(parsedPollInterval))
      : 30;
  const notificationPollEnabled = rawPollEnabled && !pollDisabledByInterval;

  return {
    runtime,
    nodeEnv: env.NODE_ENV || (runtime === 'cloudflare' ? 'production' : 'development'),
    port: Number(env.PORT || 3000),
    dataDir: env.DATA_DIR || './data',
    appBaseUrl: (env.APP_BASE_URL || 'http://localhost:8080').replace(/\/+$/, ''),
    authJwtSecret: env.AUTH_JWT_SECRET || 'dev-specloop-jwt-secret-change-in-production-32bytes',
    authEmailFrom: env.AUTH_EMAIL_FROM || 'SpecLoop <noreply@specloop.local>',
    authAllowedEmails: parseAuthAllowedEmails(env.AUTH_ALLOWED_EMAILS),
    adminGrants: parseCsvList(env.ADMIN_GRANTS || ''),
    projectCreationPolicy:
      String(env.PROJECT_CREATION_POLICY || 'members').trim().toLowerCase() === 'admins_only'
        ? 'admins_only'
        : 'members',
    authOtpTtlSeconds: Math.max(60, Number(env.AUTH_OTP_TTL_SECONDS || 600)),
    authSessionTtlDays: Math.max(1, Number(env.AUTH_SESSION_TTL_DAYS || 7)),
    notificationPollEnabled,
    notificationPollIntervalSeconds,
    allowPrivateWebhooks: String(env.ALLOW_PRIVATE_WEBHOOKS ?? 'false').toLowerCase() === 'true',
    globalReleaseWebhookSecret: (env.GLOBAL_RELEASE_WEBHOOK_SECRET || '').trim(),
    mailProvider: (env.MAIL_PROVIDER as AppConfig['mailProvider']) || 'auto',
    resendApiKey: env.RESEND_API_KEY || '',
    smtpHost: env.SMTP_HOST || '',
    smtpPort: Number(env.SMTP_PORT || 465),
    smtpSecure: String(env.SMTP_SECURE ?? 'true').toLowerCase() === 'true',
    smtpUser: env.SMTP_USER || '',
    smtpPass: env.SMTP_PASS || '',
    llmBaseUrl: (env.LLM_BASE_URL || '').trim().replace(/\/+$/, ''),
    llmApiKey: (env.LLM_API_KEY || '').trim(),
    llmDefaultModel: (env.LLM_DEFAULT_MODEL || '').trim(),
    llmModels: parseCaseSensitiveCsvList(env.LLM_MODELS),
  };
}
