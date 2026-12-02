/**
 * User Directory Service (Workers-pure, zero Node-only imports)
 * - Idempotent SQLite / Cloudflare D1 column upgrade & zero-overhead self-heal
 * - Company roster CSV / TSV (Excel/WPS/Feishu paste) parser, validator, template & exporter
 * - Default functional role normalization & managed user DTO mapping
 */

import type { AppConfig, ProjectRole } from '../types.js';
import {
  ensureUserDirectoryColumns,
  isAdminGrantEmail,
  isValidEmailFormat,
  matchesAllowlistPatterns,
  normalizeEmail,
  withUserDirectorySchemaHeal,
} from './auth-service.js';

export { ensureUserDirectoryColumns, withUserDirectorySchemaHeal };

export const USER_IMPORT_MAX_ROWS = 500;
export const DIRECTORY_FUNCTIONAL_ROLES: readonly ProjectRole[] = ['pm', 'designer', 'dev', 'qa'];

const FUNCTIONAL_ROLE_SET = new Set<ProjectRole>(DIRECTORY_FUNCTIONAL_ROLES);

const ROLE_ALIAS_MAP: Record<string, ProjectRole> = {
  pm: 'pm',
  product: 'pm',
  'product-manager': 'pm',
  'product_manager': 'pm',
  产品: 'pm',
  产品经理: 'pm',
  designer: 'designer',
  design: 'designer',
  ui: 'designer',
  ux: 'designer',
  'ui/ux': 'designer',
  视觉: 'designer',
  交互: 'designer',
  设计: 'designer',
  设计师: 'designer',
  dev: 'dev',
  developer: 'dev',
  eng: 'dev',
  engineer: 'dev',
  fe: 'dev',
  be: 'dev',
  frontend: 'dev',
  backend: 'dev',
  fullstack: 'dev',
  研发: 'dev',
  开发: 'dev',
  前端: 'dev',
  后端: 'dev',
  全栈: 'dev',
  qa: 'qa',
  qc: 'qa',
  test: 'qa',
  tester: 'qa',
  测试: 'qa',
  测试工程师: 'qa',
};

const HEADER_ALIAS_MAP: Record<string, 'email' | 'displayName' | 'department' | 'defaultRoles' | 'memberType'> = {
  email: 'email',
  mail: 'email',
  'e-mail': 'email',
  emailaddress: 'email',
  邮箱: 'email',
  电子邮箱: 'email',
  企业邮箱: 'email',
  工作邮箱: 'email',
  displayname: 'displayName',
  name: 'displayName',
  fullname: 'displayName',
  username: 'displayName',
  姓名: 'displayName',
  昵称: 'displayName',
  名字: 'displayName',
  成员姓名: 'displayName',
  用户姓名: 'displayName',
  显示名称: 'displayName',
  department: 'department',
  dept: 'department',
  team: 'department',
  部门: 'department',
  所属部门: 'department',
  团队: 'department',
  defaultroles: 'defaultRoles',
  roles: 'defaultRoles',
  role: 'defaultRoles',
  functionalroles: 'defaultRoles',
  默认职能: 'defaultRoles',
  职能: 'defaultRoles',
  角色: 'defaultRoles',
  默认角色: 'defaultRoles',
  岗位职能: 'defaultRoles',
  membertype: 'memberType',
  type: 'memberType',
  usertype: 'memberType',
  access: 'memberType',
  成员类型: 'memberType',
  类型: 'memberType',
  用户类型: 'memberType',
  身份: 'memberType',
};

const INTERNAL_TYPE_ALIASES = new Set([
  'internal',
  'member',
  'company',
  'staff',
  'employee',
  '1',
  'true',
  'yes',
  '内部',
  '内部成员',
  '正式员工',
  '员工',
]);

const EXTERNAL_TYPE_ALIASES = new Set([
  'external',
  'guest',
  'contractor',
  'vendor',
  'collaborator',
  '0',
  'false',
  'no',
  '外部',
  '外部协作者',
  '访客',
  '外包',
]);

export function parseStoredDefaultRoles(rolesJson?: string | null): ProjectRole[] {
  if (!rolesJson) return [];
  try {
    const parsed = JSON.parse(rolesJson);
    if (!Array.isArray(parsed)) return [];
    return Array.from(
      new Set(parsed.filter((r): r is ProjectRole => FUNCTIONAL_ROLE_SET.has(r)))
    );
  } catch {
    return [];
  }
}

