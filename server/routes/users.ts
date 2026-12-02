import { Hono } from 'hono';
import type { HonoAppEnv, ProjectRole } from '../types.js';
import { requireAuth } from '../middleware/auth-guard.js';
import { withUserDirectorySchemaHeal } from '../services/auth-service.js';
import { parseStoredDefaultRoles } from '../services/user-directory-service.js';

export const userRoutes = new Hono<HonoAppEnv>();

const FUNCTIONAL_ROLES = new Set<ProjectRole>(['pm', 'designer', 'dev', 'qa']);

export function parseFunctionalRoles(rolesJson?: string | null): ProjectRole[] {
  if (!rolesJson) return [];
  try {
    const parsed = JSON.parse(rolesJson);
    if (!Array.isArray(parsed)) return [];
    const unique = Array.from(
      new Set(parsed.filter((r): r is ProjectRole => FUNCTIONAL_ROLES.has(r)))
    );
    // Ignore creator default all-4 functional roles bundle; only suggest explicit/specific roles
    if (unique.length >= FUNCTIONAL_ROLES.size) return [];
    return unique;
  } catch {
    return [];
  }
}

export function inferRolesFromDisplayName(displayName: string): ProjectRole[] {
  const name = (displayName || '').trim();
  if (!name) return [];
  const inferred = new Set<ProjectRole>();
  if (/(?:^|[\s(（[/·\-_])(?:ui|ux|design|designer|视觉|交互|设计)(?:$|[\s)）\]/·\-_])/i.test(name)) {
    inferred.add('designer');
  }
  if (/(?:^|[\s(（[/·\-_])(?:fe|be|dev|developer|frontend|backend|fullstack|eng|前端|后端|研发|开发)(?:$|[\s)）\]/·\-_])/i.test(name)) {
    inferred.add('dev');
  }
  if (/(?:^|[\s(（[/·\-_])(?:qa|qc|test|tester|测试)(?:$|[\s)）\]/·\-_])/i.test(name)) {
    inferred.add('qa');
  }
  if (/(?:^|[\s(（[/·\-_])(?:pm|product|产品)(?:$|[\s)）\]/·\-_])/i.test(name)) {
    inferred.add('pm');
  }
  return Array.from(inferred);
}

/**
 * Member directory search for email autocomplete when inviting teammates.
 * - Internal members (matching AUTH_ALLOWED_EMAILS / DB allowlist) and system admins search registered users.
 * - External project-only collaborators receive 403 so they cannot enumerate the internal directory.
 * - Active plugins may override or isolate directory results via `plugin.searchUsers`.
 */
userRoutes.get('/search', async (c) => {
  const user = requireAuth(c);
  if (!user) return c.json({ ok: false, error: 'Unauthorized' }, 401);

  if (!user.canSearchUsers) {
    return c.json(
      { ok: false, error: 'External collaborators cannot search the internal member directory' },
      403
    );
  }

  const services = c.get('services');
  const q = (c.req.query('q') || '').trim().toLowerCase();

  if (services.plugin.searchUsers) {
    const pluginResults = await services.plugin.searchUsers({ services, user, query: q });
    if (pluginResults !== null) {
      return c.json({ ok: true, users: pluginResults });
    }
  }

  const like = `%${q}%`;
  const rows = await withUserDirectorySchemaHeal(services.db, () =>
    services.db.all<{
      id: string;
      email: string;
      display_name: string;
      department: string;
      default_roles_json: string;
    }>(
      `SELECT id, email, display_name, department, default_roles_json
       FROM users
       WHERE is_disabled = 0
         AND (? = '' OR lower(email) LIKE ? OR lower(display_name) LIKE ? OR lower(department) LIKE ?)
       ORDER BY COALESCE(last_login_at, created_at) DESC, email ASC
       LIMIT 15`,
      [q, like, like, like]
    )
  );

  const isolatedIds = services.plugin.getIsolatedProjectIds
    ? await services.plugin.getIsolatedProjectIds(services)
    : new Set<string>();

  const realRoleMap = new Map<string, ProjectRole[]>();
  if (rows.length > 0) {
    const emails = rows.map((r) => r.email.toLowerCase());
    const placeholders = emails.map(() => '?').join(', ');
    const memberRows = await services.db.all<{
      project_id: string;
      email: string;
      roles_json: string;
    }>(
      `SELECT pm.project_id, lower(pm.email) AS email, pm.roles_json
       FROM project_members pm
       WHERE lower(pm.email) IN (${placeholders})
       ORDER BY pm.created_at DESC`,
      emails
    );
    for (const mr of memberRows) {
      if (isolatedIds.has(mr.project_id) || realRoleMap.has(mr.email)) continue;
      const roles = parseFunctionalRoles(mr.roles_json);
      if (roles.length > 0) {
        realRoleMap.set(mr.email, roles);
      }
    }
  }

  return c.json({
    ok: true,
    users: rows.map((u) => {
      const displayName = u.display_name || u.email.split('@')[0] || u.email;
      const department = (u.department || '').trim();
      const normEmail = u.email.toLowerCase();
      const dirDefaultRoles = parseStoredDefaultRoles(u.default_roles_json);
      const suggestedRoles =
        dirDefaultRoles.length > 0
          ? dirDefaultRoles
          : realRoleMap.get(normEmail) || inferRolesFromDisplayName(displayName);
      return {
        id: u.id,
        email: u.email,
        displayName,
        department,
        suggestedRoles,
      };
    }),
  });
});
