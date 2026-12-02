import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootstrapNodeServices } from '../server/node-entry.js';
import { createNodeSqliteAdapter } from '../server/adapters/db-node-adapter.js';
import { createSpecLoopApp } from '../server/app.js';
import { parseAuthAllowedEmails, type AppServices } from '../server/types.js';
import type { SpecLoopServerPlugin } from '../server/plugin/types.js';
import {
  USER_IMPORT_MAX_ROWS,
  buildRosterCsvTemplate,
  buildUsersExportCsv,
  parseRosterImportText,
} from '../server/services/user-directory-service.js';

function extractCookie(res: Response): string {
  const raw = res.headers.get('set-cookie') || '';
  return raw.split(';')[0] || '';
}

async function loginEmail(app: ReturnType<typeof createSpecLoopApp>, email: string) {
  const reqRes = await app.request('/api/v1/auth/request-code', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  const reqBody = (await reqRes.json()) as any;
  if (!reqRes.ok) {
    return { ok: false, status: reqRes.status, body: reqBody, cookie: '' };
  }
  const verifyRes = await app.request('/api/v1/auth/verify-code', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, code: reqBody.devOtpCode }),
  });
  const verifyBody = (await verifyRes.json()) as any;
  return {
    ok: verifyRes.ok,
    status: verifyRes.status,
    body: verifyBody,
    cookie: extractCookie(verifyRes),
  };
}