export function parseDefaultRolesInput(
  raw: unknown
): { ok: true; roles: ProjectRole[]; explicit: boolean } | { ok: false; invalidTokens: string[] } {
  if (raw === undefined || raw === null) {
    return { ok: true, roles: [], explicit: false };
  }

  let tokens: string[] = [];
  if (Array.isArray(raw)) {
    tokens = raw
      .map((item) => String(item ?? '').trim())
      .filter(Boolean);
    if (tokens.length === 0) {
      return { ok: true, roles: [], explicit: true };
    }
  } else {
    const str = String(raw).trim();
    if (!str) {
      return { ok: true, roles: [], explicit: false };
    }
    tokens = str
      .split(/[,;；、|/\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  const roles = new Set<ProjectRole>();
  const invalidTokens: string[] = [];
  for (const token of tokens) {
    const mapped = ROLE_ALIAS_MAP[token.toLowerCase()];
    if (mapped) {
      roles.add(mapped);
    } else {
      invalidTokens.push(token);
    }
  }

  if (invalidTokens.length > 0) {
    return { ok: false, invalidTokens };
  }
  return { ok: true, roles: Array.from(roles), explicit: true };
}

export function parseMemberTypeInput(
  raw: unknown
): { ok: true; memberType: 'internal' | 'external'; isAllowlisted: boolean; explicit: boolean } | { ok: false; raw: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, memberType: 'internal', isAllowlisted: true, explicit: false };
  }
  const normalized = String(raw).trim().toLowerCase();
  if (!normalized) {
    return { ok: true, memberType: 'internal', isAllowlisted: true, explicit: false };
  }
  if (INTERNAL_TYPE_ALIASES.has(normalized)) {
    return { ok: true, memberType: 'internal', isAllowlisted: true, explicit: true };
  }
  if (EXTERNAL_TYPE_ALIASES.has(normalized)) {
    return { ok: true, memberType: 'external', isAllowlisted: false, explicit: true };
  }
  return { ok: false, raw: String(raw).trim() };
}

export interface ManagedUserDbRow {
  id: string;
  email: string;
  display_name: string;
  department?: string | null;
  default_roles_json?: string | null;
  is_system_admin: number;
  is_allowlisted: number;
  is_disabled?: number | null;
  disabled_at?: string | null;
  last_login_at?: string | null;
  created_at: string;
}

export interface ManagedUserRecord {
  id: string;
  email: string;
  displayName: string;
  department: string;
  defaultRoles: ProjectRole[];
  memberType: 'internal' | 'external';
  isAllowlisted: boolean;
  isSystemAdmin: boolean;
  isEnvAdmin: boolean;
  isEnvAllowlisted: boolean;
  isDisabled: boolean;
  disabledAt: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  projectCount: number;
  canHardDelete: boolean;
}

export interface UserDirectorySummary {
  total: number;
  active: number;
  disabled: number;
  internal: number;
  external: number;
  admins: number;
}

export function toManagedUserRecord(
  row: ManagedUserDbRow,
  config: AppConfig,
  projectCount: number
): ManagedUserRecord {
  const email = normalizeEmail(row.email);
  const isEnvAdmin = isAdminGrantEmail(email, config.adminGrants);
  const isEnvAllowlisted = matchesAllowlistPatterns(email, config.authAllowedEmails);
  const isSystemAdmin = isEnvAdmin || row.is_system_admin === 1;
  const isAllowlisted = isSystemAdmin || row.is_allowlisted === 1;
  const isDisabled = !isEnvAdmin && row.is_disabled === 1;
  const lastLoginAt = row.last_login_at || null;

  return {
    id: row.id,
    email,
    displayName: (row.display_name || email.split('@')[0] || email).trim(),
    department: (row.department || '').trim(),
    defaultRoles: parseStoredDefaultRoles(row.default_roles_json),
    memberType: isAllowlisted ? 'internal' : 'external',
    isAllowlisted,
    isSystemAdmin,
    isEnvAdmin,
    isEnvAllowlisted,
    isDisabled,
    disabledAt: isDisabled ? row.disabled_at || null : null,
    lastLoginAt,
    createdAt: row.created_at,
    projectCount,
    canHardDelete: !lastLoginAt && projectCount === 0 && !isEnvAdmin,
  };
}

export function computeDirectorySummary(users: ManagedUserRecord[]): UserDirectorySummary {
  let active = 0;
  let disabled = 0;
  let internal = 0;
  let external = 0;
  let admins = 0;
  for (const u of users) {
    if (u.isDisabled) disabled += 1;
    else active += 1;
    if (u.memberType === 'internal') internal += 1;
    else external += 1;
    if (u.isSystemAdmin) admins += 1;
  }
  return {
    total: users.length,
    active,
    disabled,
    internal,
    external,
    admins,
  };
}

function detectDelimiter(text: string): ',' | '\t' | ';' {
  const firstLine =
    text
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.length > 0) || '';
  let inQuotes = false;
  let tabs = 0;
  let commas = 0;
  let semicolons = 0;
  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (ch === '\t') tabs += 1;
      else if (ch === ',') commas += 1;
      else if (ch === ';') semicolons += 1;
    }
  }
  if (tabs > 0 && tabs >= commas) return '\t';
  if (commas > 0) return ',';
  if (semicolons > 0) return ';';
  return ',';
}

