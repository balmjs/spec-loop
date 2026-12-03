/**
 * Project Stage AI Prompts Parser & Safe Non-Destructive Schema Helper
 * Stores role-scoped project AI guidelines under projects.stage_prompts_json ({ pm, design, qa }),
 * while gracefully migrating legacy projects.ui_component_context -> stage_prompts_json.design.
 */

import type { DbAdapter } from '../adapters/db-adapter.js';
import type { ProjectStagePrompts, PromptStageKey } from '../types.js';

export const VALID_PROMPT_STAGES = new Set<PromptStageKey>(['pm', 'design', 'dev', 'qa']);

export function parseProjectStagePrompts(
  stagePromptsJson?: string | null,
  legacyUiComponentContext?: string | null
): ProjectStagePrompts {
  let parsed: Record<string, unknown> = {};
  if (stagePromptsJson) {
    try {
      const obj = JSON.parse(stagePromptsJson);
      if (obj && typeof obj === 'object') {
        parsed = obj as Record<string, unknown>;
      }
    } catch {
      parsed = {};
    }
  }

  const pm = typeof parsed.pm === 'string' ? parsed.pm.trim() : '';
  const designRaw = typeof parsed.design === 'string' ? parsed.design.trim() : '';
  const design = designRaw || (legacyUiComponentContext || '').trim();
  const dev = typeof parsed.dev === 'string' ? parsed.dev.trim() : '';
  const qa = typeof parsed.qa === 'string' ? parsed.qa.trim() : '';

  return { pm, design, dev, qa };
}

/**
 * Ensures older SQLite databases have projects.stage_prompts_json and backfills
 * legacy ui_component_context into stage_prompts_json.design without dropping columns.
 */
export async function ensureStagePromptsColumn(db: DbAdapter): Promise<void> {
  const cols = await db.all<{ name: string }>('PRAGMA table_info(projects)');
  if (!cols.some((c) => c.name === 'stage_prompts_json')) {
    await db.exec("ALTER TABLE projects ADD COLUMN stage_prompts_json TEXT NOT NULL DEFAULT '{}'");
    const rows = await db.all<{ id: string; ui_component_context: string }>(
      "SELECT id, ui_component_context FROM projects WHERE trim(COALESCE(ui_component_context, '')) != ''"
    );
    for (const row of rows) {
      await db.run('UPDATE projects SET stage_prompts_json = ? WHERE id = ?', [
        JSON.stringify({ pm: '', design: row.ui_component_context.trim(), dev: '', qa: '' }),
        row.id,
      ]);
    }
  }
}
