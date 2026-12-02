import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createSpecLoopApp } from '../server/app.js';
import { bootstrapNodeServices } from '../server/node-entry.js';
import {
  NOTIFICATION_MAX_PER_USER,
  dispatchWorkflowNotifications,
  pruneRecipientNotifications,
} from '../server/services/notification-service.js';
import { formatNotificationDisplay } from '../src/scripts/utils/notification-format.js';
import type { AppServices } from '../server/types.js';

describe('Notifications RACI Workflow, Coalescing, Inbox API & Retention', () => {
  let tempDir: string;
  let closeDb: () => void;
  let services: AppServices;
  let app: ReturnType<typeof createSpecLoopApp>;
  let imSendCount = 0;

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'specloop-notif-test-'));

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === 'https://hooks.slack.com/services/T99/B99/mock-notif') {
        imSendCount += 1;
        return new Response('ok', { status: 200, headers: { 'Content-Type': 'text/plain' } });
      }
      return new Response('Unexpected URL', { status: 500 });
    });

    const boot = await bootstrapNodeServices({
      DATA_DIR: tempDir,
      APP_BASE_URL: 'https://loop.example.com',
      AUTH_JWT_SECRET: 'test-notif-secret-min-32-chars-xxxxxxxx',
      AUTH_ALLOWED_EMAILS: '@team.example.com',
      ADMIN_GRANTS: 'owner@team.example.com',
      MAIL_PROVIDER: 'console',
      NODE_ENV: 'test',
    });
    services = boot.services;
    closeDb = boot.close;
    app = createSpecLoopApp(() => services);
  });

  afterAll(() => {
    vi.restoreAllMocks();
    closeDb();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  async function req(
    pathname: string,
    opts: { method?: string; cookie?: string; bearer?: string; body?: any } = {}
  ) {
    const headers: Record<string, string> = {};
    if (opts.cookie) headers.Cookie = opts.cookie;
    if (opts.bearer) headers.Authorization = `Bearer ${opts.bearer}`;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await app.request(pathname, {
      method: opts.method || 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text };
    }
    return { status: res.status, json, setCookie: res.headers.get('set-cookie') || '' };
  }

  async function loginAs(email: string): Promise<string> {
    const otp = await req('/api/v1/auth/request-code', {
      method: 'POST',
      body: { email },
    });
    expect(otp.status).toBe(200);
    const verify = await req('/api/v1/auth/verify-code', {
      method: 'POST',
      body: { email, code: otp.json.devOtpCode },
    });
    expect(verify.status).toBe(200);
    return verify.setCookie.split(';')[0]!;
  }

  it('enforces RACI action/fyi routing, actor self-suppression, PageSpec stage awareness, and 5-min QA rejection coalescing', async () => {
    const ownerCookie = await loginAs('owner@team.example.com');
    const pmCookie = await loginAs('pm@team.example.com');
    const uiCookie = await loginAs('ui@team.example.com');
    const devCookie = await loginAs('dev@team.example.com');
    const dualCookie = await loginAs('dual@team.example.com');
    const qaCookie = await loginAs('qa@team.example.com');

    // Issue PAT for designer to test PageSpec design imports
    const patRes = await req('/api/v1/auth/extension-token', {
      method: 'POST',
      cookie: uiCookie,
      body: { name: 'UI PageSpec' },
    });
    expect(patRes.status).toBe(200);
    const uiPat = patRes.json.apiToken as string;

    // Create project with Slack IM webhook + distinct roles + dual dev/pm role
    const proj = await req('/api/v1/projects', {
      method: 'POST',
      cookie: ownerCookie,
      body: {
        name: 'Notification Matrix Test',
        workflowMode: 'agile',
        imConfig: {
          provider: 'slack',
          webhookUrl: 'https://hooks.slack.com/services/T99/B99/mock-notif',
          locale: 'en',
        },
        members: [
          { email: 'owner@team.example.com', roles: ['owner'] },
          { email: 'pm@team.example.com', roles: ['pm'] },
          { email: 'ui@team.example.com', roles: ['designer'] },
          { email: 'dev@team.example.com', roles: ['dev'] },
          { email: 'dual@team.example.com', roles: ['dev', 'pm'] },
          { email: 'qa@team.example.com', roles: ['qa'] },
        ],
      },
    });
    expect(proj.status).toBe(200);
    const projectId = proj.json.project.id as string;

    const taskRes = await req('/api/v1/tasks', {
      method: 'POST',
      cookie: pmCookie,
      body: {
        projectId,
        title: 'Checkout Coupon Flow',
        rawRequirementInput: 'Support promo codes on checkout.',
      },
    });
    expect(taskRes.status).toBe(200);
    const taskId = taskRes.json.taskId as string;

    // 1. PM finalizes PRD (skip_design = 0) -> ONLY designer gets action; dev & pm get none
    const fin = await req(`/api/v1/tasks/${taskId}/finalize-prd`, {
      method: 'POST',
      cookie: pmCookie,
    });
    expect(fin.status).toBe(200);

    const uiNotifs1 = await req('/api/v1/notifications', { cookie: uiCookie });
    expect(uiNotifs1.json.notifications).toHaveLength(1);
    expect(uiNotifs1.json.notifications[0].eventType).toBe('prd_finalized');
    expect(uiNotifs1.json.notifications[0].category).toBe('action');
    expect(uiNotifs1.json.actionUnreadCount).toBe(1);
    expect(uiNotifs1.json.fyiUnreadCount).toBe(0);

    const devNotifs1 = await req('/api/v1/notifications', { cookie: devCookie });
    expect(devNotifs1.json.notifications).toHaveLength(0);

    const pmNotifs1 = await req('/api/v1/notifications', { cookie: pmCookie });
    expect(pmNotifs1.json.notifications).toHaveLength(0);

    // 2. PageSpec import during design_review -> silent (no spam!)
    const tinyPngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const psSilent = await req('/api/v1/import/pagespec', {
      method: 'POST',
      bearer: uiPat,
      body: {
        taskId,
        manifest: { type: 'design', title: 'Coupon UI', platform: 'figma' },
        markdown: '# Coupon UI',
        assets: [{ filename: 'coupon.png', base64: tinyPngBase64 }],
      },
    });
    expect(psSilent.status).toBe(200);
    const devNotifsAfterSilentImport = await req('/api/v1/notifications', { cookie: devCookie });
    expect(devNotifsAfterSilentImport.json.notifications).toHaveLength(0);

    // 3. UI marks Design Ready -> DEV gets action (dev_coding), PM gets fyi (design_review),
    //    dual(dev+pm) gets ONLY 1 action notice, UI actor gets none!
    const designReady = await req(`/api/v1/tasks/${taskId}/design-ready`, {
      method: 'POST',
      cookie: uiCookie,
    });
    expect(designReady.status).toBe(200);

    const devNotifs2 = await req('/api/v1/notifications', { cookie: devCookie });
    expect(devNotifs2.json.notifications).toHaveLength(1);
    expect(devNotifs2.json.notifications[0].category).toBe('action');
    expect(devNotifs2.json.notifications[0].targetStage).toBe('dev_coding');

    const pmNotifs2 = await req('/api/v1/notifications', { cookie: pmCookie });
    expect(pmNotifs2.json.notifications).toHaveLength(1);
    expect(pmNotifs2.json.notifications[0].category).toBe('fyi');
    expect(pmNotifs2.json.notifications[0].targetStage).toBe('design_review');
    expect(pmNotifs2.json.actionUnreadCount).toBe(0);
    expect(pmNotifs2.json.fyiUnreadCount).toBe(1);

    const dualNotifs2 = await req('/api/v1/notifications', { cookie: dualCookie });
    expect(dualNotifs2.json.notifications).toHaveLength(1);
    expect(dualNotifs2.json.notifications[0].category).toBe('action');
    expect(dualNotifs2.json.notifications[0].targetStage).toBe('dev_coding');

    // 4. PageSpec import mid-flight during dev_coding -> fires FYI design change notice to dev + pm
    const psInFlight = await req('/api/v1/import/pagespec', {
      method: 'POST',
      bearer: uiPat,
      body: {
        taskId,
        manifest: { type: 'design', title: 'Coupon UI v2', platform: 'figma' },
        markdown: '# Coupon UI v2',
        assets: [{ filename: 'coupon-v2.png', base64: tinyPngBase64 }],
      },
    });
    expect(psInFlight.status).toBe(200);
    const devNotifsInFlight = await req('/api/v1/notifications?tab=fyi', { cookie: devCookie });
    expect(devNotifsInFlight.json.notifications).toHaveLength(1);
    expect(devNotifsInFlight.json.notifications[0].meta.designUpdatedInFlight).toBe(true);
    expect(devNotifsInFlight.json.notifications[0].targetStage).toBe('design_review');

    // 5. DEV registers repo with empty developer_email override test + preview URL and submits to QA
    const repoRes = await req(`/api/v1/tasks/${taskId}/repos`, {
      method: 'POST',
      cookie: devCookie,
      body: {
        repoUrl: 'https://github.com/balmjs/shop-web',
        sourceBranch: 'feat/coupons',
        targetBranch: 'release',
        stagingPreviewUrl: 'https://staging.shop.example.com/checkout',
      },
    });
    expect(repoRes.status).toBe(200);

    const submitQa = await req(`/api/v1/tasks/${taskId}/submit-qa`, {
      method: 'POST',
      cookie: devCookie,
    });
    expect(submitQa.status).toBe(200);

    const qaNotifs1 = await req('/api/v1/notifications', { cookie: qaCookie });
    expect(qaNotifs1.json.notifications.some((n: any) => n.eventType === 'submitted_to_qa' && n.category === 'action')).toBe(true);

    const pmNotifs3 = await req('/api/v1/notifications?eventType=submitted_to_qa', { cookie: pmCookie });
    expect(pmNotifs3.json.notifications).toHaveLength(1);
    expect(pmNotifs3.json.notifications[0].category).toBe('fyi');
    expect(pmNotifs3.json.notifications[0].meta.previewUrls).toContain(
      'https://staging.shop.example.com/checkout'
    );

    // 6. QA creates 3 items (two P1, one P0) and rapidly fails all 3 within 5 minutes
    const item1 = await req(`/api/v1/tasks/${taskId}/test-items`, {
      method: 'POST',
      cookie: qaCookie,
      body: { title: 'Coupon badge alignment', priority: 'P1' },
    });
    const item2 = await req(`/api/v1/tasks/${taskId}/test-items`, {
      method: 'POST',
      cookie: qaCookie,
      body: { title: 'Expired coupon tooltip', priority: 'P1' },
    });
    const item3 = await req(`/api/v1/tasks/${taskId}/test-items`, {
      method: 'POST',
      cookie: qaCookie,
      body: { title: 'Double discount charge', priority: 'P0' },
    });
    expect(item1.status).toBe(200);
    expect(item2.status).toBe(200);
    expect(item3.status).toBe(200);

    const imBeforeFails = imSendCount;

    await req(`/api/v1/tasks/${taskId}/test-items/${item1.json.item.id}`, {
      method: 'PATCH',
      cookie: qaCookie,
      body: { status: 'failed', testerNote: 'Offset by 8px' },
    });
    await req(`/api/v1/tasks/${taskId}/test-items/${item2.json.item.id}`, {
      method: 'PATCH',
      cookie: qaCookie,
      body: { status: 'failed', testerNote: 'Missing copy' },
    });

    // PM should NOT have received qa_rejected yet for P1 failures
    const pmRejectsAfterP1 = await req('/api/v1/notifications?eventType=qa_rejected', {
      cookie: pmCookie,
    });
    expect(pmRejectsAfterP1.json.notifications).toHaveLength(0);

    // Now fail P0 item -> dev row coalesces to failCount=3, PM gets 1 FYI P0 notice, IM webhook fired ONLY ONCE!
    await req(`/api/v1/tasks/${taskId}/test-items/${item3.json.item.id}`, {
      method: 'PATCH',
      cookie: qaCookie,
      body: { status: 'failed', testerNote: 'Discount applied twice' },
    });

    expect(imSendCount - imBeforeFails).toBe(1);

    const devRejects = await req('/api/v1/notifications?eventType=qa_rejected', {
      cookie: devCookie,
    });
    expect(devRejects.json.notifications).toHaveLength(1);
    expect(devRejects.json.notifications[0].category).toBe('action');
    expect(devRejects.json.notifications[0].meta.failCount).toBe(3);
    expect(devRejects.json.notifications[0].meta.failTitles).toHaveLength(3);

    const pmRejectsAfterP0 = await req('/api/v1/notifications?eventType=qa_rejected', {
      cookie: pmCookie,
    });
    expect(pmRejectsAfterP0.json.notifications).toHaveLength(1);
    expect(pmRejectsAfterP0.json.notifications[0].category).toBe('fyi');
    expect(pmRejectsAfterP0.json.notifications[0].meta.qaPriority).toBe('P0');

    // 7. QA passes all items & approves release -> dev gets action, pm & owner get fyi
    for (const id of [item1.json.item.id, item2.json.item.id, item3.json.item.id]) {
      const passRes = await req(`/api/v1/tasks/${taskId}/test-items/${id}`, {
        method: 'PATCH',
        cookie: qaCookie,
        body: { status: 'passed' },
      });
      expect(passRes.status).toBe(200);
    }

    const approve = await req(`/api/v1/tasks/${taskId}/approve-release`, {
      method: 'POST',
      cookie: qaCookie,
    });
    expect(approve.status).toBe(200);

    const devApproved = await req('/api/v1/notifications?eventType=qa_approved_for_release', {
      cookie: devCookie,
    });
    expect(devApproved.json.notifications).toHaveLength(1);
    expect(devApproved.json.notifications[0].category).toBe('action');

    const pmApproved = await req('/api/v1/notifications?eventType=qa_approved_for_release', {
      cookie: pmCookie,
    });
    expect(pmApproved.json.notifications).toHaveLength(1);
    expect(pmApproved.json.notifications[0].category).toBe('fyi');

    const ownerApproved = await req('/api/v1/notifications?eventType=qa_approved_for_release', {
      cookie: ownerCookie,
    });
    expect(ownerApproved.json.notifications).toHaveLength(1);
    expect(ownerApproved.json.notifications[0].category).toBe('fyi');

    // 8. Inbox pagination, unread toggle, delete, and clear-read APIs
    const page1 = await req(`/api/v1/notifications?limit=2&projectId=${projectId}`, {
      cookie: pmCookie,
    });
    expect(page1.status).toBe(200);
    expect(page1.json.notifications).toHaveLength(2);
    expect(page1.json.nextCursor).toBeTruthy();

    const page2 = await req(
      `/api/v1/notifications?limit=2&projectId=${projectId}&cursor=${encodeURIComponent(page1.json.nextCursor)}`,
      { cookie: pmCookie }
    );
    expect(page2.status).toBe(200);
    expect(page2.json.notifications.length).toBeGreaterThanOrEqual(1);
    expect(page2.json.notifications[0].id).not.toBe(page1.json.notifications[0].id);

    const firstId = page1.json.notifications[0].id as string;
    const beforeUnread = page1.json.unreadCount as number;

    const markReadRes = await req(`/api/v1/notifications/${firstId}/read`, {
      method: 'POST',
      cookie: pmCookie,
    });
    expect(markReadRes.status).toBe(200);

    const afterRead = await req('/api/v1/notifications', { cookie: pmCookie });
    expect(afterRead.json.unreadCount).toBe(beforeUnread - 1);

    const markUnreadRes = await req(`/api/v1/notifications/${firstId}/unread`, {
      method: 'POST',
      cookie: pmCookie,
    });
    expect(markUnreadRes.status).toBe(200);
    const afterUnread = await req('/api/v1/notifications', { cookie: pmCookie });
    expect(afterUnread.json.unreadCount).toBe(beforeUnread);

    // Mark first item read, then clear read -> removes only read notifications
    await req(`/api/v1/notifications/${firstId}/read`, { method: 'POST', cookie: pmCookie });
    const clearReadRes = await req('/api/v1/notifications/read', {
      method: 'DELETE',
      cookie: pmCookie,
    });
    expect(clearReadRes.status).toBe(200);
    const afterClear = await req('/api/v1/notifications', { cookie: pmCookie });
    expect(afterClear.json.notifications.some((n: any) => n.id === firstId)).toBe(false);

    // Delete single unread item
    const secondId = afterClear.json.notifications[0].id as string;
    const delRes = await req(`/api/v1/notifications/${secondId}`, {
      method: 'DELETE',
      cookie: pmCookie,
    });
    expect(delRes.status).toBe(200);
    const afterDel = await req('/api/v1/notifications', { cookie: pmCookie });
    expect(afterDel.json.notifications.some((n: any) => n.id === secondId)).toBe(false);
  });

  it('prunes expired read/unread notifications and enforces the 500-item per-user cap', async () => {
    const email = 'prune-target@team.example.com';
    const now = new Date('2026-12-01T12:00:00.000Z');
    const daysAgo = (days: number) =>
      new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();

    // Seed expired read (31d), fresh read (10d), expired unread (91d), fresh unread (40d)
    await services.db.run(
      `INSERT INTO notifications (id, project_id, task_id, recipient_email, event_type, category, title, content, target_stage, meta_json, is_read, created_at, updated_at)
       VALUES
         ('ntf_old_read', 'p1', 't1', ?, 'prd_finalized', 'action', 'old read', 'x', 'design_review', '{}', 1, ?, ?),
         ('ntf_fresh_read', 'p1', 't1', ?, 'prd_finalized', 'action', 'fresh read', 'x', 'design_review', '{}', 1, ?, ?),
         ('ntf_old_unread', 'p1', 't1', ?, 'prd_finalized', 'action', 'old unread', 'x', 'design_review', '{}', 0, ?, ?),
         ('ntf_fresh_unread', 'p1', 't1', ?, 'prd_finalized', 'action', 'fresh unread', 'x', 'design_review', '{}', 0, ?, ?)`,
      [
        email,
        daysAgo(31),
        daysAgo(31),
        email,
        daysAgo(10),
        daysAgo(10),
        email,
        daysAgo(91),
        daysAgo(91),
        email,
        daysAgo(40),
        daysAgo(40),
      ]
    );

    await pruneRecipientNotifications(services.db, email, now);

    const remaining = await services.db.all<{ id: string }>(
      'SELECT id FROM notifications WHERE recipient_email = ?',
      [email]
    );
    const ids = remaining.map((r) => r.id);
    expect(ids).toContain('ntf_fresh_read');
    expect(ids).toContain('ntf_fresh_unread');
    expect(ids).not.toContain('ntf_old_read');
    expect(ids).not.toContain('ntf_old_unread');

    // Now test 500-item per-user cap
    const capEmail = 'cap-target@team.example.com';
    const totalToInsert = NOTIFICATION_MAX_PER_USER + 12;
    for (let i = 0; i < totalToInsert; i += 1) {
      const ts = new Date(now.getTime() - i * 1000).toISOString();
      await services.db.run(
        `INSERT INTO notifications (id, project_id, task_id, recipient_email, event_type, category, title, content, target_stage, meta_json, is_read, created_at, updated_at)
         VALUES (?, 'p1', 't1', ?, 'release_deployed', 'fyi', 'cap', 'x', 'released', '{}', 0, ?, ?)`,
        [`ntf_cap_${String(i).padStart(4, '0')}`, capEmail, ts, ts]
      );
    }

    await pruneRecipientNotifications(services.db, capEmail, now);
    const countRow = await services.db.get<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM notifications WHERE recipient_email = ?',
      [capEmail]
    );
    expect(Number(countRow?.cnt)).toBe(NOTIFICATION_MAX_PER_USER);
  });

  it('renders localized en and zh-CN copy from structured meta with graceful fallback for legacy rows', () => {
    const qaCoalesced = {
      eventType: 'qa_rejected',
      category: 'action' as const,
      title: 'fallback title',
      content: 'fallback content',
      meta: {
        taskTitle: 'Checkout Coupon Flow',
        actorName: 'Alice QA',
        qaItemTitle: 'Double discount charge',
        failCount: 3,
        testerNote: 'Charged twice',
        audienceRole: 'dev',
      },
    };
    const enView = formatNotificationDisplay(qaCoalesced, 'en');
    const zhView = formatNotificationDisplay(qaCoalesced, 'zh-CN');
    expect(enView.title).toContain('3 failed');
    expect(enView.content).toContain('Double discount charge');
    expect(zhView.title).toContain('3 项未通过');
    expect(zhView.content).toContain('Double discount charge');

    const legacy = formatNotificationDisplay(
      {
        eventType: 'design_ready',
        title: 'Legacy Title',
        content: 'Legacy Content',
        meta: {},
      },
      'en'
    );
    expect(legacy).toEqual({ title: 'Legacy Title', content: 'Legacy Content' });
  });

  it('upgrades a legacy pre-002 SQLite database cleanly on boot without failing on new notification columns', async () => {
    const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'specloop-legacy-notif-'));
    const legacyDbPath = path.join(legacyDir, 'specloop.db');
    const { createNodeSqliteAdapter } = await import('../server/adapters/db-node-adapter.js');

    // Simulate an existing pre-migration DB whose `notifications` table lacks category/meta_json/updated_at
    const seedDb = createNodeSqliteAdapter(legacyDbPath);
    try {
      await seedDb.exec(`
        CREATE TABLE notifications (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          task_id TEXT,
          recipient_email TEXT NOT NULL,
          event_type TEXT NOT NULL,
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          target_stage TEXT NOT NULL DEFAULT 'pm_draft',
          is_read INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        INSERT INTO notifications (id, project_id, task_id, recipient_email, event_type, title, content, target_stage, is_read, created_at)
        VALUES ('ntf_legacy_1', 'p1', 't1', 'legacy@team.example.com', 'design_ready', 'Legacy', 'Body', 'dev_coding', 0, '2026-11-01T00:00:00.000Z');
      `);
    } finally {
      seedDb.close();
    }

    const upgraded = await bootstrapNodeServices({
      DATA_DIR: legacyDir,
      SQLITE_DB_PATH: legacyDbPath,
      AUTH_JWT_SECRET: 'legacy-upgrade-secret-min-32-chars-xxxx',
      NODE_ENV: 'test',
    });
    try {
      const row = await upgraded.services.db.get<any>(
        'SELECT category, meta_json, updated_at FROM notifications WHERE id = ?',
        ['ntf_legacy_1']
      );
      expect(row.category).toBe('action');
      expect(row.meta_json).toBe('{}');
      expect(row.updated_at).toBe('2026-11-01T00:00:00.000Z');
    } finally {
      upgraded.close();
      fs.rmSync(legacyDir, { recursive: true, force: true });
    }
  });

  it('lazily self-heals a Workers-style pre-002 D1 database on read and write with zero PRAGMA overhead afterward', async () => {
    const cfDir = fs.mkdtempSync(path.join(os.tmpdir(), 'specloop-d1-heal-'));
    const cfDbPath = path.join(cfDir, 'd1-sim.db');
    const { createNodeSqliteAdapter } = await import('../server/adapters/db-node-adapter.js');
    const { buildAppConfig } = await import('../server/types.js');
    const { signSessionJwt, SESSION_COOKIE_NAME } = await import(
      '../server/services/auth-service.js'
    );

    const rawDb = createNodeSqliteAdapter(cfDbPath);
    let pragmaCount = 0;
    const countedDb = {
      all: <T = Record<string, any>>(sql: string, params?: any[]) => {
        if (/PRAGMA\s+table_info\(notifications\)/i.test(sql)) pragmaCount += 1;
        return rawDb.all<T>(sql, params);
      },
      get: <T = Record<string, any>>(sql: string, params?: any[]) => rawDb.get<T>(sql, params),
      run: (sql: string, params?: any[]) => rawDb.run(sql, params),
      exec: (sql: string) => rawDb.exec(sql),
    };

    try {
      // Seed minimal pre-002 schema WITHOUT running ensureNotificationColumns
      await rawDb.exec(`
        CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, im_config_json TEXT NOT NULL DEFAULT '{}');
        CREATE TABLE project_members (project_id TEXT NOT NULL, email TEXT NOT NULL, user_id TEXT, roles_json TEXT NOT NULL DEFAULT '["dev"]', created_at TEXT NOT NULL);
        CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL DEFAULT '', is_system_admin INTEGER NOT NULL DEFAULT 0, is_allowlisted INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
        CREATE TABLE notifications (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          task_id TEXT,
          recipient_email TEXT NOT NULL,
          event_type TEXT NOT NULL,
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          target_stage TEXT NOT NULL DEFAULT 'pm_draft',
          is_read INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        INSERT INTO projects (id, name) VALUES ('proj_d1', 'Edge Project');
        INSERT INTO users (id, email, display_name, is_system_admin, is_allowlisted, created_at)
        VALUES ('u_d1', 'edge@team.example.com', 'Edge QA', 0, 1, '2026-11-01T00:00:00.000Z');
        INSERT INTO project_members (project_id, email, user_id, roles_json, created_at)
        VALUES ('proj_d1', 'edge@team.example.com', 'u_d1', '["qa"]', '2026-11-01T00:00:00.000Z');
        INSERT INTO notifications (id, project_id, task_id, recipient_email, event_type, title, content, target_stage, is_read, created_at)
        VALUES ('ntf_d1_old', 'proj_d1', 't_d1', 'edge@team.example.com', 'submitted_to_qa', 'Legacy Edge', 'Old row', 'qa_testing', 0, '2026-11-01T00:00:00.000Z');
      `);

      const config = buildAppConfig(
        {
          APP_BASE_URL: 'https://edge.example.com',
          AUTH_JWT_SECRET: 'edge-self-heal-secret-min-32-chars-xxxx',
          NODE_ENV: 'test',
        },
        'cloudflare'
      );
      const cfServices: AppServices = {
        config,
        env: {},
        db: countedDb,
        storage: services.storage,
        mailer: services.mailer,
      };
      const cfApp = createSpecLoopApp(() => cfServices);
      const token = await signSessionJwt(cfServices, {
        id: 'u_d1',
        email: 'edge@team.example.com',
        displayName: 'Edge QA',
        isSystemAdmin: false,
      });
      const cookie = `${SESSION_COOKIE_NAME}=${token}`;

      // 1. First GET hits missing columns, self-heals once, and returns legacy notification cleanly
      const firstRes = await cfApp.request('/api/v1/notifications', {
        headers: { Cookie: cookie },
      });
      expect(firstRes.status).toBe(200);
      const firstJson = (await firstRes.json()) as any;
      expect(firstJson.ok).toBe(true);
      expect(firstJson.unreadCount).toBe(1);
      expect(firstJson.actionUnreadCount).toBe(1);
      expect(firstJson.notifications[0].id).toBe('ntf_d1_old');
      expect(firstJson.notifications[0].category).toBe('action');
      expect(firstJson.notifications[0].updatedAt).toBe('2026-11-01T00:00:00.000Z');
      expect(pragmaCount).toBe(1);

      // 2. Subsequent GET & read-all incur ZERO PRAGMA queries
      const secondRes = await cfApp.request('/api/v1/notifications?tab=action', {
        headers: { Cookie: cookie },
      });
      expect(secondRes.status).toBe(200);
      const readAllRes = await cfApp.request('/api/v1/notifications/read-all', {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ category: 'action' }),
      });
      expect(readAllRes.status).toBe(200);
      expect(pragmaCount).toBe(1);

      // 3. Also verify INSERT path self-heals on a fresh unmigrated pre-002 table
      await rawDb.exec(`
        DROP TABLE notifications;
        CREATE TABLE notifications (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          task_id TEXT,
          recipient_email TEXT NOT NULL,
          event_type TEXT NOT NULL,
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          target_stage TEXT NOT NULL DEFAULT 'pm_draft',
          is_read INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
      `);
      const delivered = await dispatchWorkflowNotifications(cfServices, {
        projectId: 'proj_d1',
        taskId: 't_d2',
        eventType: 'submitted_to_qa',
        actorEmail: 'dev@team.example.com',
        skipIm: true,
        audiences: [
          {
            category: 'action',
            roles: ['qa'],
            targetStage: 'qa_testing',
            title: 'Ready for QA',
            content: 'Please test',
            meta: { taskTitle: 'Edge Heal Task', actorName: 'Dev' },
          },
        ],
      });
      expect(delivered).toBe(1);
      expect(pragmaCount).toBe(2);
    } finally {
      rawDb.close();
      fs.rmSync(cfDir, { recursive: true, force: true });
    }
  });
});
