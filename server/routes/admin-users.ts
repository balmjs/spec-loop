/**
 * Admin User Directory Management Routes (`/api/v1/admin/users/*`)
 * - Full lifecycle CRUD for system admins (add, edit profile/roles/type, grant/revoke admin, disable/enable, safe delete)
 * - Two-step zero-dependency CSV / TSV bulk roster import (preview + commit) & round-trip CSV export
 * - Neutral plugin SPI hooks (`filterManagedUsers`, `beforeUserDirectoryMutation`) for directory isolation & seat limits
 */

import { Hono } from 'hono';
import type { AppServices, HonoAppEnv, ProjectRole } from '../types.js';
import { requireAuth } from '../middleware/auth-guard.js';
import { createId } from '../utils/crypto.js';
import {
  isAdminGrantEmail,
  isValidEmailFormat,
  normalizeEmail,
  withUserDirectorySchemaHeal,
} from '../services/auth-service.js';
import { writeAuditLog } from '../services/notification-service.js';
import {
  buildRosterCsvTemplate,
  buildUsersExportCsv,
  computeDirectorySummary,
  parseDefaultRolesInput,
  parseMemberTypeInput,
  parseRosterImportText,
  toManagedUserRecord,
  type ManagedUserDbRow,
  type ManagedUserRecord,
  type ParsedRosterRow,
} from '../services/user-directory-service.js';

export const adminUsersRoutes = new Hono<HonoAppEnv>();

export type ImportConflictMode = 'skip' | 'update_non_empty';

export interface ImportPreviewRow {
  rowNumber: number;
  email: string;
  displayName: string;
  department: string;
  defaultRoles: ProjectRole[];
  memberType: 'internal' | 'external';
  action: 'create' | 'update' | 'skip' | 'error';
  reason: string;
  errors: string[];
  changedFields?: string[];
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((v, idx) => v === sb[idx]);
}

async function fetchProjectCountMap(services: AppServices): Promise<Map<string, number>> {
  const isolatedIds = services.plugin.getIsolatedProjectIds
    ? await services.plugin.getIsolatedProjectIds(services)
    : new Set<string>();

  const rows = await services.db.all<{ project_id: string; email: string }>(
    'SELECT project_id, lower(email) AS email FROM project_members'
  );
  const map = new Map<string, number>();
  for (const row of rows) {
    if (isolatedIds.has(row.project_id)) continue;
    map.set(row.email, (map.get(row.email) || 0) + 1);
  }
  return map;
}

export async function loadManagedUsers(services: AppServices): Promise<{
  allDbUsers: ManagedUserDbRow[];
  managedUsers: ManagedUserRecord[];
  hiddenEmailSet: Set<string>;
}> {
  const [rawRows, projectCounts] = await Promise.all([
    withUserDirectorySchemaHeal(services.db, () =>
      services.db.all<ManagedUserDbRow>(
        `SELECT id, email, display_name, department, default_roles_json,
                is_system_admin, is_allowlisted, is_disabled, disabled_at, last_login_at, created_at
         FROM users
         ORDER BY is_disabled ASC, is_system_admin DESC, COALESCE(last_login_at, created_at) DESC, email ASC`
      )
    ),
    fetchProjectCountMap(services),
  ]);

  let visibleRows = rawRows;
  if (services.plugin.filterManagedUsers) {
    visibleRows = await services.plugin.filterManagedUsers({ services, users: rawRows });
  } else if (services.plugin.extendAdminOverview) {
    const ext = await services.plugin.extendAdminOverview({ services, users: rawRows });
    if (ext.filteredUsers) {
      visibleRows = ext.filteredUsers as ManagedUserDbRow[];
    }
  }

  const visibleEmailSet = new Set(visibleRows.map((u) => normalizeEmail(u.email)));
  const hiddenEmailSet = new Set<string>();
  for (const row of rawRows) {
    const norm = normalizeEmail(row.email);
    if (!visibleEmailSet.has(norm)) {
      hiddenEmailSet.add(norm);
    }
  }

  const managedUsers = visibleRows.map((row) =>
    toManagedUserRecord(row, services.config, projectCounts.get(normalizeEmail(row.email)) || 0)
  );

  return { allDbUsers: rawRows, managedUsers, hiddenEmailSet };
}

