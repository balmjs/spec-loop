#!/usr/bin/env node
/**
 * SpecLoop Terminal Spec Pull CLI (Zero-Dependency Node.js 20+)
 * Pulls specs/{prd,design,api,qa} directly to local disk for terminal AI coding agents
 * (Claude Code, Cursor, Codex, Windsurf) using a Personal Access Token (slp_*).
 *
 * Usage:
 *   SPECLOOP_URL=https://specloop.example.com SPECLOOP_TOKEN=slp_xxx \
 *     node scripts/specloop-pull.mjs TASK-2026-1001 [--out ./specs] [--qa-failures] [--json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function resolveSafeSubpath(baseDir, relPath) {
  const cleanRel = String(relPath || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, cleanRel);
  if (
    resolvedTarget !== resolvedBase &&
    !resolvedTarget.startsWith(`${resolvedBase}${path.sep}`)
  ) {
    throw new Error(`Unsafe relative path rejected: ${relPath}`);
  }
  return resolvedTarget;
}

function writeFileEnsureDir(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, data);
}

/**
 * Pure helper writing a RemoteSpecsPayload (and optional QaFailuresPayload) to targetDir.
 * Exported for unit tests and the local MCP server bridge.
 */
export function writeSpecsPayloadsToDisk(options) {
  const { specsPayload, qaFailuresPayload, outDir } = options;
  const rootDir = path.resolve(outDir || './specs');
  const rootLabel = path.basename(rootDir) || 'specs';
  const writtenFiles = [];
  let assetsWritten = 0;

  if (specsPayload?.prd?.markdown) {
    const file = `${specsPayload.sanitizedTitle}.md`;
    const target = resolveSafeSubpath(path.join(rootDir, 'prd'), file);
    writeFileEnsureDir(target, specsPayload.prd.markdown);
    writtenFiles.push(`${rootLabel}/prd/${file}`);
    for (const asset of specsPayload.prd.assets || []) {
      if (!asset?.filename || !asset?.base64) continue;
      const assetPath = resolveSafeSubpath(path.join(rootDir, 'prd'), asset.filename);
      const raw = String(asset.base64).replace(/^data:[^;]+;base64,/, '');
      writeFileEnsureDir(assetPath, Buffer.from(raw, 'base64'));
      assetsWritten += 1;
    }
  }

  if (specsPayload?.design?.markdown) {
    const file = `${specsPayload.sanitizedTitle}.md`;
    const target = resolveSafeSubpath(path.join(rootDir, 'design'), file);
    writeFileEnsureDir(target, specsPayload.design.markdown);
    writtenFiles.push(`${rootLabel}/design/${file}`);
    for (const asset of specsPayload.design.assets || []) {
      if (!asset?.filename || !asset?.base64) continue;
      const assetPath = resolveSafeSubpath(path.join(rootDir, 'design'), asset.filename);
      const raw = String(asset.base64).replace(/^data:[^;]+;base64,/, '');
      writeFileEnsureDir(assetPath, Buffer.from(raw, 'base64'));
      assetsWritten += 1;
    }
  }

  if (specsPayload?.api?.markdown) {
    const file = `${specsPayload.sanitizedTitle}.md`;
    const target = resolveSafeSubpath(path.join(rootDir, 'api'), file);
    writeFileEnsureDir(target, specsPayload.api.markdown);
    writtenFiles.push(`${rootLabel}/api/${file}`);
  }

  if (specsPayload?.devGuidelines && String(specsPayload.devGuidelines).trim()) {
    const target = resolveSafeSubpath(rootDir, 'dev-guidelines.md');
    writeFileEnsureDir(target, `# Project Dev Guidelines\n\n${String(specsPayload.devGuidelines).trim()}\n`);
    writtenFiles.push(`${rootLabel}/dev-guidelines.md`);
  }

  if (qaFailuresPayload?.markdown && Number(qaFailuresPayload.failedCount || 0) > 0) {
    const file = `${qaFailuresPayload.sanitizedTitle}-qa-failures.md`;
    const target = resolveSafeSubpath(path.join(rootDir, 'qa'), file);
    writeFileEnsureDir(target, qaFailuresPayload.markdown);
    writtenFiles.push(`${rootLabel}/qa/${file}`);
    for (const asset of qaFailuresPayload.assets || []) {
      if (!asset?.filename || !asset?.base64) continue;
      const assetPath = resolveSafeSubpath(path.join(rootDir, 'qa'), asset.filename);
      const raw = String(asset.base64).replace(/^data:[^;]+;base64,/, '');
      writeFileEnsureDir(assetPath, Buffer.from(raw, 'base64'));
      assetsWritten += 1;
    }
  }

  const refs = writtenFiles.map((f) => `@${f}`).join(' ');
  const aiPrompt = qaFailuresPayload?.failedCount
    ? `${refs} Please fix the listed QA failures strictly against the PRD, design artboards, API spec, and project coding guidelines.`
    : `${refs} Please implement this task strictly following the synced PRD, design artboards, API spec, and project coding guidelines.`;

  return { rootDir, writtenFiles, assetsWritten, aiPrompt };
}

