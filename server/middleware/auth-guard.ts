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
  isAdminGrantEmail,
  matchesAllowlistPatterns,
  verifyPersonalAccessToken,
  verifySessionJwt,
  withUserDirectorySchemaHeal,
} from '../services/auth-service.js';
import { DEFAULT_PROJECT_PLUGIN_FLAGS } from '../plugin/helpers.js';

async function enrichUserCapabilities(services: AppServices, user: AuthUser): Promise<AuthUser | null> {
  if (user.authMethod === 'plugin') {
    return {
      ...user,
      isEnvAdmin: false,
      canCreateProject: Boolean(user.canCreateProject),
      canSearchUsers: user.canSearchUsers ?? true,
      canIssueApiToken: user.canIssueApiToken ?? false,
    };
  }

  const normalizedEmail = user.email.toLowerCase();
  const grantedAdmin = isAdminGrantEmail(normalizedEmail, services.config.adminGrants);

  // Real-time DB sync ensures disabled accounts and admin demotions take effect immediately
  const dbUser = await withUserDirectorySchemaHeal(services.db, async () => {
    const byId = await services.db.get<{
      id: string;
      email: string;
      display_name: string;
      is_system_admin: number;
      is_allowlisted: number;
      is_disabled: number;
    }>(
      'SELECT id, email, display_name, is_system_admin, is_allowlisted, is_disabled FROM users WHERE id = ?',
      [user.id]
    );
    if (byId) return byId;
    return services.db.get<{
      id: string;
      email: string;
      display_name: string;
      is_system_admin: number;
      is_allowlisted: number;
      is_disabled: number;
    }>(
      'SELECT id, email, display_name, is_system_admin, is_allowlisted, is_disabled FROM users WHERE email = ?',
      [normalizedEmail]
    );
  });

  if (!dbUser) {
    if (!grantedAdmin) return null;
  } else if (dbUser.is_disabled === 1 && !grantedAdmin) {
    return null;
  }

  const isSystemAdmin = grantedAdmin || Boolean(dbUser && dbUser.is_system_admin === 1);
  const displayName =
    (dbUser?.display_name || user.displayName || normalizedEmail.split('@')[0] || normalizedEmail).trim();

  const isInternalMember =
    isSystemAdmin ||
    matchesAllowlistPatterns(normalizedEmail, services.config.authAllowedEmails) ||
    Boolean(dbUser && dbUser.is_allowlisted === 1);

  const canSearchUsers = isSystemAdmin || isInternalMember;
  const canCreateProject =
    isSystemAdmin ||
    (services.config.projectCreationPolicy === 'members' && isInternalMember);

  return {
    ...user,
    id: dbUser?.id || user.id,
    email: dbUser?.email || normalizedEmail,
    displayName,
    isSystemAdmin,
    isEnvAdmin: grantedAdmin,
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