function filterUsersList(
  users: ManagedUserRecord[],
  query: {
    q?: string;
    department?: string;
    memberType?: string;
    role?: string;
    status?: string;
    adminOnly?: string;
  }
): ManagedUserRecord[] {
  const q = (query.q || '').trim().toLowerCase();
  const dept = (query.department || '').trim().toLowerCase();
  const memberType = (query.memberType || 'all').trim().toLowerCase();
  const role = (query.role || 'all').trim().toLowerCase();
  const status = (query.status || 'all').trim().toLowerCase();
  const adminOnly = query.adminOnly === '1' || query.adminOnly === 'true';

  return users.filter((u) => {
    if (q) {
      const hit =
        u.email.toLowerCase().includes(q) ||
        u.displayName.toLowerCase().includes(q) ||
        u.department.toLowerCase().includes(q);
      if (!hit) return false;
    }
    if (dept && dept !== 'all') {
      if (dept === '__none__') {
        if (u.department) return false;
      } else if (u.department.toLowerCase() !== dept) {
        return false;
      }
    }
    if (memberType === 'internal' && u.memberType !== 'internal') return false;
    if (memberType === 'external' && u.memberType !== 'external') return false;
    if (role && role !== 'all' && !u.defaultRoles.includes(role as ProjectRole)) return false;
    if (status === 'active' && u.isDisabled) return false;
    if (status === 'disabled' && !u.isDisabled) return false;
    if (adminOnly && !u.isSystemAdmin) return false;
    return true;
  });
}