export async function fetchSpecLoopJson(baseUrl, token, apiPath) {
  const cleanBase = String(baseUrl || '').replace(/\/+$/, '');
  if (!cleanBase) throw new Error('Missing SPECLOOP_URL (or --url)');
  if (!token) throw new Error('Missing SPECLOOP_TOKEN (or --token)');
  const res = await fetch(`${cleanBase}${apiPath}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
  });
  const text = await res.text();
  let json = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`Invalid JSON from ${apiPath} (HTTP ${res.status})`);
  }
  if (!res.ok) {
    throw new Error(json.error || `Request failed with HTTP ${res.status}`);
  }
  return json;
}

function parseCliArgs(argv) {
  const out = {
    taskId: '',
    url: process.env.SPECLOOP_URL || '',
    token: process.env.SPECLOOP_TOKEN || '',
    outDir: '',
    includeQaFailures: false,
    json: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      out.help = true;
    } else if (arg === '--url' && argv[i + 1]) {
      out.url = argv[++i];
    } else if (arg === '--token' && argv[i + 1]) {
      out.token = argv[++i];
    } else if ((arg === '--out' || arg === '-o') && argv[i + 1]) {
      out.outDir = argv[++i];
    } else if (arg === '--qa-failures' || arg === '--qa') {
      out.includeQaFailures = true;
    } else if (arg === '--json') {
      out.json = true;
    } else if (!arg.startsWith('-') && !out.taskId) {
      out.taskId = arg;
    }
  }
  if (!out.outDir) {
    out.outDir =
      !fs.existsSync(path.resolve('./specs')) && fs.existsSync(path.resolve('./requirements'))
        ? './requirements'
        : './specs';
  }
  return out;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help || !args.taskId) {
    console.log(
      [
        'SpecLoop Terminal Pull CLI',
        '',
        'Usage:',
        '  SPECLOOP_URL=https://specloop.example.com SPECLOOP_TOKEN=slp_xxx \\',
        '    node scripts/specloop-pull.mjs <TASK_ID> [--out ./specs] [--qa-failures] [--json]',
      ].join('\n')
    );
    process.exit(args.help ? 0 : 1);
  }

  const specsPayload = await fetchSpecLoopJson(
    args.url,
    args.token,
    `/api/v1/tasks/${encodeURIComponent(args.taskId)}/specs-payload`
  );
  let qaFailuresPayload = null;
  if (args.includeQaFailures) {
    qaFailuresPayload = await fetchSpecLoopJson(
      args.url,
      args.token,
      `/api/v1/tasks/${encodeURIComponent(args.taskId)}/qa-failures-payload`
    );
  }

  const result = writeSpecsPayloadsToDisk({
    specsPayload,
    qaFailuresPayload,
    outDir: args.outDir,
  });

  if (args.json) {
    console.log(JSON.stringify({ ok: true, taskId: args.taskId, ...result }, null, 2));
  } else {
    console.log(
      `✅ Pulled ${result.writtenFiles.length} spec file(s) and ${result.assetsWritten} asset(s) into ${result.rootDir}`
    );
    for (const f of result.writtenFiles) {
      console.log(`   - ${f}`);
    }
    console.log('\n📋 Ready-to-paste AI Coding Prompt:');
    console.log(result.aiPrompt);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(`❌ [specloop-pull] ${err?.message || err}`);
    process.exit(1);
  });
}
