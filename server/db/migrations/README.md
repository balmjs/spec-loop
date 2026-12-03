# SpecLoop Database Migrations (`server/db/migrations/`)

## Release-to-Migration Index

| Migration File | Upgrade Range | Summary | Runtime Auto Self-Heal |
| :--- | :--- | :--- | :--- |
| `../schema.sql` | **Fresh install (any version)** | Complete baseline schema (all tables, columns & indexes). **Do not** re-run `migrations/` after `schema.sql`. | `bootstrapNodeServices()` / `pnpm db:migrate` |
| `001_add_design_asset_vision_audit.sql` | Pre-`v1.0.0` → `v1.0.0` | Per-artboard multimodal vision audit columns on `task_design_assets` | `ensureDesignAssetAuditColumns()` |
| `002_enhance_notifications.sql` | `v1.0.0` → `v1.1.0` | Notification `category`, `meta_json`, `updated_at`, and composite inbox index | `ensureNotificationColumns()` / `withNotificationSchemaHeal()` |
| `003_user_directory.sql` | `v1.1.0` → `v1.2.0` | User directory columns (`department`, `default_roles_json`, `is_disabled`, `disabled_at`) | `ensureUserDirectoryColumns()` / `withUserDirectorySchemaHeal()` |
| `004_workflow_closed_loop.sql` | `v1.2.0` → `v1.3.0` | Workflow closed-loop columns, `task_comments`, `projects.deploy_trigger_json`, and Stage 5 release readiness/trigger audit columns | `ensureWorkflowUpgradeSchema()` + `ensureReleaseAutomationSchema()` |

## How Upgrades Work

- **Docker Compose / Node.js SQLite (`systemd`)**: `server/node-entry.ts` and `pnpm db:migrate` run `schema.sql` (`CREATE TABLE IF NOT EXISTS`) plus every idempotent `ensure*()` column check automatically on startup. No manual SQL execution is needed.
- **Cloudflare Workers + D1**: Apply **only** the new additive migration files added since your previously deployed version, in numerical order, before running `pnpm cf:deploy`:
  ```bash
  npx wrangler d1 execute specloop-db --remote --file=./server/db/migrations/004_workflow_closed_loop.sql
  pnpm cf:deploy
  ```
  > Never re-run a migration file that was already applied on the same D1 database (`ALTER TABLE ... ADD COLUMN` fails on duplicate columns).

## Naming & Immutability Rules

1. **Monotonic zero-padded numeric prefix (`NNN_<slug>.sql`)**: Always sort by strictly increasing sequence numbers (`001`, `002`, `003`, `004`, ...). Never encode SemVer numbers as the prefix (e.g. `100_`, `110_`), because lexicographical sorting breaks once a minor/patch version reaches two digits (`"1100_" < "120_"`).
2. **Immutable once released**: Never rename or retroactively edit a migration file that has already shipped in a public release. Add the next sequential file (`005_...`) for future schema changes.
3. **Dual-runtime parity**: Every column added in `server/db/migrations/NNN_*.sql` must also exist in `server/db/schema.sql` and have an idempotent `PRAGMA table_info` + `ALTER TABLE` guard wired into `server/node-entry.ts`, `server/db/migrate.ts`, and `server/worker-entry.ts`.