function planRosterImport(
  parsedRows: ParsedRosterRow[],
  existingByEmail: Map<string, ManagedUserRecord>,
  hiddenEmailSet: Set<string>,
  conflictMode: ImportConflictMode,
  actorIsEnvAdmin: boolean,
  adminGrants: string[]
): {
  rows: ImportPreviewRow[];
  toCreate: ParsedRosterRow[];
  toUpdate: Array<{
    existing: ManagedUserRecord;
    nextDisplayName: string;
    nextDepartment: string;
    nextDefaultRoles: ProjectRole[];
    nextIsAllowlisted: boolean;
    changedFields: string[];
  }>;
  summary: { total: number; create: number; update: number; skip: number; error: number };
} {
  const previewRows: ImportPreviewRow[] = [];
  const toCreate: ParsedRosterRow[] = [];
  const toUpdate: Array<{
    existing: ManagedUserRecord;
    nextDisplayName: string;
    nextDepartment: string;
    nextDefaultRoles: ProjectRole[];
    nextIsAllowlisted: boolean;
    changedFields: string[];
  }> = [];

  let createCount = 0;
  let updateCount = 0;
  let skipCount = 0;
  let errorCount = 0;

  for (const row of parsedRows) {
    if (row.errors.length > 0) {
      errorCount += 1;
      previewRows.push({
        rowNumber: row.rowNumber,
        email: row.email,
        displayName: row.displayName,
        department: row.department,
        defaultRoles: row.defaultRoles,
        memberType: row.memberType,
        action: 'error',
        reason: row.errors.join('; '),
        errors: row.errors,
      });
      continue;
    }

    if (hiddenEmailSet.has(row.email)) {
      errorCount += 1;
      const err = 'Reserved or plugin-managed email cannot be imported';
      previewRows.push({
        rowNumber: row.rowNumber,
        email: row.email,
        displayName: row.displayName,
        department: row.department,
        defaultRoles: row.defaultRoles,
        memberType: row.memberType,
        action: 'error',
        reason: err,
        errors: [err],
      });
      continue;
    }

    const existing = existingByEmail.get(row.email);
    if (!existing) {
      if (!actorIsEnvAdmin && isAdminGrantEmail(row.email, adminGrants)) {
        errorCount += 1;
        const err = 'ADMIN_GRANTS root administrator emails can only be provisioned by root administrators';
        previewRows.push({
          rowNumber: row.rowNumber,
          email: row.email,
          displayName: row.displayName,
          department: row.department,
          defaultRoles: row.defaultRoles,
          memberType: row.memberType,
          action: 'error',
          reason: err,
          errors: [err],
        });
        continue;
      }
      createCount += 1;
      toCreate.push(row);
      previewRows.push({
        rowNumber: row.rowNumber,
        email: row.email,
        displayName: row.displayName,
        department: row.department,
        defaultRoles: row.defaultRoles,
        memberType: row.memberType,
        action: 'create',
        reason: 'New user',
        errors: [],
      });
      continue;
    }

    if (existing.isEnvAdmin) {
      skipCount += 1;
      previewRows.push({
        rowNumber: row.rowNumber,
        email: row.email,
        displayName: existing.displayName,
        department: existing.department,
        defaultRoles: existing.defaultRoles,
        memberType: existing.memberType,
        action: 'skip',
        reason: 'Protected root administrator (ENV LOCKED)',
        errors: [],
      });
      continue;
    }

    if (!actorIsEnvAdmin && existing.isSystemAdmin) {
      skipCount += 1;
      previewRows.push({
        rowNumber: row.rowNumber,
        email: row.email,
        displayName: existing.displayName,
        department: existing.department,
        defaultRoles: existing.defaultRoles,
        memberType: existing.memberType,
        action: 'skip',
        reason: 'Protected administrator (requires ADMIN_GRANTS)',
        errors: [],
      });
      continue;
    }

    if (conflictMode === 'skip') {
      skipCount += 1;
      previewRows.push({
        rowNumber: row.rowNumber,
        email: row.email,
        displayName: row.displayName,
        department: row.department,
        defaultRoles: row.defaultRoles,
        memberType: row.memberType,
        action: 'skip',
        reason: 'Already exists (skip mode)',
        errors: [],
      });
      continue;
    }

    // conflictMode === 'update_non_empty' (never modifies isSystemAdmin or isDisabled)
    const nextDisplayName = row.displayNameExplicit ? row.displayName : existing.displayName;
    const nextDepartment = row.departmentExplicit ? row.department : existing.department;
    const nextDefaultRoles = row.defaultRolesExplicit ? row.defaultRoles : existing.defaultRoles;
    // System admins remain internal members even if CSV mentions external
    const nextIsAllowlisted = existing.isSystemAdmin
      ? true
      : row.memberTypeExplicit
        ? row.isAllowlisted
        : existing.isAllowlisted;

    const changedFields: string[] = [];
    if (nextDisplayName !== existing.displayName) changedFields.push('displayName');
    if (nextDepartment !== existing.department) changedFields.push('department');
    if (!arraysEqual(nextDefaultRoles, existing.defaultRoles)) changedFields.push('defaultRoles');
    if (nextIsAllowlisted !== existing.isAllowlisted) changedFields.push('memberType');

    if (changedFields.length === 0) {
      skipCount += 1;
      previewRows.push({
        rowNumber: row.rowNumber,
        email: row.email,
        displayName: nextDisplayName,
        department: nextDepartment,
        defaultRoles: nextDefaultRoles,
        memberType: nextIsAllowlisted ? 'internal' : 'external',
        action: 'skip',
        reason: 'No profile changes',
        errors: [],
      });
      continue;
    }

    updateCount += 1;
    toUpdate.push({
      existing,
      nextDisplayName,
      nextDepartment,
      nextDefaultRoles,
      nextIsAllowlisted,
      changedFields,
    });
    previewRows.push({
      rowNumber: row.rowNumber,
      email: row.email,
      displayName: nextDisplayName,
      department: nextDepartment,
      defaultRoles: nextDefaultRoles,
      memberType: nextIsAllowlisted ? 'internal' : 'external',
      action: 'update',
      reason: `Update: ${changedFields.join(', ')}`,
      errors: [],
      changedFields,
    });
  }

  return {
    rows: previewRows,
    toCreate,
    toUpdate,
    summary: {
      total: parsedRows.length,
      create: createCount,
      update: updateCount,
      skip: skipCount,
      error: errorCount,
    },
  };
}

// Guard every route under /api/v1/admin/users
adminUsersRoutes.use('*', async (c, next) => {
  const actor = requireAuth(c);
  if (!actor || !actor.isSystemAdmin) {
    return c.json({ ok: false, error: 'Only system admins can manage users' }, 403);
  }
  await next();
});

adminUsersRoutes.get('/template', (c) => {
  const locale = c.req.query('locale') === 'zh-CN' ? 'zh-CN' : 'en';
  const csv = buildRosterCsvTemplate(locale);
  return new Response(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="specloop-users-template.csv"',
      'Cache-Control': 'no-store',
    },
  });
});

