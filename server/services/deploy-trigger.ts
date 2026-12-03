/**
 * Outbound Auto-Release Deploy Trigger Engine (Dual-Runtime: Node.js + Cloudflare Workers)
 * Supports:
 *  - generic: POST JSON payload with optional HMAC-SHA256 signature (X-SpecLoop-Signature-256)
 *    and optional auth token header (Authorization: Bearer or custom header)
 *  - gitlab_trigger: GitLab Pipeline Trigger API (trigger-only token, zero Git write privilege)
 *  - github_workflow: GitHub Actions workflow_dispatch API
 *  - github_dispatch: GitHub Actions repository_dispatch API
 *
 * Enforces SSRF protection via validateOutboundWebhookUrl (allowPrivateWebhooks flag),
 * credential redaction for non-owner project members, and idempotent schema migration.
 */

import type { DbAdapter } from '../adapters/db-adapter.js';
import type {
  DeployTriggerProvider,
  ProjectDeployTriggerConfig,
  RedactedProjectDeployTriggerConfig,
} from '../types.js';
import { signGenericWebhook, validateOutboundWebhookUrl } from './im-notifier.js';

export const VALID_DEPLOY_TRIGGER_PROVIDERS = new Set<DeployTriggerProvider>([
  'none',
  'generic',
  'gitlab_trigger',
  'github_workflow',
  'github_dispatch',
]);

const SAFE_HEADER_NAME_RE = /^[A-Za-z0-9-]{2,64}$/;
const GITHUB_SLUG_RE = /^[A-Za-z0-9._-]{1,100}$/;
const GITHUB_WORKFLOW_RE = /^[A-Za-z0-9._/-]{1,120}$/;
const GITHUB_EVENT_RE = /^[A-Za-z0-9._:-]{1,100}$/;
const DUPLICATE_COL_RE = /duplicate column name/i;

export interface DeployTriggerRepoPayload {
  id: string;
  repoName: string;
  repoUrl: string;
  sourceBranch: string;
  targetBranch: string;
  deployNotes: string;
}

export interface DeployTriggerDispatchInput {
  projectId: string;
  projectName: string;
  taskId: string;
  taskTitle: string;
  branch: string;
  repos: DeployTriggerRepoPayload[];
  callbackUrl: string;
  productionUrl: string;
  triggeredByEmail: string;
  triggeredByName: string;
  releaseNote?: string;
}

export interface DeployTriggerDispatchResult {
  ok: boolean;
  mode?: 'sync_deployed' | 'async_deploying';
  statusCode?: number;
  commitSha?: string;
  environmentUrl?: string;
  pipelineUrl?: string;
  message?: string;
  error?: string;
}

export function createDefaultDeployTriggerConfig(): ProjectDeployTriggerConfig {
  return {
    provider: 'none',
    webhookUrl: '',
    authHeaderName: '',
    authToken: '',
    signingSecret: '',
    gitlabProjectId: '',
    githubOwner: '',
    githubRepo: '',
    githubWorkflowId: '',
    githubEventType: 'specloop_release',
    defaultBranch: 'release',
  };
}

export function sanitizeDeployTriggerConfig(
  input?: Record<string, any> | null,
  existing?: ProjectDeployTriggerConfig
): ProjectDeployTriggerConfig {
  const base = existing ? { ...existing } : createDefaultDeployTriggerConfig();
  if (!input || typeof input !== 'object') return base;

  const rawProvider = typeof input.provider === 'string' ? input.provider.trim().toLowerCase() : base.provider;
  const provider: DeployTriggerProvider = VALID_DEPLOY_TRIGGER_PROVIDERS.has(
    rawProvider as DeployTriggerProvider
  )
    ? (rawProvider as DeployTriggerProvider)
    : 'none';

  const pickStr = (key: keyof ProjectDeployTriggerConfig, maxLen = 500): string => {
    const val = input[key];
    if (typeof val === 'string') return val.trim().slice(0, maxLen);
    return base[key] || '';
  };

  if (provider === 'none') {
    return createDefaultDeployTriggerConfig();
  }

  return {
    provider,
    webhookUrl: pickStr('webhookUrl', 1000),
    authHeaderName: pickStr('authHeaderName', 64),
    authToken: pickStr('authToken', 500),
    signingSecret: pickStr('signingSecret', 500),
    gitlabProjectId: pickStr('gitlabProjectId', 200),
    githubOwner: pickStr('githubOwner', 100),
    githubRepo: pickStr('githubRepo', 100),
    githubWorkflowId: pickStr('githubWorkflowId', 120),
    githubEventType: pickStr('githubEventType', 100) || 'specloop_release',
    defaultBranch: pickStr('defaultBranch', 120) || 'release',
  };
}

