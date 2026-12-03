import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createSpecLoopApp } from '../server/app.js';
import { bootstrapNodeServices } from '../server/node-entry.js';
import { createNodeSqliteAdapter } from '../server/adapters/db-node-adapter.js';
import { ensureWorkflowUpgradeSchema } from '../server/services/workflow-guard.js';
import { writeSpecsPayloadsToDisk } from '../scripts/specloop-pull.mjs';
import { handleMcpRequest } from '../scripts/specloop-mcp.mjs';

const TINY_PNG_B64 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

describe('SpecLoop v1.1 + v1.2 Workflow Closed-Loop Upgrade', () => {
  let tempDir: string;
  let closeDb: () => void;
  let app: ReturnType<typeof createSpecLoopApp>;

  async function req(
    urlPath: string,
    options: { method?: string; body?: any; cookie?: string; bearer?: string } = {}
  ) {
    const headers: Record<string, string> = {};
    if (options.cookie) headers.Cookie = options.cookie;
    if (options.bearer) headers.Authorization = `Bearer ${options.bearer}`;
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';

    const resp = await app.request(urlPath, {
      method: options.method || 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const text = await resp.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: resp.status, json, setCookie: resp.headers.get('set-cookie') || '' };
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

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'specloop-v11-'));
    const boot = await bootstrapNodeServices({
      DATA_DIR: tempDir,
      SQLITE_DB_PATH: path.join(tempDir, 'v11.db'),
      APP_BASE_URL: 'https://specloop.example.com',
      AUTH_JWT_SECRET: 'test-secret-v11-closed-loop-32bytes',
      ADMIN_GRANTS: 'owner@corp.example',
      AUTH_ALLOWED_EMAILS: '@corp.example',
      MAIL_PROVIDER: 'console',
    });
    closeDb = boot.close;
    app = createSpecLoopApp(() => boot.services, boot.services.plugin);
  });

  afterAll(() => {
    vi.restoreAllMocks();
    closeDb?.();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('enforces state-machine transition guards, compliance role gates, before_deploy guard, reject loops, skipped QA items, optimistic concurrency, mid-flight notifications, assignees, comments, and lifecycle states', async () => {
    const ownerCookie = await loginAs('owner@corp.example');
    const pmCookie = await loginAs('pm@corp.example');
    const uiCookie = await loginAs('ui@corp.example');
    const devCookie = await loginAs('dev@corp.example');
    const qa1Cookie = await loginAs('qa1@corp.example');
    const qa2Cookie = await loginAs('qa2@corp.example');

    // 1. Create a Compliance project with distinct role holders (including 2 QAs to test targeted assignees)
    const projRes = await req('/api/v1/projects', {
      method: 'POST',
      cookie: ownerCookie,
      body: {
        name: 'Core Commerce',
        workflowMode: 'compliance',
        members: [
          { email: 'pm@corp.example', roles: ['pm'] },
          { email: 'ui@corp.example', roles: ['designer'] },
          { email: 'dev@corp.example', roles: ['dev'] },
          { email: 'qa1@corp.example', roles: ['qa'] },
          { email: 'qa2@corp.example', roles: ['qa'] },
        ],
      },
    });
    expect(projRes.status).toBe(200);
    const projectId = projRes.json.project.id as string;
    const webhookPath = new URL(projRes.json.project.releaseWebhookUrl).pathname;

    // 2. Verify Stage 3 Dev Prompt compliance gate (pm blocked 403, dev allowed 200)
    const pmSaveDevPrompt = await req(`/api/v1/projects/${projectId}/stage-prompts/dev`, {
      method: 'PATCH',
      cookie: pmCookie,
      body: { prompt: 'Unauthorized dev prompt' },
    });
    expect(pmSaveDevPrompt.status).toBe(403);

    const devSavePrompt = await req(`/api/v1/projects/${projectId}/stage-prompts/dev`, {
      method: 'PATCH',
      cookie: devCookie,
      body: { prompt: 'Always use strict TypeScript and zero Vue <style> blocks.' },
    });
    expect(devSavePrompt.status).toBe(200);
    expect(devSavePrompt.json.stagePrompts.dev).toContain('strict TypeScript');

    // 3. Create task with priority, type, and specific stage assignees (qa1 only, not qa2)
    const createRes = await req('/api/v1/tasks', {
      method: 'POST',
      cookie: pmCookie,
      body: {
        projectId,
        title: 'Checkout Discount Engine',
        taskType: 'feature',
        priority: 'P0',
        pmEmail: 'pm@corp.example',
        designerEmail: 'ui@corp.example',
        qaEmail: 'qa1@corp.example',
      },
    });
    expect(createRes.status).toBe(200);
    const taskId = createRes.json.taskId as string;

    // 4. Compliance gate on skipDesign toggle (dev blocked 403, pm allowed + audited)
    const devSkipAttempt = await req(`/api/v1/tasks/${taskId}`, {
      method: 'PATCH',
      cookie: devCookie,
      body: { skipDesign: true },
    });
    expect(devSkipAttempt.status).toBe(403);

    const pmSaveInitialPrd = await req(`/api/v1/tasks/${taskId}`, {
      method: 'PATCH',
      cookie: pmCookie,
      body: {
        prdMarkdown: '# Checkout Discount\n\n## 1. Coupon Rules\nApply 10% off.\n\n## 2. Edge Cases\nDisallow negative totals.',
      },
    });
    expect(pmSaveInitialPrd.status).toBe(200);
    expect(pmSaveInitialPrd.json.prdVersion).toBe(1);

    // 5. State machine blocks premature transitions from pm_draft
    expect((await req(`/api/v1/tasks/${taskId}/design-ready`, { method: 'POST', cookie: uiCookie })).status).toBe(400);
    expect((await req(`/api/v1/tasks/${taskId}/submit-qa`, { method: 'POST', cookie: devCookie })).status).toBe(400);
    expect((await req(`/api/v1/tasks/${taskId}/approve-release`, { method: 'POST', cookie: qa1Cookie })).status).toBe(400);

    // 6. Pause -> blocks finalize-prd; Resume -> unblocks finalize-prd
    const pauseRes = await req(`/api/v1/tasks/${taskId}/lifecycle`, {
      method: 'POST',
      cookie: pmCookie,
      body: { action: 'pause', reason: 'Waiting for finance approval' },
    });
    expect(pauseRes.status).toBe(200);
    expect(pauseRes.json.lifecycleStatus).toBe('on_hold');

    const blockedWhilePaused = await req(`/api/v1/tasks/${taskId}/finalize-prd`, {
      method: 'POST',
      cookie: pmCookie,
    });
    expect(blockedWhilePaused.status).toBe(400);

    const resumeRes = await req(`/api/v1/tasks/${taskId}/lifecycle`, {
      method: 'POST',
      cookie: pmCookie,
      body: { action: 'resume' },
    });
    expect(resumeRes.status).toBe(200);
    expect(resumeRes.json.lifecycleStatus).toBe('active');

    // 7. Finalize PRD -> design_review
    const fin1 = await req(`/api/v1/tasks/${taskId}/finalize-prd`, {
      method: 'POST',
      cookie: pmCookie,
    });
    expect(fin1.status).toBe(200);
    expect(fin1.json.currentStage).toBe('design_review');

    // 8. Compliance gate on design asset upload & design-ready (dev blocked 403)
    const devUploadAsset = await req(`/api/v1/tasks/${taskId}/assets`, {
      method: 'POST',
      cookie: devCookie,
      body: { artboardName: 'Unauthorized', filename: 'x.png', base64: TINY_PNG_B64 },
    });
    expect(devUploadAsset.status).toBe(403);

    const devDesignReady = await req(`/api/v1/tasks/${taskId}/design-ready`, {
      method: 'POST',
      cookie: devCookie,
    });
    expect(devDesignReady.status).toBe(403);

    // 9. Designer rejects back to PM -> PM refines & re-finalizes
    const rejPm = await req(`/api/v1/tasks/${taskId}/reject-to-pm`, {
      method: 'POST',
      cookie: uiCookie,
      body: { reason: 'Missing coupon error toast copy' },
    });
    expect(rejPm.status).toBe(200);
    expect(rejPm.json.currentStage).toBe('pm_draft');

    const fin2 = await req(`/api/v1/tasks/${taskId}/finalize-prd`, {
      method: 'POST',
      cookie: pmCookie,
    });
    expect(fin2.status).toBe(200);
    expect(fin2.json.currentStage).toBe('design_review');

    // Designer uploads artboard & marks design ready
    const uiUpload = await req(`/api/v1/tasks/${taskId}/assets`, {
      method: 'POST',
      cookie: uiCookie,
      body: { artboardName: 'Discount Drawer', filename: 'drawer.png', base64: TINY_PNG_B64 },
    });
    expect(uiUpload.status).toBe(200);

    const uiReady1 = await req(`/api/v1/tasks/${taskId}/design-ready`, {
      method: 'POST',
      cookie: uiCookie,
    });
    expect(uiReady1.status).toBe(200);
    expect(uiReady1.json.currentStage).toBe('dev_coding');

    // 10. Dev rejects back to Design, Designer marks ready again
    const rejDesign = await req(`/api/v1/tasks/${taskId}/reject-to-design`, {
      method: 'POST',
      cookie: devCookie,
      body: { reason: 'Need disabled button token state' },
    });
    expect(rejDesign.status).toBe(200);
    expect(rejDesign.json.currentStage).toBe('design_review');

    expect((await req(`/api/v1/tasks/${taskId}/design-ready`, { method: 'POST', cookie: uiCookie })).status).toBe(200);

    // 11. Mid-flight PRD edit: stale expectedPrdVersion -> 409 Conflict; valid version -> 200 + notification + revision inspect
    const conflictPatch = await req(`/api/v1/tasks/${taskId}`, {
      method: 'PATCH',
      cookie: pmCookie,
      body: {
        expectedPrdVersion: 99,
        prdMarkdown: '# Conflict Attempt',
      },
    });
    expect(conflictPatch.status).toBe(409);
    expect(conflictPatch.json.code).toBe('VERSION_CONFLICT');
    expect(conflictPatch.json.currentVersion).toBe(1);

    const midFlightPrd = await req(`/api/v1/tasks/${taskId}`, {
      method: 'PATCH',
      cookie: pmCookie,
      body: {
        expectedPrdVersion: 1,
        prdMarkdown:
          '# Checkout Discount\n\n## 1. Coupon Rules\nApply 15% off with max cap.\n\n## 2. Edge Cases\nDisallow negative totals.',
      },
    });
    expect(midFlightPrd.status).toBe(200);
    expect(midFlightPrd.json.prdVersion).toBe(2);

    const detailAfterRev = await req(`/api/v1/tasks/${taskId}`, { cookie: pmCookie });
    expect(detailAfterRev.json.revisions.length).toBeGreaterThanOrEqual(1);
    const revId = detailAfterRev.json.revisions[0].id as string;
    const revDetail = await req(`/api/v1/tasks/${taskId}/revisions/${revId}`, { cookie: pmCookie });
    expect(revDetail.status).toBe(200);
    expect(revDetail.json.revision.markdownSnapshot).toContain('15% off');

    // 12. Verify specs-payload includes Stage 3 devGuidelines
    const specsPayload = await req(`/api/v1/tasks/${taskId}/specs-payload`, { cookie: devCookie });
    expect(specsPayload.status).toBe(200);
    expect(specsPayload.json.devGuidelines).toContain('strict TypeScript');

    // 13. Bind repo with PR URL validation + upload unexecuted before_deploy SQL attachment
    const badPrRepo = await req(`/api/v1/tasks/${taskId}/repos`, {
      method: 'POST',
      cookie: devCookie,
      body: {
        repoUrl: 'https://github.com/balmjs/commerce-web',
        sourceBranch: 'feat/discount',
        targetBranch: 'release',
        prUrl: 'javascript:alert(1)',
      },
    });
    expect(badPrRepo.status).toBe(400);

    const goodRepo = await req(`/api/v1/tasks/${taskId}/repos`, {
      method: 'POST',
      cookie: devCookie,
      body: {
        repoUrl: 'https://github.com/balmjs/commerce-web',
        sourceBranch: 'feat/discount',
        targetBranch: 'release',
        prUrl: 'https://github.com/balmjs/commerce-web/pull/42',
      },
    });
    expect(goodRepo.status).toBe(200);

    const sqlAtt = await req(`/api/v1/tasks/${taskId}/attachments`, {
      method: 'POST',
      cookie: devCookie,
      body: {
        filename: '01_add_discount_col.sql',
        category: 'sql',
        executionTiming: 'before_deploy',
        base64: Buffer.from('ALTER TABLE orders ADD COLUMN discount_cents INTEGER DEFAULT 0;').toString('base64'),
      },
    });
    expect(sqlAtt.status).toBe(200);
    const attId = sqlAtt.json.attachment.id as string;

    // 14. Submit to QA (Round 1) -> ONLY assigned qa1 gets action notification (not qa2!)
    const submitRound1 = await req(`/api/v1/tasks/${taskId}/submit-qa`, {
      method: 'POST',
      cookie: devCookie,
    });
    expect(submitRound1.status).toBe(200);
    expect(submitRound1.json.qaRound).toBe(1);

    const qa1Inbox = await req('/api/v1/notifications?eventType=submitted_to_qa', { cookie: qa1Cookie });
    const qa2Inbox = await req('/api/v1/notifications?eventType=submitted_to_qa', { cookie: qa2Cookie });
    expect(qa1Inbox.json.notifications.length).toBeGreaterThanOrEqual(1);
    expect(qa2Inbox.json.notifications.length).toBe(0);

    // 15. QA creates 3 items: pass 1, fail 1, skip 1 (skipped requires note!)
    const item1 = (
      await req(`/api/v1/tasks/${taskId}/test-items`, {
        method: 'POST',
        cookie: qa1Cookie,
        body: { title: 'Apply 15% discount correctly', priority: 'P0' },
      })
    ).json.item.id as string;
    const item2 = (
      await req(`/api/v1/tasks/${taskId}/test-items`, {
        method: 'POST',
        cookie: qa1Cookie,
        body: { title: 'Prevent negative checkout total', priority: 'P0' },
      })
    ).json.item.id as string;
    const item3 = (
      await req(`/api/v1/tasks/${taskId}/test-items`, {
        method: 'POST',
        cookie: qa1Cookie,
        body: { title: 'Legacy IE11 fallback check', priority: 'P2' },
      })
    ).json.item.id as string;

    expect(
      (await req(`/api/v1/tasks/${taskId}/test-items/${item1}`, { method: 'PATCH', cookie: qa1Cookie, body: { status: 'passed' } }))
        .status
    ).toBe(200);
    expect(
      (
        await req(`/api/v1/tasks/${taskId}/test-items/${item2}`, {
          method: 'PATCH',
          cookie: qa1Cookie,
          body: { status: 'failed', testerNote: 'Total became -5 cents on 100% coupon' },
        })
      ).status
    ).toBe(200);

    // Skipping without reason must fail 400
    const badSkip = await req(`/api/v1/tasks/${taskId}/test-items/${item3}`, {
      method: 'PATCH',
      cookie: qa1Cookie,
      body: { status: 'skipped' },
    });
    expect(badSkip.status).toBe(400);

    const goodSkip = await req(`/api/v1/tasks/${taskId}/test-items/${item3}`, {
      method: 'PATCH',
      cookie: qa1Cookie,
      body: { status: 'skipped', testerNote: 'IE11 support was formally retired in v2' },
    });
    expect(goodSkip.status).toBe(200);

    // 16. QA formally returns task to Dev -> dev_coding; Dev fixes & re-submits (Round 2)
    const rejectDev = await req(`/api/v1/tasks/${taskId}/reject-to-dev`, {
      method: 'POST',
      cookie: qa1Cookie,
      body: {},
    });
    expect(rejectDev.status).toBe(200);
    expect(rejectDev.json.currentStage).toBe('dev_coding');

    const submitRound2 = await req(`/api/v1/tasks/${taskId}/submit-qa`, {
      method: 'POST',
      cookie: devCookie,
    });
    expect(submitRound2.status).toBe(200);
    expect(submitRound2.json.qaRound).toBe(2);

    // QA passes item2 -> 2 passed + 1 skipped -> approve-release succeeds & reports 1 unexecuted before_deploy!
    expect(
      (await req(`/api/v1/tasks/${taskId}/test-items/${item2}`, { method: 'PATCH', cookie: qa1Cookie, body: { status: 'passed' } }))
        .status
    ).toBe(200);

    const approveRes = await req(`/api/v1/tasks/${taskId}/approve-release`, {
      method: 'POST',
      cookie: qa1Cookie,
    });
    expect(approveRes.status).toBe(200);
    expect(approveRes.json.currentStage).toBe('ready_to_release');
    expect(approveRes.json.unexecutedBeforeDeployCount).toBe(1);

    // 17. Pause while ready_to_release -> Inbound release webhook must IGNORE paused task!
    await req(`/api/v1/tasks/${taskId}/lifecycle`, {
      method: 'POST',
      cookie: pmCookie,
      body: { action: 'pause', reason: 'Freeze window' },
    });
    const ignoredHook = await req(webhookPath, {
      method: 'POST',
      body: { branch: 'release', status: 'deployed', repo_name: 'commerce-web' },
    });
    expect(ignoredHook.status).toBe(200);
    expect(ignoredHook.json.updatedTaskIds).not.toContain(taskId);

    await req(`/api/v1/tasks/${taskId}/lifecycle`, {
      method: 'POST',
      cookie: pmCookie,
      body: { action: 'resume' },
    });

    // 18. Confirm-released: Compliance blocks QA (403); Dev blocked by unexecuted before_deploy SQL (400)
    const qaConfirmAttempt = await req(`/api/v1/tasks/${taskId}/confirm-released`, {
      method: 'POST',
      cookie: qa1Cookie,
      body: {},
    });
    expect(qaConfirmAttempt.status).toBe(403);

    const blockedBySql = await req(`/api/v1/tasks/${taskId}/confirm-released`, {
      method: 'POST',
      cookie: devCookie,
      body: {},
    });
    expect(blockedBySql.status).toBe(400);
    expect(blockedBySql.json.code).toBe('PENDING_BEFORE_DEPLOY_ATTACHMENTS');

    // Execute SQL attachment -> confirm-released succeeds & writes audit log
    await req(`/api/v1/tasks/${taskId}/attachments/${attId}`, {
      method: 'PATCH',
      cookie: devCookie,
      body: { executed: true },
    });
    const confirmed = await req(`/api/v1/tasks/${taskId}/confirm-released`, {
      method: 'POST',
      cookie: devCookie,
      body: { commitSha: 'abc12345', releasedUrl: 'https://shop.example.com' },
    });
    expect(confirmed.status).toBe(200);
    expect(confirmed.json.currentStage).toBe('released');

    // 19. Released task blocks rewind transitions (400), supports smoke verify & rollback + clone
    expect((await req(`/api/v1/tasks/${taskId}/finalize-prd`, { method: 'POST', cookie: pmCookie })).status).toBe(400);
    expect((await req(`/api/v1/tasks/${taskId}/reject-to-dev`, { method: 'POST', cookie: qa1Cookie, body: { reason: 'late' } })).status).toBe(400);

    const smokeRes = await req(`/api/v1/tasks/${taskId}/verify-release`, {
      method: 'POST',
      cookie: qa1Cookie,
    });
    expect(smokeRes.status).toBe(200);
    expect(smokeRes.json.postReleaseVerified).toBe(true);

    const rollbackRes = await req(`/api/v1/tasks/${taskId}/lifecycle`, {
      method: 'POST',
      cookie: devCookie,
      body: { action: 'rollback', reason: 'Memory spike after deploy' },
    });
    expect(rollbackRes.status).toBe(200);
    expect(rollbackRes.json.lifecycleStatus).toBe('rolled_back');

    // Clone rolled-back task as Hotfix -> auto skips design & copies PRD
    const cloneRes = await req('/api/v1/tasks', {
      method: 'POST',
      cookie: pmCookie,
      body: {
        projectId,
        title: '[Hotfix] Checkout Discount Engine',
        taskType: 'hotfix',
        priority: 'P0',
        cloneFromTaskId: taskId,
      },
    });
    expect(cloneRes.status).toBe(200);
    const clonedDetail = await req(`/api/v1/tasks/${cloneRes.json.taskId}`, { cookie: pmCookie });
    expect(clonedDetail.json.task.skipDesign).toBe(true);
    expect(clonedDetail.json.task.taskType).toBe('hotfix');
    expect(clonedDetail.json.task.prdMarkdown).toContain('15% off');

    // Cancel cloned task
    const cancelRes = await req(`/api/v1/tasks/${cloneRes.json.taskId}/lifecycle`, {
      method: 'POST',
      cookie: pmCookie,
      body: { action: 'cancel', reason: 'Duplicate hotfix' },
    });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.json.lifecycleStatus).toBe('cancelled');

    // 20. Threaded task comments with @mention notification + delete authorization
    const commentRes = await req(`/api/v1/tasks/${taskId}/comments`, {
      method: 'POST',
      cookie: pmCookie,
      body: { stage: 'ready_to_release', body: 'Heads up @dev@corp.example please check rollback metrics.' },
    });
    expect(commentRes.status).toBe(200);
    expect(commentRes.json.comment.mentions).toEqual(['dev@corp.example']);

    const devCommentNotifs = await req('/api/v1/notifications?eventType=task_comment', { cookie: devCookie });
    expect(devCommentNotifs.json.notifications.length).toBeGreaterThanOrEqual(1);

    // Non-author non-owner cannot delete comment (403); author can delete (200)
    const commentId = commentRes.json.comment.id as string;
    expect(
      (await req(`/api/v1/tasks/${taskId}/comments/${commentId}`, { method: 'DELETE', cookie: devCookie })).status
    ).toBe(403);
    expect(
      (await req(`/api/v1/tasks/${taskId}/comments/${commentId}`, { method: 'DELETE', cookie: pmCookie })).status
    ).toBe(200);

    // Audit trail contains design_ready, release_confirmed_manual, post_release_verified, release_rolled_back
    const finalDetail = await req(`/api/v1/tasks/${taskId}`, { cookie: ownerCookie });
    const actions = (finalDetail.json.auditLogs || []).map((l: any) => l.action);
    expect(actions).toContain('design_ready');
    expect(actions).toContain('release_confirmed_manual');
    expect(actions).toContain('post_release_verified');
    expect(actions).toContain('release_rolled_back');
    expect(finalDetail.json.repos[0].prUrl).toBe('https://github.com/balmjs/commerce-web/pull/42');
  });

  it('writes specs + dev guidelines + QA failure bundles safely via CLI helper and serves read-only MCP JSON-RPC tools', async () => {
    const outDir = path.join(tempDir, 'cli-out', 'specs');
    const written = writeSpecsPayloadsToDisk({
      outDir,
      specsPayload: {
        taskId: 'TASK-2026-9999',
        title: 'Demo Sync',
        sanitizedTitle: 'demo-sync',
        devGuidelines: 'Use BalmJS 6 and zero Vue style blocks.',
        prd: { markdown: '# Demo PRD', assets: [] },
        design: {
          markdown: '# Demo Design',
          assets: [{ filename: 'assets/demo-sync/design-001.png', base64: TINY_PNG_B64 }],
        },
        api: { markdown: '## GET /api/v1/ping' },
      },
      qaFailuresPayload: {
        taskId: 'TASK-2026-9999',
        title: 'Demo Sync',
        sanitizedTitle: 'demo-sync',
        failedCount: 1,
        markdown: '# QA Failures\n- Button clipped',
        assets: [{ filename: 'assets/demo-sync/fail-01.png', base64: TINY_PNG_B64 }],
      },
    });

    expect(written.writtenFiles).toContain('specs/prd/demo-sync.md');
    expect(written.writtenFiles).toContain('specs/design/demo-sync.md');
    expect(written.writtenFiles).toContain('specs/api/demo-sync.md');
    expect(written.writtenFiles).toContain('specs/dev-guidelines.md');
    expect(written.writtenFiles).toContain('specs/qa/demo-sync-qa-failures.md');
    expect(written.assetsWritten).toBe(2);
    expect(fs.existsSync(path.join(outDir, 'dev-guidelines.md'))).toBe(true);

    // Path traversal attack must be rejected
    expect(() =>
      writeSpecsPayloadsToDisk({
        outDir,
        specsPayload: {
          taskId: 'TASK-X',
          title: 'Bad',
          sanitizedTitle: 'bad',
          design: {
            markdown: '# Bad',
            assets: [{ filename: '../../evil.png', base64: TINY_PNG_B64 }],
          },
        },
      })
    ).toThrow(/Unsafe relative path/);

    // Verify MCP server initialize + tools/list + tools/call
    const initResp = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    expect(initResp?.result?.serverInfo?.name).toBe('specloop-mcp');

    const listResp = await handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(listResp?.result?.tools?.map((t: any) => t.name)).toContain('specloop_get_task_specs');

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          taskId: 'TASK-2026-9999',
          title: 'Demo Sync',
          sanitizedTitle: 'demo-sync',
          devGuidelines: 'Zero Vue style blocks.',
          prd: { markdown: '# Demo PRD' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const callResp = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'specloop_get_task_specs', arguments: { taskId: 'TASK-2026-9999' } },
      },
      { SPECLOOP_URL: 'https://specloop.example.com', SPECLOOP_TOKEN: 'slp_test_token' }
    );
    expect(callResp?.result?.isError).toBeUndefined();
    expect(callResp?.result?.content?.[0]?.text).toContain('Zero Vue style blocks.');
  });

  it('idempotently migrates a legacy pre-004 SQLite database without losing existing task rows', async () => {
    const legacyPath = path.join(tempDir, 'legacy-pre-004.db');
    const db = createNodeSqliteAdapter(legacyPath);
    try {
      await db.exec(`
        CREATE TABLE tasks (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          title TEXT NOT NULL,
          sanitized_title TEXT NOT NULL,
          current_stage TEXT NOT NULL DEFAULT 'pm_draft',
          skip_design INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE task_repos (
          id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL,
          repo_name TEXT NOT NULL,
          repo_url TEXT NOT NULL,
          source_branch TEXT NOT NULL,
          target_branch TEXT NOT NULL DEFAULT 'release',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO tasks (id, project_id, title, sanitized_title, current_stage, skip_design, created_at, updated_at)
        VALUES ('TASK-OLD-1', 'PROJ-1', 'Legacy Task', 'legacy-task', 'dev_coding', 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
      `);

      // Running twice must be 100% idempotent
      await ensureWorkflowUpgradeSchema(db);
      await ensureWorkflowUpgradeSchema(db);

      const migrated = await db.get<any>('SELECT * FROM tasks WHERE id = ?', ['TASK-OLD-1']);
      expect(migrated.lifecycle_status).toBe('active');
      expect(migrated.task_type).toBe('feature');
      expect(migrated.priority).toBe('P1');
      expect(migrated.qa_round).toBe(0);

      const repoCols = await db.all<{ name: string }>('PRAGMA table_info(task_repos)');
      expect(repoCols.some((c) => c.name === 'pr_url')).toBe(true);

      const commentTable = await db.get<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='task_comments'"
      );
      expect(commentTable?.name).toBe('task_comments');
    } finally {
      db.close();
    }

    // Also verify full bootstrapNodeServices() against a pre-004 DB (runs schema.sql BEFORE ensureWorkflowUpgradeSchema)
    const pre004BootPath = path.join(tempDir, 'legacy-boot-pre-004.db');
    const preDb = createNodeSqliteAdapter(pre004BootPath);
    try {
      await preDb.exec(`
        CREATE TABLE tasks (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          title TEXT NOT NULL,
          sanitized_title TEXT NOT NULL,
          current_stage TEXT NOT NULL DEFAULT 'pm_draft',
          skip_design INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
    } finally {
      preDb.close();
    }
    const booted = await bootstrapNodeServices({
      DATA_DIR: tempDir,
      SQLITE_DB_PATH: pre004BootPath,
      AUTH_JWT_SECRET: 'legacy-boot-check-secret-32-bytes-ok',
      MAIL_PROVIDER: 'console',
    });
    try {
      const idx = await booted.services.db.get<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_tasks_lifecycle'"
      );
      expect(idx?.name).toBe('idx_tasks_lifecycle');
    } finally {
      booted.close();
    }
  });
});