adminUsersRoutes.get('/export', async (c) => {
  const actor = requireAuth(c)!;
  const services = c.get('services');
  const { managedUsers } = await loadManagedUsers(services);
  const filtered = filterUsersList(managedUsers, {
    q: c.req.query('q'),
    department: c.req.query('department'),
    memberType: c.req.query('memberType'),
    role: c.req.query('role'),
    status: c.req.query('status'),
    adminOnly: c.req.query('adminOnly'),
  });

  await writeAuditLog(services, {
    projectId: 'SYSTEM',
    actorEmail: actor.email,
    action: 'users_exported',
    detail: { count: filtered.length },
  });

  const csv = buildUsersExportCsv(filtered);
  return new Response(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="specloop-users-export.csv"',
      'Cache-Control': 'no-store',
    },
  });
});

adminUsersRoutes.get('/', async (c) => {
  const services = c.get('services');
  const { managedUsers } = await loadManagedUsers(services);
  const summary = computeDirectorySummary(managedUsers);
  const departments = Array.from(
    new Set(managedUsers.map((u) => u.department).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b));

  const filtered = filterUsersList(managedUsers, {
    q: c.req.query('q'),
    department: c.req.query('department'),
    memberType: c.req.query('memberType'),
    role: c.req.query('role'),
    status: c.req.query('status'),
    adminOnly: c.req.query('adminOnly'),
  });

  const pageSize = Math.min(100, Math.max(1, Number(c.req.query('pageSize') || 25) || 25));
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(totalPages, Math.max(1, Number(c.req.query('page') || 1) || 1));
  const offset = (page - 1) * pageSize;
  const items = filtered.slice(offset, offset + pageSize);

  return c.json({
    ok: true,
    summary,
    departments,
    total,
    page,
    pageSize,
    totalPages,
    users: items,
  });
});

