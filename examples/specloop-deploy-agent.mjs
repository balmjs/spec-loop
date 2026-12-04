#!/usr/bin/env node
/**
 * SpecLoop Reference Generic Deploy Webhook Receiver (Zero Dependencies, Node.js >= 20)
 *
 * Works across Linux, macOS, and Windows hosts without a CI runner.
 * Receives signed POST requests from SpecLoop Stage 5 ("Trigger Auto Release"),
 * verifies the HMAC-SHA256 signature & replay window, pulls the target release branch
 * via a read-only Git Deploy Key, runs an optional local build/restart command,
 * and POSTs the deployment receipt back to SpecLoop's `callbackUrl`.
 *
 * Quick start:
 *   export DEPLOY_SIGNING_SECRET="$(openssl rand -hex 32)"
 *   export DEPLOY_REPOS_JSON='{"web-app":{"dir":"/var/www/web-app","previewUrl":"https://app.example.com","buildCmd":""}}'
 *   node specloop-deploy-agent.mjs
 *
 * Optional environment variables:
 *   DEPLOY_HOST             Bind address (default: 127.0.0.1)
 *   DEPLOY_PORT             Listening port (default: 9002)
 *   DEPLOY_PATH             Webhook route path (default: /specloop-deploy)
 *   DEPLOY_SIGNING_SECRET   Shared HMAC-SHA256 secret matching SpecLoop Project Settings (required)
 *   DEPLOY_AUTH_TOKEN       Optional Bearer or custom-header token matching SpecLoop Project Settings
 *   DEPLOY_AUTH_HEADER      Optional custom auth header name (default: authorization)
 *   DEPLOY_MAX_SKEW_SECONDS Max allowed timestamp drift in seconds for replay protection (default: 300)
 *   DEPLOY_REPOS_JSON       JSON map of repoName -> { dir, previewUrl?, buildCmd? }
 */

import http from 'node:http';
import crypto from 'node:crypto';
import { execFileSync, execSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB
const BRANCH_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$/;

/**
 * Fallback repository map when DEPLOY_REPOS_JSON is not set.
 * Update paths and URLs to match your target server before running.
 */
const DEFAULT_REPO_DIRS = {
  'web-app': {
    dir: '/var/www/web-app',
    previewUrl: 'https://app.example.com',
    buildCmd: '',
  },
};

export function isValidBranchName(branch) {
  if (typeof branch !== 'string') return false;
  const trimmed = branch.trim();
  if (!BRANCH_NAME_RE.test(trimmed)) return false;
  if (
    trimmed.includes('..') ||
    trimmed.includes('//') ||
    trimmed.includes('@{') ||
    trimmed.endsWith('/') ||
    trimmed.endsWith('.') ||
    trimmed.endsWith('.lock')
  ) {
    return false;
  }
  return true;
}

function timingSafeTextEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

export function verifyHmac(secret, tsHeader, rawBody, sigHeader, options = {}) {
  if (!secret || typeof secret !== 'string') return false;
  const ts = String(tsHeader || '').trim();
  const sig = String(sigHeader || '').trim();
  if (!/^\d{9,13}$/.test(ts) || !sig.startsWith('sha256=')) return false;

  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  const maxSkewSec = options.maxSkewSec ?? 300;
  const tsNum = Number(ts);
  if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > maxSkewSec) {
    return false;
  }

  const expected =
    'sha256=' + crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
  return timingSafeTextEqual(expected, sig);
}

export function verifyAuthHeader(expectedToken, headers, headerName = 'authorization') {
  if (!expectedToken) return true;
  const key = String(headerName || 'authorization').toLowerCase();
  const incoming = String(headers?.[key] || '').trim();
  if (!incoming) return false;
  if (key === 'authorization') {
    const expected = expectedToken.startsWith('Bearer ')
      ? expectedToken
      : `Bearer ${expectedToken}`;
    return timingSafeTextEqual(expected, incoming);
  }
  return timingSafeTextEqual(expectedToken, incoming);
}

export function loadRepoDirs(rawJson) {
  if (!rawJson || !rawJson.trim()) return DEFAULT_REPO_DIRS;
  const parsed = JSON.parse(rawJson);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('DEPLOY_REPOS_JSON must be a JSON object mapping repoName to { dir, previewUrl, buildCmd }');
  }
  return parsed;
}

function isSafeHttpUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function runGitDeploy(entry, branch) {
  // Always pass arguments as arrays to execFileSync (never shell-interpolate branch names).
  execFileSync('git', ['fetch', 'origin', '--prune'], { cwd: entry.dir, stdio: 'inherit' });
  execFileSync('git', ['checkout', '-B', branch, `origin/${branch}`], {
    cwd: entry.dir,
    stdio: 'inherit',
  });
  // Optional build/restart command comes strictly from trusted local server configuration.
  if (typeof entry.buildCmd === 'string' && entry.buildCmd.trim()) {
    execSync(entry.buildCmd, { cwd: entry.dir, stdio: 'inherit' });
  }
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: entry.dir, encoding: 'utf8' }).trim();
}