export function parseProjectDeployTriggerConfig(rawJson?: string | null): ProjectDeployTriggerConfig {
  if (!rawJson || !rawJson.trim()) return createDefaultDeployTriggerConfig();
  try {
    const parsed = JSON.parse(rawJson);
    if (parsed && typeof parsed === 'object') {
      return sanitizeDeployTriggerConfig(parsed);
    }
  } catch {
    // Ignore malformed legacy JSON
  }
  return createDefaultDeployTriggerConfig();
}

export function isDeployTriggerConfigured(config: ProjectDeployTriggerConfig): boolean {
  switch (config.provider) {
    case 'none':
      return false;
    case 'generic':
      return Boolean(config.webhookUrl);
    case 'gitlab_trigger':
      return Boolean(config.webhookUrl && config.authToken && (config.gitlabProjectId || /\/api\/v4\/projects\/[^/]+\/trigger\/pipeline/i.test(config.webhookUrl)));
    case 'github_workflow':
      return Boolean(config.githubOwner && config.githubRepo && config.githubWorkflowId && config.authToken);
    case 'github_dispatch':
      return Boolean(config.githubOwner && config.githubRepo && config.authToken);
    default:
      return false;
  }
}

function safeHostSummary(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return `${u.protocol}//${u.host}${u.pathname === '/' ? '' : u.pathname}`;
  } catch {
    return '';
  }
}

export function redactDeployTriggerConfig(
  config: ProjectDeployTriggerConfig
): RedactedProjectDeployTriggerConfig {
  const configured = isDeployTriggerConfigured(config);
  let targetSummary = '';
  if (configured) {
    if (config.provider === 'generic') {
      targetSummary = safeHostSummary(config.webhookUrl);
    } else if (config.provider === 'gitlab_trigger') {
      const host = safeHostSummary(config.webhookUrl);
      targetSummary = config.gitlabProjectId ? `${host} (#${config.gitlabProjectId})` : host;
    } else if (config.provider === 'github_workflow') {
      targetSummary = `${config.githubOwner}/${config.githubRepo} (${config.githubWorkflowId})`;
    } else if (config.provider === 'github_dispatch') {
      targetSummary = `${config.githubOwner}/${config.githubRepo} (${config.githubEventType || 'specloop_release'})`;
    }
  }
  return {
    provider: config.provider,
    configured,
    targetSummary,
    defaultBranch: config.defaultBranch || 'release',
  };
}

export function resolveGitlabTriggerEndpoint(config: ProjectDeployTriggerConfig): string {
  const raw = config.webhookUrl.trim().replace(/\/+$/, '');
  if (/\/api\/v4\/projects\/[^/]+\/trigger\/pipeline$/i.test(raw)) {
    return raw;
  }
  const encodedProj = encodeURIComponent(config.gitlabProjectId.trim());
  return `${raw}/api/v4/projects/${encodedProj}/trigger/pipeline`;
}

