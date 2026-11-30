import type { Context } from 'hono';
import type {
  AppServices,
  AuthUser,
  HonoAppEnv,
  ProjectPluginFlags,
  ProjectRole,
} from '../types.js';
import { PROD_SAFETY_LIMITS } from '../services/safety-guard.js';
import type {
  ResourceMutationContext,
  ResourceMutationDecision,
  ResourceQuotaLimits,
} from './types.js';

export const DEFAULT_PROJECT_PLUGIN_FLAGS: ProjectPluginFlags = {
  canSendOutboundIm: true,
  excludeFromGlobalWebhook: false,
};

export async function resolveResourceLimits(
  services: AppServices,
  user: AuthUser,
  projectId?: string
): Promise<ResourceQuotaLimits> {
  const override = await services.plugin.getResourceLimits?.({
    services,
    user,
    projectId,
  });
  if (!override) return { ...PROD_SAFETY_LIMITS };
  return {
    ...PROD_SAFETY_LIMITS,
    ...override,
  };
}

export async function checkResourceMutation(
  c: Context<HonoAppEnv>,
  input: Omit<ResourceMutationContext, 'c'>
): Promise<ResourceMutationDecision> {
  const services = c.get('services');
  if (!services.plugin.beforeResourceMutation) {
    return { ok: true };
  }
  return services.plugin.beforeResourceMutation({
    c,
    ...input,
  });
}

export async function loadVisibleProjectsForUser(
  services: AppServices,
  user: AuthUser
): Promise<{
  projects: any[];
  flagsByProject: Map<string, ProjectPluginFlags>;
  memberRolesByProject: Map<string, ProjectRole[]>;
}> {
  const [allProjects, memberRows] = await Promise.all([
    services.db.all<any>(
      `SELECT p.*,
        (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id) AS task_count,
        (SELECT COUNT(*) FROM project_members pm2 WHERE pm2.project_id = p.id) AS member_count
       FROM projects p
       ORDER BY p.updated_at DESC`
    ),
    services.db.all<{ project_id: string; roles_json: string }>(
      'SELECT project_id, roles_json FROM project_members WHERE lower(email) = ?',
      [user.email.toLowerCase()]
    ),
  ]);

  const memberRolesByProject = new Map<string, ProjectRole[]>();
  for (const row of memberRows) {
    try {
      const parsed = JSON.parse(row.roles_json || '[]');
      memberRolesByProject.set(row.project_id, Array.isArray(parsed) ? parsed : []);
    } catch {
      memberRolesByProject.set(row.project_id, []);
    }
  }

  if (services.plugin.filterVisibleProjects) {
    const custom = await services.plugin.filterVisibleProjects({
      services,
      user,
      allProjects,
      memberProjectRoles: memberRolesByProject,
    });
    if (custom) {
      return {
        projects: custom.projects,
        flagsByProject: custom.flagsByProject,
        memberRolesByProject,
      };
    }
  }

  const projects = user.isSystemAdmin
    ? allProjects
    : allProjects.filter((p) => memberRolesByProject.has(p.id));

  return {
    projects,
    flagsByProject: new Map(),
    memberRolesByProject,
  };
}
