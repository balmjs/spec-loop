import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { createSpecLoopApp } from '../server/app.js';
import { bootstrapNodeServices } from '../server/node-entry.js';
import { createNodeSqliteAdapter } from '../server/adapters/db-node-adapter.js';
import {
  buildDeployTriggerRequest,
  ensureReleaseAutomationSchema,
  redactDeployTriggerConfig,
  sanitizeDeployTriggerConfig,
  validateDeployTriggerConfig,
} from '../server/services/deploy-trigger.js';
import type { SpecLoopServerPlugin } from '../server/plugin/types.js';

describe('Stage 5 Release Branch Readiness & Outbound Deploy Trigger', () => {
  describe('Deploy Trigger Service Unit Tests', () => {
    it('enforces SSRF protection by default and allows private hosts when allowPrivateWebhooks=true', () => {
      const privateCfg = sanitizeDeployTriggerConfig({
        provider: 'generic',
        webhookUrl: 'http://127.0.0.1:9001/deploy',
      });
      expect(validateDeployTriggerConfig(privateCfg, false).ok).toBe(false);
      expect(validateDeployTriggerConfig(privateCfg, true).ok).toBe(true);

      const lanGitlabCfg = sanitizeDeployTriggerConfig({
        provider: 'gitlab_trigger',
        webhookUrl: 'http://192.168.1.20',
        gitlabProjectId: '42',
        authToken: 'glptt-secret-token',
      });
      expect(validateDeployTriggerConfig(lanGitlabCfg, false).ok).toBe(false);
      expect(validateDeployTriggerConfig(lanGitlabCfg, true).ok).toBe(true);

      const metadataCfg = sanitizeDeployTriggerConfig({
        provider: 'generic',
        webhookUrl: 'http://169.254.169.254/latest/meta-data/',
      });
      expect(validateDeployTriggerConfig(metadataCfg, false).ok).toBe(false);
    });

    it('redacts sensitive tokens and secrets while exposing safe targetSummary', () => {
      const generic = sanitizeDeployTriggerConfig({
        provider: 'generic',
        webhookUrl: 'https://deploy.example.com/hooks/release?token=supersecret',
        authToken: 'bearer-top-secret',
        signingSecret: 'hmac-top-secret',
      });
      const redacted = redactDeployTriggerConfig(generic);
      expect(redacted.configured).toBe(true);
      expect(redacted.targetSummary).toBe('https://deploy.example.com/hooks/release');
      expect(JSON.stringify(redacted)).not.toContain('supersecret');
      expect(JSON.stringify(redacted)).not.toContain('bearer-top-secret');
      expect(JSON.stringify(redacted)).not.toContain('hmac-top-secret');
    });

    it('builds signed generic, GitLab pipeline trigger, GitHub workflow_dispatch, and repository_dispatch requests', async () => {
      const sampleInput = {
        projectId: 'PROJ-1',
        projectName: 'Demo App',
        taskId: 'TASK-1',
        taskTitle: 'Hello Cat Update',
        branch: 'release',
        repos: [
          {
            id: 'REPO-1',
            repoName: 'web-app',
            repoUrl: 'https://github.com/acme/web-app',
            sourceBranch: 'feat/hello-cat',
            targetBranch: 'release',
            deployNotes: '',
          },
        ],
        callbackUrl: 'https://specloop.example.com/api/v1/webhooks/release/whsec_abc',
        productionUrl: 'https://app.example.com',
        triggeredByEmail: 'pm@corp.example',
        triggeredByName: 'PM',
        releaseNote: 'Ship Hello Cat',
      };

      // 1. Generic with HMAC-SHA256 + Bearer
      const genericReq = await buildDeployTriggerRequest(
        sanitizeDeployTriggerConfig({
          provider: 'generic',
          webhookUrl: 'https://deploy.example.com/trigger',
          authToken: 'my-secret-token',
          signingSecret: 'my-hmac-key',
        }),
        sampleInput,
        { nowMs: 1700000000000 }
      );
      expect(genericReq.method).toBe('POST');
      expect(genericReq.headers.Authorization).toBe('Bearer my-secret-token');
      expect(genericReq.headers['X-SpecLoop-Event']).toBe('release.trigger');
      expect(genericReq.headers['X-SpecLoop-Signature-256']).toMatch(/^sha256=[0-9a-f]{64}$/);
      const genericParsed = JSON.parse(genericReq.body!);
      expect(genericParsed.branch).toBe('release');
      expect(genericParsed.callbackUrl).toBe(sampleInput.callbackUrl);
      expect(genericParsed.repos).toHaveLength(1);

      // 2. GitLab Pipeline Trigger API (real vs non-destructive test)
      const glConfig = sanitizeDeployTriggerConfig({
        provider: 'gitlab_trigger',
        webhookUrl: 'https://gitlab.example.com',
        gitlabProjectId: 'team/web-app',
        authToken: 'glptt-12345',
      });
      const glReq = await buildDeployTriggerRequest(glConfig, sampleInput);
      expect(glReq.method).toBe('POST');
      expect(glReq.url).toBe('https://gitlab.example.com/api/v4/projects/team%2Fweb-app/trigger/pipeline');
      expect(glReq.body).toContain('token=glptt-12345');
      expect(glReq.body).toContain('ref=release');
      expect(glReq.body).toContain('variables%5BSPECLOOP_CALLBACK_URL%5D=');

      const glTestReq = await buildDeployTriggerRequest(glConfig, sampleInput, { isTest: true });
      expect(glTestReq.method).toBe('GET');
      expect(glTestReq.url).toBe('https://gitlab.example.com/api/v4/version');

      // 3. GitHub workflow_dispatch (real vs non-destructive test)
      const ghWfConfig = sanitizeDeployTriggerConfig({
        provider: 'github_workflow',
        githubOwner: 'acme',
        githubRepo: 'web-app',
        githubWorkflowId: 'deploy.yml',
        authToken: 'ghp_testtoken',
      });
      const ghWfReq = await buildDeployTriggerRequest(ghWfConfig, sampleInput);
      expect(ghWfReq.method).toBe('POST');
      expect(ghWfReq.url).toBe(
        'https://api.github.com/repos/acme/web-app/actions/workflows/deploy.yml/dispatches'
      );
      expect(JSON.parse(ghWfReq.body!).ref).toBe('release');

      const ghWfTest = await buildDeployTriggerRequest(ghWfConfig, sampleInput, { isTest: true });
      expect(ghWfTest.method).toBe('GET');
      expect(ghWfTest.url).toBe(
        'https://api.github.com/repos/acme/web-app/actions/workflows/deploy.yml'
      );

      // 4. GitHub repository_dispatch
      const ghDispReq = await buildDeployTriggerRequest(
        sanitizeDeployTriggerConfig({
          provider: 'github_dispatch',
          githubOwner: 'acme',
          githubRepo: 'web-app',
          githubEventType: 'specloop_release',
          authToken: 'ghp_testtoken',
        }),
        sampleInput
      );
      expect(ghDispReq.method).toBe('POST');
      expect(ghDispReq.url).toBe('https://api.github.com/repos/acme/web-app/dispatches');
      expect(JSON.parse(ghDispReq.body!).event_type).toBe('specloop_release');
    });

    it('idempotently upgrades a pre-004 SQLite database via ensureReleaseAutomationSchema', async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'specloop-004-mig-'));
      const db = createNodeSqliteAdapter(path.join(dir, 'legacy.db'));
      try {
        await db.exec(`
          CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL);
          CREATE TABLE tasks (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, current_stage TEXT NOT NULL);
          CREATE TABLE task_repos (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, release_state TEXT NOT NULL DEFAULT 'testing');
        `);
        await ensureReleaseAutomationSchema(db);
        // Running a second time must be 100% idempotent
        await ensureReleaseAutomationSchema(db);

        const projCols = (await db.all<{ name: string }>('PRAGMA table_info(projects)')).map((c) => c.name);
        const taskCols = (await db.all<{ name: string }>('PRAGMA table_info(tasks)')).map((c) => c.name);
        const repoCols = (await db.all<{ name: string }>('PRAGMA table_info(task_repos)')).map((c) => c.name);
        expect(projCols).toContain('deploy_trigger_json');
        expect(taskCols).toContain('release_branch_ready_at');
        expect(taskCols).toContain('release_triggered_at');
        expect(taskCols).toContain('release_trigger_error');
        expect(repoCols).toContain('branch_ready_by');
        expect(repoCols).toContain('branch_ready_at');
      } finally {
        db.close();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe('End-to-End Stage 5 API Workflow (Compliance, Multi-Repo, Sync/Async, Error Retry, Agile)', () => {
    let tempDir: string;
    let closeDb: () => void;
    let app: ReturnType<typeof createSpecLoopApp>;

    async function req(
      urlPath: string,
      options: { method?: string; body?: any; cookie?: string } = {}
    ) {
      const headers: Record<string, string> = {};
      if (options.cookie) headers.Cookie = options.cookie;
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

    async function advanceTaskToStage5(params: {
      projectId: string;
      ownerCookie: string;
      pmCookie: string;
      devCookie: string;
      qaCookie: string;
      repos: Array<{ repoUrl: string; sourceBranch: string; targetBranch: string }>;
      pmEmail?: string;
      qaEmail?: string;
    }): Promise<string> {
      const createRes = await req('/api/v1/tasks', {
        method: 'POST',
        cookie: params.pmCookie,
        body: {
          projectId: params.projectId,
          title: 'Hello Dog -> Hello Cat',
          skipDesign: true,
          pmEmail: params.pmEmail,
          qaEmail: params.qaEmail,
        },
      });
      expect(createRes.status).toBe(200);
      const taskId = createRes.json.taskId as string;

      expect(
        (
          await req(`/api/v1/tasks/${taskId}`, {
            method: 'PATCH',
            cookie: params.pmCookie,
            body: { prdMarkdown: '# Hello Cat\nUpdate copy from Hello Dog to Hello Cat.' },
          })
        ).status
      ).toBe(200);

      expect(
        (
          await req(`/api/v1/tasks/${taskId}/finalize-prd`, {
            method: 'POST',
            cookie: params.pmCookie,
          })
        ).status
      ).toBe(200);

      for (const r of params.repos) {
        expect(
          (
            await req(`/api/v1/tasks/${taskId}/repos`, {
              method: 'POST',
              cookie: params.devCookie,
              body: r,
            })
          ).status
        ).toBe(200);
      }

      expect(
        (await req(`/api/v1/tasks/${taskId}/submit-qa`, { method: 'POST', cookie: params.devCookie }))
          .status
      ).toBe(200);

      const qaAdd = await req(`/api/v1/tasks/${taskId}/test-items`, {
        method: 'POST',
        cookie: params.qaCookie,
        body: { title: 'Displays Hello Cat on test branch', priority: 'P0' },
      });
      expect(qaAdd.status).toBe(200);

      expect(
        (
          await req(`/api/v1/tasks/${taskId}/test-items/${qaAdd.json.item.id}`, {
            method: 'PATCH',
            cookie: params.qaCookie,
            body: { status: 'passed' },
          })
        ).status
      ).toBe(200);

      expect(
        (
          await req(`/api/v1/tasks/${taskId}/approve-release`, {
            method: 'POST',
            cookie: params.qaCookie,
          })
        ).status
      ).toBe(200);

      return taskId;
    }

    beforeAll(async () => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'specloop-release-trigger-'));
      const boot = await bootstrapNodeServices({
        DATA_DIR: tempDir,
        SQLITE_DB_PATH: path.join(tempDir, 'release-trigger.db'),
        APP_BASE_URL: 'https://specloop.example.com',
        AUTH_JWT_SECRET: 'test-secret-release-trigger-workflow-32b',
        ADMIN_GRANTS: 'owner@corp.example',
        AUTH_ALLOWED_EMAILS: '@corp.example',
        ALLOW_PRIVATE_WEBHOOKS: 'false',
        MAIL_PROVIDER: 'console',
      });
      closeDb = boot.close;
      app = createSpecLoopApp(() => boot.services, boot.services.plugin);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    afterAll(() => {
      closeDb?.();
      fs.rmSync(tempDir, { recursive: true, force: true });
    });

    it('enforces compliance gates, multi-repo branch readiness + PM/QA notifications, before_deploy attachment block, failure retry, and async deploy -> inbound webhook callback', async () => {
      const ownerCookie = await loginAs('owner@corp.example');
      const pmCookie = await loginAs('pm@corp.example');
      const devCookie = await loginAs('dev@corp.example');
      const qaCookie = await loginAs('qa@corp.example');

      const projRes = await req('/api/v1/projects', {
        method: 'POST',
        cookie: ownerCookie,
        body: {
          name: 'Compliance Release Project',
          workflowMode: 'compliance',
          productionUrl: 'https://prod.example.com',
          deployTrigger: {
            provider: 'generic',
            webhookUrl: 'https://deploy.example.com/hook',
            authToken: 'secret-deploy-token',
            signingSecret: 'secret-hmac-key',
          },
          members: [
            { email: 'pm@corp.example', roles: ['pm'] },
            { email: 'dev@corp.example', roles: ['dev'] },
            { email: 'qa@corp.example', roles: ['qa'] },
          ],
        },
      });
      expect(projRes.status).toBe(200);
      const projectId = projRes.json.project.id as string;
      const releaseWebhookPath = new URL(projRes.json.project.releaseWebhookUrl).pathname;

      // Non-owner gets redacted deployTrigger (zero secrets leaked)
      const devProj = await req(`/api/v1/projects/${projectId}`, { cookie: devCookie });
      expect(devProj.status).toBe(200);
      expect(devProj.json.project.deployTrigger.configured).toBe(true);
      expect(devProj.json.project.deployTrigger.authToken).toBeUndefined();
      expect(devProj.json.project.deployTrigger.signingSecret).toBeUndefined();

      // Test connectivity endpoint (owner only, non-destructive release.test ping)
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), { status: 200 })
      );
      const testPing = await req(`/api/v1/projects/${projectId}/deploy-trigger/test`, {
        method: 'POST',
        cookie: ownerCookie,
      });
      expect(testPing.status).toBe(200);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const [, pingInit] = fetchSpy.mock.calls[0]!;
      expect(JSON.parse(String(pingInit?.body)).event).toBe('release.test');

      // Advance a 2-repo task to Stage 5
      const taskId = await advanceTaskToStage5({
        projectId,
        ownerCookie,
        pmCookie,
        devCookie,
        qaCookie,
        pmEmail: 'pm@corp.example',
        qaEmail: 'qa@corp.example',
        repos: [
          { repoUrl: 'https://github.com/acme/web', sourceBranch: 'feat/cat', targetBranch: 'release' },
          { repoUrl: 'https://github.com/acme/api', sourceBranch: 'feat/cat', targetBranch: 'release' },
        ],
      });

      const detailBefore = await req(`/api/v1/tasks/${taskId}`, { cookie: pmCookie });
      expect(detailBefore.status).toBe(200);
      expect(detailBefore.json.repos).toHaveLength(2);
      const [repo1, repo2] = detailBefore.json.repos;

      // Compliance: PM cannot trigger release BEFORE Dev marks release branches ready
      const blockedBeforeReady = await req(`/api/v1/tasks/${taskId}/trigger-release`, {
        method: 'POST',
        cookie: pmCookie,
      });
      expect(blockedBeforeReady.status).toBe(400);
      expect(blockedBeforeReady.json.code).toBe('RELEASE_BRANCH_NOT_READY');

      // Compliance: PM cannot call release-branch-ready (DEV/Owner only)
      const pmReadyDenied = await req(`/api/v1/tasks/${taskId}/release-branch-ready`, {
        method: 'POST',
        cookie: pmCookie,
      });
      expect(pmReadyDenied.status).toBe(403);

      // Multi-repo Step 5.1: Dev marks repo 1 ready -> partial (does NOT unlock yet)
      const partialRes = await req(`/api/v1/tasks/${taskId}/release-branch-ready`, {
        method: 'POST',
        cookie: devCookie,
        body: { repoIds: [repo1.id], ready: true },
      });
      expect(partialRes.status).toBe(200);
      expect(partialRes.json.allReady).toBe(false);
      expect(partialRes.json.readyCount).toBe(1);

      const stillBlocked = await req(`/api/v1/tasks/${taskId}/trigger-release`, {
        method: 'POST',
        cookie: pmCookie,
      });
      expect(stillBlocked.status).toBe(400);
      expect(stillBlocked.json.code).toBe('RELEASE_BRANCH_NOT_READY');

      // Dev marks repo 2 ready -> allReady=true, sends release_branch_ready notification to BOTH PM and QA
      const allReadyRes = await req(`/api/v1/tasks/${taskId}/release-branch-ready`, {
        method: 'POST',
        cookie: devCookie,
        body: { repoIds: [repo2.id], ready: true, note: 'Both repos merged to release' },
      });
      expect(allReadyRes.status).toBe(200);
      expect(allReadyRes.json.allReady).toBe(true);

      const pmNotifs = await req('/api/v1/notifications?eventType=release_branch_ready', {
        cookie: pmCookie,
      });
      const qaNotifs = await req('/api/v1/notifications?eventType=release_branch_ready', {
        cookie: qaCookie,
      });
      expect(pmNotifs.json.notifications.some((n: any) => n.taskId === taskId)).toBe(true);
      expect(qaNotifs.json.notifications.some((n: any) => n.taskId === taskId)).toBe(true);

      // Compliance: DEV-only cannot press final release trigger
      const devTriggerDenied = await req(`/api/v1/tasks/${taskId}/trigger-release`, {
        method: 'POST',
        cookie: devCookie,
      });
      expect(devTriggerDenied.status).toBe(403);

      // Upload an unexecuted before_deploy SQL attachment -> blocks trigger-release until executed or acknowledged
      const attRes = await req(`/api/v1/tasks/${taskId}/attachments`, {
        method: 'POST',
        cookie: devCookie,
        body: {
          category: 'sql',
          executionTiming: 'before_deploy',
          filename: '01_init.sql',
          base64: Buffer.from('SELECT 1;', 'utf8').toString('base64'),
        },
      });
      expect(attRes.status).toBe(200);
      const attId = attRes.json.attachment.id as string;

      const blockedBySql = await req(`/api/v1/tasks/${taskId}/trigger-release`, {
        method: 'POST',
        cookie: pmCookie,
      });
      expect(blockedBySql.status).toBe(400);
      expect(blockedBySql.json.code).toBe('PENDING_BEFORE_DEPLOY_ATTACHMENTS');

      // Mark SQL attachment executed
      expect(
        (
          await req(`/api/v1/tasks/${taskId}/attachments/${attId}`, {
            method: 'PATCH',
            cookie: devCookie,
            body: { executed: true },
          })
        ).status
      ).toBe(200);

      // Trigger failure -> persists releaseTriggerError and allows retry
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response('Deploy runner offline', { status: 500 })
      );
      const failedTrigger = await req(`/api/v1/tasks/${taskId}/trigger-release`, {
        method: 'POST',
        cookie: pmCookie,
      });
      expect(failedTrigger.status).toBe(502);
      const afterFail = await req(`/api/v1/tasks/${taskId}`, { cookie: pmCookie });
      expect(afterFail.json.task.releaseTriggerError).toContain('HTTP 500');

      // Retry trigger -> server returns 202 Accepted (async deploying mode)
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(JSON.stringify({ status: 'accepted', pipeline_url: 'https://ci.example.com/run/99' }), {
          status: 202,
          headers: { 'Content-Type': 'application/json' },
        })
      );
      const asyncTrigger = await req(`/api/v1/tasks/${taskId}/trigger-release`, {
        method: 'POST',
        cookie: qaCookie,
        body: { releaseNote: 'QA confirmed final launch' },
      });
      expect(asyncTrigger.status).toBe(200);
      expect(asyncTrigger.json.mode).toBe('async_deploying');

      const deployingDetail = await req(`/api/v1/tasks/${taskId}`, { cookie: qaCookie });
      expect(deployingDetail.json.task.currentStage).toBe('ready_to_release');
      expect(deployingDetail.json.task.releaseTriggerError).toBe('');
      expect(deployingDetail.json.task.releaseTriggeredBy).toBe('qa@corp.example');
      expect(deployingDetail.json.repos.every((r: any) => r.releaseState === 'deploying')).toBe(true);
      expect(deployingDetail.json.repos[0].pipelineUrl).toBe('https://ci.example.com/run/99');

      // Inbound webhook callbacks for both repos flip task to 'released'
      const cb1 = await req(releaseWebhookPath, {
        method: 'POST',
        body: {
          provider: 'vps-deploy-hook',
          branch: 'release',
          repo_url: 'https://github.com/acme/web',
          commit_sha: '1111aaaa2222',
          status: 'deployed',
          environment_url: 'https://cat.example.com',
        },
      });
      expect(cb1.status).toBe(200);
      expect(cb1.json.partialTaskIds).toContain(taskId);

      const cb2 = await req(releaseWebhookPath, {
        method: 'POST',
        body: {
          provider: 'vps-deploy-hook',
          branch: 'release',
          repo_url: 'https://github.com/acme/api',
          commit_sha: '3333bbbb4444',
          status: 'deployed',
          environment_url: 'https://cat.example.com',
        },
      });
      expect(cb2.status).toBe(200);
      expect(cb2.json.updatedTaskIds).toContain(taskId);

      const liveDetail = await req(`/api/v1/tasks/${taskId}`, { cookie: pmCookie });
      expect(liveDetail.json.task.currentStage).toBe('released');
      expect(liveDetail.json.task.releasedUrl).toBe('https://cat.example.com');
    });

    it('supports Agile shortcut (no branch-ready hard gate) and synchronous {"status":"deployed"} immediate release', async () => {
      const ownerCookie = await loginAs('owner@corp.example');
      const devCookie = await loginAs('dev@corp.example');

      const projRes = await req('/api/v1/projects', {
        method: 'POST',
        cookie: ownerCookie,
        body: {
          name: 'Agile Sync Deploy Project',
          workflowMode: 'agile',
          deployTrigger: {
            provider: 'generic',
            webhookUrl: 'https://deploy.example.com/sync-hook',
          },
          members: [{ email: 'dev@corp.example', roles: ['dev'] }],
        },
      });
      expect(projRes.status).toBe(200);
      const projectId = projRes.json.project.id as string;

      const taskId = await advanceTaskToStage5({
        projectId,
        ownerCookie,
        pmCookie: devCookie,
        devCookie,
        qaCookie: devCookie,
        repos: [
          { repoUrl: 'git@gitlab.internal:hello-cat.git', sourceBranch: 'feat/cat', targetBranch: 'release' },
        ],
      });

      const beforeSync = await req(`/api/v1/tasks/${taskId}`, { cookie: devCookie });
      expect(beforeSync.json.repos[0].repoName).toBe('hello-cat');

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: 'deployed',
            commit_sha: 'cat99998888',
            environment_url: 'https://hello-cat.example.com',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );

      // Agile mode allows triggering directly without calling release-branch-ready first
      const syncRes = await req(`/api/v1/tasks/${taskId}/trigger-release`, {
        method: 'POST',
        cookie: devCookie,
      });
      expect(syncRes.status).toBe(200);
      expect(syncRes.json.mode).toBe('sync_deployed');
      expect(syncRes.json.currentStage).toBe('released');
      expect(syncRes.json.releasedUrl).toBe('https://hello-cat.example.com');

      const finalDetail = await req(`/api/v1/tasks/${taskId}`, { cookie: devCookie });
      expect(finalDetail.json.task.currentStage).toBe('released');
      expect(finalDetail.json.task.releasedCommitSha).toBe('cat99998888');
    });

    it('blocks outbound deploy trigger and test ping on plugin-isolated workspaces with zero outbound fetch calls', async () => {
      const isoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'specloop-iso-dt-'));
      const isolatedPlugin: SpecLoopServerPlugin = {
        id: 'test-isolated-plugin',
        async resolveProjectAccess({ memberRoles }) {
          return {
            allowed: true,
            roles: memberRoles || ['owner', 'pm', 'dev', 'qa'],
            flags: { canSendOutboundIm: false, excludeFromGlobalWebhook: true },
          };
        },
      };
      const boot = await bootstrapNodeServices(
        {
          DATA_DIR: isoDir,
          SQLITE_DB_PATH: path.join(isoDir, 'iso.db'),
          APP_BASE_URL: 'https://specloop.example.com',
          AUTH_JWT_SECRET: 'test-secret-iso-plugin-32bytes-xyz',
          ADMIN_GRANTS: 'owner@corp.example',
          AUTH_ALLOWED_EMAILS: '@corp.example',
          MAIL_PROVIDER: 'console',
        },
        isolatedPlugin
      );
      const isoApp = createSpecLoopApp(() => boot.services, isolatedPlugin);

      async function isoReq(urlPath: string, opts: { method?: string; body?: any; cookie?: string } = {}) {
        const headers: Record<string, string> = {};
        if (opts.cookie) headers.Cookie = opts.cookie;
        if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
        const r = await isoApp.request(urlPath, {
          method: opts.method || 'GET',
          headers,
          body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        });
        return {
          status: r.status,
          json: await r.json().catch(() => null),
          setCookie: r.headers.get('set-cookie') || '',
        };
      }

      try {
        const otp = await isoReq('/api/v1/auth/request-code', {
          method: 'POST',
          body: { email: 'owner@corp.example' },
        });
        const ver = await isoReq('/api/v1/auth/verify-code', {
          method: 'POST',
          body: { email: 'owner@corp.example', code: otp.json.devOtpCode },
        });
        const cookie = ver.setCookie.split(';')[0]!;

        const proj = await isoReq('/api/v1/projects', {
          method: 'POST',
          cookie,
          body: {
            name: 'Isolated Project',
            deployTrigger: { provider: 'generic', webhookUrl: 'https://deploy.example.com/hook' },
          },
        });
        const projectId = proj.json.project.id as string;

        const fetchSpy = vi.spyOn(globalThis, 'fetch');
        const testRes = await isoReq(`/api/v1/projects/${projectId}/deploy-trigger/test`, {
          method: 'POST',
          cookie,
        });
        expect(testRes.status).toBe(400);
        expect(fetchSpy).not.toHaveBeenCalled();

        // Advance task to Stage 5 and ensure trigger-release is also blocked
        const tRes = await isoReq('/api/v1/tasks', {
          method: 'POST',
          cookie,
          body: { projectId, title: 'Blocked Task', skipDesign: true },
        });
        const taskId = tRes.json.taskId as string;
        await isoReq(`/api/v1/tasks/${taskId}`, {
          method: 'PATCH',
          cookie,
          body: { prdMarkdown: '# Test' },
        });
        await isoReq(`/api/v1/tasks/${taskId}/finalize-prd`, {
          method: 'POST',
          cookie,
        });
        await isoReq(`/api/v1/tasks/${taskId}/submit-qa`, { method: 'POST', cookie });
        const qa = await isoReq(`/api/v1/tasks/${taskId}/test-items`, {
          method: 'POST',
          cookie,
          body: { title: 'ok' },
        });
        await isoReq(`/api/v1/tasks/${taskId}/test-items/${qa.json.item.id}`, {
          method: 'PATCH',
          cookie,
          body: { status: 'passed' },
        });
        await isoReq(`/api/v1/tasks/${taskId}/approve-release`, { method: 'POST', cookie });

        const trigRes = await isoReq(`/api/v1/tasks/${taskId}/trigger-release`, {
          method: 'POST',
          cookie,
        });
        expect(trigRes.status).toBe(400);
        expect(fetchSpy).not.toHaveBeenCalled();
      } finally {
        boot.close();
        fs.rmSync(isoDir, { recursive: true, force: true });
      }
    });
  });
});