export function validateDeployTriggerConfig(
  config: ProjectDeployTriggerConfig,
  allowPrivateWebhooks = false
): { ok: true } | { ok: false; error: string } {
  if (config.provider === 'none') return { ok: true };

  if (config.provider === 'generic') {
    const urlCheck = validateOutboundWebhookUrl(config.webhookUrl, allowPrivateWebhooks);
    if (!urlCheck.ok) return urlCheck;
    if (config.authHeaderName && !SAFE_HEADER_NAME_RE.test(config.authHeaderName)) {
      return { ok: false, error: 'Invalid auth header name (letters, numbers, and hyphens only)' };
    }
    return { ok: true };
  }

  if (config.provider === 'gitlab_trigger') {
    const urlCheck = validateOutboundWebhookUrl(config.webhookUrl, allowPrivateWebhooks);
    if (!urlCheck.ok) return urlCheck;
    const isFullTriggerUrl = /\/api\/v4\/projects\/[^/]+\/trigger\/pipeline$/i.test(
      config.webhookUrl.trim().replace(/\/+$/, '')
    );
    if (!isFullTriggerUrl && !config.gitlabProjectId.trim()) {
      return {
        ok: false,
        error: 'GitLab Project ID (or namespace/project path) is required unless using a full trigger URL',
      };
    }
    if (!config.authToken.trim()) {
      return { ok: false, error: 'GitLab Pipeline Trigger Token is required' };
    }
    return { ok: true };
  }

  if (config.provider === 'github_workflow' || config.provider === 'github_dispatch') {
    if (!GITHUB_SLUG_RE.test(config.githubOwner)) {
      return { ok: false, error: 'Invalid GitHub owner/organization name' };
    }
    if (!GITHUB_SLUG_RE.test(config.githubRepo)) {
      return { ok: false, error: 'Invalid GitHub repository name' };
    }
    if (!config.authToken.trim()) {
      return {
        ok: false,
        error: 'GitHub fine-grained token (Actions: Read & Write) is required',
      };
    }
    if (config.provider === 'github_workflow' && !GITHUB_WORKFLOW_RE.test(config.githubWorkflowId)) {
      return { ok: false, error: 'Invalid GitHub workflow filename or ID (e.g. deploy.yml)' };
    }
    if (
      config.provider === 'github_dispatch' &&
      config.githubEventType &&
      !GITHUB_EVENT_RE.test(config.githubEventType)
    ) {
      return { ok: false, error: 'Invalid GitHub repository_dispatch event_type' };
    }
    return { ok: true };
  }

  return { ok: false, error: 'Unsupported deploy trigger provider' };
}

