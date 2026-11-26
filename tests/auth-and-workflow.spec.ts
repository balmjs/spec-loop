import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createSpecLoopApp } from '../server/app.js';
import { bootstrapNodeServices } from '../server/node-entry.js';
import { clearLlmModelsCache } from '../server/ai/llm-router.js';
import { computeGithubSignature256 } from '../server/services/global-webhook.js';

describe('SpecLoop Full-Stack E2E Closed Loop', () => {
  let tempDir: string;
  let closeDb: () => void;
  let app: ReturnType<typeof createSpecLoopApp>;
  const capturedChatModels: string[] = [];
  const capturedSystemPrompts: string[] = [];

  beforeAll(async () => {
    clearLlmModelsCache();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'specloop-test-'));

    // Mock upstream OpenAI-compatible LLM gateway (/models + /chat/completions)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;

      if (url === 'https://mock-llm.local/v1/models') {
        return new Response(
          JSON.stringify({
            data: [
              { id: 'gpt-4o' },
              { id: 'deepseek-chat' },
              { id: 'qwen2.5-vl-72b' },
              { id: 'text-embedding-3-small' },
              { id: 'whisper-1' },
              { id: 'bge-reranker-large' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url === 'https://mock-llm.local/v1/chat/completions') {
        const body = JSON.parse(String(init?.body || '{}'));
        capturedChatModels.push(String(body.model || ''));
        const sysPrompt = String(body.messages?.[0]?.content || '');
        capturedSystemPrompts.push(sysPrompt);

        let content = '';
        if (sysPrompt.includes('产研需求架构师')) {
          content = JSON.stringify({
            prdMarkdown:
              '# 首页活动倒计时与一键报名\n\n## 1. 背景与目标\n提升报名转化。\n\n## 2. 核心业务流程\n点击报名。\n\n## 3. 页面功能与字段规则\n满员置灰。\n\n## 4. 异常分支与边界条件\n弱网防重。',
            auditQuestions: [
              { id: 'q1', question: '空态如何展示？', options: ['空态图（推荐）', '文字'] },
              { id: 'q2', question: '防连点策略？', options: ['按钮禁用（推荐）', '防抖'] },
              { id: 'q3', question: '满员文案？', options: ['已满员（推荐）', '结束'] },
            ],
          });
        } else if (sysPrompt.includes('QA 测试架构师')) {
          content = JSON.stringify({
            items: [
              {
                category: '正向主流程',
                boundSection: '2. 核心业务流程',
                title: '正常点击报名成功',
                steps: '1. 打开页面\n2. 点击报名',
                expectedResult: '返回 200 且按钮变为已报名',
                priority: 'P0',
              },
              {
                category: 'UI与设计图对齐',
                boundSection: '3. 页面功能与字段规则',
                title: '满员时按钮置灰对齐设计稿',
                steps: '1. 进入满员活动',
                expectedResult: '按钮禁用态样式一致',
                priority: 'P1',
              },
              {
                category: '异常与边界值',
                boundSection: '4. 异常分支与边界条件',
                title: '弱网防连点提交',
                steps: '1. 连续点击 3 次',
                expectedResult: '仅发出 1 次请求',
                priority: 'P0',
              },
              {
                category: '接口与权限安全',
                boundSection: '4. 异常分支与边界条件',
                title: '未登录拦截返回 401',
                steps: '1. 清除 Cookie 调用报名',
                expectedResult: '返回 401',
                priority: 'P0',
              },
            ],
          });
        } else {
          content = JSON.stringify({ checklist: [] });
        }

        return new Response(
          JSON.stringify({
            choices: [{ message: { content } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (url === 'https://no-models.local/v1/models') {
        return new Response('Not Found', { status: 404 });
      }

      if (url === 'https://open.feishu.cn/open-apis/bot/v2/hook/mock-ok') {
        const body = JSON.parse(String(init?.body || '{}'));
        expect(body.msg_type).toBe('interactive');
        expect(String(body.card?.header?.title?.content || '')).toContain('[SpecLoop]');
        return new Response(JSON.stringify({ code: 0, msg: 'success' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url === 'https://hooks.slack.com/services/T00/B00/mock-ok') {
        const body = JSON.parse(String(init?.body || '{}'));
        expect(body.blocks?.[0]?.type).toBe('header');
        return new Response('ok', { status: 200, headers: { 'Content-Type': 'text/plain' } });
      }

      if (url === 'https://discord.com/api/webhooks/100/mock-ok') {
        const body = JSON.parse(String(init?.body || '{}'));
        expect(Array.isArray(body.embeds)).toBe(true);
        return new Response(null, { status: 204 });
      }

      if (url === 'https://api.telegram.org/bot123456:AAH_MOCK_TELEGRAM_TOKEN/sendMessage') {
        const body = JSON.parse(String(init?.body || '{}'));
        expect(body.chat_id).toBe('-1001234567890');
        expect(body.message_thread_id).toBe(42);
        expect(body.parse_mode).toBe('HTML');
        return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url === 'https://oapi.dingtalk.com/robot/send?access_token=mock-bad-kw') {
        return new Response(JSON.stringify({ errcode: 310000, errmsg: 'keywords not in content' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      throw new Error(`Unexpected external fetch in test: ${url}`);
    });

    const boot = await bootstrapNodeServices({
      NODE_ENV: 'test',
      DATA_DIR: tempDir,
      SQLITE_DB_PATH: ':memory:',
      APP_BASE_URL: 'http://localhost:8080',
      AUTH_JWT_SECRET: 'test-jwt-secret-must-be-at-least-32-chars-long',
      AUTH_EMAIL_FROM: 'SpecLoop <noreply@test.local>',
      AUTH_ALLOWED_EMAILS: '@company.com,lead@external.org',
      ADMIN_GRANTS: 'lead@external.org',
      DEMO_SANDBOX_MODE: 'true',
      MAIL_PROVIDER: 'console',
      LLM_BASE_URL: 'https://mock-llm.local/v1',
      LLM_API_KEY: 'test-llm-key',
      LLM_DEFAULT_MODEL: 'deepseek-chat',
      LLM_MODELS: '',
    });
    closeDb = boot.close;
    app = createSpecLoopApp(() => boot.services);
  });

  afterAll(() => {
    vi.restoreAllMocks();
    clearLlmModelsCache();
    closeDb?.();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  async function req(
    urlPath: string,
    opts: { method?: string; cookie?: string; bearer?: string; headers?: Record<string, string>; body?: any } = {}
  ) {
    const headers: Record<string, string> = { ...(opts.headers || {}) };
    if (opts.cookie) headers['Cookie'] = opts.cookie;
    if (opts.bearer) headers['Authorization'] = `Bearer ${opts.bearer}`;
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

    const resp = await app.request(urlPath, {
      method: opts.method || 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const setCookie = resp.headers.get('set-cookie') || '';
    const json = await resp.json().catch(() => null);
    return { status: resp.status, json, setCookie, resp };
  }

  it('enforces passwordless allowlist, LLM model catalog & selection, PAT handshake, role notifications, QA SoD gate, PageSpec import, and inbound release webhook', async () => {
    // 1. Health check
    const health = await req('/api/v1/health');
    expect(health.status).toBe(200);
    expect(health.json.ok).toBe(true);

    // 2. Non-allowlisted email is rejected
    const blocked = await req('/api/v1/auth/request-code', {
      method: 'POST',
      body: { email: 'stranger@evil.io' },
    });
    expect(blocked.status).toBe(403);

    // 3. ADMIN_GRANTS user logs in via 6-digit OTP
    const otpReq = await req('/api/v1/auth/request-code', {
      method: 'POST',
      body: { email: 'lead@external.org' },
    });
    expect(otpReq.status).toBe(200);
    expect(otpReq.json.devOtpCode).toMatch(/^\d{6}$/);

    const wrongOtp = await req('/api/v1/auth/verify-code', {
      method: 'POST',
      body: { email: 'lead@external.org', code: '000000' },
    });
    expect(wrongOtp.status).toBe(401);

    // Invalid magic-link redirects cleanly to History-mode /login (no /#/)
    const badMagic = await app.request('/api/v1/auth/magic-callback?token=invalid');
    expect(badMagic.status).toBe(302);
    expect(badMagic.headers.get('location')).toMatch(/^\/login\?error=/);

    const loginRes = await req('/api/v1/auth/verify-code', {
      method: 'POST',
      body: { email: 'lead@external.org', code: otpReq.json.devOtpCode },
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.json.user.isSystemAdmin).toBe(true);
    const adminCookie = loginRes.setCookie.split(';')[0]!;

    // 3b. Unified LLM models discovery filters out non-chat models and pins defaultModel first
    const modelsRes = await req('/api/v1/llm/models', { cookie: adminCookie });
    expect(modelsRes.status).toBe(200);
    expect(modelsRes.json.configured).toBe(true);
    expect(modelsRes.json.source).toBe('remote');
    expect(modelsRes.json.selectable).toBe(true);
    expect(modelsRes.json.defaultModel).toBe('deepseek-chat');
    expect(modelsRes.json.models).toEqual(['deepseek-chat', 'gpt-4o', 'qwen2.5-vl-72b']);

    // 4. Issue PageSpec PAT token
    const patRes = await req('/api/v1/auth/extension-token', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'PageSpec Vitest' },
    });
    expect(patRes.status).toBe(200);
    expect(patRes.json.apiToken).toMatch(/^slp_/);
    const pat = patRes.json.apiToken as string;

    // 5. Create Compliance Project with separate Dev and QA role members
    const projRes = await req('/api/v1/projects', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        name: '线上活动门户 2026',
        workflowMode: 'compliance',
        defaultRepoUrl: 'https://github.com/balmjs/demo-portal',
        defaultReleaseBranch: 'release',
        productionUrl: 'https://demo-portal.example.com',
        members: [
          { email: 'dev@company.com', roles: ['dev'] },
          { email: 'qa@invited-outside.org', roles: ['qa'] },
        ],
      },
    });
    expect(projRes.status).toBe(200);
    const projectId = projRes.json.project.id as string;
    const webhookUrl = projRes.json.project.releaseWebhookUrl as string;
    const webhookPath = new URL(webhookUrl).pathname;

    // 6. Verify Sandbox Guest CANNOT access this private project
    const sandboxEnter = await req('/api/v1/auth/sandbox-enter', { method: 'POST' });
    expect(sandboxEnter.status).toBe(200);
    const sandboxCookie = sandboxEnter.setCookie.split(';')[0]!;
    const guestBlocked = await req(`/api/v1/projects/${projectId}`, { cookie: sandboxCookie });
    expect(guestBlocked.status).toBe(403);
    const guestSandboxOk = await req('/api/v1/projects/PROJ-SANDBOX', { cookie: sandboxCookie });
    expect(guestSandboxOk.status).toBe(200);

    // 7. Create Task -> Generate AI PRD with user-selected model -> Finalize PRD
    const taskCreate = await req('/api/v1/tasks', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        projectId,
        title: '首页活动倒计时与一键报名',
        rawRequirementInput: '首页增加倒计时卡片，支持点击报名，满员时按钮置灰。',
      },
    });
    expect(taskCreate.status).toBe(200);
    const taskId = taskCreate.json.taskId as string;

    const genPrd = await req(`/api/v1/tasks/${taskId}/ai/generate-prd`, {
      method: 'POST',
      cookie: adminCookie,
      body: {
        rawInput: '首页增加倒计时卡片，支持点击报名，满员时按钮置灰。',
        model: 'gpt-4o',
      },
    });
    expect(genPrd.status).toBe(200);
    expect(genPrd.json.model).toBe('gpt-4o');
    expect(capturedChatModels).toContain('gpt-4o');
    expect(genPrd.json.prdMarkdown).toContain('首页活动倒计时与一键报名');
    expect(genPrd.json.auditQuestions.length).toBeGreaterThanOrEqual(3);

    // 7b. AI iterative refinement preserves original rawRequirementInput and increments version
    const refinePrd = await req(`/api/v1/tasks/${taskId}/ai/generate-prd`, {
      method: 'POST',
      cookie: adminCookie,
      body: {
        refineExisting: true,
        refineInstruction: '第 3 节补充手机号脱敏规则',
        currentPrd: `${genPrd.json.prdMarkdown}\n- 手工补充草稿行`,
        model: 'gpt-4o',
      },
    });
    expect(refinePrd.status).toBe(200);
    expect(refinePrd.json.prdVersion).toBe(2);

    // 7c. PageSpec PRD import uploads embedded images and rewrites ./assets/... to /uploads/...
    const tinyPngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const prdImport = await req('/api/v1/import/pagespec', {
      method: 'POST',
      bearer: pat,
      body: {
        taskId,
        manifest: {
          type: 'prd',
          title: '首页活动倒计时与一键报名',
          sourceUrl: 'https://docs.example.com/prd/countdown',
          platform: 'generic',
        },
        markdown:
          '# 首页活动倒计时与一键报名\n\n## 1. 背景\n如图：\n![原型](./assets/活动/demo-01.png)\n',
        assets: [{ filename: 'assets/活动/demo-01.png', base64: tinyPngBase64 }],
      },
    });
    expect(prdImport.status).toBe(200);
    expect(prdImport.json.uploadedAssetsCount).toBe(1);
    const afterPrdImport = await req(`/api/v1/tasks/${taskId}`, { cookie: adminCookie });
    expect(afterPrdImport.json.task.prdMarkdown).toContain('/uploads/tasks/');
    expect(afterPrdImport.json.task.prdMarkdown).not.toContain('./assets/活动/demo-01.png');
    const uploadedPathMatch = afterPrdImport.json.task.prdMarkdown.match(/\/uploads\/tasks\/[^)\s]+/);
    expect(uploadedPathMatch).toBeTruthy();
    const imgResp = await app.request(uploadedPathMatch![0]);
    expect(imgResp.status).toBe(200);

    const finalize = await req(`/api/v1/tasks/${taskId}/finalize-prd`, {
      method: 'POST',
      cookie: adminCookie,
    });
    expect(finalize.status).toBe(200);
    expect(finalize.json.currentStage).toBe('design_review');

    // 8. Push Lanhu Design Artboard from PageSpec via Bearer PAT
    const psImport = await req('/api/v1/import/pagespec', {
      method: 'POST',
      bearer: pat,
      body: {
        taskId,
        manifest: {
          type: 'design',
          title: '首页倒计时设计稿',
          sanitizedTitle: '首页倒计时设计稿',
          sourceUrl: 'https://lanhuapp.com/web/#/item/demo',
          platform: 'lanhu',
        },
        markdown: '# 设计稿',
        assets: [{ filename: 'assets/demo/design-001-首页卡片.png', base64: tinyPngBase64 }],
      },
    });
    expect(psImport.status).toBe(200);

    // Verify specs-payload includes both PRD and synced Design artboard!
    const specsPayload = await req(`/api/v1/tasks/${taskId}/specs-payload`, { bearer: pat });
    expect(specsPayload.status).toBe(200);
    expect(specsPayload.json.prd.markdown).toContain('首页活动倒计时与一键报名');
    expect(specsPayload.json.design.assets.length).toBe(1);

    // 8b. Push API Spec from PageSpec API Tab and update via PATCH
    const apiImport = await req('/api/v1/import/pagespec', {
      method: 'POST',
      bearer: pat,
      body: {
        taskId,
        manifest: {
          type: 'api',
          title: '报名核心接口',
          sourceUrl: 'https://api.example.com/swagger',
          platform: 'swagger',
        },
        markdown: '## POST /api/v1/enroll\n返回 200 成功。',
      },
    });
    expect(apiImport.status).toBe(200);
    const afterApiPatch = await req(`/api/v1/tasks/${taskId}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { apiSpecMarkdown: '## POST /api/v1/enroll\n新增幂等键校验。' },
    });
    expect(afterApiPatch.status).toBe(200);
    expect(afterApiPatch.json.apiVersion).toBe(2);

    // 9. Dev logs in, binds branch & submits to QA -> QA receives In-App Notification!
    const devOtp = await req('/api/v1/auth/request-code', {
      method: 'POST',
      body: { email: 'dev@company.com' },
    });
    const devLogin = await req('/api/v1/auth/verify-code', {
      method: 'POST',
      body: { email: 'dev@company.com', code: devOtp.json.devOtpCode },
    });
    const devCookie = devLogin.setCookie.split(';')[0]!;

    const bindRepo = await req(`/api/v1/tasks/${taskId}/repos`, {
      method: 'POST',
      cookie: devCookie,
      body: {
        repoUrl: 'https://github.com/balmjs/demo-portal',
        sourceBranch: 'feat/countdown-2026',
        targetBranch: 'release',
        deployNotes: 'ALTER TABLE enrollments ADD COLUMN checked_in TINYINT DEFAULT 0;\nNGINX_TIMEOUT=60s',
      },
    });
    expect(bindRepo.status).toBe(200);
    const repoId = bindRepo.json.id as string;

    // 9b. Edit repo deployNotes via PATCH and test authenticated SQL/config release attachments
    const patchRepo = await req(`/api/v1/tasks/${taskId}/repos/${repoId}`, {
      method: 'PATCH',
      cookie: devCookie,
      body: {
        deployNotes: 'ALTER TABLE enrollments ADD INDEX idx_act (activity_id);\nENV: MAX_RETRY=3',
      },
    });
    expect(patchRepo.status).toBe(200);

    const blockedHtmlUpload = await req(`/api/v1/tasks/${taskId}/attachments`, {
      method: 'POST',
      cookie: devCookie,
      body: {
        filename: 'evil.html',
        base64: Buffer.from('<script>alert(1)</script>').toString('base64'),
      },
    });
    expect(blockedHtmlUpload.status).toBe(400);

    const sqlText = '-- Migration\nALTER TABLE enrollments ADD COLUMN status VARCHAR(20) NOT NULL DEFAULT \'ok\';\n';
    const sqlUpload = await req(`/api/v1/tasks/${taskId}/attachments`, {
      method: 'POST',
      cookie: devCookie,
      body: {
        filename: '20261124_enrollments.sql',
        base64: Buffer.from(sqlText).toString('base64'),
        category: 'sql',
        executionTiming: 'before_deploy',
        note: '发版前在主库执行',
      },
    });
    expect(sqlUpload.status).toBe(200);
    const attId = sqlUpload.json.attachment.id as string;
    const downloadUrl = sqlUpload.json.attachment.downloadUrl as string;

    // Sandbox guest (non-member) cannot download private attachment, and /uploads/private/* is blocked
    const unauthDownload = await app.request(downloadUrl, { headers: { Cookie: sandboxCookie } });
    expect(unauthDownload.status).toBe(403);
    const leakedUploadAttempt = await app.request(`/uploads/private/tasks/${taskId}/attachments/test.sql`);
    expect(leakedUploadAttempt.status).toBe(404);

    // Authorized member can preview inline text and download with nosniff + attachment headers
    const previewRes = await req(`${downloadUrl}?preview=1`, { cookie: devCookie });
    expect(previewRes.status).toBe(200);
    expect(previewRes.json.content).toContain('ALTER TABLE enrollments');

    const dlResp = await app.request(downloadUrl, { headers: { Cookie: devCookie } });
    expect(dlResp.status).toBe(200);
    expect(dlResp.headers.get('content-disposition')).toContain('attachment');
    expect(dlResp.headers.get('x-content-type-options')).toBe('nosniff');

    // Mark attachment as executed during release checklist
    const markExecuted = await req(`/api/v1/tasks/${taskId}/attachments/${attId}`, {
      method: 'PATCH',
      cookie: devCookie,
      body: { executed: true },
    });
    expect(markExecuted.status).toBe(200);
    expect(markExecuted.json.attachment.executed).toBe(true);

    const submitQa = await req(`/api/v1/tasks/${taskId}/submit-qa`, {
      method: 'POST',
      cookie: devCookie,
    });
    expect(submitQa.status).toBe(200);
    expect(submitQa.json.currentStage).toBe('qa_testing');

    // 10. Invited outside QA email automatically passes allowlist & sees notification!
    const qaOtp = await req('/api/v1/auth/request-code', {
      method: 'POST',
      body: { email: 'qa@invited-outside.org' },
    });
    expect(qaOtp.status).toBe(200);
    const qaLogin = await req('/api/v1/auth/verify-code', {
      method: 'POST',
      body: { email: 'qa@invited-outside.org', code: qaOtp.json.devOtpCode },
    });
    const qaCookie = qaLogin.setCookie.split(';')[0]!;

    const qaNotifs = await req('/api/v1/notifications', { cookie: qaCookie });
    expect(qaNotifs.json.unreadCount).toBeGreaterThanOrEqual(1);
    expect(qaNotifs.json.notifications.some((n: any) => n.eventType === 'submitted_to_qa')).toBe(true);

    // 11. QA generates AI Test List (defaults to LLM_DEFAULT_MODEL); Dev self-pass is blocked in compliance mode!
    const genTests = await req(`/api/v1/tasks/${taskId}/test-items/ai-generate`, {
      method: 'POST',
      cookie: qaCookie,
      body: { replaceExisting: true },
    });
    expect(genTests.status).toBe(200);
    expect(genTests.json.model).toBe('deepseek-chat');
    const testItems = genTests.json.items as any[];
    expect(testItems.length).toBeGreaterThanOrEqual(4);

    const devSelfPass = await req(`/api/v1/tasks/${taskId}/test-items/${testItems[0].id}`, {
      method: 'PATCH',
      cookie: devCookie,
      body: { status: 'passed' },
    });
    expect(devSelfPass.status).toBe(403);

    // 12. QA fails item 0 with captured screenshot -> Dev notified & qa-failures-payload populated!
    const qaFail = await req(`/api/v1/tasks/${taskId}/test-items/${testItems[0].id}`, {
      method: 'PATCH',
      cookie: qaCookie,
      body: {
        status: 'failed',
        testerNote: '倒计时样式错位',
        screenshotBase64: tinyPngBase64,
        pageUrl: 'https://staging.demo-portal.example.com',
        consoleErrors: [{ kind: 'http', message: 'POST /api/enroll -> HTTP 500' }],
      },
    });
    expect(qaFail.status).toBe(200);

    const qaFailures = await req(`/api/v1/tasks/${taskId}/qa-failures-payload`, { bearer: pat });
    expect(qaFailures.status).toBe(200);
    expect(qaFailures.json.failedCount).toBe(1);
    expect(qaFailures.json.assets.length).toBe(1);

    // Cannot approve release before 100% pass!
    const prematureApprove = await req(`/api/v1/tasks/${taskId}/approve-release`, {
      method: 'POST',
      cookie: qaCookie,
    });
    expect(prematureApprove.status).toBe(400);

    // 13. QA passes all items -> Approves release -> Dev receives high-priority notification!
    for (const item of testItems) {
      const p = await req(`/api/v1/tasks/${taskId}/test-items/${item.id}`, {
        method: 'PATCH',
        cookie: qaCookie,
        body: { status: 'passed' },
      });
      expect(p.status).toBe(200);
    }

    const approve = await req(`/api/v1/tasks/${taskId}/approve-release`, {
      method: 'POST',
      cookie: qaCookie,
    });
    expect(approve.status).toBe(200);
    expect(approve.json.currentStage).toBe('ready_to_release');

    const devNotifs = await req('/api/v1/notifications', { cookie: devCookie });
    expect(
      devNotifs.json.notifications.some((n: any) => n.eventType === 'qa_approved_for_release')
    ).toBe(true);

    // 14. Inbound Release Webhook (simulating CI/CD deployment_status on release branch!)
    const webhookRes = await req(webhookPath, {
      method: 'POST',
      headers: { 'x-github-event': 'deployment_status' },
      body: {
        deployment_status: {
          state: 'success',
          environment_url: 'https://demo-portal.example.com',
        },
        deployment: {
          ref: 'release',
          sha: '9f8e7d6c5b4a3210',
        },
      },
    });
    expect(webhookRes.status).toBe(200);
    expect(webhookRes.json.updatedTaskIds).toContain(taskId);

    // 15. Verify task automatically transitioned to Released with Commit SHA & URL!
    const finalDetail = await req(`/api/v1/tasks/${taskId}`, { cookie: devCookie });
    expect(finalDetail.json.task.currentStage).toBe('released');
    expect(finalDetail.json.task.releasedCommitSha).toBe('9f8e7d6c5b4a');
    expect(finalDetail.json.task.releasedUrl).toBe('https://demo-portal.example.com');

    // 15b. Verify IM Webhook Test (branded [SpecLoop] prefix + nonzero errcode detection + sandbox guard) & Release Webhook Secret Rotation
    const imTestOk = await req(`/api/v1/projects/${projectId}/im-webhook/test`, {
      method: 'POST',
      cookie: adminCookie,
      body: { webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/mock-ok' },
    });
    expect(imTestOk.status).toBe(200);

    const imTestBotErr = await req(`/api/v1/projects/${projectId}/im-webhook/test`, {
      method: 'POST',
      cookie: adminCookie,
      body: { webhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=mock-bad-kw' },
    });
    expect(imTestBotErr.status).toBe(502);
    expect(imTestBotErr.json.error).toContain('310000');

    const sandboxImBlocked = await req('/api/v1/projects/PROJ-SANDBOX/im-webhook/test', {
      method: 'POST',
      cookie: adminCookie,
      body: { webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/mock-ok' },
    });
    expect(sandboxImBlocked.status).toBe(400);

    // SSRF guard rejects cloud metadata & loopback targets on both save and test
    const ssrfTestBlocked = await req(`/api/v1/projects/${projectId}/im-webhook/test`, {
      method: 'POST',
      cookie: adminCookie,
      body: {
        imConfig: {
          provider: 'generic',
          webhookUrl: 'http://169.254.169.254/latest/meta-data/',
          locale: 'en',
          events: ['release_deployed'],
        },
      },
    });
    expect(ssrfTestBlocked.status).toBe(400);

    const ssrfSaveBlocked = await req(`/api/v1/projects/${projectId}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: {
        imConfig: {
          provider: 'generic',
          webhookUrl: 'http://127.0.0.1:6379/',
          locale: 'en',
          events: ['release_deployed'],
        },
      },
    });
    expect(ssrfSaveBlocked.status).toBe(400);

    // Slack & Discord native tests succeed
    const slackTestOk = await req(`/api/v1/projects/${projectId}/im-webhook/test`, {
      method: 'POST',
      cookie: adminCookie,
      body: {
        imConfig: {
          provider: 'slack',
          webhookUrl: 'https://hooks.slack.com/services/T00/B00/mock-ok',
          locale: 'en',
          events: ['qa_rejected', 'release_deployed'],
        },
      },
    });
    expect(slackTestOk.status).toBe(200);

    const discordTestOk = await req(`/api/v1/projects/${projectId}/im-webhook/test`, {
      method: 'POST',
      cookie: adminCookie,
      body: {
        imConfig: {
          provider: 'discord',
          webhookUrl: 'https://discord.com/api/webhooks/100/mock-ok',
          locale: 'en',
          events: ['release_deployed'],
        },
      },
    });
    expect(discordTestOk.status).toBe(200);

    // Owner saves Telegram Bot config -> tests saved config -> non-owner receives redacted imConfig
    const saveTg = await req(`/api/v1/projects/${projectId}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: {
        imConfig: {
          provider: 'telegram',
          botToken: '123456:AAH_MOCK_TELEGRAM_TOKEN',
          chatId: '-1001234567890',
          topicId: '42',
          locale: 'en',
          events: ['qa_rejected', 'release_deployed'],
        },
      },
    });
    expect(saveTg.status).toBe(200);

    const tgTestSavedOk = await req(`/api/v1/projects/${projectId}/im-webhook/test`, {
      method: 'POST',
      cookie: adminCookie,
      body: {},
    });
    expect(tgTestSavedOk.status).toBe(200);

    // Owner sees full credentials; non-owner (devCookie) gets redacted summary only
    const ownerView = await req(`/api/v1/projects/${projectId}`, { cookie: adminCookie });
    expect(ownerView.json.project.imConfig.botToken).toBe('123456:AAH_MOCK_TELEGRAM_TOKEN');
    expect(ownerView.json.project.imConfig.chatId).toBe('-1001234567890');

    const devDetailView = await req(`/api/v1/projects/${projectId}`, { cookie: devCookie });
    expect(devDetailView.status).toBe(200);
    expect(devDetailView.json.project.imConfig).toEqual({
      provider: 'telegram',
      configured: true,
      locale: 'en',
      events: ['qa_rejected', 'release_deployed'],
    });
    expect(devDetailView.json.project.imConfig.botToken).toBeUndefined();

    const devListView = await req('/api/v1/projects', { cookie: devCookie });
    const listedProj = devListView.json.projects.find((p: any) => p.id === projectId);
    expect(listedProj.imConfig.configured).toBe(true);
    expect(listedProj.imConfig.botToken).toBeUndefined();

    // Clear IM config back to none before multi-repo release webhook test so release hook doesn't need extra mock
    const clearIm = await req(`/api/v1/projects/${projectId}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { imConfig: { provider: 'none', locale: 'en', events: [] } },
    });
    expect(clearIm.status).toBe(200);

    const rotateRes = await req(`/api/v1/projects/${projectId}/release-webhook/rotate`, {
      method: 'POST',
      cookie: adminCookie,
    });
    expect(rotateRes.status).toBe(200);
    const rotatedPath = new URL(rotateRes.json.releaseWebhookUrl).pathname;
    expect(rotatedPath).not.toBe(webhookPath);

    // Old webhook secret immediately returns 404; new secret succeeds
    const oldHookGone = await req(webhookPath, {
      method: 'POST',
      body: { branch: 'release', status: 'deployed' },
    });
    expect(oldHookGone.status).toBe(404);
    const newHookWorks = await req(rotatedPath, {
      method: 'POST',
      body: { branch: 'release', status: 'deployed' },
    });
    expect(newHookWorks.status).toBe(200);

    // 15c. Multi-repo release tracking & SSH-vs-HTTPS URL matching via rotated inbound webhook
    const multiTaskRes = await req('/api/v1/tasks', {
      method: 'POST',
      cookie: adminCookie,
      body: { projectId, title: '多仓库联合发布测试' },
    });
    expect(multiTaskRes.status).toBe(200);
    const multiTaskId = multiTaskRes.json.taskId as string;

    await req(`/api/v1/tasks/${multiTaskId}/repos`, {
      method: 'POST',
      cookie: devCookie,
      body: {
        repoUrl: 'git@github.com:balmjs/demo-web.git',
        sourceBranch: 'feat/multi',
        targetBranch: 'release',
      },
    });
    await req(`/api/v1/tasks/${multiTaskId}/repos`, {
      method: 'POST',
      cookie: devCookie,
      body: {
        repoUrl: 'https://github.com/balmjs/demo-api.git',
        sourceBranch: 'feat/multi',
        targetBranch: 'release',
      },
    });
    const multiApprove = await req(`/api/v1/tasks/${multiTaskId}/approve-release`, {
      method: 'POST',
      cookie: adminCookie,
      body: { forceOverrideReason: 'E2E multi-repo webhook verification' },
    });
    expect(multiApprove.status).toBe(200);

    // Repo 1 webhook arrives (HTTPS format matching SSH repo_url): task stays ready_to_release (partial)
    const partialHook = await req(rotatedPath, {
      method: 'POST',
      body: {
        branch: 'release',
        status: 'deployed',
        repo_url: 'https://github.com/balmjs/demo-web',
        commit_sha: '1111aaaa2222bbbb',
      },
    });
    expect(partialHook.status).toBe(200);
    expect(partialHook.json.updatedTaskIds).not.toContain(multiTaskId);
    expect(partialHook.json.partialTaskIds).toContain(multiTaskId);
    const midDetail = await req(`/api/v1/tasks/${multiTaskId}`, { cookie: adminCookie });
    expect(midDetail.json.task.currentStage).toBe('ready_to_release');
    expect(midDetail.json.repos.find((r: any) => r.repoUrl.includes('demo-web')).releaseState).toBe('released');
    expect(midDetail.json.repos.find((r: any) => r.repoUrl.includes('demo-api')).releaseState).toBe(
      'approved_waiting_push'
    );

    // Repo 2 webhook arrives: all bound repos are released -> parent task auto-flips to released!
    const finalHook = await req(rotatedPath, {
      method: 'POST',
      body: {
        branch: 'release',
        status: 'deployed',
        repo_url: 'https://github.com/balmjs/demo-api',
        commit_sha: '3333cccc4444dddd',
        environment_url: 'https://multi.example.com',
      },
    });
    expect(finalHook.status).toBe(200);
    expect(finalHook.json.updatedTaskIds).toContain(multiTaskId);
    const doneDetail = await req(`/api/v1/tasks/${multiTaskId}`, { cookie: adminCookie });
    expect(doneDetail.json.task.currentStage).toBe('released');
    expect(doneDetail.json.task.releasedUrl).toBe('https://multi.example.com');

    // 16. Verify PROJECT_CREATION_POLICY (members default) & DB user search isolation
    // Internal member (dev@company.com matches @company.com) CAN create projects and search real users
    const devMe = await req('/api/v1/auth/me', { cookie: devCookie });
    expect(devMe.json.user.canCreateProject).toBe(true);
    expect(devMe.json.user.canSearchUsers).toBe(true);
    const devCreateProj = await req('/api/v1/projects', {
      method: 'POST',
      cookie: devCookie,
      body: { name: 'Dev Internal Workspace' },
    });
    expect(devCreateProj.status).toBe(200);

    const realSearch = await req('/api/v1/users/search?q=lead', { cookie: devCookie });
    expect(realSearch.status).toBe(200);
    const leadUser = realSearch.json.users.find((u: any) => u.email === 'lead@external.org');
    expect(leadUser).toBeTruthy();
    expect(leadUser.suggestedRoles).toEqual([]);
    expect(realSearch.json.users.some((u: any) => u.email.endsWith('@specloop.demo'))).toBe(false);

    const realQaSearch = await req('/api/v1/users/search?q=qa', { cookie: devCookie });
    expect(realQaSearch.status).toBe(200);
    const qaUser = realQaSearch.json.users.find((u: any) => u.email === 'qa@invited-outside.org');
    expect(qaUser?.suggestedRoles).toEqual(['qa']);

    // External project-only collaborator (qa@invited-outside.org) CANNOT create projects or enumerate directory
    const qaMe = await req('/api/v1/auth/me', { cookie: qaCookie });
    expect(qaMe.json.user.canCreateProject).toBe(false);
    expect(qaMe.json.user.canSearchUsers).toBe(false);
    const extCreateProj = await req('/api/v1/projects', {
      method: 'POST',
      cookie: qaCookie,
      body: { name: 'Should Be Blocked' },
    });
    expect(extCreateProj.status).toBe(403);
    const extSearch = await req('/api/v1/users/search?q=dev', { cookie: qaCookie });
    expect(extSearch.status).toBe(403);

    // 17. Global / Org-level Release Webhook (cross-project shared repo routing, GitHub HMAC, GitLab Token, rotation) & Multi-Owner Handoff Guard
    const devAdminBlocked = await req('/api/v1/admin/overview', { cookie: devCookie });
    expect(devAdminBlocked.status).toBe(403);

    const adminOverview = await req('/api/v1/admin/overview', { cookie: adminCookie });
    expect(adminOverview.status).toBe(200);
    const globalWh = adminOverview.json.globalReleaseWebhook;
    expect(globalWh.secret).toMatch(/^gwhsec_/);
    expect(globalWh.managedByEnv).toBe(false);

    // Create a 2nd real project (PM B scenario) sharing the EXACT SAME backend repo with projectId!
    const projBRes = await req('/api/v1/projects', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'PM B 接手迭代项目' },
    });
    expect(projBRes.status).toBe(200);
    const projectBId = projBRes.json.project.id as string;

    // Multi-owner handoff guard: cannot demote or remove the last remaining Owner
    const demoteLastOwner = await req(`/api/v1/projects/${projectBId}/members`, {
      method: 'POST',
      cookie: adminCookie,
      body: { email: 'lead@external.org', roles: ['pm'] },
    });
    expect(demoteLastOwner.status).toBe(400);

    const removeLastOwner = await req(
      `/api/v1/projects/${projectBId}/members/${encodeURIComponent('lead@external.org')}`,
      { method: 'DELETE', cookie: adminCookie }
    );
    expect(removeLastOwner.status).toBe(400);

    // Add PM B (dev@company.com) as co-owner -> now original owner can safely hand off / step down!
    const addCoOwner = await req(`/api/v1/projects/${projectBId}/members`, {
      method: 'POST',
      cookie: adminCookie,
      body: { email: 'dev@company.com', roles: ['owner', 'pm'] },
    });
    expect(addCoOwner.status).toBe(200);
    const handoffDemote = await req(`/api/v1/projects/${projectBId}/members`, {
      method: 'POST',
      cookie: adminCookie,
      body: { email: 'lead@external.org', roles: ['pm'] },
    });
    expect(handoffDemote.status).toBe(200);

    // Put 1 task in projectId and 1 task in projectBId into ready_to_release bound to the SAME shared repo!
    const sharedTaskA = (
      await req('/api/v1/tasks', {
        method: 'POST',
        cookie: adminCookie,
        body: { projectId, title: '共享后端接口-项目A' },
      })
    ).json.taskId as string;
    const sharedTaskB = (
      await req('/api/v1/tasks', {
        method: 'POST',
        cookie: adminCookie,
        body: { projectId: projectBId, title: '共享后端接口-项目B' },
      })
    ).json.taskId as string;

    await req(`/api/v1/tasks/${sharedTaskA}/repos`, {
      method: 'POST',
      cookie: adminCookie,
      body: {
        repoUrl: 'git@github.com:balmjs/shared-core-api.git',
        sourceBranch: 'feat/a',
        targetBranch: 'release',
      },
    });
    await req(`/api/v1/tasks/${sharedTaskB}/repos`, {
      method: 'POST',
      cookie: adminCookie,
      body: {
        repoUrl: 'https://github.com/balmjs/shared-core-api',
        sourceBranch: 'feat/b',
        targetBranch: 'release',
      },
    });
    await req(`/api/v1/tasks/${sharedTaskA}/approve-release`, {
      method: 'POST',
      cookie: adminCookie,
      body: { forceOverrideReason: 'Global webhook E2E A' },
    });
    await req(`/api/v1/tasks/${sharedTaskB}/approve-release`, {
      method: 'POST',
      cookie: adminCookie,
      body: { forceOverrideReason: 'Global webhook E2E B' },
    });

    // Global webhook rejects invalid auth (401) and missing repo_url/repo_name (400)
    const badGlobalAuth = await req('/api/v1/webhooks/release/global', {
      method: 'POST',
      headers: { 'x-gitlab-token': 'wrong-secret' },
      body: { branch: 'release', status: 'deployed', repo_url: 'https://github.com/balmjs/shared-core-api' },
    });
    expect(badGlobalAuth.status).toBe(401);

    const missingRepoGlobal = await req('/api/v1/webhooks/release/global', {
      method: 'POST',
      headers: { 'x-gitlab-token': globalWh.secret },
      body: { branch: 'release', status: 'deployed' },
    });
    expect(missingRepoGlobal.status).toBe(400);

    // GitHub native X-Hub-Signature-256 HMAC push routes across BOTH projects in a single delivery!
    const ghPayloadStr = JSON.stringify({
      ref: 'refs/heads/release',
      after: 'abcdef1234567890',
      repository: {
        name: 'shared-core-api',
        html_url: 'https://github.com/balmjs/shared-core-api',
      },
    });
    const ghSig = await computeGithubSignature256(globalWh.secret, ghPayloadStr);
    const ghGlobalResp = await app.request('/api/v1/webhooks/release/global', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-github-event': 'push',
        'x-hub-signature-256': ghSig,
      },
      body: ghPayloadStr,
    });
    const ghGlobalJson = (await ghGlobalResp.json()) as any;
    expect(ghGlobalResp.status).toBe(200);
    expect(ghGlobalJson.scope).toBe('global');
    expect(ghGlobalJson.authMethod).toBe('github_hmac');
    expect(ghGlobalJson.updatedTaskIds).toContain(sharedTaskA);
    expect(ghGlobalJson.updatedTaskIds).toContain(sharedTaskB);
    expect(ghGlobalJson.updatedProjectIds).toContain(projectId);
    expect(ghGlobalJson.updatedProjectIds).toContain(projectBId);

    // Rotate Global Secret -> old secret fails; new secret works via GitLab header and direct path secret
    const rotateGlobal = await req('/api/v1/admin/global-release-webhook/rotate', {
      method: 'POST',
      cookie: adminCookie,
    });
    expect(rotateGlobal.status).toBe(200);
    const rotatedGlobalSecret = rotateGlobal.json.globalReleaseWebhook.secret as string;
    expect(rotatedGlobalSecret).not.toBe(globalWh.secret);

    const oldGlobalPath = await req(`/api/v1/webhooks/release/${globalWh.secret}`, {
      method: 'POST',
      body: { branch: 'release', status: 'deployed', repo_url: 'https://github.com/balmjs/shared-core-api' },
    });
    expect(oldGlobalPath.status).toBe(404);

    const newGlobalPath = await req(`/api/v1/webhooks/release/${rotatedGlobalSecret}`, {
      method: 'POST',
      body: { branch: 'release', status: 'deployed', repo_url: 'https://github.com/balmjs/shared-core-api' },
    });
    expect(newGlobalPath.status).toBe(200);
    expect(newGlobalPath.json.scope).toBe('global');

    const newGlobalGitlab = await req('/api/v1/webhooks/release/global', {
      method: 'POST',
      headers: { 'x-gitlab-token': rotatedGlobalSecret },
      body: { branch: 'release', status: 'deployed', repo_url: 'https://github.com/balmjs/shared-core-api' },
    });
    expect(newGlobalGitlab.status).toBe(200);
    expect(newGlobalGitlab.json.authMethod).toBe('gitlab_token');
  });

  it('supports multi-persona sandbox switching, shared UI/FE across Team A & Team B, Compliance SoD, sandbox owner governance, and admins_only policy', async () => {
    // 1. Fetch 8 unique virtual personas across 2 teams (Bella UI & Leo FE shared across both teams)
    const personasRes = await req('/api/v1/auth/sandbox-personas');
    expect(personasRes.status).toBe(200);
    expect(personasRes.json.teams.length).toBe(2);
    expect(personasRes.json.personas.length).toBe(8);
    const miaEntry = personasRes.json.personas.find((p: any) => p.key === 'alpha-qa');
    expect(miaEntry.unreadCount).toBeGreaterThanOrEqual(1);
    const bellaEntry = personasRes.json.personas.find((p: any) => p.key === 'shared-ui');
    expect(bellaEntry.shared).toBe(true);
    expect(bellaEntry.teamKeys).toEqual(['alpha', 'beta']);
    expect(bellaEntry.unreadCount).toBeGreaterThanOrEqual(1);

    // 2. Enter as Alice (Team A PM + Owner) — sees ONLY PROJ-SANDBOX, NOT PROJ-SANDBOX-B
    const aliceEnter = await req('/api/v1/auth/sandbox-enter', {
      method: 'POST',
      body: { persona: 'alpha-pm' },
    });
    expect(aliceEnter.status).toBe(200);
    expect(aliceEnter.json.user.email).toBe('alice.pm@specloop.demo');
    const aliceCookie = aliceEnter.setCookie.split(';')[0]!;

    const aliceProjects = await req('/api/v1/projects', { cookie: aliceCookie });
    expect(aliceProjects.json.projects.map((p: any) => p.id)).toEqual(['PROJ-SANDBOX']);

    const aliceCrossTeam = await req('/api/v1/projects/PROJ-SANDBOX-B', { cookie: aliceCookie });
    expect(aliceCrossTeam.status).toBe(403);

    // Sandbox user search ONLY returns @specloop.demo virtual accounts (zero real user leakage)
    // and includes suggestedRoles for auto-selecting role tags in the invite picker
    const sandboxSearch = await req('/api/v1/users/search?q=nick', { cookie: aliceCookie });
    expect(sandboxSearch.status).toBe(200);
    const nickItem = sandboxSearch.json.users.find((u: any) => u.email === 'nick.be@specloop.demo');
    expect(nickItem).toBeTruthy();
    expect(nickItem.suggestedRoles).toEqual(['dev']);
    expect(sandboxSearch.json.users.every((u: any) => u.email.endsWith('@specloop.demo'))).toBe(true);

    const sandboxAllSearch = await req('/api/v1/users/search?q=', { cookie: aliceCookie });
    expect(sandboxAllSearch.status).toBe(200);
    const bellaItem = sandboxAllSearch.json.users.find((u: any) => u.email === 'bella.ui@specloop.demo');
    const ethanItem = sandboxAllSearch.json.users.find((u: any) => u.email === 'ethan.pm@specloop.demo');
    expect(bellaItem?.suggestedRoles).toEqual(['designer']);
    expect(ethanItem?.suggestedRoles).toEqual(['pm']);

    // Sandbox owner (Alice) CAN invite another sandbox persona (e.g. Owen from Team B), but NOT real email
    const badSandboxInvite = await req('/api/v1/projects/PROJ-SANDBOX/members', {
      method: 'POST',
      cookie: aliceCookie,
      body: { email: 'real-person@company.com', roles: ['dev'] },
    });
    expect(badSandboxInvite.status).toBe(400);

    const emptyRoleInvite = await req('/api/v1/projects/PROJ-SANDBOX/members', {
      method: 'POST',
      cookie: aliceCookie,
      body: { email: 'owen.be@specloop.demo', roles: [] },
    });
    expect(emptyRoleInvite.status).toBe(400);

    const okSandboxInvite = await req('/api/v1/projects/PROJ-SANDBOX/members', {
      method: 'POST',
      cookie: aliceCookie,
      body: { email: 'owen.be@specloop.demo', roles: ['dev'] },
    });
    expect(okSandboxInvite.status).toBe(200);

    // 2b. Sandbox PM·Owner (Alice) CAN create extra temporary sandbox projects (is_sandbox=1)
    const aliceMe = await req('/api/v1/auth/me', { cookie: aliceCookie });
    expect(aliceMe.json.user.canCreateProject).toBe(true);

    const badRealInviteOnCreate = await req('/api/v1/projects', {
      method: 'POST',
      cookie: aliceCookie,
      body: {
        name: 'Alice Sandbox Bad Invite',
        members: [{ email: 'real@company.com', roles: ['dev'] }],
      },
    });
    expect(badRealInviteOnCreate.status).toBe(400);

    const aliceExtraProj = await req('/api/v1/projects', {
      method: 'POST',
      cookie: aliceCookie,
      body: {
        name: 'Alice 2nd Sandbox Workspace',
        workflowMode: 'compliance',
        members: [
          { email: 'mia.qa@specloop.demo', roles: ['qa'] },
          { email: 'nick.be@specloop.demo', roles: ['dev'] },
          { email: 'mia.qa@specloop.demo', roles: ['qa', 'pm'] },
        ],
      },
    });
    expect(aliceExtraProj.status).toBe(200);
    expect(aliceExtraProj.json.project.isSandbox).toBe(true);
    const aliceExtraProjId = aliceExtraProj.json.project.id as string;

    const aliceExtraDetail = await req(`/api/v1/projects/${aliceExtraProjId}`, {
      cookie: aliceCookie,
    });
    expect(aliceExtraDetail.status).toBe(200);
    const extraMemberMap = new Map(
      (aliceExtraDetail.json.members as Array<{ email: string; roles: string[] }>).map((m) => [
        m.email,
        m.roles,
      ])
    );
    expect(extraMemberMap.get('alice.pm@specloop.demo')).toEqual(['owner', 'pm']);
    expect(extraMemberMap.get('nick.be@specloop.demo')).toEqual(['dev']);
    expect(extraMemberMap.get('mia.qa@specloop.demo')).toEqual(['qa', 'pm']);

    const aliceProjectsAfterCreate = await req('/api/v1/projects', { cookie: aliceCookie });
    expect(aliceProjectsAfterCreate.json.projects.map((p: any) => p.id)).toContain('PROJ-SANDBOX');
    expect(aliceProjectsAfterCreate.json.projects.map((p: any) => p.id)).toContain(aliceExtraProjId);

    // 3. Switch to Leo (shared FE DEV across Team A & Team B; legacy alias alpha-fe also resolves!)
    const leoSwitch = await req('/api/v1/auth/sandbox-switch', {
      method: 'POST',
      body: { persona: 'alpha-fe' },
    });
    expect(leoSwitch.status).toBe(200);
    expect(leoSwitch.json.user.sandboxPersonaKey).toBe('shared-fe');
    expect(leoSwitch.json.user.sandboxTeamKeys).toEqual(['alpha', 'beta']);
    const leoCookie = leoSwitch.setCookie.split(';')[0]!;

    // Leo (shared FE) sees BOTH Team A and Team B projects!
    const leoProjects = await req('/api/v1/projects', { cookie: leoCookie });
    expect(leoProjects.json.projects.map((p: any) => p.id).sort()).toEqual([
      'PROJ-SANDBOX',
      'PROJ-SANDBOX-B',
    ]);

    // Still blocked by Compliance SoD on TASK-DEMO-001 in Team A!
    const leoSelfPass = await req('/api/v1/tasks/TASK-DEMO-001/test-items/ti_demo_04', {
      method: 'PATCH',
      cookie: leoCookie,
      body: { status: 'passed' },
    });
    expect(leoSelfPass.status).toBe(403);

    // Non-owner sandbox persona (Leo) CANNOT edit sandbox project settings or create sandbox projects
    const leoEditSettings = await req('/api/v1/projects/PROJ-SANDBOX', {
      method: 'PATCH',
      cookie: leoCookie,
      body: { workflowMode: 'agile' },
    });
    expect(leoEditSettings.status).toBe(403);
    const leoCreateBlocked = await req('/api/v1/projects', {
      method: 'POST',
      cookie: leoCookie,
      body: { name: 'Leo Cannot Create Project' },
    });
    expect(leoCreateBlocked.status).toBe(403);

    // Bella (shared UI) also sees BOTH Team A and Team B projects and receives Team B design notification
    const bellaSwitch = await req('/api/v1/auth/sandbox-switch', {
      method: 'POST',
      body: { persona: 'shared-ui' },
    });
    const bellaCookie = bellaSwitch.setCookie.split(';')[0]!;
    const bellaProjects = await req('/api/v1/projects', { cookie: bellaCookie });
    expect(bellaProjects.json.projects.map((p: any) => p.id).sort()).toEqual([
      'PROJ-SANDBOX',
      'PROJ-SANDBOX-B',
    ]);
    const bellaNotifs = await req('/api/v1/notifications', { cookie: bellaCookie });
    expect(bellaNotifs.json.unreadCount).toBeGreaterThanOrEqual(1);

    // Role-scoped per-stage AI prompt governance in Compliance mode:
    // Bella (UI) CAN save design prompt, CANNOT save qa prompt (403)
    const bellaSaveDesign = await req('/api/v1/projects/PROJ-SANDBOX/stage-prompts/design', {
      method: 'PATCH',
      cookie: bellaCookie,
      body: { prompt: 'Always check dark-mode contrast ratio >= 4.5:1' },
    });
    expect(bellaSaveDesign.status).toBe(200);
    expect(bellaSaveDesign.json.stagePrompts.design).toContain('4.5:1');

    const bellaBlockedQa = await req('/api/v1/projects/PROJ-SANDBOX/stage-prompts/qa', {
      method: 'PATCH',
      cookie: bellaCookie,
      body: { prompt: 'Unauthorized QA edit' },
    });
    expect(bellaBlockedQa.status).toBe(403);

    // 4. Switch to Mia (Team A QA) — CAN save qa prompt & passes final test item!
    const miaSwitch = await req('/api/v1/auth/sandbox-switch', {
      method: 'POST',
      body: { persona: 'alpha-qa' },
    });
    const miaCookie = miaSwitch.setCookie.split(';')[0]!;
    const miaSaveQa = await req('/api/v1/projects/PROJ-SANDBOX/stage-prompts/qa', {
      method: 'PATCH',
      cookie: miaCookie,
      body: { prompt: 'QA_RULE_TOKEN_991: Always test 409 conflict idempotency' },
    });
    expect(miaSaveQa.status).toBe(200);
    const miaGenTests = await req('/api/v1/tasks/TASK-DEMO-001/test-items/ai-generate', {
      method: 'POST',
      cookie: miaCookie,
      body: { replaceExisting: false },
    });
    expect(miaGenTests.status).toBe(200);
    expect(capturedSystemPrompts.some((p) => p.includes('QA_RULE_TOKEN_991'))).toBe(true);

    // Clean up extra AI-generated test items so ti_demo_04 is the single remaining pending item
    for (const item of miaGenTests.json.items) {
      if (!String(item.id).startsWith('ti_demo_')) {
        await req(`/api/v1/tasks/TASK-DEMO-001/test-items/${item.id}`, {
          method: 'DELETE',
          cookie: miaCookie,
        });
      }
    }

    const miaPass = await req('/api/v1/tasks/TASK-DEMO-001/test-items/ti_demo_04', {
      method: 'PATCH',
      cookie: miaCookie,
      body: { status: 'passed' },
    });
    expect(miaPass.status).toBe(200);
    expect(miaPass.json.unlockedRelease).toBe(true);

    // 5. Switch to Ethan (Team B Agile PM) — sees ONLY PROJ-SANDBOX-B & TASK-DEMO-003 (isolated from Team A)
    const ethanSwitch = await req('/api/v1/auth/sandbox-switch', {
      method: 'POST',
      body: { persona: 'beta-pm' },
    });
    const ethanCookie = ethanSwitch.setCookie.split(';')[0]!;
    const ethanProjects = await req('/api/v1/projects', { cookie: ethanCookie });
    expect(ethanProjects.json.projects.map((p: any) => p.id)).toEqual(['PROJ-SANDBOX-B']);
    const ethanCrossTeam = await req('/api/v1/projects/PROJ-SANDBOX', { cookie: ethanCookie });
    expect(ethanCrossTeam.status).toBe(403);
    const ethanTasks = await req('/api/v1/tasks', { cookie: ethanCookie });
    expect(ethanTasks.json.tasks.map((task: any) => task.id)).toEqual(['TASK-DEMO-003']);

    // 6. Reset Sandbox restores clean state AND deletes Alice's extra temporary sandbox project!
    const resetRes = await req('/api/v1/admin/sandbox/reset', {
      method: 'POST',
      cookie: aliceCookie,
    });
    expect(resetRes.status).toBe(200);

    const aliceProjectsAfterReset = await req('/api/v1/projects', { cookie: aliceCookie });
    expect(aliceProjectsAfterReset.json.projects.map((p: any) => p.id)).toEqual(['PROJ-SANDBOX']);

    // 7. Verify PROJECT_CREATION_POLICY=admins_only blocks non-admin internal members
    const policyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'specloop-policy-'));
    const policyBoot = await bootstrapNodeServices({
      NODE_ENV: 'test',
      DATA_DIR: policyDir,
      SQLITE_DB_PATH: ':memory:',
      AUTH_JWT_SECRET: 'test-jwt-secret-must-be-at-least-32-chars-long',
      AUTH_ALLOWED_EMAILS: '@company.com',
      ADMIN_GRANTS: 'boss@company.com',
      PROJECT_CREATION_POLICY: 'admins_only',
      MAIL_PROVIDER: 'console',
      LLM_MODELS: '',
    });
    const policyApp = createSpecLoopApp(() => policyBoot.services);
    try {
      const otp = await (
        await policyApp.request('/api/v1/auth/request-code', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'eng@company.com' }),
        })
      ).json() as any;
      const loginResp = await policyApp.request('/api/v1/auth/verify-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'eng@company.com', code: otp.devOtpCode }),
      });
      const engCookie = (loginResp.headers.get('set-cookie') || '').split(';')[0]!;
      const createBlocked = await policyApp.request('/api/v1/projects', {
        method: 'POST',
        headers: { Cookie: engCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Blocked Under admins_only' }),
      });
      expect(createBlocked.status).toBe(403);
    } finally {
      policyBoot.close();
      fs.rmSync(policyDir, { recursive: true, force: true });
    }
  });

  it('returns 503 when LLM_BASE_URL is unconfigured and degrades /models cleanly when upstream /models fails', async () => {
    clearLlmModelsCache();
    const unconfiguredDir = fs.mkdtempSync(path.join(os.tmpdir(), 'specloop-nollm-'));
    const unconfiguredBoot = await bootstrapNodeServices({
      NODE_ENV: 'test',
      DATA_DIR: unconfiguredDir,
      SQLITE_DB_PATH: ':memory:',
      AUTH_JWT_SECRET: 'test-jwt-secret-must-be-at-least-32-chars-long',
      DEMO_SANDBOX_MODE: 'true',
      LLM_BASE_URL: '',
      LLM_API_KEY: '',
      LLM_DEFAULT_MODEL: '',
      LLM_MODELS: '',
    });
    const unconfiguredApp = createSpecLoopApp(() => unconfiguredBoot.services);

    try {
      const enter = await unconfiguredApp.request('/api/v1/auth/sandbox-enter', { method: 'POST' });
      const cookie = (enter.headers.get('set-cookie') || '').split(';')[0]!;

      const modelsResp = await unconfiguredApp.request('/api/v1/llm/models', {
        headers: { Cookie: cookie },
      });
      const modelsJson = (await modelsResp.json()) as any;
      expect(modelsResp.status).toBe(200);
      expect(modelsJson.configured).toBe(false);
      expect(modelsJson.selectable).toBe(false);
      expect(modelsJson.models).toEqual([]);

      const genResp = await unconfiguredApp.request('/api/v1/tasks/TASK-DEMO-002/ai/generate-prd', {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawInput: '测试无 LLM_BASE_URL 时直接报错' }),
      });
      const genJson = (await genResp.json()) as any;
      expect(genResp.status).toBe(503);
      expect(genJson.ok).toBe(false);
      expect(genJson.error).toContain('LLM_BASE_URL');
    } finally {
      unconfiguredBoot.close();
      fs.rmSync(unconfiguredDir, { recursive: true, force: true });
    }

    // Verify graceful fallback when upstream /models returns 404
    const fallbackDir = fs.mkdtempSync(path.join(os.tmpdir(), 'specloop-nomodels-'));
    const fallbackBoot = await bootstrapNodeServices({
      NODE_ENV: 'test',
      DATA_DIR: fallbackDir,
      SQLITE_DB_PATH: ':memory:',
      AUTH_JWT_SECRET: 'test-jwt-secret-must-be-at-least-32-chars-long',
      DEMO_SANDBOX_MODE: 'true',
      LLM_BASE_URL: 'https://no-models.local/v1',
      LLM_API_KEY: '',
      LLM_DEFAULT_MODEL: 'my-local-model',
      LLM_MODELS: '',
    });
    const fallbackApp = createSpecLoopApp(() => fallbackBoot.services);

    try {
      const enter = await fallbackApp.request('/api/v1/auth/sandbox-enter', { method: 'POST' });
      const cookie = (enter.headers.get('set-cookie') || '').split(';')[0]!;

      const modelsResp = await fallbackApp.request('/api/v1/llm/models', {
        headers: { Cookie: cookie },
      });
      const modelsJson = (await modelsResp.json()) as any;
      expect(modelsResp.status).toBe(200);
      expect(modelsJson.configured).toBe(true);
      expect(modelsJson.source).toBe('fallback_default');
      expect(modelsJson.selectable).toBe(false);
      expect(modelsJson.defaultModel).toBe('my-local-model');
      expect(modelsJson.models).toEqual(['my-local-model']);
    } finally {
      fallbackBoot.close();
      fs.rmSync(fallbackDir, { recursive: true, force: true });
    }
  });
});