adminUsersRoutes.post('/', async (c) => {
  const actor = requireAuth(c)!;
  const services = c.get('services');

  const body = await c.req
    .json<{
      email?: string;
      displayName?: string;
      department?: string;
      defaultRoles?: ProjectRole[] | string;
      memberType?: 'internal' | 'external' | string;
      isSystemAdmin?: boolean;
    }>()
    .catch(() => ({} as Record<string, any>));

  const email = normalizeEmail(String(body.email || ''));
  if (!isValidEmailFormat(email)) {
    return c.json({ ok: false, error: 'Please enter a valid email address' }, 400);
  }

  const displayName = String(body.displayName || '').trim() || email.split('@')[0] || email;
  if (displayName.length > 80) {
    return c.json({ ok: false, error: 'Display name must be 80 characters or fewer' }, 400);
  }

  const department = String(body.department || '').trim();
  if (department.length > 80) {
    return c.json({ ok: false, error: 'Department must be 80 characters or fewer' }, 400);
  }

  const rolesRes = parseDefaultRolesInput(body.defaultRoles ?? []);
  if (!rolesRes.ok) {
    return c.json(
      { ok: false, error: `Invalid default roles: ${rolesRes.invalidTokens.join(', ')}` },
      400
    );
  }

  const memberTypeRes = parseMemberTypeInput(body.memberType);
  if (!memberTypeRes.ok) {
    return c.json({ ok: false, error: 'Invalid member type (must be internal or external)' }, 400);
  }

  const actorIsEnvAdmin = Boolean(actor.isEnvAdmin);
  const isEnvAdmin = isAdminGrantEmail(email, services.config.adminGrants);
  if (!actorIsEnvAdmin && isEnvAdmin) {
    return c.json(
      { ok: false, error: 'Only ADMIN_GRANTS root administrators can provision root administrator emails.' },
      403
    );
  }
  if (!actorIsEnvAdmin && Boolean(body.isSystemAdmin)) {
    return c.json(
      { ok: false, error: 'Only ADMIN_GRANTS root administrators can grant System Admin privileges.' },
      403
    );
  }
  const isSystemAdmin = isEnvAdmin || Boolean(body.isSystemAdmin);
  const isAllowlisted = isSystemAdmin ? true : memberTypeRes.isAllowlisted;

  if (services.plugin.beforeUserDirectoryMutation) {
    const decision = await services.plugin.beforeUserDirectoryMutation({
      c,
      services,
      actor,
      kind: 'create',
      targetEmail: email,
      activeSeatDelta: 1,
    });
    if (!decision.ok) {
      return c.json({ ok: false, error: decision.error }, decision.status);
    }
  }

  const existing = await withUserDirectorySchemaHeal(services.db, () =>
    services.db.get<{ id: string }>('SELECT id FROM users WHERE email = ?', [email])
  );
  if (existing) {
    return c.json({ ok: false, error: 'A user with this email already exists' }, 409);
  }

  const id = createId('usr');
  const now = new Date().toISOString();
  await services.db.run(
    `INSERT INTO users (id, email, display_name, department, default_roles_json, is_system_admin, is_allowlisted, is_disabled, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    [
      id,
      email,
      displayName,
      department,
      JSON.stringify(rolesRes.roles),
      isSystemAdmin ? 1 : 0,
      isAllowlisted ? 1 : 0,
      now,
    ]
  );

  // Backfill user_id if this email was already invited to any projects
  await services.db.run(
    "UPDATE project_members SET user_id = ? WHERE lower(email) = ? AND (user_id IS NULL OR user_id = '')",
    [id, email]
  );

  await writeAuditLog(services, {
    projectId: 'SYSTEM',
    actorEmail: actor.email,
    action: 'user_created',
    detail: {
      email,
      displayName,
      department,
      defaultRoles: rolesRes.roles,
      memberType: isAllowlisted ? 'internal' : 'external',
      isSystemAdmin,
    },
  });

  const projectCounts = await fetchProjectCountMap(services);
  const createdRow = await services.db.get<ManagedUserDbRow>(
    `SELECT id, email, display_name, department, default_roles_json,
            is_system_admin, is_allowlisted, is_disabled, disabled_at, last_login_at, created_at
     FROM users WHERE id = ?`,
    [id]
  );

  return c.json(
    {
      ok: true,
      user: createdRow
        ? toManagedUserRecord(createdRow, services.config, projectCounts.get(email) || 0)
        : null,
    },
    201
  );
});

adminUsersRoutes.patch('/:userId', async (c) => {
  const actor = requireAuth(c)!;
  const services = c.get('services');
  const userId = c.req.param('userId');

  const { managedUsers } = await loadManagedUsers(services);
  const target = managedUsers.find((u) => u.id === userId);
  if (!target) {
    return c.json({ ok: false, error: 'User not found' }, 404);
  }

  const actorIsEnvAdmin = Boolean(actor.isEnvAdmin);
  if (target.isEnvAdmin && !actorIsEnvAdmin) {
    return c.json(
      {
        ok: false,
        error: 'ADMIN_GRANTS root administrators are protected and cannot be modified by non-root administrators.',
      },
      403
    );
  }
  if (!actorIsEnvAdmin && target.isSystemAdmin && target.id !== actor.id) {
    return c.json(
      {
        ok: false,
        error: 'Only ADMIN_GRANTS root administrators can modify, disable, or demote other system administrators.',
      },
      403
    );
  }

  const body = await c.req
    .json<{
      displayName?: string;
      department?: string;
      defaultRoles?: ProjectRole[] | string;
      memberType?: 'internal' | 'external' | string;
      isSystemAdmin?: boolean;
      isDisabled?: boolean;
    }>()
    .catch(() => ({} as Record<string, any>));

  let nextDisplayName = target.displayName;
  if (body.displayName !== undefined) {
    const trimmed = String(body.displayName).trim();
    if (!trimmed) {
      return c.json({ ok: false, error: 'Display name cannot be empty' }, 400);
    }
    if (trimmed.length > 80) {
      return c.json({ ok: false, error: 'Display name must be 80 characters or fewer' }, 400);
    }
    nextDisplayName = trimmed;
  }

  let nextDepartment = target.department;
  if (body.department !== undefined) {
    const trimmed = String(body.department).trim();
    if (trimmed.length > 80) {
      return c.json({ ok: false, error: 'Department must be 80 characters or fewer' }, 400);
    }
    nextDepartment = trimmed;
  }

  let nextDefaultRoles = target.defaultRoles;
  if (body.defaultRoles !== undefined) {
    const rolesRes = parseDefaultRolesInput(body.defaultRoles);
    if (!rolesRes.ok) {
      return c.json(
        { ok: false, error: `Invalid default roles: ${rolesRes.invalidTokens.join(', ')}` },
        400
      );
    }
    nextDefaultRoles = rolesRes.roles;
  }

  let nextIsSystemAdmin = target.isSystemAdmin;
  if (body.isSystemAdmin !== undefined) {
    const requestedAdmin = Boolean(body.isSystemAdmin);
    if (target.isEnvAdmin && !requestedAdmin) {
      return c.json(
        {
          ok: false,
          error: 'This administrator is locked by ADMIN_GRANTS environment variable and cannot be demoted in UI.',
        },
        403
      );
    }
    if (!actorIsEnvAdmin && requestedAdmin !== target.isSystemAdmin) {
      return c.json(
        { ok: false, error: 'Only ADMIN_GRANTS root administrators can grant or revoke System Admin privileges.' },
        403
      );
    }
    if (target.id === actor.id && !requestedAdmin) {
      return c.json({ ok: false, error: 'You cannot revoke your own system administrator role.' }, 400);
    }
    nextIsSystemAdmin = requestedAdmin;
  }

  let nextIsAllowlisted = target.isAllowlisted;
  if (body.memberType !== undefined) {
    const memberTypeRes = parseMemberTypeInput(body.memberType);
    if (!memberTypeRes.ok) {
      return c.json({ ok: false, error: 'Invalid member type (must be internal or external)' }, 400);
    }
    if (target.isEnvAdmin && !memberTypeRes.isAllowlisted) {
      return c.json(
        { ok: false, error: 'Environment-locked system administrators must remain internal members.' },
        403
      );
    }
    nextIsAllowlisted = memberTypeRes.isAllowlisted;
  }
  if (nextIsSystemAdmin) {
    nextIsAllowlisted = true;
  }

  let nextIsDisabled = target.isDisabled;
  if (body.isDisabled !== undefined) {
    const requestedDisabled = Boolean(body.isDisabled);
    if (target.isEnvAdmin && requestedDisabled) {
      return c.json(
        {
          ok: false,
          error: 'This administrator is locked by ADMIN_GRANTS environment variable and cannot be disabled in UI.',
        },
        403
      );
    }
    if (target.id === actor.id && requestedDisabled) {
      return c.json({ ok: false, error: 'You cannot disable your own account.' }, 400);
    }
    nextIsDisabled = requestedDisabled;
  }

  const activeSeatDelta = target.isDisabled && !nextIsDisabled ? 1 : 0;
  if (services.plugin.beforeUserDirectoryMutation) {
    const decision = await services.plugin.beforeUserDirectoryMutation({
      c,
      services,
      actor,
      kind: 'update',
      targetEmail: target.email,
      activeSeatDelta,
    });
    if (!decision.ok) {
      return c.json({ ok: false, error: decision.error }, decision.status);
    }
  }

  const now = new Date().toISOString();
  const nextDisabledAt = nextIsDisabled ? target.disabledAt || now : null;

  await services.db.run(
    `UPDATE users
     SET display_name = ?, department = ?, default_roles_json = ?,
         is_system_admin = ?, is_allowlisted = ?, is_disabled = ?, disabled_at = ?
     WHERE id = ?`,
    [
      nextDisplayName,
      nextDepartment,
      JSON.stringify(nextDefaultRoles),
      nextIsSystemAdmin ? 1 : 0,
      nextIsAllowlisted ? 1 : 0,
      nextIsDisabled ? 1 : 0,
      nextDisabledAt,
      target.id,
    ]
  );

  // Defense-in-depth: immediately purge PATs and open login challenges when disabling an account
  if (!target.isDisabled && nextIsDisabled) {
    await Promise.all([
      services.db.run('DELETE FROM api_tokens WHERE user_id = ?', [target.id]),
      services.db.run(
        'UPDATE auth_challenges SET consumed_at = ? WHERE email = ? AND consumed_at IS NULL',
        [now, target.email]
      ),
    ]);
  }

  let auditAction = 'user_updated';
  if (!target.isDisabled && nextIsDisabled) auditAction = 'user_disabled';
  else if (target.isDisabled && !nextIsDisabled) auditAction = 'user_enabled';
  else if (!target.isSystemAdmin && nextIsSystemAdmin) auditAction = 'user_admin_granted';
  else if (target.isSystemAdmin && !nextIsSystemAdmin) auditAction = 'user_admin_revoked';

  await writeAuditLog(services, {
    projectId: 'SYSTEM',
    actorEmail: actor.email,
    action: auditAction,
    detail: {
      email: target.email,
      displayName: nextDisplayName,
      department: nextDepartment,
      defaultRoles: nextDefaultRoles,
      memberType: nextIsAllowlisted ? 'internal' : 'external',
      isSystemAdmin: nextIsSystemAdmin,
      isDisabled: nextIsDisabled,
    },
  });

  const updatedRow = await services.db.get<ManagedUserDbRow>(
    `SELECT id, email, display_name, department, default_roles_json,
            is_system_admin, is_allowlisted, is_disabled, disabled_at, last_login_at, created_at
     FROM users WHERE id = ?`,
    [target.id]
  );

  return c.json({
    ok: true,
    user: updatedRow ? toManagedUserRecord(updatedRow, services.config, target.projectCount) : null,
  });
});

adminUsersRoutes.delete('/:userId', async (c) => {
  const actor = requireAuth(c)!;
  const services = c.get('services');
  const userId = c.req.param('userId');

  const { managedUsers } = await loadManagedUsers(services);
  const target = managedUsers.find((u) => u.id === userId);
  if (!target) {
    return c.json({ ok: false, error: 'User not found' }, 404);
  }

  const actorIsEnvAdmin = Boolean(actor.isEnvAdmin);
  if (target.isEnvAdmin) {
    return c.json(
      { ok: false, error: 'Environment-locked system administrators cannot be deleted.' },
      403
    );
  }
  if (!actorIsEnvAdmin && target.isSystemAdmin) {
    return c.json(
      { ok: false, error: 'Only ADMIN_GRANTS root administrators can delete administrator accounts.' },
      403
    );
  }
  if (target.id === actor.id) {
    return c.json({ ok: false, error: 'You cannot delete your own account.' }, 400);
  }
  if (!target.canHardDelete) {
    return c.json(
      {
        ok: false,
        error:
          'Only users who have never logged in and belong to no projects can be permanently deleted. Disable the account instead.',
      },
      400
    );
  }

  if (services.plugin.beforeUserDirectoryMutation) {
    const decision = await services.plugin.beforeUserDirectoryMutation({
      c,
      services,
      actor,
      kind: 'delete',
      targetEmail: target.email,
      activeSeatDelta: 0,
    });
    if (!decision.ok) {
      return c.json({ ok: false, error: decision.error }, decision.status);
    }
  }

  await Promise.all([
    services.db.run('DELETE FROM api_tokens WHERE user_id = ?', [target.id]),
    services.db.run('DELETE FROM auth_challenges WHERE email = ?', [target.email]),
  ]);
  await services.db.run('DELETE FROM users WHERE id = ?', [target.id]);

  await writeAuditLog(services, {
    projectId: 'SYSTEM',
    actorEmail: actor.email,
    action: 'user_deleted',
    detail: { email: target.email, displayName: target.displayName },
  });

  return c.json({ ok: true, deletedId: target.id, email: target.email });
});

adminUsersRoutes.post('/import/preview', async (c) => {
  const actor = requireAuth(c)!;
  const services = c.get('services');

  const body = await c.req
    .json<{ rawText?: string; conflictMode?: ImportConflictMode }>()
    .catch(() => ({} as Record<string, any>));

  const conflictMode: ImportConflictMode =
    body.conflictMode === 'update_non_empty' ? 'update_non_empty' : 'skip';

  const parsed = parseRosterImportText(String(body.rawText || ''));
  if (!parsed.ok) {
    return c.json({ ok: false, error: parsed.error }, 400);
  }

  const { managedUsers, hiddenEmailSet } = await loadManagedUsers(services);
  const existingByEmail = new Map(managedUsers.map((u) => [u.email, u]));
  const plan = planRosterImport(
    parsed.rows,
    existingByEmail,
    hiddenEmailSet,
    conflictMode,
    Boolean(actor.isEnvAdmin),
    services.config.adminGrants
  );

  // Also run plugin pre-check on preview if actionable rows exist, returning friendly quota/policy error
  const actionableEmails = [
    ...plan.toCreate.map((r) => r.email),
    ...plan.toUpdate.map((u) => u.existing.email),
  ];
  let pluginBlockError = '';
  if (actionableEmails.length > 0 && services.plugin.beforeUserDirectoryMutation) {
    const decision = await services.plugin.beforeUserDirectoryMutation({
      c,
      services,
      actor,
      kind: 'import',
      targetEmails: actionableEmails,
      activeSeatDelta: plan.toCreate.length,
    });
    if (!decision.ok) {
      pluginBlockError = decision.error;
    }
  }

  return c.json({
    ok: true,
    conflictMode,
    delimiter: parsed.delimiter,
    hasHeader: parsed.hasHeader,
    summary: plan.summary,
    pluginBlockError: pluginBlockError || undefined,
    rows: plan.rows,
  });
});

adminUsersRoutes.post('/import/commit', async (c) => {
  const actor = requireAuth(c)!;
  const services = c.get('services');

  const body = await c.req
    .json<{ rawText?: string; conflictMode?: ImportConflictMode }>()
    .catch(() => ({} as Record<string, any>));

  const conflictMode: ImportConflictMode =
    body.conflictMode === 'update_non_empty' ? 'update_non_empty' : 'skip';

  const parsed = parseRosterImportText(String(body.rawText || ''));
  if (!parsed.ok) {
    return c.json({ ok: false, error: parsed.error }, 400);
  }

  const { managedUsers, hiddenEmailSet } = await loadManagedUsers(services);
  const existingByEmail = new Map(managedUsers.map((u) => [u.email, u]));
  const plan = planRosterImport(
    parsed.rows,
    existingByEmail,
    hiddenEmailSet,
    conflictMode,
    Boolean(actor.isEnvAdmin),
    services.config.adminGrants
  );

  if (plan.summary.create === 0 && plan.summary.update === 0) {
    return c.json(
      {
        ok: false,
        error:
          plan.summary.error > 0
            ? 'No valid rows to import. Please fix the highlighted errors and retry.'
            : 'All valid rows already match existing records — nothing to import.',
      },
      400
    );
  }

  const actionableEmails = [
    ...plan.toCreate.map((r) => r.email),
    ...plan.toUpdate.map((u) => u.existing.email),
  ];

  if (services.plugin.beforeUserDirectoryMutation) {
    const decision = await services.plugin.beforeUserDirectoryMutation({
      c,
      services,
      actor,
      kind: 'import',
      targetEmails: actionableEmails,
      activeSeatDelta: plan.toCreate.length,
    });
    if (!decision.ok) {
      return c.json({ ok: false, error: decision.error }, decision.status);
    }
  }

  const now = new Date().toISOString();

  for (const row of plan.toCreate) {
    const id = createId('usr');
    const isEnvAdmin = isAdminGrantEmail(row.email, services.config.adminGrants);
    const isAllowlisted = isEnvAdmin ? true : row.isAllowlisted;
    await services.db.run(
      `INSERT INTO users (id, email, display_name, department, default_roles_json, is_system_admin, is_allowlisted, is_disabled, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      [
        id,
        row.email,
        row.displayName,
        row.department,
        JSON.stringify(row.defaultRoles),
        isEnvAdmin ? 1 : 0,
        isAllowlisted ? 1 : 0,
        now,
      ]
    );
    await services.db.run(
      "UPDATE project_members SET user_id = ? WHERE lower(email) = ? AND (user_id IS NULL OR user_id = '')",
      [id, row.email]
    );
  }

  for (const item of plan.toUpdate) {
    await services.db.run(
      `UPDATE users
       SET display_name = ?, department = ?, default_roles_json = ?, is_allowlisted = ?
       WHERE id = ?`,
      [
        item.nextDisplayName,
        item.nextDepartment,
        JSON.stringify(item.nextDefaultRoles),
        item.nextIsAllowlisted ? 1 : 0,
        item.existing.id,
      ]
    );
  }

  await writeAuditLog(services, {
    projectId: 'SYSTEM',
    actorEmail: actor.email,
    action: 'users_imported',
    detail: {
      conflictMode,
      created: plan.toCreate.length,
      updated: plan.toUpdate.length,
      skipped: plan.summary.skip,
      failed: plan.summary.error,
    },
  });

  const refreshed = await loadManagedUsers(services);
  return c.json({
    ok: true,
    conflictMode,
    created: plan.toCreate.length,
    updated: plan.toUpdate.length,
    skipped: plan.summary.skip,
    failed: plan.summary.error,
    directorySummary: computeDirectorySummary(refreshed.managedUsers),
  });
});