describe('User Directory Parser, Auth Config & Full Admin Lifecycle', () => {
  it('parses AUTH_ALLOWED_EMAILS with unset wildcard default and explicit none/empty directory-only mode', () => {
    expect(parseAuthAllowedEmails(undefined)).toEqual(['*']);
    expect(parseAuthAllowedEmails('')).toEqual([]);
    expect(parseAuthAllowedEmails('   ')).toEqual([]);
    expect(parseAuthAllowedEmails('none')).toEqual([]);
    expect(parseAuthAllowedEmails('NONE')).toEqual([]);
    expect(parseAuthAllowedEmails('@company.com, lead@partner.org')).toEqual([
      '@company.com',
      'lead@partner.org',
    ]);
  });

  it('parses UTF-8 BOM CSV, bilingual headers, headerless TSV paste, validation errors, and formula-safe export', () => {
    // 1. Standard UTF-8 BOM template parses cleanly
    const tpl = buildRosterCsvTemplate('zh-CN');
    expect(tpl.startsWith('\uFEFF')).toBe(true);
    const parsedTpl = parseRosterImportText(tpl);
    expect(parsedTpl.ok).toBe(true);
    if (parsedTpl.ok) {
      expect(parsedTpl.hasHeader).toBe(true);
      expect(parsedTpl.rows).toHaveLength(4);
      expect(parsedTpl.rows.every((r) => r.errors.length === 0)).toBe(true);
      expect(parsedTpl.rows[2]!.defaultRoles).toEqual(['qa', 'designer']);
      expect(parsedTpl.rows[3]!.memberType).toBe('external');
    }

    // 2. Chinese headers + role/type aliases + validation errors
    const cnCsv = [
      '邮箱,姓名,部门,默认职能,成员类型',
      'pm@example.com,陈明,产品研发部,产品/开发,内部成员',
      'ext@example.org,外包同学,外包组,测试,外部协作者',
      'pm@example.com,重复邮箱,产品部,pm,internal',
      'bad-email,无效,研发部,unknown_role,invalid_type',
    ].join('\n');
    const parsedCn = parseRosterImportText(cnCsv);
    expect(parsedCn.ok).toBe(true);
    if (parsedCn.ok) {
      expect(parsedCn.rows[0]!.errors).toEqual([]);
      expect(parsedCn.rows[0]!.defaultRoles).toEqual(['pm', 'dev']);
      expect(parsedCn.rows[1]!.memberType).toBe('external');
      expect(parsedCn.rows[2]!.errors).toContain('Duplicate email in import batch');
      expect(parsedCn.rows[3]!.errors.length).toBeGreaterThanOrEqual(3);
    }

    // 3. Headerless Excel/WPS/Feishu TSV paste
    const tsv = 'zhao@example.com\t赵敏\t前端组\t前端\t内部\nqian@example.com\t钱伟\t测试组\tqa\texternal';
    const parsedTsv = parseRosterImportText(tsv);
    expect(parsedTsv.ok).toBe(true);
    if (parsedTsv.ok) {
      expect(parsedTsv.hasHeader).toBe(false);
      expect(parsedTsv.delimiter).toBe('\t');
      expect(parsedTsv.rows).toHaveLength(2);
      expect(parsedTsv.rows[0]!.defaultRoles).toEqual(['dev']);
      expect(parsedTsv.rows[1]!.memberType).toBe('external');
    }

    // 4. Rejects oversized batch (> 500 rows)
    const tooMany = ['email', ...Array.from({ length: USER_IMPORT_MAX_ROWS + 1 }, (_, i) => `u${i}@example.com`)].join(
      '\n'
    );
    const overRes = parseRosterImportText(tooMany);
    expect(overRes.ok).toBe(false);

    // 5. Neutralizes CSV formula injection in displayName/department
    const exported = buildUsersExportCsv([
      {
        id: 'u1',
        email: 'safe@example.com',
        displayName: '=CMD()',
        department: '+SUM(A1)',
        defaultRoles: ['dev'],
        memberType: 'internal',
        isAllowlisted: true,
        isSystemAdmin: false,
        isEnvAdmin: false,
        isEnvAllowlisted: false,
        isDisabled: false,
        disabledAt: null,
        lastLoginAt: null,
        createdAt: '2026-12-01T00:00:00Z',
        projectCount: 0,
        canHardDelete: true,
      },
    ]);
    expect(exported.startsWith('\uFEFF')).toBe(true);
    expect(exported).toContain("'=CMD()");
    expect(exported).toContain("'+SUM(A1)");
  });

  describe('End-to-End Admin User Directory, Real-Time Revocation, Deny-Wins & Bulk Import', () => {
    let tmpDir: string;
    let closeDb: () => void;
    let services: AppServices;
    let app: ReturnType<typeof createSpecLoopApp>;

    beforeAll(async () => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'specloop-users-dir-'));
      const boot = await bootstrapNodeServices({
        DATA_DIR: tmpDir,
        APP_BASE_URL: 'http://localhost:8080',
        AUTH_JWT_SECRET: 'test-user-directory-secret-min-32-bytes-ok',
        AUTH_ALLOWED_EMAILS: '@company.com',
        ADMIN_GRANTS: 'root@company.com',
        PROJECT_CREATION_POLICY: 'members',
        NODE_ENV: 'test',
      });
      services = boot.services;
      closeDb = boot.close;
      app = createSpecLoopApp(() => services);
    });

    afterAll(() => {
      closeDb?.();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('removes legacy /admin/allowlist, manages full user CRUD, instant disable/demotion, autocomplete priority, and CSV import/export', async () => {
      const rootLogin = await loginEmail(app, 'root@company.com');
      expect(rootLogin.ok).toBe(true);

      // 1. Legacy /admin/allowlist endpoint is removed (404)
      const legacyRes = await app.request('/api/v1/admin/allowlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: rootLogin.cookie },
        body: JSON.stringify({ email: 'legacy@example.org' }),
      });
      expect(legacyRes.status).toBe(404);

      // 2. Non-admin is forbidden from /admin/users
      const devLogin = await loginEmail(app, 'bob@company.com');
      expect(devLogin.ok).toBe(true);
      const blockedRes = await app.request('/api/v1/admin/users', {
        headers: { Cookie: devLogin.cookie },
      });
      expect(blockedRes.status).toBe(403);

      // 3. Create an internal non-domain user with department & defaultRoles (silent provisioning)
      const createRes = await app.request('/api/v1/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: rootLogin.cookie },
        body: JSON.stringify({
          email: 'alice@partner.example.org',
          displayName: 'Alice Chen',
          department: 'Platform Core',
          defaultRoles: ['pm', 'designer'],
          memberType: 'internal',
          isSystemAdmin: true,
        }),
      });
      expect(createRes.status).toBe(201);
      const created = ((await createRes.json()) as any).user;
      expect(created.email).toBe('alice@partner.example.org');
      expect(created.department).toBe('Platform Core');
      expect(created.defaultRoles).toEqual(['pm', 'designer']);
      expect(created.isSystemAdmin).toBe(true);
      expect(created.canHardDelete).toBe(true);

      // Duplicate email rejected with 409
      const dupRes = await app.request('/api/v1/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: rootLogin.cookie },
        body: JSON.stringify({ email: 'alice@partner.example.org' }),
      });
      expect(dupRes.status).toBe(409);

      // 4. Autocomplete (/api/v1/users/search) exposes department & prioritizes directory defaultRoles
      const searchRes = await app.request('/api/v1/users/search?q=platform', {
        headers: { Cookie: devLogin.cookie },
      });
      expect(searchRes.status).toBe(200);
      const searchBody = (await searchRes.json()) as any;
      const foundAlice = searchBody.users.find((u: any) => u.email === 'alice@partner.example.org');
      expect(foundAlice).toBeTruthy();
      expect(foundAlice.department).toBe('Platform Core');
      expect(foundAlice.suggestedRoles).toEqual(['pm', 'designer']);

      // 5. Alice logs in (passes allowlist via DB internal member) & can access /admin/users
      const aliceLogin = await loginEmail(app, 'alice@partner.example.org');
      expect(aliceLogin.ok).toBe(true);
      const aliceAdminRes = await app.request('/api/v1/admin/users', {
        headers: { Cookie: aliceLogin.cookie },
      });
      expect(aliceAdminRes.status).toBe(200);

      // 6. Real-time admin demotion: root revokes Alice's admin -> Alice's EXISTING Cookie JWT immediately gets 403
      const demoteRes = await app.request(`/api/v1/admin/users/${created.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: rootLogin.cookie },
        body: JSON.stringify({ isSystemAdmin: false }),
      });
      expect(demoteRes.status).toBe(200);

      const aliceAfterDemote = await app.request('/api/v1/admin/users', {
        headers: { Cookie: aliceLogin.cookie },
      });
      expect(aliceAfterDemote.status).toBe(403);

      // Logged-in Alice can NO LONGER be hard-deleted
      const delAliceRes = await app.request(`/api/v1/admin/users/${created.id}`, {
        method: 'DELETE',
        headers: { Cookie: rootLogin.cookie },
      });
      expect(delAliceRes.status).toBe(400);

      // 7. Real-time disable + Deny-Wins + PAT revocation for @company.com env-allowlisted Bob
      const patRes = await app.request('/api/v1/auth/extension-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: devLogin.cookie },
        body: JSON.stringify({ name: 'Bob Extension' }),
      });
      expect(patRes.status).toBe(200);
      const bobPat = ((await patRes.json()) as any).apiToken as string;
      expect(bobPat.startsWith('slp_')).toBe(true);

      // Also request a fresh OTP for Bob BEFORE disabling, to verify verify-code also blocks disabled user
      const preDisableOtpRes = await app.request('/api/v1/auth/request-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'bob@company.com' }),
      });
      const preDisableOtp = ((await preDisableOtpRes.json()) as any).devOtpCode as string;

      const listBody = (await (
        await app.request('/api/v1/admin/users', { headers: { Cookie: rootLogin.cookie } })
      ).json()) as any;
      const bobRecord = listBody.users.find((u: any) => u.email === 'bob@company.com');
      expect(bobRecord).toBeTruthy();

      // Disable Bob
      const disableBobRes = await app.request(`/api/v1/admin/users/${bobRecord.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: rootLogin.cookie },
        body: JSON.stringify({ isDisabled: true }),
      });
      expect(disableBobRes.status).toBe(200);

      // Bob's existing Cookie JWT is immediately rejected (401)
      const bobCookieMe = await app.request('/api/v1/auth/me', {
        headers: { Cookie: devLogin.cookie },
      });
      expect(bobCookieMe.status).toBe(401);

      // Bob's PAT is immediately rejected (401)
      const bobPatMe = await app.request('/api/v1/auth/me', {
        headers: { Authorization: `Bearer ${bobPat}` },
      });
      expect(bobPatMe.status).toBe(401);

      // Deny-Wins: even though Bob matches AUTH_ALLOWED_EMAILS=@company.com, OTP request & verify are blocked
      const bobOtpBlocked = await app.request('/api/v1/auth/request-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'bob@company.com' }),
      });
      expect(bobOtpBlocked.status).toBe(403);

      const bobVerifyBlocked = await app.request('/api/v1/auth/verify-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'bob@company.com', code: preDisableOtp }),
      });
      expect(bobVerifyBlocked.status).toBe(401);

      // Disabled Bob is hidden from autocomplete directory search
      const searchHiddenRes = await app.request('/api/v1/users/search?q=bob@company.com', {
        headers: { Cookie: rootLogin.cookie },
      });
      const searchHiddenBody = (await searchHiddenRes.json()) as any;
      expect(searchHiddenBody.users.some((u: any) => u.email === 'bob@company.com')).toBe(false);

      // Re-enable Bob -> can log in again (clear OTP rate-limit bucket since test sent 3 requests in <1s)
      const enableBobRes = await app.request(`/api/v1/admin/users/${bobRecord.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: rootLogin.cookie },
        body: JSON.stringify({ isDisabled: false }),
      });
      expect(enableBobRes.status).toBe(200);
      await services.db.run('DELETE FROM api_rate_limits');
      const bobRelogin = await loginEmail(app, 'bob@company.com');
      expect(bobRelogin.ok).toBe(true);

      // 8. ENV LOCKED root admin cannot be demoted, disabled, or deleted (403)
      const rootRecord = listBody.users.find((u: any) => u.email === 'root@company.com');
      expect(rootRecord.isEnvAdmin).toBe(true);
      const selfDisableRes = await app.request(`/api/v1/admin/users/${rootRecord.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: rootLogin.cookie },
        body: JSON.stringify({ isDisabled: true }),
      });
      expect(selfDisableRes.status).toBe(403);

      // 9. Unused mistyped account CAN be permanently hard-deleted
      const typoRes = await app.request('/api/v1/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: rootLogin.cookie },
        body: JSON.stringify({ email: 'typo@company.com', displayName: 'Typo' }),
      });
      const typoUser = ((await typoRes.json()) as any).user;
      expect(typoUser.canHardDelete).toBe(true);
      const delTypoRes = await app.request(`/api/v1/admin/users/${typoUser.id}`, {
        method: 'DELETE',
        headers: { Cookie: rootLogin.cookie },
      });
      expect(delTypoRes.status).toBe(200);

      // 10. Two-step Bulk Import (skip vs update_non_empty) + CSV Template & Export
      const batchCsv = [
        'email,display_name,department,default_roles,member_type',
        'alice@partner.example.org,Alice Updated,Platform V2,"dev,qa",internal',
        'carol@company.com,Carol Wu,QA Team,qa,internal',
        'vendor@agency.org,External Dev,Agency,dev,external',
        'not-an-email,Bad Row,Dept,dev,internal',
      ].join('\n');

      // Preview with skip (default)
      const previewSkipRes = await app.request('/api/v1/admin/users/import/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: rootLogin.cookie },
        body: JSON.stringify({ rawText: batchCsv, conflictMode: 'skip' }),
      });
      expect(previewSkipRes.status).toBe(200);
      const previewSkip = (await previewSkipRes.json()) as any;
      expect(previewSkip.summary).toEqual({ total: 4, create: 2, update: 0, skip: 1, error: 1 });

      // Commit with skip
      const commitSkipRes = await app.request('/api/v1/admin/users/import/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: rootLogin.cookie },
        body: JSON.stringify({ rawText: batchCsv, conflictMode: 'skip' }),
      });
      expect(commitSkipRes.status).toBe(200);
      const commitSkip = (await commitSkipRes.json()) as any;
      expect(commitSkip.created).toBe(2);
      expect(commitSkip.updated).toBe(0);
      expect(commitSkip.skipped).toBe(1);
      expect(commitSkip.failed).toBe(1);

      // Now commit with update_non_empty -> updates Alice's profile without altering admin/disabled flags
      const commitUpdateRes = await app.request('/api/v1/admin/users/import/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: rootLogin.cookie },
        body: JSON.stringify({ rawText: batchCsv, conflictMode: 'update_non_empty' }),
      });
      expect(commitUpdateRes.status).toBe(200);
      const commitUpdate = (await commitUpdateRes.json()) as any;
      expect(commitUpdate.created).toBe(0);
      expect(commitUpdate.updated).toBe(1);

      // Verify Export CSV & Template endpoints
      const tplRes = await app.request('/api/v1/admin/users/template?locale=zh-CN', {
        headers: { Cookie: rootLogin.cookie },
      });
      expect(tplRes.status).toBe(200);
      expect(tplRes.headers.get('content-type')).toContain('text/csv');
      const tplBytes = new Uint8Array(await tplRes.arrayBuffer());
      // Fetch Response.text() strips UTF-8 BOM per WHATWG spec; assert raw wire bytes [EF, BB, BF] for Excel
      expect(Array.from(tplBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
      expect(new TextDecoder().decode(tplBytes)).toContain('email,display_name,department,default_roles,member_type');

      const exportRes = await app.request('/api/v1/admin/users/export?memberType=external', {
        headers: { Cookie: rootLogin.cookie },
      });
      expect(exportRes.status).toBe(200);
      const exportedCsv = await exportRes.text();
      expect(exportedCsv).toContain('vendor@agency.org');
      expect(exportedCsv).not.toContain('carol@company.com');

      // Verify /admin/overview includes userSummary and SYSTEM audit logs
      const overviewRes = await app.request('/api/v1/admin/overview', {
        headers: { Cookie: rootLogin.cookie },
      });
      expect(overviewRes.status).toBe(200);
      const overview = (await overviewRes.json()) as any;
      expect(overview.userSummary.total).toBeGreaterThanOrEqual(5);
      expect(overview.auditLogs.some((l: any) => l.action === 'users_imported')).toBe(true);
      expect(overview.auditLogs.some((l: any) => l.action === 'user_disabled')).toBe(true);
    });

    it('enforces two-tier ADMIN_GRANTS root protection against UI-created sub-admins and CSV overwrites', async () => {
      await services.db.run('DELETE FROM api_rate_limits');
      const rootLogin = await loginEmail(app, 'root@company.com');
      expect(rootLogin.ok).toBe(true);

      const rootMe = (await (
        await app.request('/api/v1/auth/me', { headers: { Cookie: rootLogin.cookie } })
      ).json()) as any;
      expect(rootMe.user.isSystemAdmin).toBe(true);
      expect(rootMe.user.isEnvAdmin).toBe(true);

      // Root creates two UI sub-admins + a normal employee
      const sub1Res = await app.request('/api/v1/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: rootLogin.cookie },
        body: JSON.stringify({
          email: 'sub1@company.com',
          displayName: 'Sub Admin 1',
          isSystemAdmin: true,
        }),
      });
      expect(sub1Res.status).toBe(201);
      const sub1User = ((await sub1Res.json()) as any).user;

      const sub2Res = await app.request('/api/v1/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: rootLogin.cookie },
        body: JSON.stringify({
          email: 'sub2@company.com',
          displayName: 'Sub Admin 2',
          isSystemAdmin: true,
        }),
      });
      expect(sub2Res.status).toBe(201);
      const sub2User = ((await sub2Res.json()) as any).user;

      const staffRes = await app.request('/api/v1/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: rootLogin.cookie },
        body: JSON.stringify({
          email: 'staff@company.com',
          displayName: 'Regular Staff',
        }),
      });
      expect(staffRes.status).toBe(201);
      const staffUser = ((await staffRes.json()) as any).user;

      const sub1Login = await loginEmail(app, 'sub1@company.com');
      expect(sub1Login.ok).toBe(true);
      const sub1Me = (await (
        await app.request('/api/v1/auth/me', { headers: { Cookie: sub1Login.cookie } })
      ).json()) as any;
      expect(sub1Me.user.isSystemAdmin).toBe(true);
      expect(sub1Me.user.isEnvAdmin).toBe(false);

      // 1. Sub-admin CANNOT edit, disable, demote, or delete ADMIN_GRANTS root
      const rootEditBlocked = await app.request(`/api/v1/admin/users/${rootMe.user.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: sub1Login.cookie },
        body: JSON.stringify({ displayName: 'Hijacked Root' }),
      });
      expect(rootEditBlocked.status).toBe(403);

      const rootDisableBlocked = await app.request(`/api/v1/admin/users/${rootMe.user.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: sub1Login.cookie },
        body: JSON.stringify({ isDisabled: true }),
      });
      expect(rootDisableBlocked.status).toBe(403);

      const rootDeleteBlocked = await app.request(`/api/v1/admin/users/${rootMe.user.id}`, {
        method: 'DELETE',
        headers: { Cookie: sub1Login.cookie },
      });
      expect(rootDeleteBlocked.status).toBe(403);

      // 2. Sub-admin CANNOT grant System Admin to new or existing users
      const createRogueAdmin = await app.request('/api/v1/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: sub1Login.cookie },
        body: JSON.stringify({ email: 'rogue@company.com', isSystemAdmin: true }),
      });
      expect(createRogueAdmin.status).toBe(403);

      const promoteStaff = await app.request(`/api/v1/admin/users/${staffUser.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: sub1Login.cookie },
        body: JSON.stringify({ isSystemAdmin: true }),
      });
      expect(promoteStaff.status).toBe(403);

      // 3. Sub-admin CANNOT edit, disable, or delete peer sub-admin
      const disablePeer = await app.request(`/api/v1/admin/users/${sub2User.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: sub1Login.cookie },
        body: JSON.stringify({ isDisabled: true }),
      });
      expect(disablePeer.status).toBe(403);

      const deletePeer = await app.request(`/api/v1/admin/users/${sub2User.id}`, {
        method: 'DELETE',
        headers: { Cookie: sub1Login.cookie },
      });
      expect(deletePeer.status).toBe(403);

      // 4. Sub-admin CANNOT overwrite root or peer admin via CSV update_non_empty
      const csvAttack = [
        'email,display_name,department,default_roles,member_type',
        'root@company.com,CSV Hijack,Evil,dev,external',
        'sub2@company.com,CSV Peer Hijack,Evil,dev,external',
        'staff@company.com,Staff Renamed,Eng,dev,internal',
      ].join('\n');
      const previewAttack = (await (
        await app.request('/api/v1/admin/users/import/preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: sub1Login.cookie },
          body: JSON.stringify({ rawText: csvAttack, conflictMode: 'update_non_empty' }),
        })
      ).json()) as any;
      expect(previewAttack.summary).toEqual({ total: 3, create: 0, update: 1, skip: 2, error: 0 });
      expect(previewAttack.rows[0].action).toBe('skip');
      expect(previewAttack.rows[1].action).toBe('skip');
      expect(previewAttack.rows[2].action).toBe('update');

      // 5. Sub-admin CANNOT rotate global release webhook secret
      const rotateBlocked = await app.request('/api/v1/admin/global-release-webhook/rotate', {
        method: 'POST',
        headers: { Cookie: sub1Login.cookie },
      });
      expect(rotateBlocked.status).toBe(403);

      // 6. Root CAN immediately disable misbehaving sub-admin and revoke their session
      const disableSub1 = await app.request(`/api/v1/admin/users/${sub1User.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: rootLogin.cookie },
        body: JSON.stringify({ isDisabled: true }),
      });
      expect(disableSub1.status).toBe(200);

      const sub1Kicked = await app.request('/api/v1/auth/me', {
        headers: { Cookie: sub1Login.cookie },
      });
      expect(sub1Kicked.status).toBe(401);
    });
  });

  it('honors neutral plugin SPI hooks (filterManagedUsers & beforeUserDirectoryMutation seat limits) and directory-only mode', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'specloop-users-spi-'));
    const maxSeats = 2;
    const seatPlugin: SpecLoopServerPlugin = {
      id: 'seat-guard-test',
      filterManagedUsers({ users }) {
        return users.filter((u) => !u.email.endsWith('@internal.bot'));
      },
      async beforeUserDirectoryMutation({ services: svc, targetEmail, activeSeatDelta }) {
        if (targetEmail?.endsWith('@internal.bot')) {
          return { ok: false, status: 403, error: 'Reserved bot account' };
        }
        if ((activeSeatDelta || 0) > 0) {
          const row = await svc.db.get<{ cnt: number }>(
            "SELECT COUNT(*) AS cnt FROM users WHERE is_disabled = 0 AND lower(email) NOT LIKE '%@internal.bot'"
          );
          if ((row?.cnt || 0) + (activeSeatDelta || 0) > maxSeats) {
            return { ok: false, status: 403, error: `Seat limit reached (max ${maxSeats})` };
          }
        }
        return { ok: true };
      },
    };

    const boot = await bootstrapNodeServices(
      {
        DATA_DIR: tmpDir,
        APP_BASE_URL: 'http://localhost:8080',
        AUTH_JWT_SECRET: 'test-spi-directory-secret-min-32-bytes-ok',
        AUTH_ALLOWED_EMAILS: 'none',
        ADMIN_GRANTS: 'owner@corp.example.com',
        NODE_ENV: 'test',
      },
      seatPlugin
    );

    try {
      const app = createSpecLoopApp(() => boot.services, seatPlugin);
      const admin = await loginEmail(app, 'owner@corp.example.com');
      expect(admin.ok).toBe(true);

      // Directory-only mode (AUTH_ALLOWED_EMAILS=none): unimported email cannot log in
      const stranger = await loginEmail(app, 'stranger@corp.example.com');
      expect(stranger.ok).toBe(false);
      expect(stranger.status).toBe(403);

      // Seed a plugin-hidden bot row directly in DB
      await boot.services.db.run(
        "INSERT INTO users (id, email, display_name, is_system_admin, is_allowlisted, created_at) VALUES ('usr_bot', 'ci@internal.bot', 'Bot', 0, 1, '2026-12-01T00:00:00Z')"
      );

      // Hidden bot account does not show up in directory listing
      const listRes = await app.request('/api/v1/admin/users', {
        headers: { Cookie: admin.cookie },
      });
      const listBody = (await listRes.json()) as any;
      expect(listBody.users.some((u: any) => u.email === 'ci@internal.bot')).toBe(false);

      // Reserved bot email rejected by beforeUserDirectoryMutation
      const botCreate = await app.request('/api/v1/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: admin.cookie },
        body: JSON.stringify({ email: 'new@internal.bot' }),
      });
      expect(botCreate.status).toBe(403);

      // Seat 2 succeeds (owner = seat 1, u2 = seat 2)
      const seat2 = await app.request('/api/v1/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: admin.cookie },
        body: JSON.stringify({ email: 'u2@corp.example.com', displayName: 'User 2' }),
      });
      expect(seat2.status).toBe(201);

      // Seat 3 blocked by plugin maxSeats=2
      const seat3 = await app.request('/api/v1/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: admin.cookie },
        body: JSON.stringify({ email: 'u3@corp.example.com', displayName: 'User 3' }),
      });
      expect(seat3.status).toBe(403);
      expect(((await seat3.json()) as any).error).toContain('Seat limit');
    } finally {
      boot.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('upgrades an existing pre-003 SQLite database cleanly during bootstrapNodeServices without failing on new index columns', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'specloop-legacy-upgrade-'));
    const dbPath = path.join(tmpDir, 'specloop.db');
    const legacyDb = createNodeSqliteAdapter(dbPath);
    try {
      await legacyDb.exec(`
        CREATE TABLE users (
          id TEXT PRIMARY KEY,
          email TEXT NOT NULL UNIQUE,
          display_name TEXT NOT NULL DEFAULT '',
          is_system_admin INTEGER NOT NULL DEFAULT 0,
          is_allowlisted INTEGER NOT NULL DEFAULT 1,
          last_login_at TEXT,
          created_at TEXT NOT NULL
        );
        INSERT INTO users (id, email, display_name, is_system_admin, is_allowlisted, created_at)
        VALUES ('usr_legacy', 'legacy@example.com', 'Legacy Admin', 1, 1, '2026-11-01T00:00:00.000Z');
      `);
    } finally {
      legacyDb.close();
    }

    const boot = await bootstrapNodeServices({
      DATA_DIR: tmpDir,
      SQLITE_DB_PATH: dbPath,
      APP_BASE_URL: 'http://localhost:8080',
      AUTH_JWT_SECRET: 'test-legacy-upgrade-secret-min-32-bytes-ok',
      ADMIN_GRANTS: 'legacy@example.com',
      NODE_ENV: 'test',
    });

    try {
      const cols = await boot.services.db.all<{ name: string }>('PRAGMA table_info(users)');
      const colNames = new Set(cols.map((c) => c.name));
      expect(colNames.has('department')).toBe(true);
      expect(colNames.has('default_roles_json')).toBe(true);
      expect(colNames.has('is_disabled')).toBe(true);
      expect(colNames.has('disabled_at')).toBe(true);

      const indexes = await boot.services.db.all<{ name: string }>('PRAGMA index_list(users)');
      expect(indexes.some((i) => i.name === 'idx_users_directory_status')).toBe(true);
    } finally {
      boot.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