/**
 * RFC 4180 compliant CSV / TSV parser supporting quoted fields, escaped quotes,
 * multiline quoted cells, and automatic delimiter detection (CSV & Excel/WPS/Feishu TSV paste).
 */
export function parseDelimitedTable(rawText: string): {
  delimiter: ',' | '\t' | ';';
  rows: string[][];
} {
  const cleaned = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const delimiter = detectDelimiter(cleaned);

  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"' && cell.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell.trim());
      cell = '';
    } else if (ch === '\n') {
      row.push(cell.trim());
      if (row.some((c) => c.length > 0)) {
        rows.push(row);
      }
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  row.push(cell.trim());
  if (row.some((c) => c.length > 0)) {
    rows.push(row);
  }

  return { delimiter, rows };
}

export interface ParsedRosterRow {
  rowNumber: number;
  email: string;
  displayName: string;
  displayNameExplicit: boolean;
  department: string;
  departmentExplicit: boolean;
  defaultRoles: ProjectRole[];
  defaultRolesExplicit: boolean;
  memberType: 'internal' | 'external';
  isAllowlisted: boolean;
  memberTypeExplicit: boolean;
  errors: string[];
}

export interface RosterParseResult {
  ok: true;
  delimiter: ',' | '\t' | ';';
  hasHeader: boolean;
  rows: ParsedRosterRow[];
}

export interface RosterParseFailure {
  ok: false;
  error: string;
}

function normalizeHeaderKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[*＊\s_\-()（）]+/g, '');
}