export function createDeployServer(config) {
  const {
    routePath = '/specloop-deploy',
    signingSecret,
    authToken = '',
    authHeaderName = 'authorization',
    maxSkewSeconds = 300,
    repoDirs = DEFAULT_REPO_DIRS,
    deployRunner = runGitDeploy,
    fetchImpl = globalThis.fetch,
  } = config;

  // Serialize deploys per repository to avoid concurrent .git/index.lock collisions.
  const repoQueues = new Map();

  function enqueueRepoDeploy(repoKey, taskFn) {
    const prev = repoQueues.get(repoKey) || Promise.resolve();
    const next = prev.catch(() => undefined).then(taskFn);
    repoQueues.set(repoKey, next);
    next.finally(() => {
      if (repoQueues.get(repoKey) === next) {
        repoQueues.delete(repoKey);
      }
    });
    return next;
  }

  return http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://localhost');
    if (req.method !== 'POST' || reqUrl.pathname !== routePath) {
      res.writeHead(404, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({ ok: false, error: 'Not Found' })
      );
      return;
    }

    if (!verifyAuthHeader(authToken, req.headers, authHeaderName)) {
      res.writeHead(401, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({ ok: false, error: 'Unauthorized' })
      );
      return;
    }

    const chunks = [];
    let totalBytes = 0;
    let bodyTooLarge = false;

    req.on('data', (chunk) => {
      if (bodyTooLarge) return;
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        bodyTooLarge = true;
        res.writeHead(413, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({ ok: false, error: 'Payload too large' })
        );
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (bodyTooLarge) return;
      const raw = Buffer.concat(chunks).toString('utf8');
      const ts = String(req.headers['x-specloop-timestamp'] || '');
      const sig = String(req.headers['x-specloop-signature-256'] || '');

      if (!verifyHmac(signingSecret, ts, raw, sig, { maxSkewSec: maxSkewSeconds })) {
        res.writeHead(401, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({ ok: false, error: 'Invalid or expired HMAC signature' })
        );
        return;
      }

      let payload;
      try {
        payload = JSON.parse(raw || '{}');
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({ ok: false, error: 'Invalid JSON payload' })
        );
        return;
      }

      // Non-destructive connectivity test from SpecLoop Project Settings ("Test Connectivity").
      if (payload.event === 'release.test') {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({ ok: true, event: 'release.test' })
        );
        return;
      }

      const fallbackRepoName = Object.keys(repoDirs)[0] || '';
      const rawTargets =
        Array.isArray(payload.repos) && payload.repos.length > 0
          ? payload.repos
          : fallbackRepoName
            ? [{ repoName: fallbackRepoName, targetBranch: payload.branch || 'release' }]
            : [];

      const validTargets = [];
      for (const repo of rawTargets) {
        const repoName = String(repo?.repoName || '').trim();
        const entry = repoDirs[repoName];
        if (!entry || !entry.dir) {
          console.warn(`[specloop-deploy-agent] Skipped unmapped repo: ${repoName || '(empty)'}`);
          continue;
        }
        const branch = String(repo?.targetBranch || payload.branch || 'release').trim();
        if (!isValidBranchName(branch)) {
          res.writeHead(400, { 'Content-Type': 'application/json' }).end(
            JSON.stringify({ ok: false, error: `Invalid target branch name: ${branch}` })
          );
          return;
        }
        validTargets.push({ repo, repoName, entry, branch });
      }

      if (validTargets.length === 0) {
        res.writeHead(422, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({ ok: false, error: 'No matching repository configured in DEPLOY_REPOS_JSON' })
        );
        return;
      }

      // Acknowledge immediately (202) so Stage 5 shows "Deploying" while work runs asynchronously.
      res.writeHead(202, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          status: 'accepted',
          taskId: payload.taskId || '',
          targets: validTargets.map((t) => ({ repoName: t.repoName, branch: t.branch })),
        })
      );

      for (const { repo, repoName, entry, branch } of validTargets) {
        enqueueRepoDeploy(repoName, async () => {
          try {
            const commitSha = await deployRunner(entry, branch, payload);
            if (isSafeHttpUrl(payload.callbackUrl) && typeof fetchImpl === 'function') {
              const cbResp = await fetchImpl(payload.callbackUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  provider: 'specloop-deploy-agent',
                  branch,
                  commit_sha: commitSha,
                  status: 'deployed',
                  environment_url: entry.previewUrl || payload.productionUrl || '',
                  repo_url: repo.repoUrl || '',
                  repo_name: repoName,
                }),
              });
              if (!cbResp.ok) {
                const detail = await cbResp.text().catch(() => '');
                console.error(
                  `[specloop-deploy-agent] Callback failed for ${repoName} (HTTP ${cbResp.status}): ${detail.slice(0, 200)}`
                );
              }
            }
          } catch (err) {
            console.error(`[specloop-deploy-agent] Deploy failed for ${repoName}@${branch}:`, err);
          }
        });
      }
    });
  });
}

function main() {
  const host = (process.env.DEPLOY_HOST || '127.0.0.1').trim();
  const port = Number(process.env.DEPLOY_PORT || 9002);
  const routePath = (process.env.DEPLOY_PATH || '/specloop-deploy').trim() || '/specloop-deploy';
  const signingSecret = (process.env.DEPLOY_SIGNING_SECRET || '').trim();
  const authToken = (process.env.DEPLOY_AUTH_TOKEN || '').trim();
  const authHeaderName = (process.env.DEPLOY_AUTH_HEADER || 'authorization').trim();
  const maxSkewSeconds = Math.max(30, Number(process.env.DEPLOY_MAX_SKEW_SECONDS || 300) || 300);

  if (!signingSecret || signingSecret === 'replace-with-strong-secret') {
    console.error(
      '[specloop-deploy-agent] Refusing to start: set a strong DEPLOY_SIGNING_SECRET (e.g. `openssl rand -hex 32`).'
    );
    process.exit(1);
  }

  const repoDirs = loadRepoDirs(process.env.DEPLOY_REPOS_JSON);
  const server = createDeployServer({
    routePath,
    signingSecret,
    authToken,
    authHeaderName,
    maxSkewSeconds,
    repoDirs,
  });

  server.listen(port, host, () => {
    console.log(
      `[specloop-deploy-agent] Listening on http://${host}:${port}${routePath} (${Object.keys(repoDirs).length} repo(s) mapped)`
    );
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
