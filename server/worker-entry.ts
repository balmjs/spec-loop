/**
 * Cloudflare Workers Edge Runtime Entry
 * Binds Cloudflare D1 (DB), R2 (BUCKET), and Static Assets (ASSETS) with zero CORS overhead.
 */

import { createSpecLoopApp } from './app.js';
import { buildAppConfig, type AppServices } from './types.js';
import { createD1Adapter } from './adapters/db-adapter.js';
import { createR2StorageAdapter } from './adapters/storage-adapter.js';
import { createAuthMailAdapter } from './adapters/mail-adapter.js';
import { ensureWorkflowUpgradeSchema } from './services/workflow-guard.js';
import { ensureReleaseAutomationSchema } from './services/deploy-trigger.js';
import activeServerPlugin from './plugin/active-server-plugin.js';

export interface CloudflareWorkerBindings {
  DB: D1Database;
  BUCKET: R2Bucket;
  ASSETS?: { fetch: typeof fetch };
  [key: string]: any;
}

let d1WorkflowSchemaReady = false;
let d1WorkflowSchemaInFlight: Promise<void> | null = null;

const app = createSpecLoopApp((c): AppServices => {
  const env = (c.env || {}) as CloudflareWorkerBindings;
  const stringEnv: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === 'string') stringEnv[k] = v;
  }
  const config = buildAppConfig(stringEnv, 'cloudflare');
  return {
    config,
    env: stringEnv,
    db: createD1Adapter(env.DB),
    storage: createR2StorageAdapter(env.BUCKET),
    mailer: createAuthMailAdapter(config),
    plugin: activeServerPlugin,
  };
}, activeServerPlugin);

// Zero-downtime one-time D1 self-heal per Worker isolate for pre-004 deployments
async function ensureD1WorkflowSchemaOnce(env: CloudflareWorkerBindings): Promise<void> {
  if (d1WorkflowSchemaReady || !env?.DB) return;
  if (!d1WorkflowSchemaInFlight) {
    const adapter = createD1Adapter(env.DB);
    d1WorkflowSchemaInFlight = ensureWorkflowUpgradeSchema(adapter)
      .then(() => ensureReleaseAutomationSchema(adapter))
      .then(() => {
        d1WorkflowSchemaReady = true;
      })
      .finally(() => {
        d1WorkflowSchemaInFlight = null;
      });
  }
  await d1WorkflowSchemaInFlight;
}

// Fallback non-API requests to BalmJS 6 static assets bound on Cloudflare Workers
app.all('*', async (c) => {
  if (c.req.path.startsWith('/api/')) {
    return c.json({ ok: false, error: 'Not Found' }, 404);
  }
  if (c.req.path.startsWith('/uploads/')) {
    return c.notFound();
  }
  const env = (c.env || {}) as CloudflareWorkerBindings;
  if (env.ASSETS) {
    return env.ASSETS.fetch(c.req.raw);
  }
  return c.notFound();
});

export default {
  async fetch(request: Request, env: CloudflareWorkerBindings, ctx: ExecutionContext) {
    const url = new URL(request.url);
    if (
      url.pathname.startsWith('/api/v1/projects') ||
      url.pathname.startsWith('/api/v1/tasks') ||
      url.pathname.startsWith('/api/v1/webhooks')
    ) {
      await ensureD1WorkflowSchemaOnce(env).catch((err) => {
        console.warn('[SpecLoop Worker] D1 workflow schema heal skipped:', err);
      });
    }
    return app.fetch(request, env, ctx);
  },
};
