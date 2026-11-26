import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSpecLoopApp } from '../server/app.js';
import { bootstrapNodeServices } from '../server/node-entry.js';
import { bytesToBase64 } from '../server/utils/crypto.js';
import { SANDBOX_LAST_RESET_SETTING_KEY } from '../server/services/sandbox-guard.js';

const TINY_PNG_B64 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';

function makeBytesB64(byteLen: number): string {
  const buf = new Uint8Array(byteLen);
  buf.fill(65);
  return bytesToBase64(buf);
}

async function createTestEnv(envOverrides: Record<string, string> = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'specloop-defense-'));
  const boot = await bootstrapNodeServices({
    DATA_DIR: tmpDir,
    SQLITE_DB_PATH: path.join(tmpDir, 'test.db'),
    APP_BASE_URL: 'http://localhost:8080',
    AUTH_JWT_SECRET: 'test-defense-secret-key-32-chars-minimum',
    AUTH_ALLOWED_EMAILS: '*',
    ADMIN_GRANTS: 'admin@example.com',
    DEMO_SANDBOX_MODE: 'true',
    LLM_BASE_URL: 'https://mock-llm.example.com/v1',
    LLM_API_KEY: 'mock-key',
    LLM_DEFAULT_MODEL: 'gpt-4o-mini',
    ...envOverrides,
  });
  const app = createSpecLoopApp(() => boot.services);
  return {
    app,
    boot,
    cleanup() {
      boot.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

async function loginAsAdmin(app: ReturnType<typeof createSpecLoopApp>) {
  const reqRes = await app.request('/api/v1/auth/request-code', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.10' },
    body: JSON.stringify({ email: 'admin@example.com' }),
  });
  const reqData = (await reqRes.json()) as { devOtpCode: string };
  const verifyRes = await app.request('/api/v1/auth/verify-code', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@example.com', code: reqData.devOtpCode }),
  });
  const setCookie = verifyRes.headers.get('set-cookie') || '';
  return setCookie.split(';')[0] || '';
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Demo Sandbox Defense-in-Depth', () => {
  it('enforces R2 file byte/count/total-quota caps and physically deletes storage objects on sandbox reset', async () => {
    const env = await createTestEnv({ SANDBOX_MAX_STORAGE_MB: '1' });
    const headers = {
      'Content-Type': 'application/json',
      'X-SpecLoop-Sandbox': 'alpha-pm',
      'cf-connecting-ip': '203.0.113.10',
    };

    try {
      const taskRes = await env.app.request('/api/v1/tasks', {
        method: 'POST',
        headers,
        body: JSON.stringify({ projectId: 'PROJ-SANDBOX', title: 'R2 Defense Task' }),
      });
      expect(taskRes.status).toBe(200);
      const { taskId } = (await taskRes.json()) as { taskId: string };

      // 1. Oversized design image (> 1.5MB) rejected with 413
      const bigImgRes = await env.app.request(`/api/v1/tasks/${taskId}/assets`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          artboardName: 'Too Big',
          filename: 'too-big.png',
          base64: makeBytesB64(1_700_000),
        }),
      });
      expect(bigImgRes.status).toBe(413);

      // 2. Oversized release attachment (> 512KB) rejected with 413
      const bigAttRes = await env.app.request(`/api/v1/tasks/${taskId}/attachments`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          filename: 'huge.sql',
          base64: makeBytesB64(600 * 1024),
        }),
      });
      expect(bigAttRes.status).toBe(413);

      // 3. Valid attachment & design image succeed and accumulate toward global SANDBOX_MAX_STORAGE_MB (1MB)
      const att1Res = await env.app.request(`/api/v1/tasks/${taskId}/attachments`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          filename: 'init.sql',
          base64: makeBytesB64(400 * 1024),
        }),
      });
      expect(att1Res.status).toBe(200);

      const img1Res = await env.app.request(`/api/v1/tasks/${taskId}/assets`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          artboardName: 'Main',
          filename: 'main.png',
          base64: makeBytesB64(450 * 1024),
        }),
      });
      expect(img1Res.status).toBe(200);

      // Next 300KB upload pushes total past 1MB (850KB + 300KB > 1024KB) -> 413
      const quotaExceededRes = await env.app.request(`/api/v1/tasks/${taskId}/assets`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          artboardName: 'Overflow',
          filename: 'overflow.png',
          base64: makeBytesB64(300 * 1024),
        }),
      });
      expect(quotaExceededRes.status).toBe(413);

      // 4. QA screenshot > 1.5MB rejected with 413; tiny screenshot stored and replaced cleanly
      const qaAddRes = await env.app.request(`/api/v1/tasks/${taskId}/test-items`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ title: 'Check screenshot cleanup' }),
      });
      expect(qaAddRes.status).toBe(200);
      const { item: qaItem } = (await qaAddRes.json()) as { item: { id: string } };

      const bigQaShot = await env.app.request(
        `/api/v1/tasks/${taskId}/test-items/${qaItem.id}`,
        {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ status: 'failed', screenshotBase64: makeBytesB64(1_700_000) }),
        }
      );
      expect(bigQaShot.status).toBe(413);

      const okQaShot = await env.app.request(`/api/v1/tasks/${taskId}/test-items/${qaItem.id}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ status: 'failed', screenshotBase64: TINY_PNG_B64 }),
      });
      expect(okQaShot.status).toBe(200);

      // Record storage keys before reset
      const designRow = await env.boot.services.db.get<{ storage_key: string }>(
        'SELECT storage_key FROM task_design_assets WHERE task_id = ? LIMIT 1',
        [taskId]
      );
      const attRow = await env.boot.services.db.get<{ storage_key: string }>(
        'SELECT storage_key FROM task_release_attachments WHERE task_id = ? LIMIT 1',
        [taskId]
      );
      const qaRow = await env.boot.services.db.get<{ screenshot_key: string }>(
        'SELECT screenshot_key FROM task_test_items WHERE id = ?',
        [qaItem.id]
      );
      expect(await env.boot.services.storage.get(designRow!.storage_key)).not.toBeNull();
      expect(await env.boot.services.storage.get(attRow!.storage_key)).not.toBeNull();
      expect(await env.boot.services.storage.get(qaRow!.screenshot_key)).not.toBeNull();

      // 5. Reset sandbox MUST physically delete all 3 storage objects (zero R2 orphan leaks!)
      const resetRes = await env.app.request('/api/v1/admin/sandbox/reset', {
        method: 'POST',
        headers,
      });
      expect(resetRes.status).toBe(200);
      const resetBody = (await resetRes.json()) as { deletedStorageKeys: number };
      expect(resetBody.deletedStorageKeys).toBeGreaterThanOrEqual(3);
      expect(await env.boot.services.storage.get(designRow!.storage_key)).toBeNull();
      expect(await env.boot.services.storage.get(attRow!.storage_key)).toBeNull();
      expect(await env.boot.services.storage.get(qaRow!.screenshot_key)).toBeNull();

      // 6. Immediate second guest reset hits 60s cooldown (429), while admin bypasses cooldown (200)
      const secondReset = await env.app.request('/api/v1/admin/sandbox/reset', {
        method: 'POST',
        headers,
      });
      expect(secondReset.status).toBe(429);
      expect(Number(secondReset.headers.get('retry-after'))).toBeGreaterThan(0);

      const adminCookie = await loginAsAdmin(env.app);
      const adminReset = await env.app.request('/api/v1/admin/sandbox/reset', {
        method: 'POST',
        headers: { Cookie: adminCookie },
      });
      expect(adminReset.status).toBe(200);
    } finally {
      env.cleanup();
    }
  });

  it('enforces D1 entity counts, 64KB markdown cap, artboard/attachment/repo/test caps, and prunes revisions to <= 15', async () => {
    const env = await createTestEnv();
    const headers = {
      'Content-Type': 'application/json',
      'X-SpecLoop-Sandbox': 'alpha-pm',
      'cf-connecting-ip': '203.0.113.20',
    };

    try {
      // Create a task and test >64KB PRD rejection
      const tRes = await env.app.request('/api/v1/tasks', {
        method: 'POST',
        headers,
        body: JSON.stringify({ projectId: 'PROJ-SANDBOX', title: 'D1 Caps Task' }),
      });
      expect(tRes.status).toBe(200);
      const { taskId } = (await tRes.json()) as { taskId: string };

      const hugePrdRes = await env.app.request(`/api/v1/tasks/${taskId}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ prdMarkdown: '# Huge\n' + 'x'.repeat(70_000) }),
      });
      expect(hugePrdRes.status).toBe(413);

      // Save 18 PRD revisions -> pruned to <= 15 in DB
      await env.app.request(`/api/v1/tasks/${taskId}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ prdMarkdown: '# Base\n## S1\nv0' }),
      });
      for (let i = 1; i <= 18; i++) {
        const pRes = await env.app.request(`/api/v1/tasks/${taskId}`, {
          method: 'PATCH',
          headers: { ...headers, 'cf-connecting-ip': `203.0.113.${20 + Math.floor(i / 5)}` },
          body: JSON.stringify({ prdMarkdown: `# Base\n## S1\nv${i}` }),
        });
        expect(pRes.status).toBe(200);
      }
      const revCnt = await env.boot.services.db.get<{ cnt: number }>(
        'SELECT COUNT(*) AS cnt FROM task_spec_revisions WHERE task_id = ?',
        [taskId]
      );
      expect(Number(revCnt?.cnt || 0)).toBeLessThanOrEqual(15);

      // Max 6 artboards per task
      for (let i = 1; i <= 6; i++) {
        const res = await env.app.request(`/api/v1/tasks/${taskId}/assets`, {
          method: 'POST',
          headers: { ...headers, 'cf-connecting-ip': '203.0.113.31' },
          body: JSON.stringify({ artboardName: `Board ${i}`, filename: `b${i}.png`, base64: TINY_PNG_B64 }),
        });
        expect(res.status).toBe(200);
      }
      const seventhBoard = await env.app.request(`/api/v1/tasks/${taskId}/assets`, {
        method: 'POST',
        headers: { ...headers, 'cf-connecting-ip': '203.0.113.31' },
        body: JSON.stringify({ artboardName: 'Board 7', filename: 'b7.png', base64: TINY_PNG_B64 }),
      });
      expect(seventhBoard.status).toBe(400);

      // Max 3 attachments per task
      const tinySql = bytesToBase64(new TextEncoder().encode('SELECT 1;'));
      for (let i = 1; i <= 3; i++) {
        const res = await env.app.request(`/api/v1/tasks/${taskId}/attachments`, {
          method: 'POST',
          headers: { ...headers, 'cf-connecting-ip': '203.0.113.32' },
          body: JSON.stringify({ filename: `m${i}.sql`, base64: tinySql }),
        });
        expect(res.status).toBe(200);
      }
      const fourthAtt = await env.app.request(`/api/v1/tasks/${taskId}/attachments`, {
        method: 'POST',
        headers: { ...headers, 'cf-connecting-ip': '203.0.113.32' },
        body: JSON.stringify({ filename: 'm4.sql', base64: tinySql }),
      });
      expect(fourthAtt.status).toBe(400);

      // Max 6 repos per task
      for (let i = 1; i <= 6; i++) {
        const res = await env.app.request(`/api/v1/tasks/${taskId}/repos`, {
          method: 'POST',
          headers: { ...headers, 'cf-connecting-ip': '203.0.113.33' },
          body: JSON.stringify({
            repoUrl: `https://github.com/org/repo-${i}`,
            sourceBranch: `feat/r${i}`,
          }),
        });
        expect(res.status).toBe(200);
      }
      const seventhRepo = await env.app.request(`/api/v1/tasks/${taskId}/repos`, {
        method: 'POST',
        headers: { ...headers, 'cf-connecting-ip': '203.0.113.33' },
        body: JSON.stringify({
          repoUrl: 'https://github.com/org/repo-7',
          sourceBranch: 'feat/r7',
        }),
      });
      expect(seventhRepo.status).toBe(400);

      // Max 12 tasks per sandbox project (already has seeded + 1 created -> fill to 12 then 13th fails)
      const curTasks = await env.boot.services.db.get<{ cnt: number }>(
        'SELECT COUNT(*) AS cnt FROM tasks WHERE project_id = ?',
        ['PROJ-SANDBOX']
      );
      const toCreate = 12 - Number(curTasks?.cnt || 0);
      for (let i = 0; i < toCreate; i++) {
        const r = await env.app.request('/api/v1/tasks', {
          method: 'POST',
          headers: { ...headers, 'cf-connecting-ip': '203.0.113.34' },
          body: JSON.stringify({ projectId: 'PROJ-SANDBOX', title: `Fill Task ${i}` }),
        });
        expect(r.status).toBe(200);
      }
      const overflowTask = await env.app.request('/api/v1/tasks', {
        method: 'POST',
        headers: { ...headers, 'cf-connecting-ip': '203.0.113.34' },
        body: JSON.stringify({ projectId: 'PROJ-SANDBOX', title: 'Task #13 Overflow' }),
      });
      expect(overflowTask.status).toBe(400);
    } finally {
      env.cleanup();
    }
  });

  it('supports SANDBOX_AI_MODE=mock, disabled, and quota graceful fallback without leaking LLM calls', async () => {
    // A. mock mode: zero fetch calls, simulated=true across all 4 AI endpoints
    const mockEnv = await createTestEnv({ SANDBOX_AI_MODE: 'mock' });
    const mockFetch = vi.spyOn(globalThis, 'fetch');
    const sbHeaders = {
      'Content-Type': 'application/json',
      'X-SpecLoop-Sandbox': 'alpha-pm',
      'cf-connecting-ip': '203.0.113.40',
    };

    try {
      const { taskId } = (await (
        await mockEnv.app.request('/api/v1/tasks', {
          method: 'POST',
          headers: sbHeaders,
          body: JSON.stringify({ projectId: 'PROJ-SANDBOX', title: 'Mock AI Demo' }),
        })
      ).json()) as { taskId: string };

      const prdRes = await mockEnv.app.request(`/api/v1/tasks/${taskId}/ai/generate-prd`, {
        method: 'POST',
        headers: sbHeaders,
        body: JSON.stringify({ rawInput: 'Add discount coupon flow' }),
      });
      expect(prdRes.status).toBe(200);
      const prdJson = (await prdRes.json()) as any;
      expect(prdJson.simulated).toBe(true);
      expect(prdJson.provider).toBe('demo-simulator');

      const uiRes = await mockEnv.app.request(`/api/v1/tasks/${taskId}/ai/ui-checklist`, {
        method: 'POST',
        headers: sbHeaders,
        body: JSON.stringify({}),
      });
      expect(uiRes.status).toBe(200);
      expect(((await uiRes.json()) as any).simulated).toBe(true);

      const assetRes = await mockEnv.app.request(`/api/v1/tasks/${taskId}/assets`, {
        method: 'POST',
        headers: sbHeaders,
        body: JSON.stringify({ artboardName: 'Home', filename: 'home.png', base64: TINY_PNG_B64 }),
      });
      const { asset } = (await assetRes.json()) as { asset: { id: string } };
      const visionRes = await mockEnv.app.request(`/api/v1/tasks/${taskId}/ai/vision-audit`, {
        method: 'POST',
        headers: sbHeaders,
        body: JSON.stringify({ assetIds: [asset.id] }),
      });
      expect(visionRes.status).toBe(200);
      expect(((await visionRes.json()) as any).simulated).toBe(true);

      const qaRes = await mockEnv.app.request(`/api/v1/tasks/${taskId}/test-items/ai-generate`, {
        method: 'POST',
        headers: sbHeaders,
        body: JSON.stringify({ replaceExisting: true }),
      });
      expect(qaRes.status).toBe(200);
      const qaJson = (await qaRes.json()) as any;
      expect(qaJson.simulated).toBe(true);
      expect(qaJson.items.length).toBeGreaterThan(0);

      expect(mockFetch).not.toHaveBeenCalled();
    } finally {
      mockEnv.cleanup();
    }

    // B. disabled mode -> 403
    const disabledEnv = await createTestEnv({ SANDBOX_AI_MODE: 'disabled' });
    try {
      const { taskId } = (await (
        await disabledEnv.app.request('/api/v1/tasks', {
          method: 'POST',
          headers: sbHeaders,
          body: JSON.stringify({ projectId: 'PROJ-SANDBOX', title: 'Disabled AI Demo' }),
        })
      ).json()) as { taskId: string };
      const prdRes = await disabledEnv.app.request(`/api/v1/tasks/${taskId}/ai/generate-prd`, {
        method: 'POST',
        headers: sbHeaders,
        body: JSON.stringify({ rawInput: 'Test disabled' }),
      });
      expect(prdRes.status).toBe(403);
    } finally {
      disabledEnv.cleanup();
    }

    // C. quota mode: 2 real calls allowed, then seamlessly degrades to simulator with zero extra fetch calls
    const quotaEnv = await createTestEnv({
      SANDBOX_AI_MODE: 'quota',
      SANDBOX_AI_DAILY_LIMIT: '3',
      SANDBOX_AI_IP_HOURLY_LIMIT: '2',
    });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  prdMarkdown: '# Real LLM PRD\n## 1. Goal\nReal response.',
                  auditQuestions: [],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    try {
      const { taskId } = (await (
        await quotaEnv.app.request('/api/v1/tasks', {
          method: 'POST',
          headers: sbHeaders,
          body: JSON.stringify({ projectId: 'PROJ-SANDBOX', title: 'Quota AI Demo' }),
        })
      ).json()) as { taskId: string };

      const call1 = (await (
        await quotaEnv.app.request(`/api/v1/tasks/${taskId}/ai/generate-prd`, {
          method: 'POST',
          headers: { ...sbHeaders, 'cf-connecting-ip': '198.51.100.1' },
          body: JSON.stringify({ rawInput: 'Call 1' }),
        })
      ).json()) as any;
      expect(call1.simulated).toBe(false);

      const call2 = (await (
        await quotaEnv.app.request(`/api/v1/tasks/${taskId}/ai/generate-prd`, {
          method: 'POST',
          headers: { ...sbHeaders, 'cf-connecting-ip': '198.51.100.1' },
          body: JSON.stringify({ rawInput: 'Call 2' }),
        })
      ).json()) as any;
      expect(call2.simulated).toBe(false);

      // 3rd call from same IP hits IP hourly limit (2) -> seamless simulator fallback!
      const call3 = (await (
        await quotaEnv.app.request(`/api/v1/tasks/${taskId}/ai/generate-prd`, {
          method: 'POST',
          headers: { ...sbHeaders, 'cf-connecting-ip': '198.51.100.1' },
          body: JSON.stringify({ rawInput: 'Call 3' }),
        })
      ).json()) as any;
      expect(call3.simulated).toBe(true);
      expect(call3.simulationReason).toBe('ip_hourly_limit');

      // Different IP gets the 3rd and final global daily slot (real)
      const call4 = (await (
        await quotaEnv.app.request(`/api/v1/tasks/${taskId}/ai/generate-prd`, {
          method: 'POST',
          headers: { ...sbHeaders, 'cf-connecting-ip': '198.51.100.2' },
          body: JSON.stringify({ rawInput: 'Call 4' }),
        })
      ).json()) as any;
      expect(call4.simulated).toBe(false);

      // Different IP 5th call hits global daily limit (3) -> seamless simulator fallback!
      const call5 = (await (
        await quotaEnv.app.request(`/api/v1/tasks/${taskId}/ai/generate-prd`, {
          method: 'POST',
          headers: { ...sbHeaders, 'cf-connecting-ip': '198.51.100.3' },
          body: JSON.stringify({ rawInput: 'Call 5' }),
        })
      ).json()) as any;
      expect(call5.simulated).toBe(true);
      expect(call5.simulationReason).toBe('daily_limit');

      expect(fetchSpy).toHaveBeenCalledTimes(3);

      // Verify /admin/overview reports accurate sandboxDefense telemetry
      const adminCookie = await loginAsAdmin(quotaEnv.app);
      const ovRes = await quotaEnv.app.request('/api/v1/admin/overview', {
        headers: { Cookie: adminCookie },
      });
      expect(ovRes.status).toBe(200);
      const ov = (await ovRes.json()) as any;
      expect(ov.sandboxDefense.aiMode).toBe('quota');
      expect(ov.sandboxDefense.aiDailyUsed).toBe(3);
      expect(ov.sandboxDefense.aiDailyLimit).toBe(3);
      expect(ov.sandboxDefense.aiIpHourlyLimit).toBe(2);
    } finally {
      quotaEnv.cleanup();
    }
  });

  it('enforces OTP rate limit (429), DEMO_SANDBOX_READONLY circuit breaker (503), and lazy TTL auto-reset', async () => {
    // 1. OTP rate limit + Readonly mode
    const roEnv = await createTestEnv({ DEMO_SANDBOX_READONLY: 'true' });
    try {
      const cfg = (await (await roEnv.app.request('/api/v1/auth/config')).json()) as any;
      expect(cfg.demoSandboxReadonly).toBe(true);

      // Reads & persona switch still work cleanly in readonly mode
      const projRead = await roEnv.app.request('/api/v1/projects', {
        headers: { 'X-SpecLoop-Sandbox': 'alpha-pm' },
      });
      expect(projRead.status).toBe(200);

      const switchRes = await roEnv.app.request('/api/v1/auth/sandbox-switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-SpecLoop-Sandbox': 'alpha-pm' },
        body: JSON.stringify({ persona: 'alpha-qa' }),
      });
      expect(switchRes.status).toBe(200);

      // Sandbox writes blocked with 503
      const blockedWrite = await roEnv.app.request('/api/v1/tasks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-SpecLoop-Sandbox': 'alpha-pm' },
        body: JSON.stringify({ projectId: 'PROJ-SANDBOX', title: 'Should Block' }),
      });
      expect(blockedWrite.status).toBe(503);

      // OTP email limit: 3 allowed, 4th returns 429
      for (let i = 1; i <= 3; i++) {
        const otpRes = await roEnv.app.request('/api/v1/auth/request-code', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.77' },
          body: JSON.stringify({ email: 'spam-test@example.com' }),
        });
        expect(otpRes.status).toBe(200);
      }
      const fourthOtp = await roEnv.app.request('/api/v1/auth/request-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-connecting-ip': '198.51.100.77' },
        body: JSON.stringify({ email: 'spam-test@example.com' }),
      });
      expect(fourthOtp.status).toBe(429);
    } finally {
      roEnv.cleanup();
    }

    // 2. Lazy TTL auto-reset cleans stale sandbox data & R2 objects when expired
    const ttlEnv = await createTestEnv({ SANDBOX_AUTO_RESET_HOURS: '1' });
    const sbHeaders = {
      'Content-Type': 'application/json',
      'X-SpecLoop-Sandbox': 'alpha-pm',
      'cf-connecting-ip': '198.51.100.88',
    };
    try {
      const { taskId } = (await (
        await ttlEnv.app.request('/api/v1/tasks', {
          method: 'POST',
          headers: sbHeaders,
          body: JSON.stringify({ projectId: 'PROJ-SANDBOX', title: 'Ephemeral Task' }),
        })
      ).json()) as { taskId: string };
      await ttlEnv.app.request(`/api/v1/tasks/${taskId}/assets`, {
        method: 'POST',
        headers: sbHeaders,
        body: JSON.stringify({ artboardName: 'Temp', filename: 'temp.png', base64: TINY_PNG_B64 }),
      });
      const row = await ttlEnv.boot.services.db.get<{ storage_key: string }>(
        'SELECT storage_key FROM task_design_assets WHERE task_id = ?',
        [taskId]
      );
      expect(await ttlEnv.boot.services.storage.get(row!.storage_key)).not.toBeNull();

      // Backdate sandbox_last_reset_at to 2 hours ago
      const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
      await ttlEnv.boot.services.db.run(
        `INSERT OR REPLACE INTO system_settings (key, value, updated_by, updated_at) VALUES (?, ?, 'test', ?)`,
        [SANDBOX_LAST_RESET_SETTING_KEY, twoHoursAgo, twoHoursAgo]
      );

      // Next request to /api/v1/projects triggers lazy reset & clears temp task + storage key
      const triggerRes = await ttlEnv.app.request('/api/v1/projects', { headers: sbHeaders });
      expect(triggerRes.status).toBe(200);
      const deletedTask = await ttlEnv.boot.services.db.get('SELECT id FROM tasks WHERE id = ?', [
        taskId,
      ]);
      expect(deletedTask).toBeNull();
      expect(await ttlEnv.boot.services.storage.get(row!.storage_key)).toBeNull();
    } finally {
      ttlEnv.cleanup();
    }
  });
});
