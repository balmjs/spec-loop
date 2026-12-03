/**
 * Node.js / Docker Production & Local Dev Server Entry
 * Serves Hono /api/v1/* routes, /uploads/* local volume assets, and BalmJS 6 dist/ SPA in a single process.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { createSpecLoopApp } from './app.js';
import { buildAppConfig, type AppServices } from './types.js';
import type { SpecLoopServerPlugin } from './plugin/types.js';
import { noopServerPlugin } from './plugin/noop-server-plugin.js';
import { createNodeSqliteAdapter } from './adapters/db-node-adapter.js';
import { createLocalStorageAdapter } from './adapters/storage-node-adapter.js';
import { createNodeAuthMailAdapter } from './adapters/mail-node-adapter.js';
import { ensureStagePromptsColumn } from './services/stage-prompts.js';
import { ensureImConfigColumn } from './services/im-notifier.js';
import { ensureDesignAssetAuditColumns } from './services/design-audit.js';
import { ensureNotificationColumns } from './services/notification-service.js';
import { ensureUserDirectoryColumns } from './services/auth-service.js';
import { ensureWorkflowUpgradeSchema } from './services/workflow-guard.js';
import { ensureReleaseAutomationSchema } from './services/deploy-trigger.js';
import { loadDotEnvFile } from './utils/env-loader.js';
import { formatStartupVersionLabel } from './version.js';

async function loadExternalServerPlugin(
  pluginDirRaw?: string
): Promise<SpecLoopServerPlugin> {
  const trimmed = (pluginDirRaw || '').trim();
  if (!trimmed) return noopServerPlugin;

  const pluginDir = path.resolve(process.cwd(), trimmed);
  const candidates = [
    path.join(pluginDir, 'server/index.ts'),
    path.join(pluginDir, 'server/index.js'),
    path.join(pluginDir, 'dist-server/index.js'),
  ];
  const entryPath = candidates.find((p) => fs.existsSync(p));
  if (!entryPath) {
    throw new Error(`[SpecLoop Plugin] Server entry not found inside SPECLOOP_PLUGIN_DIR: ${pluginDir}`);
  }

  const mod = await import(pathToFileURL(entryPath).href);
  const plugin: SpecLoopServerPlugin | undefined = mod?.default || mod?.serverPlugin;
  if (!plugin || typeof plugin.id !== 'string') {
    throw new Error(`[SpecLoop Plugin] Invalid default export in ${entryPath}`);
  }
  return plugin;
}

export async function bootstrapNodeServices(
  envOverride?: Record<string, string | undefined>,
  pluginOverride?: SpecLoopServerPlugin
): Promise<{
  services: AppServices;
  close: () => void;
}> {
  loadDotEnvFile();
  const mergedEnv: Record<string, string | undefined> = { ...process.env, ...envOverride };
  const config = buildAppConfig(mergedEnv, 'node');

  const dbPath =
    mergedEnv.SQLITE_DB_PATH ||
    path.resolve(config.dataDir, 'specloop.db');
  const uploadsDir = path.resolve(config.dataDir, 'uploads');

  const db = createNodeSqliteAdapter(dbPath);
  const storage = await createLocalStorageAdapter(uploadsDir);
  const mailer = createNodeAuthMailAdapter(config);
  const plugin = pluginOverride || (await loadExternalServerPlugin(mergedEnv.SPECLOOP_PLUGIN_DIR));

  // Auto-run schema.sql & incremental column checks on boot
  const entryDir = path.dirname(fileURLToPath(import.meta.url));
  const schemaCandidates = [
    path.resolve(entryDir, 'db/schema.sql'),
    path.resolve(entryDir, '../server/db/schema.sql'),
    path.resolve(process.cwd(), 'server/db/schema.sql'),
  ];
  const schemaPath = schemaCandidates.find((p) => fs.existsSync(p));
  if (schemaPath) {
    await db.exec(fs.readFileSync(schemaPath, 'utf-8'));
  }
  await ensureStagePromptsColumn(db);
  await ensureImConfigColumn(db);
  await ensureDesignAssetAuditColumns(db);
  await ensureNotificationColumns(db);
  await ensureUserDirectoryColumns(db);
  await ensureWorkflowUpgradeSchema(db);
  await ensureReleaseAutomationSchema(db);

  const services: AppServices = {
    config,
    env: mergedEnv,
    db,
    storage,
    mailer,
    plugin,
  };

  if (plugin.onBoot) {
    await plugin.onBoot({ services, env: mergedEnv });
  }

  return {
    services,
    close: () => db.close(),
  };
}

async function main() {
  const { services } = await bootstrapNodeServices();
  const app = createSpecLoopApp(() => services, services.plugin);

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
  const versionLabel = formatStartupVersionLabel(services.env);
  const pluginLabel = services.plugin.version
    ? `${services.plugin.id}@${services.plugin.version}`
    : services.plugin.id;
  console.log(`🚀 [SpecLoop ${versionLabel}] Node server listening on http://127.0.0.1:${port}`);
  console.log(
    `   Runtime: node | Plugin: ${pluginLabel} | DataDir: ${path.resolve(services.config.dataDir)}`
  );

  serve({
    fetch: app.fetch,
    port,
  });
}

// Only start HTTP server when executed directly or under PM2 (not when imported by Vitest)
const isDirectRun =
  Boolean(process.env.pm_id) ||
  Boolean(
    process.argv[1] &&
      (process.argv[1].endsWith('node-entry.ts') || process.argv[1].endsWith('node-entry.js'))
  );

if (isDirectRun) {
  main().catch((err) => {
    console.error('[SpecLoop] Fatal startup error:', err);
    process.exit(1);
  });
}