export async function buildDeployTriggerRequest(
  config: ProjectDeployTriggerConfig,
  input: DeployTriggerDispatchInput,
  options?: { isTest?: boolean; nowMs?: number }
): Promise<{ url: string; method: 'POST' | 'GET'; headers: Record<string, string>; body?: string }> {
  const nowMs = options?.nowMs ?? Date.now();
  const isTest = Boolean(options?.isTest);
  const targetBranch = input.branch || config.defaultBranch || 'release';

  if (config.provider === 'generic') {
    const eventName = isTest ? 'release.test' : 'release.trigger';
    const bodyObj = {
      source: 'specloop',
      event: eventName,
      projectId: input.projectId,
      projectName: input.projectName,
      taskId: input.taskId,
      taskTitle: input.taskTitle,
      branch: targetBranch,
      repos: input.repos,
      callbackUrl: input.callbackUrl,
      productionUrl: input.productionUrl,
      triggeredBy: {
        email: input.triggeredByEmail,
        displayName: input.triggeredByName,
      },
      releaseNote: input.releaseNote || '',
      triggeredAt: new Date(nowMs).toISOString(),
    };
    const rawBody = JSON.stringify(bodyObj);
    const ts = String(Math.floor(nowMs / 1000));
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'SpecLoop-DeployTrigger/1.0',
      'X-SpecLoop-Event': eventName,
      'X-SpecLoop-Timestamp': ts,
    };

    if (config.signingSecret) {
      headers['X-SpecLoop-Signature-256'] = await signGenericWebhook(ts, config.signingSecret, rawBody);
    }

    if (config.authToken) {
      const headerName = config.authHeaderName.trim();
      if (!headerName || headerName.toLowerCase() === 'authorization') {
        headers.Authorization = config.authToken.startsWith('Bearer ')
          ? config.authToken
          : `Bearer ${config.authToken}`;
      } else {
        headers[headerName] = config.authToken;
      }
    }

    return { url: config.webhookUrl, method: 'POST', headers, body: rawBody };
  }

  if (config.provider === 'gitlab_trigger') {
    const endpoint = resolveGitlabTriggerEndpoint(config);
    if (isTest) {
      // Non-destructive host reachability check against GitLab API root (never starts a fake pipeline)
      const parsed = new URL(endpoint);
      return {
        url: `${parsed.origin}/api/v4/version`,
        method: 'GET',
        headers: { 'User-Agent': 'SpecLoop-DeployTrigger/1.0' },
      };
    }
    const params = new URLSearchParams();
    params.set('token', config.authToken);
    params.set('ref', targetBranch);
    params.set('variables[SPECLOOP_TASK_ID]', input.taskId);
    params.set('variables[SPECLOOP_PROJECT_ID]', input.projectId);
    params.set('variables[SPECLOOP_CALLBACK_URL]', input.callbackUrl);
    params.set('variables[SPECLOOP_TRIGGERED_BY]', input.triggeredByEmail);
    if (input.repos[0]?.repoUrl) {
      params.set('variables[SPECLOOP_REPO_URL]', input.repos[0].repoUrl);
    }
    if (input.releaseNote) {
      params.set('variables[SPECLOOP_RELEASE_NOTE]', input.releaseNote);
    }
    return {
      url: endpoint,
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'SpecLoop-DeployTrigger/1.0',
      },
      body: params.toString(),
    };
  }

  if (config.provider === 'github_workflow') {
    const base = `https://api.github.com/repos/${encodeURIComponent(config.githubOwner)}/${encodeURIComponent(config.githubRepo)}/actions/workflows/${encodeURIComponent(config.githubWorkflowId)}`;
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${config.authToken}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'SpecLoop-DeployTrigger/1.0',
    };
    if (isTest) {
      return { url: base, method: 'GET', headers };
    }
    headers['Content-Type'] = 'application/json';
    return {
      url: `${base}/dispatches`,
      method: 'POST',
      headers,
      body: JSON.stringify({
        ref: targetBranch,
        inputs: {
          specloop_task_id: input.taskId,
          specloop_callback_url: input.callbackUrl,
          specloop_triggered_by: input.triggeredByEmail,
        },
      }),
    };
  }

  // github_dispatch
  const repoBase = `https://api.github.com/repos/${encodeURIComponent(config.githubOwner)}/${encodeURIComponent(config.githubRepo)}`;
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${config.authToken}`,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'SpecLoop-DeployTrigger/1.0',
  };
  if (isTest) {
    return { url: repoBase, method: 'GET', headers };
  }
  headers['Content-Type'] = 'application/json';
  return {
    url: `${repoBase}/dispatches`,
    method: 'POST',
    headers,
    body: JSON.stringify({
      event_type: config.githubEventType || 'specloop_release',
      client_payload: {
        source: 'specloop',
        projectId: input.projectId,
        taskId: input.taskId,
        taskTitle: input.taskTitle,
        branch: targetBranch,
        repos: input.repos,
        callbackUrl: input.callbackUrl,
        productionUrl: input.productionUrl,
        triggeredBy: input.triggeredByEmail,
        releaseNote: input.releaseNote || '',
      },
    }),
  };
}

function isSafeHttpUrlOptional(raw?: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? trimmed : '';
  } catch {
    return '';
  }
}

export async function dispatchDeployTrigger(
  config: ProjectDeployTriggerConfig,
  input: DeployTriggerDispatchInput,
  options?: { allowPrivateWebhooks?: boolean; isTest?: boolean; timeoutMs?: number }
): Promise<DeployTriggerDispatchResult> {
  if (config.provider === 'none' || !isDeployTriggerConfigured(config)) {
    return { ok: false, error: 'Project outbound deploy trigger is not configured' };
  }

  const valid = validateDeployTriggerConfig(config, options?.allowPrivateWebhooks ?? false);
  if (!valid.ok) return { ok: false, error: valid.error };

  const req = await buildDeployTriggerRequest(config, input, { isTest: options?.isTest });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options?.timeoutMs ?? 15000);

  try {
    const resp = await fetch(req.url, {
      method: req.method,
      headers: req.headers,
      body: req.body,
      redirect: 'error',
      signal: controller.signal,
    });
    const text = await resp.text().catch(() => '');
    let parsed: Record<string, any> | null = null;
    try {
      parsed = text ? (JSON.parse(text) as Record<string, any>) : null;
    } catch {
      parsed = null;
    }

    // For GitLab reachability test, GET /api/v4/version may return 401 on private GitLab instances
    // while still confirming the GitLab server is reachable on the network.
    if (options?.isTest && config.provider === 'gitlab_trigger' && (resp.ok || resp.status === 401)) {
      return {
        ok: true,
        statusCode: resp.status,
        message: 'GitLab host reachable & trigger configuration valid (no pipeline started during test).',
      };
    }

    if (!resp.ok) {
      const detail = parsed?.message || parsed?.error || text.slice(0, 220);
      return {
        ok: false,
        statusCode: resp.status,
        error: `HTTP ${resp.status}${detail ? `: ${detail}` : ''}`,
      };
    }

    if (options?.isTest) {
      return {
        ok: true,
        statusCode: resp.status,
        message:
          config.provider === 'generic'
            ? 'Deploy trigger test ping (release.test) succeeded!'
            : 'GitHub token & target verified (no workflow started during test).',
      };
    }

    const pipelineUrl = isSafeHttpUrlOptional(
      String(parsed?.pipeline_url || parsed?.pipelineUrl || parsed?.web_url || '')
    );
    const environmentUrl = isSafeHttpUrlOptional(
      String(parsed?.environment_url || parsed?.environmentUrl || '')
    );
    const commitSha = String(parsed?.commit_sha || parsed?.commitSha || parsed?.sha || '').trim();

    if (config.provider === 'generic' && parsed?.status === 'deployed') {
      return {
        ok: true,
        mode: 'sync_deployed',
        statusCode: resp.status,
        commitSha,
        environmentUrl,
        pipelineUrl,
        message: String(parsed?.message || 'Deployment completed synchronously.'),
      };
    }

    return {
      ok: true,
      mode: 'async_deploying',
      statusCode: resp.status,
      commitSha,
      environmentUrl,
      pipelineUrl,
      message: String(parsed?.message || 'Deployment trigger dispatched; awaiting callback.'),
    };
  } catch (err: any) {
    return {
      ok: false,
      error: err?.name === 'AbortError' ? 'Deploy trigger request timed out' : err?.message || String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function addColumnIdempotent(db: DbAdapter, sql: string): Promise<void> {
  try {
    await db.exec(sql);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err || '');
    if (!DUPLICATE_COL_RE.test(msg)) throw err;
  }
}

/**
 * Idempotently upgrades existing SQLite / Cloudflare D1 databases with Stage 5
 * outbound deploy trigger and release branch readiness columns.
 */
export async function ensureReleaseAutomationSchema(db: DbAdapter): Promise<void> {
  const projCols = await db.all<{ name: string }>('PRAGMA table_info(projects)');
  if (!projCols.some((c) => c.name === 'deploy_trigger_json')) {
    await addColumnIdempotent(
      db,
      "ALTER TABLE projects ADD COLUMN deploy_trigger_json TEXT NOT NULL DEFAULT '{}'"
    );
  }

  const taskCols = await db.all<{ name: string }>('PRAGMA table_info(tasks)');
  const existingTaskCols = new Set(taskCols.map((c) => c.name));
  const taskAlterations: Array<[string, string]> = [
    ['release_branch_ready_at', 'ALTER TABLE tasks ADD COLUMN release_branch_ready_at TEXT'],
    ['release_branch_ready_by', "ALTER TABLE tasks ADD COLUMN release_branch_ready_by TEXT NOT NULL DEFAULT ''"],
    ['release_triggered_at', 'ALTER TABLE tasks ADD COLUMN release_triggered_at TEXT'],
    ['release_triggered_by', "ALTER TABLE tasks ADD COLUMN release_triggered_by TEXT NOT NULL DEFAULT ''"],
    ['release_trigger_error', "ALTER TABLE tasks ADD COLUMN release_trigger_error TEXT NOT NULL DEFAULT ''"],
  ];
  for (const [col, sql] of taskAlterations) {
    if (!existingTaskCols.has(col)) {
      await addColumnIdempotent(db, sql);
    }
  }

  const repoCols = await db.all<{ name: string }>('PRAGMA table_info(task_repos)');
  const existingRepoCols = new Set(repoCols.map((c) => c.name));
  const repoAlterations: Array<[string, string]> = [
    ['branch_ready_by', "ALTER TABLE task_repos ADD COLUMN branch_ready_by TEXT NOT NULL DEFAULT ''"],
    ['branch_ready_at', 'ALTER TABLE task_repos ADD COLUMN branch_ready_at TEXT'],
  ];
  for (const [col, sql] of repoAlterations) {
    if (!existingRepoCols.has(col)) {
      await addColumnIdempotent(db, sql);
    }
  }
}
