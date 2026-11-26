/**
 * Auth, Multi-Persona Sandbox Isolation, Policy Capabilities, and Agile/Compliance Role Gate Middleware
 */

import type { Context, Next } from 'hono';
import { getCookie } from 'hono/cookie';
import type { AppServices, AuthUser, HonoAppEnv, ProjectRole } from '../types.js';
import {
  SESSION_COOKIE_NAME,
  matchesAllowlistPatterns,
  verifyPersonalAccessToken,
  verifySessionJwt,
} from '../services/auth-service.js';
import {
  DEFAULT_SANDBOX_USER,
  personaToAuthUser,
  resolveSandboxPersona,
} from '../services/sandbox-personas.js';

export const SANDBOX_GUEST_USER: AuthUser = DEFAULT_SANDBOX_USER;

async function enrichRealUserCapabilities(services: AppServices, user: AuthUser): Promise<AuthUser> {
  if (user.isSandboxGuest) {
    return {
      ...user,
      canCreateProject: Boolean(user.canCreateProject),
      canSearchUsers: true,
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
  };
}

/**
 * Resolves authenticated user from (1) Bearer PAT (`slp_...`), (2) HttpOnly Cookie JWT,
 * or (3) Multi-Persona Sandbox header/cookie when DEMO_SANDBOX_MODE=true.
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

  if (!user && services.config.demoSandboxMode) {
    const sandboxFlag = c.req.header('X-SpecLoop-Sandbox') || getCookie(c, 'specloop_sandbox');
    const persona = resolveSandboxPersona(sandboxFlag);
    if (persona) {
      user = personaToAuthUser(persona);
    }
  }

  if (user) {
    user = await enrichRealUserCapabilities(services, user);
  }

  c.set('user', user);
  await next();
}

export function requireAuth(c: Context<HonoAppEnv>): AuthUser | null {
  const user = c.get('user');
  if (!user) return null;
  return user;
}

export function requireNonSandboxUser(c: Context<HonoAppEnv>): AuthUser | null {
  const user = c.get('user');
  if (!user || user.isSandboxGuest) return null;
  return user;
}

export async function getMemberRolesInProject(
  c: Context<HonoAppEnv>,
  projectId: string,
  user: AuthUser
): Promise<{
  allowed: boolean;
  isSandboxProject: boolean;
  workflowMode: 'agile' | 'compliance';
  roles: ProjectRole[];
}> {
  const services = c.get('services');
  const project = await services.db.get<{ is_sandbox: number; workflow_mode: string }>(
    'SELECT is_sandbox, workflow_mode FROM projects WHERE id = ?',
    [projectId]
  );

  if (!project) {
    return { allowed: false, isSandboxProject: false, workflowMode: 'agile', roles: [] };
  }

  const isSandboxProject = project.is_sandbox === 1;
  const workflowMode = project.workflow_mode === 'compliance' ? 'compliance' : 'agile';

  const member = await services.db.get<{ roles_json: string }>(
    'SELECT roles_json FROM project_members WHERE project_id = ? AND email = ?',
    [projectId, user.email.toLowerCase()]
  );

  let roles: ProjectRole[] = [];
  if (member) {
    try {
      roles = JSON.parse(member.roles_json || '[]');
    } catch {
      roles = [];
    }
  }

  // Sandbox personas can ONLY access sandbox projects where they hold a project_members row,
  // preserving strict Team A vs Team B isolation and authentic Compliance role gates.
  if (user.isSandboxGuest) {
    if (!isSandboxProject || !member) {
      return {
        allowed: false,
        isSandboxProject,
        workflowMode,
        roles: [],
      };
    }
    return {
      allowed: true,
      isSandboxProject: true,
      workflowMode,
      roles,
    };
  }

  if (user.isSystemAdmin) {
    return {
      allowed: true,
      isSandboxProject,
      workflowMode,
      roles: Array.from(new Set([...roles, 'owner', 'pm', 'designer', 'dev', 'qa'])),
    };
  }

  if (isSandboxProject) {
    return {
      allowed: true,
      isSandboxProject,
      workflowMode,
      roles: ['owner', 'pm', 'designer', 'dev', 'qa'],
    };
  }

  return {
    allowed: Boolean(member),
    isSandboxProject,
    workflowMode,
    roles,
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
