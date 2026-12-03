/**
 * SpecLoop Core Server Plugin SPI
 * Neutral extension contract shared by official and commercial out-of-tree plugins.
 */

import type { Context, Hono, Next } from 'hono';
export type { Context, Hono, Next } from 'hono';
export { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type {
  AppServices,
  AuthUser,
  HonoAppEnv,
  ProjectPluginFlags,
  ProjectRole,
} from '../types.js';
import type { SafetyLimits } from '../services/safety-guard.js';

export interface ResourceQuotaLimits extends SafetyLimits {
  maxProjects?: number;
  maxTasksPerProject?: number;
  maxDesignAssetsPerTask?: number;
  maxAttachmentsPerTask?: number;
  maxTestItemsPerTask?: number;
  maxReposPerTask?: number;
  maxRevisionsPerTask?: number;
  maxCommentsPerTask?: number;
}

export type ResourceMutationKind =
  | 'project_create'
  | 'project_update'
  | 'member_invite'
  | 'member_remove'
  | 'stage_prompt_update'
  | 'webhook_rotate'
  | 'task_create'
  | 'task_update'
  | 'task_stage_change'
  | 'design_upload'
  | 'design_delete'
  | 'attachment_upload'
  | 'attachment_update'
  | 'attachment_delete'
  | 'qa_item_create'
  | 'qa_item_update'
  | 'qa_item_delete'
  | 'qa_ai_generate'
  | 'repo_bind'
  | 'repo_update'
  | 'repo_delete'
  | 'comment_create'
  | 'comment_delete'
  | 'pagespec_import';

export interface ResourceMutationContext {
  c: Context<HonoAppEnv>;
  user: AuthUser;
  kind: ResourceMutationKind;
  projectId?: string;
  taskId?: string;
  incomingBytes?: number;
  incomingCount?: number;
  targetEmail?: string;
  replaceExisting?: boolean;
}

export type ResourceMutationDecision =
  | {
      ok: true;
      projectIdPrefix?: string;
      creatorRoles?: ProjectRole[];
      disableInitialIm?: boolean;
      maxNewItems?: number;
    }
  | {
      ok: false;
      status: 400 | 403 | 413 | 429 | 503;
      error: string;
    };

export type LlmInterceptStage = 'prd_generate' | 'ui_checklist' | 'vision_audit' | 'qa_matrix';

export interface LlmInterceptContext {
  c: Context<HonoAppEnv>;
  stage: LlmInterceptStage;
  projectId: string;
  taskId: string;
  user: AuthUser;
  payload: Record<string, any>;
}

export type LlmInterceptResult<T = any> =
  | { action: 'proceed' }
  | { action: 'mock'; result: T; simulationReason: string }
  | { action: 'reject'; status: 403 | 429 | 503; error: string };

export interface UserDirectoryEntry {
  id: string;
  email: string;
  displayName: string;
  department?: string;
  suggestedRoles: ProjectRole[];
}

export type UserDirectoryMutationKind = 'create' | 'update' | 'delete' | 'import';

export interface UserDirectoryMutationContext {
  c: Context<HonoAppEnv>;
  services: AppServices;
  actor: AuthUser;
  kind: UserDirectoryMutationKind;
  targetEmail?: string;
  targetEmails?: string[];
  activeSeatDelta?: number;
}

export type UserDirectoryMutationDecision =
  | { ok: true }
  | { ok: false; status: 400 | 403 | 409 | 429 | 503; error: string };

export interface PluginReleaseMeta {
  edition?: string;
  pluginVersion?: string;
  releasesUrl?: string;
  changelogUrl?: string;
  updateCheckUrl?: string;
  updateCheckDisabled?: boolean;
}

export interface SpecLoopServerPlugin {
  readonly id: string;
  readonly version?: string;
  readonly editionLabel?: string;
  readonly corsAllowHeaders?: string[];

  /** Optional release & update-channel metadata for Admin Console version governance */
  getReleaseMeta?(ctx: {
    services: AppServices;
  }): PluginReleaseMeta | Promise<PluginReleaseMeta>;

  /** Runs during Node/Vitest boot for idempotent plugin schema initialization & seeding */
  onBoot?(ctx: {
    services: AppServices;
    env: Record<string, string | undefined>;
  }): Promise<void>;

  /** Extra fields exposed in GET /api/v1/auth/config under `plugin` (plus optional top-level keys) */
  getPublicConfig?(
    c: Context<HonoAppEnv>
  ): Record<string, unknown> | Promise<Record<string, unknown>>;

  /** Optional tighter Content-Length ceiling before JSON body parsing */
  getMaxRequestBodyBytes?(c: Context<HonoAppEnv>): number | undefined;

  /** Global /api/v1/* middleware hook after auth resolution */
  onApiRequest?(c: Context<HonoAppEnv>, next: Next): Promise<Response | void>;

  /** Fallback auth resolver when standard Bearer PAT & Session Cookie JWT are absent */
  resolveAuthUser?(c: Context<HonoAppEnv>): Promise<AuthUser | null>;

  /** Cookie cleanup hooks called right after session cookie issuance or logout */
  onSessionCookieIssued?(c: Context<HonoAppEnv>): void;
  onLogout?(c: Context<HonoAppEnv>): void;

  /** Optional custom denial message when user.canCreateProject is false */
  getProjectCreationDeniedReason?(user: AuthUser): string | null;

  /** Mount plugin-owned Hono routes on the core app */
  registerRoutes?(app: Hono<HonoAppEnv>): void;

  /** Determine which projects are excluded from real-only operations (global webhooks, default PAT project, etc.) */
  getIsolatedProjectIds?(services: AppServices): Promise<Set<string>>;

  /** Decorate project list visibility & plugin flags */
  filterVisibleProjects?(ctx: {
    services: AppServices;
    user: AuthUser;
    allProjects: any[];
    memberProjectRoles: Map<string, ProjectRole[]>;
  }): Promise<{
    projects: any[];
    flagsByProject: Map<string, ProjectPluginFlags>;
  } | null>;

  /** Resolve project access & plugin flags for a specific project */
  resolveProjectAccess?(ctx: {
    services: AppServices;
    projectId: string;
    user: AuthUser;
    memberRoles: ProjectRole[] | null;
  }): Promise<{
    allowed: boolean;
    roles: ProjectRole[];
    flags: ProjectPluginFlags;
  } | null>;

  /** Determine whether outbound IM webhooks may be dispatched for a given project */
  canSendOutboundIm?(services: AppServices, projectId: string): Promise<boolean>;

  /** Optional stricter payload / entity limits for specific users or projects */
  getResourceLimits?(ctx: {
    services: AppServices;
    user: AuthUser;
    projectId?: string;
  }): Promise<Partial<ResourceQuotaLimits> | null>;

  /** Pre-mutation gate for quotas, storage caps, readonly circuit breaker, or member email policies */
  beforeResourceMutation?(ctx: ResourceMutationContext): Promise<ResourceMutationDecision>;

  /** Post-mutation hook (e.g. registering plugin-owned projects or pruning revision history) */
  afterResourceMutation?(ctx: {
    services: AppServices;
    kind: 'project_created' | 'revision_created';
    user: AuthUser;
    projectId: string;
    taskId?: string;
  }): Promise<void>;

  /** Optional override for GET /api/v1/users/search directory isolation */
  searchUsers?(ctx: {
    services: AppServices;
    user: AuthUser;
    query: string;
  }): Promise<UserDirectoryEntry[] | null>;

  /** Optional LLM gateway interceptor (quotas, simulation fallback, token budgets) */
  interceptLlmCall?<T = any>(ctx: LlmInterceptContext): Promise<LlmInterceptResult<T>>;

  /** Extend GET /api/v1/admin/overview payload and optionally filter directory users */
  extendAdminOverview?(ctx: {
    services: AppServices;
    users: any[];
  }): Promise<{
    filteredUsers?: any[];
    extraStatus?: Record<string, unknown>;
    extraPayload?: Record<string, unknown>;
  }>;

  /** Filter admin-managed user directory records (listings, summaries, exports) */
  filterManagedUsers?<T extends { email: string }>(ctx: {
    services: AppServices;
    users: T[];
  }): Promise<T[]> | T[];

  /** Pre-mutation gate for admin user directory writes (seat limits, protected accounts, external IdP locks) */
  beforeUserDirectoryMutation?(
    ctx: UserDirectoryMutationContext
  ): Promise<UserDirectoryMutationDecision>;
}
