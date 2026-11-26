/**
 * Node.js / Docker Production & Local Dev Server Entry
 * Serves Hono /api/v1/* routes, /uploads/* local volume assets, and BalmJS 6 dist/ SPA in a single process.
 */

import fs from 'node:fs';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { createSpecLoopApp } from './app.js';
import { buildAppConfig, type AppServices } from './types.js';
import { createNodeSqliteAdapter } from './adapters/db-node-adapter.js';
import { createLocalStorageAdapter } from './adapters/storage-node-adapter.js';
import { createNodeAuthMailAdapter } from './adapters/mail-node-adapter.js';
import { resetSandboxDemoData } from './services/sandbox-personas.js';
import { ensureStagePromptsColumn } from './services/stage-prompts.js';
import { ensureImConfigColumn } from './services/im-notifier.js';

function loadDotEnvFile() {
  const envPath = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf-8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

export async function bootstrapNodeServices(envOverride?: Record<string, string | undefined>): Promise<{
  services: AppServices;
  close: () => void;
}> {
  loadDotEnvFile();
  const mergedEnv = { ...process.env, ...envOverride };
  const config = buildAppConfig(mergedEnv, 'node');

  const dbPath =
    mergedEnv.SQLITE_DB_PATH ||
    path.resolve(config.dataDir, 'specloop.db');
  const uploadsDir = path.resolve(config.dataDir, 'uploads');

  const db = createNodeSqliteAdapter(dbPath);
  const storage = await createLocalStorageAdapter(uploadsDir);
  const mailer = createNodeAuthMailAdapter(config);

  // Auto-run schema.sql & incremental column checks on boot
  const schemaPath = path.resolve(process.cwd(), 'server/db/schema.sql');
  if (fs.existsSync(schemaPath)) {
    await db.exec(fs.readFileSync(schemaPath, 'utf-8'));
  }
  await ensureStagePromptsColumn(db);
  await ensureImConfigColumn(db);

  const [sandboxA, sandboxB, sharedUi, legacyBetaUi] = await Promise.all([
    db.get<{ id: string }>("SELECT id FROM projects WHERE id = 'PROJ-SANDBOX'"),
    db.get<{ id: string }>("SELECT id FROM projects WHERE id = 'PROJ-SANDBOX-B'"),
    db.get<{ id: string }>("SELECT id FROM users WHERE id = 'usr_sb_shared_ui'"),
    db.get<{ id: string }>("SELECT id FROM users WHERE email = 'chloe.ui@specloop.demo'"),
  ]);
  if (!sandboxA || !sandboxB || !sharedUi || legacyBetaUi) {
    await resetSandboxDemoData(db);
  }

  return {
    services: { config, db, storage, mailer },
    close: () => db.close(),
  };
}

async function main() {
  const { services } = await bootstrapNodeServices();
  const app = createSpecLoopApp(() => services);

  // Serve BalmJS 6 production build (dist/) if present
  const distDir = path.resolve(process.cwd(), 'dist');
  if (fs.existsSync(distDir)) {
    app.use('/*', serveStatic({ root: './dist' }));
    app.get('*', (c) => {
      if (c.req.path.startsWith('/api/') || c.req.path.startsWith('/uploads/')) {
        return c.notFound();
      }
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        return c.html(fs.readFileSync(indexHtml, 'utf-8'));
      }
      return c.notFound();
    });
  }

  const port = services.config.port;
  console.log(`🚀 [SpecLoop] Node server listening on http://127.0.0.1:${port}`);
  console.log(
    `   Runtime: node | Sandbox Demo: ${services.config.demoSandboxMode ? 'ENABLED' : 'DISABLED'} | DataDir: ${path.resolve(services.config.dataDir)}`
  );

  serve({
    fetch: app.fetch,
    port,
  });
}

// Only start HTTP server when executed directly (not when imported by Vitest)
const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith('node-entry.ts') || process.argv[1].endsWith('node-entry.js'));

if (isDirectRun) {
  main().catch((err) => {
    console.error('[SpecLoop] Fatal startup error:', err);
    process.exit(1);
  });
}
