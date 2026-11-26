import fs from 'node:fs';
import path from 'node:path';
import { createNodeSqliteAdapter } from '../adapters/db-node-adapter.js';
import { resetSandboxDemoData } from '../services/sandbox-personas.js';
import { ensureStagePromptsColumn } from '../services/stage-prompts.js';

async function run() {
  const dataDir = process.env.DATA_DIR || './data';
  const dbPath = process.env.SQLITE_DB_PATH || path.resolve(dataDir, 'specloop.db');
  const schemaPath = path.resolve(process.cwd(), 'server/db/schema.sql');

  const db = createNodeSqliteAdapter(dbPath);
  try {
    await db.exec(fs.readFileSync(schemaPath, 'utf-8'));
    await ensureStagePromptsColumn(db);
    await resetSandboxDemoData(db);
    console.log(`✅ [db:seed] Multi-persona demo sandbox (Team A & Team B) seeded into ${dbPath}`);
  } finally {
    db.close();
  }
}

run().catch((err) => {
  console.error('❌ [db:seed] Failed:', err);
  process.exit(1);
});
