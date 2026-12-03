import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { createSpecLoopApp } from '../server/app.js';
import { bootstrapNodeServices } from '../server/node-entry.js';
import type { SpecLoopServerPlugin } from '../server/plugin/types.js';
import {
  SPECLOOP_CHANGELOG_URL,
  SPECLOOP_DEFAULT_EDITION,
  SPECLOOP_RELEASES_URL,
  SPECLOOP_UPDATE_CHECK_URL,
  SPECLOOP_VERSION,
  formatStartupVersionLabel,
  resolveBuildMeta,
} from '../server/version.js';
import {
  checkForSpecLoopUpdate,
  compareSemver,
  parseSemver,
} from '../src/scripts/utils/version-check.js';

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
  const verifyRes = await app.request('/api/v1/auth/verify-code', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, code: reqBody.devOtpCode }),
  });
  return {
    ok: verifyRes.ok,
    cookie: extractCookie(verifyRes),
  };
}

describe('SpecLoop Version Single Source of Truth, Update Check & Admin Boundary', () => {
  it('keeps package.json, server/version.ts, and scripts/specloop-mcp.mjs strictly in sync', () => {
    const rootDir = path.resolve(process.cwd());
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    const mcpSource = fs.readFileSync(path.join(rootDir, 'scripts/specloop-mcp.mjs'), 'utf8');
    const mcpMatch = mcpSource.match(/version:\s*['"]([^'"]+)['"]/);

    expect(SPECLOOP_VERSION).toBe(pkg.version);
    expect(parseSemver(SPECLOOP_VERSION)).not.toBeNull();
    expect(mcpMatch?.[1]).toBe(pkg.version);
  });

  it('sanitizes build metadata and formats startup version labels cleanly', () => {
    expect(resolveBuildMeta({})).toEqual({ commitSha: '', builtAt: '' });
    expect(
      resolveBuildMeta({
        SPECLOOP_COMMIT_SHA: 'A1B2C3D4E5F67890',
        SPECLOOP_BUILD_DATE: '2026-12-02T14:30:00Z',
      })
    ).toEqual({
      commitSha: 'a1b2c3d',
      builtAt: '2026-12-02',
    });

    // Rejects malformed / non-hex commit strings safely
    expect(
      resolveBuildMeta({
        SPECLOOP_COMMIT_SHA: 'not-a-sha!',
        SPECLOOP_BUILD_DATE: '2026-12-02',
      })
    ).toEqual({
      commitSha: '',
      builtAt: '2026-12-02',
    });

    expect(formatStartupVersionLabel({})).toBe(`v${SPECLOOP_VERSION}`);
    expect(formatStartupVersionLabel({ SPECLOOP_COMMIT_SHA: 'deadbeef' })).toBe(
      `v${SPECLOOP_VERSION} (deadbee)`
    );
  });

  it('compares SemVer 2.0 strings accurately including prereleases and build metadata', () => {
    const cmp = (a: string, b: string) => compareSemver(parseSemver(a)!, parseSemver(b)!);

    expect(cmp('v1.3.0', '1.3.0')).toBe(0);
    expect(cmp('1.3.0+build.12', '1.3.0+build.99')).toBe(0);
    expect(cmp('1.3.1', '1.3.0')).toBe(1);
    expect(cmp('1.10.0', '1.9.0')).toBe(1);
    expect(cmp('2.0.0', '1.99.99')).toBe(1);
    expect(cmp('1.4.0', '1.4.0-rc.1')).toBe(1);
    expect(cmp('1.4.0-rc.2', '1.4.0-rc.1')).toBe(1);
    expect(cmp('1.4.0-rc.10', '1.4.0-rc.2')).toBe(1);
    expect(cmp('1.4.0-beta.1', '1.4.0-alpha.9')).toBe(1);
    expect(cmp('1.2.9', '1.3.0')).toBe(-1);
    expect(parseSemver('latest')).toBeNull();
  });

  it('detects update_available, up_to_date, and ahead states against GitHub Releases API', async () => {
    const makeFetch = (payload: any): typeof fetch =>
      (async () =>
        new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })) as typeof fetch;

    const available = await checkForSpecLoopUpdate({
      currentVersion: '1.3.0',
      updateCheckUrl: SPECLOOP_UPDATE_CHECK_URL,
      releasesUrl: SPECLOOP_RELEASES_URL,
      fetchImpl: makeFetch({
        tag_name: 'v1.4.0',
        html_url: 'https://github.com/balmjs/spec-loop/releases/tag/v1.4.0',
        published_at: '2026-12-10T08:00:00Z',
      }),
    });
    expect(available).toEqual({
      ok: true,
      status: 'update_available',
      currentVersion: '1.3.0',
      latestVersion: '1.4.0',
      releaseUrl: 'https://github.com/balmjs/spec-loop/releases/tag/v1.4.0',
      publishedAt: '2026-12-10',
      source: 'release',
    });

    const latest = await checkForSpecLoopUpdate({
      currentVersion: '1.3.0',
      updateCheckUrl: SPECLOOP_UPDATE_CHECK_URL,
      releasesUrl: SPECLOOP_RELEASES_URL,
      fetchImpl: makeFetch({
        tag_name: 'v1.3.0',
        html_url: 'https://github.com/balmjs/spec-loop/releases/tag/v1.3.0',
        published_at: '2026-12-02T12:00:00Z',
      }),
    });
    expect(latest.ok && latest.status).toBe('up_to_date');

    const ahead = await checkForSpecLoopUpdate({
      currentVersion: '1.4.0',
      updateCheckUrl: SPECLOOP_UPDATE_CHECK_URL,
      releasesUrl: SPECLOOP_RELEASES_URL,
      fetchImpl: makeFetch({
        tag_name: 'v1.3.0',
        html_url: 'https://github.com/balmjs/spec-loop/releases/tag/v1.3.0',
        published_at: '2026-12-02T12:00:00Z',
      }),
    });
    expect(ahead.ok && ahead.status).toBe('ahead');
  });

  it('falls back to GitHub /tags when /releases/latest returns 404 and prefers stable SemVer tags', async () => {
    const requestedUrls: string[] = [];
    const fetchMock = (async (input: any) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.endsWith('/releases/latest')) {
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      }
      return new Response(
        JSON.stringify([
          { name: 'v1.5.0-rc.1' },
          { name: 'v1.4.2' },
          { name: 'v1.3.0' },
          { name: 'not-semver' },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as typeof fetch;

    const result = await checkForSpecLoopUpdate({
      currentVersion: '1.3.0',
      updateCheckUrl: SPECLOOP_UPDATE_CHECK_URL,
      releasesUrl: SPECLOOP_RELEASES_URL,
      fetchImpl: fetchMock,
    });

    expect(requestedUrls).toEqual([
      'https://api.github.com/repos/balmjs/spec-loop/releases/latest',
      'https://api.github.com/repos/balmjs/spec-loop/tags?per_page=15',
    ]);
    expect(result).toEqual({
      ok: true,
      status: 'update_available',
      currentVersion: '1.3.0',
      latestVersion: '1.4.2',
      releaseUrl: 'https://github.com/balmjs/spec-loop/releases/tag/v1.4.2',
      publishedAt: '',
      source: 'tag_fallback',
    });
  });

  it('supports custom manifest JSON, sanitizes unsafe URLs, and handles rate-limit / timeout / offline errors', async () => {
    const customManifest = await checkForSpecLoopUpdate({
      currentVersion: '1.3.0',
      updateCheckUrl: 'https://releases.example.com/latest.json',
      releasesUrl: 'https://releases.example.com/changelog',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            version: '1.4.0',
            releaseUrl: 'javascript:alert(1)',
            publishedAt: '2026-12-20',
          }),
          { status: 200 }
        )) as typeof fetch,
    });
    expect(customManifest).toEqual({
      ok: true,
      status: 'update_available',
      currentVersion: '1.3.0',
      latestVersion: '1.4.0',
      releaseUrl: 'https://releases.example.com/changelog',
      publishedAt: '2026-12-20',
      source: 'manifest',
    });

    const rateLimited = await checkForSpecLoopUpdate({
      currentVersion: '1.3.0',
      updateCheckUrl: SPECLOOP_UPDATE_CHECK_URL,
      releasesUrl: SPECLOOP_RELEASES_URL,
      fetchImpl: (async () =>
        new Response('API rate limit exceeded', {
          status: 403,
          headers: { 'x-ratelimit-remaining': '0' },
        })) as typeof fetch,
    });
    expect(rateLimited).toEqual({ ok: false, reason: 'rate_limited', statusCode: 403 });

    const offline = await checkForSpecLoopUpdate({
      currentVersion: '1.3.0',
      updateCheckUrl: SPECLOOP_UPDATE_CHECK_URL,
      releasesUrl: SPECLOOP_RELEASES_URL,
      fetchImpl: (async () => {
        throw new TypeError('Failed to fetch');
      }) as typeof fetch,
    });
    expect(offline).toEqual({ ok: false, reason: 'network_error' });

    const timedOut = await checkForSpecLoopUpdate({
      currentVersion: '1.3.0',
      updateCheckUrl: SPECLOOP_UPDATE_CHECK_URL,
      releasesUrl: SPECLOOP_RELEASES_URL,
      fetchImpl: (async () => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        throw err;
      }) as typeof fetch,
    });
    expect(timedOut).toEqual({ ok: false, reason: 'timeout' });
  });

  it('keeps /api/v1/health version-free and exposes status.app strictly on /api/v1/admin/overview with SPI overrides', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'specloop-ver-'));
    const boot = await bootstrapNodeServices({
      DATA_DIR: tmpDir,
      APP_BASE_URL: 'http://localhost:8080',
      AUTH_JWT_SECRET: 'test-version-check-secret-min-32-bytes-ok',
      AUTH_ALLOWED_EMAILS: '@example.com',
      ADMIN_GRANTS: 'admin@example.com',
      SPECLOOP_COMMIT_SHA: '9f8e7d6c5b4a',
      SPECLOOP_BUILD_DATE: '2026-12-02',
      NODE_ENV: 'test',
    });

    try {
      const app = createSpecLoopApp(() => boot.services);

      // 1. Public /api/v1/health must NOT expose version fingerprinting
      const healthRes = await app.request('/api/v1/health');
      expect(healthRes.status).toBe(200);
      const healthBody = (await healthRes.json()) as Record<string, unknown>;
      expect(healthBody.ok).toBe(true);
      expect(healthBody).not.toHaveProperty('version');
      expect(healthBody).not.toHaveProperty('commitSha');
      expect(healthBody).not.toHaveProperty('app');

      // 2. Non-admin cannot inspect /api/v1/admin/overview
      const member = await loginEmail(app, 'member@example.com');
      expect(member.ok).toBe(true);
      const memberRes = await app.request('/api/v1/admin/overview', {
        headers: { Cookie: member.cookie },
      });
      expect(memberRes.status).toBe(403);

      // 3. System admin receives full Community Edition version metadata
      const admin = await loginEmail(app, 'admin@example.com');
      expect(admin.ok).toBe(true);
      const adminRes = await app.request('/api/v1/admin/overview', {
        headers: { Cookie: admin.cookie },
      });
      expect(adminRes.status).toBe(200);
      const overview = (await adminRes.json()) as any;
      expect(overview.status.app).toEqual({
        version: SPECLOOP_VERSION,
        commitSha: '9f8e7d6',
        builtAt: '2026-12-02',
        edition: SPECLOOP_DEFAULT_EDITION,
        pluginId: 'noop',
        pluginVersion: '',
        releasesUrl: SPECLOOP_RELEASES_URL,
        changelogUrl: SPECLOOP_CHANGELOG_URL,
        updateCheckUrl: SPECLOOP_UPDATE_CHECK_URL,
        updateCheckDisabled: false,
      });

      // 4. Neutral SPI plugin can report edition, plugin version, and custom/disabled update feed
      const customPlugin: SpecLoopServerPlugin = {
        id: 'acme-enterprise',
        version: '2.4.0',
        editionLabel: 'Enterprise Edition',
        getReleaseMeta: () => ({
          updateCheckUrl: 'https://updates.example.com/spec-loop.json',
          releasesUrl: 'https://updates.example.com/releases',
          updateCheckDisabled: true,
        }),
      };
      const pluginApp = createSpecLoopApp(
        () => ({ ...boot.services, plugin: customPlugin }),
        customPlugin
      );
      const pluginOverviewRes = await pluginApp.request('/api/v1/admin/overview', {
        headers: { Cookie: admin.cookie },
      });
      expect(pluginOverviewRes.status).toBe(200);
      const pluginOverview = (await pluginOverviewRes.json()) as any;
      expect(pluginOverview.status.app).toEqual({
        version: SPECLOOP_VERSION,
        commitSha: '9f8e7d6',
        builtAt: '2026-12-02',
        edition: 'Enterprise Edition',
        pluginId: 'acme-enterprise',
        pluginVersion: '2.4.0',
        releasesUrl: 'https://updates.example.com/releases',
        changelogUrl: SPECLOOP_CHANGELOG_URL,
        updateCheckUrl: 'https://updates.example.com/spec-loop.json',
        updateCheckDisabled: true,
      });
    } finally {
      boot.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
