import fs from 'node:fs';
import path from 'node:path';
import { createNodeSqliteAdapter } from '../adapters/db-node-adapter.js';
import { ensureStagePromptsColumn } from '../services/stage-prompts.js';
import { ensureImConfigColumn } from '../services/im-notifier.js';
import { ensureDesignAssetAuditColumns } from '../services/design-audit.js';
import { ensureNotificationColumns } from '../services/notification-service.js';
import { ensureUserDirectoryColumns } from '../services/auth-service.js';
import { ensureWorkflowUpgradeSchema } from '../services/workflow-guard.js';
import { ensureReleaseAutomationSchema } from '../services/deploy-trigger.js';
import { loadDotEnvFile } from '../utils/env-loader.js';

async function run() {
  loadDotEnvFile();
  const dataDir = process.env.DATA_DIR || './data';
  const dbPath = process.env.SQLITE_DB_PATH || path.resolve(dataDir, 'specloop.db');
  const schemaPath = path.resolve(process.cwd(), 'server/db/schema.sql');

  const db = createNodeSqliteAdapter(dbPath);
  try {
    const sql = fs.readFileSync(schemaPath, 'utf-8');
    await db.exec(sql);
    await ensureStagePromptsColumn(db);
    await ensureImConfigColumn(db);
    await ensureDesignAssetAuditColumns(db);
    await ensureNotificationColumns(db);
    await ensureUserDirectoryColumns(db);
    await ensureWorkflowUpgradeSchema(db);
    await ensureReleaseAutomationSchema(db);
    console.log(`✅ [db:migrate] SQLite schema applied successfully at ${dbPath}`);
  } finally {
    db.close();
  }
}

run().catch((err) => {
  console.error('❌ [db:migrate] Failed:', err);
  process.exit(1);
});
