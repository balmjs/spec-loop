#!/usr/bin/env node
/**
 * Open-Source Cleanroom Gate (`pnpm lint:clean`)
 * Ensures public balmjs/spec-loop contains zero out-of-tree Demo/Sandbox or private plugin leakage.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const FORBIDDEN_PATTERNS = [
  { label: 'Virtual demo email domain', re: /specloop\.demo/i },
  { label: 'Hardcoded sandbox project ID', re: /PROJ-SANDBOX/i },
  { label: 'Demo sandbox env var', re: /\bDEMO_SANDBOX_/ },
  { label: 'Sandbox quota env var', re: /\bSANDBOX_(?:AI|MAX|AUTO)_/ },
  { label: 'Legacy is_sandbox column', re: /\bis_sandbox\b/ },
  { label: 'Legacy isSandbox field', re: /\bisSandbox(?:Guest|Project)?\b/ },
  { label: 'Sandbox persona symbol', re: /SandboxPersona/i },
  { label: 'Sandbox cookie/header', re: /specloop_sandbox|X-SpecLoop-Sandbox/i },
  { label: 'Private plugin repository name', re: /spec-loop-(?:demo|pro)/i },
  { label: 'Demo sidecar table name', re: /\bdemo_projects\b/i },
];

const SCAN_DIRS = ['server', 'src', 'tests'];
const SCAN_FILES = ['.env.example', 'wrangler.toml', 'package.json'];

// Also inspect compiled dist/ when building clean OSS output (SPECLOOP_PLUGIN_DIR unset)
if (!process.env.SPECLOOP_PLUGIN_DIR && fs.existsSync(path.join(rootDir, 'dist'))) {
  SCAN_DIRS.push('dist');
}

const TEXT_EXTS = new Set([
  '.ts',
  '.js',
  '.mjs',
  '.cjs',
  '.vue',
  '.scss',
  '.css',
  '.html',
  '.sql',
  '.json',
  '.toml',
  '.example',
]);

function walk(dir, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, acc);
    } else if (TEXT_EXTS.has(path.extname(entry.name)) || entry.name === '.env.example') {
      acc.push(full);
    }
  }
  return acc;
}

const files = [
  ...SCAN_DIRS.flatMap((d) => walk(path.join(rootDir, d))),
  ...SCAN_FILES.map((f) => path.join(rootDir, f)).filter((f) => fs.existsSync(f)),
];

const violations = [];
for (const file of files) {
  const rel = path.relative(rootDir, file);
  const content = fs.readFileSync(file, 'utf8');
  for (const rule of FORBIDDEN_PATTERNS) {
    const match = content.match(rule.re);
    if (match) {
      violations.push(`  - ${rel}: matched ${rule.label} (${JSON.stringify(match[0])})`);
    }
  }
}

if (violations.length > 0) {
  console.error('❌ [lint:clean] Forbidden demo/plugin references found in open-source spec-loop:');
  for (const v of violations) console.error(v);
  process.exit(1);
}

console.log(`✅ [lint:clean] Verified ${files.length} files — zero demo/private plugin leakage.`);