export function parseRosterImportText(rawText: string): RosterParseResult | RosterParseFailure {
  const trimmed = (rawText || '').replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Please upload a CSV file or paste spreadsheet rows first.' };
  }

  const { delimiter, rows: matrix } = parseDelimitedTable(trimmed);
  if (matrix.length === 0) {
    return { ok: false, error: 'No non-empty rows were found in the input.' };
  }

  const firstRow = matrix[0]!;
  const firstCellEmail = normalizeEmail(firstRow[0] || '');
  const looksHeaderless = isValidEmailFormat(firstCellEmail);

  const colMap: Partial<Record<'email' | 'displayName' | 'department' | 'defaultRoles' | 'memberType', number>> = {};
  let dataStartIndex = 0;

  if (looksHeaderless) {
    colMap.email = 0;
    colMap.displayName = 1;
    colMap.department = 2;
    colMap.defaultRoles = 3;
    colMap.memberType = 4;
    dataStartIndex = 0;
  } else {
    firstRow.forEach((cell, idx) => {
      const key = HEADER_ALIAS_MAP[normalizeHeaderKey(cell)];
      if (key && colMap[key] === undefined) {
        colMap[key] = idx;
      }
    });
    if (colMap.email === undefined) {
      return {
        ok: false,
        error:
          'Missing required "email" (or "邮箱") header column. Download the template or include an email header in row 1.',
      };
    }
    dataStartIndex = 1;
  }

  const dataRows = matrix.slice(dataStartIndex);
  if (dataRows.length === 0) {
    return { ok: false, error: 'Header found, but no user data rows were present.' };
  }
  if (dataRows.length > USER_IMPORT_MAX_ROWS) {
    return {
      ok: false,
      error: `Import batch exceeds the ${USER_IMPORT_MAX_ROWS}-row limit (${dataRows.length} rows provided). Please split into smaller batches.`,
    };
  }

  const seenEmails = new Set<string>();
  const parsedRows: ParsedRosterRow[] = [];

  for (let i = 0; i < dataRows.length; i++) {
    const rawRow = dataRows[i]!;
    const rowNumber = dataStartIndex + i + 1;
    const errors: string[] = [];

    const rawEmail = colMap.email !== undefined ? rawRow[colMap.email] || '' : '';
    const email = normalizeEmail(rawEmail);
    if (!isValidEmailFormat(email)) {
      errors.push('Invalid email address');
    } else if (seenEmails.has(email)) {
      errors.push('Duplicate email in import batch');
    } else {
      seenEmails.add(email);
    }

    const rawName = colMap.displayName !== undefined ? (rawRow[colMap.displayName] || '').trim() : '';
    if (rawName.length > 80) {
      errors.push('Display name exceeds 80 characters');
    }

    const rawDept = colMap.department !== undefined ? (rawRow[colMap.department] || '').trim() : '';
    if (rawDept.length > 80) {
      errors.push('Department exceeds 80 characters');
    }

    const rawRoles = colMap.defaultRoles !== undefined ? (rawRow[colMap.defaultRoles] || '').trim() : '';
    const rolesRes = parseDefaultRolesInput(rawRoles);
    let defaultRoles: ProjectRole[] = [];
    let defaultRolesExplicit = false;
    if (!rolesRes.ok) {
      errors.push(`Unknown role(s): ${rolesRes.invalidTokens.join(', ')} (allowed: pm, designer, dev, qa)`);
    } else {
      defaultRoles = rolesRes.roles;
      defaultRolesExplicit = rolesRes.explicit;
    }

    const rawMemberType = colMap.memberType !== undefined ? (rawRow[colMap.memberType] || '').trim() : '';
    const memberTypeRes = parseMemberTypeInput(rawMemberType);
    let memberType: 'internal' | 'external' = 'internal';
    let isAllowlisted = true;
    let memberTypeExplicit = false;
    if (!memberTypeRes.ok) {
      errors.push(`Invalid member_type "${memberTypeRes.raw}" (allowed: internal, external)`);
    } else {
      memberType = memberTypeRes.memberType;
      isAllowlisted = memberTypeRes.isAllowlisted;
      memberTypeExplicit = memberTypeRes.explicit;
    }

    parsedRows.push({
      rowNumber,
      email,
      displayName: rawName || (email.includes('@') ? email.split('@')[0] || email : ''),
      displayNameExplicit: rawName.length > 0,
      department: rawDept,
      departmentExplicit: rawDept.length > 0,
      defaultRoles,
      defaultRolesExplicit,
      memberType,
      isAllowlisted,
      memberTypeExplicit,
      errors,
    });
  }

  return {
    ok: true,
    delimiter,
    hasHeader: !looksHeaderless,
    rows: parsedRows,
  };
}

export function escapeCsvCell(value: string, sanitizeFormula = true): string {
  let text = String(value ?? '');
  if (sanitizeFormula && /^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function buildRosterCsvTemplate(locale: 'en' | 'zh-CN' = 'en'): string {
  const header = 'email,display_name,department,default_roles,member_type';
  const rows =
    locale === 'zh-CN'
      ? [
          ['alice@example.com', '张明', '产品研发中心', 'pm', 'internal'],
          ['bob@example.com', '李华', '前端架构组', 'dev', 'internal'],
          ['carol@example.com', '王芳', '质量保障部', 'qa,designer', 'internal'],
          ['partner@example.org', '外包顾问', '外部合作', 'dev', 'external'],
        ]
      : [
          ['alice@example.com', 'Alice Chen', 'Product', 'pm', 'internal'],
          ['bob@example.com', 'Bob Lin', 'Engineering', 'dev', 'internal'],
          ['carol@example.com', 'Carol Wu', 'QA & Design', 'qa,designer', 'internal'],
          ['partner@example.org', 'External Partner', 'Agency', 'dev', 'external'],
        ];

  const lines = [
    header,
    ...rows.map((r) =>
      [
        escapeCsvCell(r[0]!, false),
        escapeCsvCell(r[1]!),
        escapeCsvCell(r[2]!),
        escapeCsvCell(r[3]!, false),
        escapeCsvCell(r[4]!, false),
      ].join(',')
    ),
  ];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export function buildUsersExportCsv(users: ManagedUserRecord[]): string {
  const header = 'email,display_name,department,default_roles,member_type';
  const lines = [
    header,
    ...users.map((u) =>
      [
        escapeCsvCell(u.email, false),
        escapeCsvCell(u.displayName),
        escapeCsvCell(u.department),
        escapeCsvCell(u.defaultRoles.join(','), false),
        escapeCsvCell(u.memberType, false),
      ].join(',')
    ),
  ];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
