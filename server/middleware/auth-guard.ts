/**
 * Auth, Policy Capabilities, Plugin Auth Delegation, and Agile/Compliance Role Gate Middleware
 */

import type { Context, Next } from 'hono';
import { getCookie } from 'hono/cookie';
import type {
  AppServices,
  AuthUser,
  HonoAppEnv,
  ProjectPluginFlags,
  ProjectRole,
} from '../types.js';
import {
  SESSION_COOKIE_NAME,
  matchesAllowlistPatterns,
  verifyPersonalAccessToken,
  verifySessionJwt,
} from '../services/auth-service.js';
import { DEFAULT_PROJECT_PLUGIN_FLAGS } from '../plugin/helpers.js';

async function enrichUserCapabilities(services: AppServices, user: AuthUser): Promise<AuthUser> {
  if (user.authMethod === 'plugin') {
    return {
      ...user,
      canCreateProject: Boolean(user.canCreateProject),
      canSearchUsers: user.canSearchUsers ?? true,
      canIssueApiToken: user.canIssueApiToken ?? false,
    };
  }

  let isInternalMember =
    user.isSystemAdmin || matchesAllowlistPatterns(user.email, services.config.authAllowedEmails);

  if (!isInternalMember) {
    const dbUser = await services.db.get<{ is_allowlisted: number; is_system_admin: number }>(
      'SELECT is_allowlisted, is_system_admin FROM users WHERE email = ?',
      [user.email.toLowerCase()]
    );
    if (dbUser && (dbUser.is_allowlisted === 1 || dbUser.is_system_admin === 1)) {
      isInternalMember = true;
    }
  }

  const canSearchUsers = user.isSystemAdmin || isInternalMember;
  const canCreateProject =
    user.isSystemAdmin ||
    (services.config.projectCreationPolicy === 'members' && isInternalMember);

  return {
    ...user,
    canCreateProject,
    canSearchUsers,
    canIssueApiToken: user.canIssueApiToken ?? true,
  };
}

/**
 * Resolves authenticated user from (1) Bearer PAT (`slp_...`), (2) HttpOnly Cookie JWT,
 * or (3) optional server plugin auth resolver (e.g. SSO / external extension).
 */
export async function attachAuthUser(c: Context<HonoAppEnv>, next: Next) {
  const services = c.get('services');
  let user: AuthUser | null = null;

  const authHeader = c.req.header('Authorization') || '';
  if (authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token.startsWith('slp_')) {
      user = await verifyPersonalAccessToken(services, token);
    } else {
      user = await verifySessionJwt(services, token);
    }
  }

  if (!user) {
    const cookieToken = getCookie(c, SESSION_COOKIE_NAME);
    if (cookieToken) {
      user = await verifySessionJwt(services, cookieToken);
    }
  }

  if (!user && services.plugin.resolveAuthUser) {
    user = await services.plugin.resolveAuthUser(c);
  }

  if (user) {
    user = await enrichUserCapabilities(services, user);
  }

  c.set('user', user);
  await next();
}

export function requireAuth(c: Context<HonoAppEnv>): AuthUser | null {
  const user = c.get('user');
  if (!user) return null;
  return user;
}

export function requireTokenCapableUser(c: Context<HonoAppEnv>): AuthUser | null {
  const user = c.get('user');
  if (!user || user.canIssueApiToken === false) return null;
  return user;
}

export async function getMemberRolesInProject(
  c: Context<HonoAppEnv>,
  projectId: string,
  user: AuthUser
): Promise<{
  allowed: boolean;
  workflowMode: 'agile' | 'compliance';
  roles: ProjectRole[];
  pluginFlags: ProjectPluginFlags;
}> {
  const services = c.get('services');
  const project = await services.db.get<{ workflow_mode: string }>(
    'SELECT workflow_mode FROM projects WHERE id = ?',
    [projectId]
  );

  if (!project) {
    return {
      allowed: false,
      workflowMode: 'agile',
      roles: [],
      pluginFlags: { ...DEFAULT_PROJECT_PLUGIN_FLAGS },
    };
  }

  const workflowMode = project.workflow_mode === 'compliance' ? 'compliance' : 'agile';

  const member = await services.db.get<{ roles_json: string }>(
    'SELECT roles_json FROM project_members WHERE project_id = ? AND lower(email) = ?',
    [projectId, user.email.toLowerCase()]
  );

  let memberRoles: ProjectRole[] | null = null;
  if (member) {
    try {
      const parsed = JSON.parse(member.roles_json || '[]');
      memberRoles = Array.isArray(parsed) ? parsed : [];
    } catch {
      memberRoles = [];
    }
  }

  if (services.plugin.resolveProjectAccess) {
    const decision = await services.plugin.resolveProjectAccess({
      services,
      projectId,
      user,
      memberRoles,
    });
    if (decision) {
      return {
        allowed: decision.allowed,
        workflowMode,
        roles: decision.roles,
        pluginFlags: decision.flags,
      };
    }
  }

  const roles = memberRoles || [];
  if (user.isSystemAdmin) {
    return {
      allowed: true,
      workflowMode,
      roles: Array.from(new Set([...roles, 'owner', 'pm', 'designer', 'dev', 'qa'])),
      pluginFlags: { ...DEFAULT_PROJECT_PLUGIN_FLAGS },
    };
  }

  return {
    allowed: Boolean(member),
    workflowMode,
    roles,
    pluginFlags: { ...DEFAULT_PROJECT_PLUGIN_FLAGS },
  };
}

export function hasComplianceRole(
  workflowMode: 'agile' | 'compliance',
  roles: ProjectRole[],
  requiredRoles: ProjectRole[]
): boolean {
  if (workflowMode === 'agile') return true;
  if (roles.includes('owner')) return true;
  return requiredRoles.some((r) => roles.includes(r));
}
