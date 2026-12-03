# Changelog

All notable changes to **SpecLoop** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.3.0] - 2026-12-03

### Upgrade Notes

- **Docker Compose / Linux `systemd` (Node.js SQLite)**: Automatic schema upgrade on startup via `ensureWorkflowUpgradeSchema()` and `ensureReleaseAutomationSchema()`. Pull the new image or rebuild and restart normally.
- **Cloudflare Workers + D1**: Apply the additive workflow closed-loop & Stage 5 release automation migration **before** deploying the new Worker bundle for a zero-downtime rollout:
  ```bash
  npx wrangler d1 execute specloop-db --remote --file=./server/db/migrations/004_workflow_closed_loop.sql
  pnpm cf:deploy
  ```
  *(This release also includes a zero-overhead lazy self-healing fallback via `ensureWorkflowUpgradeSchema()` and `ensureReleaseAutomationSchema()` if an existing D1 database encounters a pre-migration table, though proactive execution remains recommended.)*

### Added

- **Strict State-Machine Guards & Compliance Gates (`server/services/workflow-guard.ts`)**:
  - Enforces valid finite-state transitions via `assertStageTransition()` across `finalize_prd`, `design_ready`, `submit_qa`, `approve_release`, `confirm_released`, and structured rejection loops (`reject_to_pm`, `reject_to_design`, `reject_to_dev`).
  - Blocks skipping mandatory gates (`design_review` unless `skip_design = 1`), mutating `released` tasks, or advancing tasks in `on_hold` / `cancelled` / `rolled_back` lifecycle states.
  - Enforces `before_deploy` SQL/config attachment checks before QA release approval and enforces Compliance role separation across asset mutations, QA generation/checks, and stage transitions.
  - Added optimistic concurrency checks (`expectedUpdatedAt`) on task updates and transitions.
- **Lifecycle Controls, Stage Assignees, Regression Rounds & Task Activity Drawer**:
  - Added task `task_type` (`feature` / `bugfix` / `hotfix`), `priority` (`P0` / `P1` / `P2`), `lifecycle_status` (`active` / `on_hold` / `cancelled` / `rolled_back`) with `POST /api/v1/tasks/:id/lifecycle`, post-release verification (`POST /api/v1/tasks/:id/verify-release`), and `qa_round` regression counter tracking.
  - Added optional stage-specific assignees (`pm_email`, `designer_email`, `qa_email` alongside `dev_email`) with targeted RACI notification routing when assignees are set.
  - Added task comments with `@mention` routing (`POST /api/v1/tasks/:id/comments`, `DELETE /api/v1/tasks/:id/comments/:commentId`) in `task_comments`, plus the unified `TaskActivityDrawer.vue` combining Comments, Audit Timeline, and Revision Diff inspection (`GET /api/v1/tasks/:id/revisions/:revId`).
  - Added `pr_url` tracking on `task_repos` and `skipped` status support for QA checklist items.
  - Added database migration [`server/db/migrations/004_workflow_closed_loop.sql`](./server/db/migrations/004_workflow_closed_loop.sql) (plus [`server/db/migrations/README.md`](./server/db/migrations/README.md) version index) and idempotent `ensureWorkflowUpgradeSchema()` / `ensureReleaseAutomationSchema()`.
- **Stage 5 Release Branch Readiness Gate & Outbound Auto-Release Deploy Trigger (`server/services/deploy-trigger.ts`, `ReleaseAutomationHub.vue`)**:
  - Upgraded Stage 5 (`5. Auto Release`) to a 4-step workflow: `QA Gate -> Dev Release Branch Ready -> 2-Step Final Launch Confirmation -> Live Callback`.
  - Added `POST /api/v1/tasks/:id/release-branch-ready` supporting single-repo and multi-repo target release branch readiness tracking (`approved_waiting_push -> branch_ready -> deploying -> released`) with automatic `release_branch_ready` in-app & IM notifications to PM and QA once all bound repos are ready.
  - Added project-level adaptive **Outbound Auto-Release Deploy Trigger** (`projects.deploy_trigger_json`, redacted for non-owners, SSRF-protected via `ALLOW_PRIVATE_WEBHOOKS`) in Project Settings with non-destructive connectivity testing (`POST /api/v1/projects/:projectId/deploy-trigger/test`), natively supporting **Generic Deploy Webhook** (POST JSON + `X-SpecLoop-Signature-256` HMAC-SHA256 + Bearer/custom header), **GitLab Pipeline Trigger API**, **GitHub Actions `workflow_dispatch`**, and **GitHub Actions `repository_dispatch`**.
  - Added `POST /api/v1/tasks/:id/trigger-release` behind a native `<dialog>` 2-step confirmation modal with Compliance role/readiness enforcement (DEV marks branch ready; PM / QA / Owner confirms final launch), `before_deploy` attachment gating, isolated-workspace outbound blocking, dual-mode completion (immediate sync `{"status":"deployed"}` or async `deploying` awaiting inbound `/api/v1/webhooks/release/...` callback), and persisted trigger error retry.
  - Added bilingual Webhook Integrations & Stage 5 Auto-Release guides ([`docs/WEBHOOKS.md`](./docs/WEBHOOKS.md) & [`docs/WEBHOOKS.zh-CN.md`](./docs/WEBHOOKS.zh-CN.md)) linked from README and Project Settings.
- **Terminal Spec Pull CLI & Read-Only MCP Server**:
  - Added zero-dependency `pnpm pull` ([`scripts/specloop-pull.mjs`](./scripts/specloop-pull.mjs)) to fetch `specs/{prd,design,api,qa}`, `dev-guidelines.md`, and QA failure bundles straight to disk via PAT (`slp_*`).
  - Added zero-dependency stdio MCP server `pnpm mcp` ([`scripts/specloop-mcp.mjs`](./scripts/specloop-mcp.mjs)) exposing `specloop_list_tasks`, `specloop_get_task_specs`, `specloop_get_qa_failures`, and `specloop_pull_task_to_disk` for Claude Code, Cursor, Codex, and Antigravity.
- **Admin Console Version Visibility & On-Demand Update Check (`server/version.ts`, `src/scripts/utils/version-check.ts`)**:
  - Exposed running `SpecLoop` SemVer, edition, optional plugin version, and CI-injected build metadata (`SPECLOOP_COMMIT_SHA`, `SPECLOOP_BUILD_DATE`) strictly to system admins via `GET /api/v1/admin/overview` (`status.app`) and Node startup logs while keeping public `/api/v1/health` version-free.
  - Added zero-auto-egress manual **"Check for updates"** directly from the browser against GitHub Releases (with stable SemVer tag fallback, 3-state `up_to_date` / `update_available` / `ahead` comparison, offline/rate-limit degradation, and runtime-aware Docker Compose / Cloudflare D1 upgrade hints).
  - Extended `SpecLoopServerPlugin` SPI with optional `version`, `editionLabel`, and `getReleaseMeta()` hooks, plus Docker multi-arch CI build-arg injection and a Vitest Single-Source-of-Truth guard across `package.json`, `server/version.ts`, and `scripts/specloop-mcp.mjs`.

### Changed

- Upgraded `GET /api/v1/tasks/:id/specs-payload` and `GET /api/v1/tasks/:id/qa-failures-payload` to support direct terminal/MCP consumption alongside ZIP export.
- Enhanced Stage 1–5 workspace components (`TaskBoardView.vue`, `TaskWorkspaceView.vue`, `DesignAssetHub.vue`, `DevContextBridge.vue`, `QaInteractiveTestList.vue`, `ReleaseAutomationHub.vue`) with lifecycle/priority/type badges, rejection dialogs, targeted assignee pickers, mid-flight PRD update notifications, and Stage 3 SSH `git@` repo binding + auto-bind on `Submit to QA`.

### Fixed

- Fixed the zero-project empty state on `TaskBoardView.vue` showing an actionable `Create First Task` button when no workspace existed yet; now renders a dedicated no-project state with `Create First Project` for users with `canCreateProject` (and an invite-required message otherwise).

## [1.2.0] - 2026-12-01

### Upgrade Notes

- **Docker Compose / Linux `systemd` (Node.js SQLite)**: Automatic schema upgrade on startup via `ensureUserDirectoryColumns()`. Pull the new image or rebuild and restart normally.
- **Cloudflare Workers + D1**: Apply the additive user directory migration **before** deploying the new Worker bundle for a zero-downtime rollout:
  ```bash
  npx wrangler d1 execute specloop-db --remote --file=./server/db/migrations/003_user_directory.sql
  pnpm cf:deploy
  ```
  *(This release also includes a zero-overhead lazy self-healing fallback via `withUserDirectorySchemaHeal()` if an existing D1 database is upgraded before running the SQL file, though proactive execution remains recommended.)*
- **Admin API Change**: The legacy `POST /api/v1/admin/allowlist` endpoint and its inline Admin Console form have been removed and replaced by the full `/api/v1/admin/users/*` directory API.

### Added

- **Standalone User Directory & Bulk Roster Import (`/users`)**:
  - Dedicated top-level User Management console (desktop topbar + mobile drawer, system admin only) with clickable summary KPIs, multi-dimensional filters (search, department, member type, default role, status), responsive container-query table/cards, pagination, and native `<dialog>` workflows.
  - Extended `users` schema (`department`, `default_roles_json`, `is_disabled`, `disabled_at`) with D1 migration [`server/db/migrations/003_user_directory.sql`](./server/db/migrations/003_user_directory.sql) and zero-overhead lazy self-healing.
  - Zero-dependency RFC 4180 CSV/TSV roster import & export engine (`server/services/user-directory-service.ts`): UTF-8 BOM template download (Excel-safe), `.csv`/`.tsv` upload + direct Excel/WPS/Feishu spreadsheet copy-paste, bilingual & headerless auto-detection, 500-row batch cap, two-step validation preview (`skip` vs `update_non_empty` conflict modes), formula-injection-safe CSV export, and `SYSTEM` audit logging.
- **Two-Tier Admin Governance (`ADMIN_GRANTS` Root vs UI Sub-Admins) & Instant Revocation**:
  - Real-time DB capability & status sync in `auth-guard` so disabling an account or revoking admin rights takes effect immediately across Cookie JWTs and PageSpec PATs; disabling also purges active `api_tokens` and open `auth_challenges`.
  - **Deny-Wins** login access: disabled users are unconditionally blocked even if matching `AUTH_ALLOWED_EMAILS` or `project_members`.
  - Strict root-admin protection (`isEnvAdmin`): `ADMIN_GRANTS` accounts are `ENV LOCKED` (cannot be disabled, demoted, deleted, or overwritten by CSV). Non-root UI-created admins cannot grant/revoke System Admin privileges, touch root or peer admins, or rotate the global release webhook secret.
  - Safe hard-delete restricted strictly to mistyped/unused accounts that have never logged in and belong to zero projects.
- **Directory-Only Login Baseline**:
  - `AUTH_ALLOWED_EMAILS=none` (or explicit empty string) now disables the wildcard allowlist baseline so only directory members, `ADMIN_GRANTS`, and invited project collaborators can sign in (leaving the variable unset preserves `*` for backward compatibility).
- **Neutral Plugin SPI Extension**:
  - Added `filterManagedUsers` and `beforeUserDirectoryMutation` (including `activeSeatDelta`) hooks to `SpecLoopServerPlugin` for directory isolation and external seat/policy enforcement.

### Changed

- Replaced the legacy "Dynamically Allowlist User Email" card in `/admin` (`AdminSettingsView.vue`) with a live **User Directory Overview** summary card linking directly to `/users`.
- Upgraded `GET /api/v1/users/search` and `MemberEmailAutocomplete` to exclude disabled accounts, search and display user `department`, and prioritize directory `defaultRoles` over historical project roles and display-name heuristics.

### Removed

- Removed legacy `POST /api/v1/admin/allowlist` route and its inline form in `/admin`.

## [1.1.0] - 2026-12-01

### Upgrade Notes

- **Docker Compose / Linux `systemd` (Node.js SQLite)**: Automatic migration on startup via `ensureNotificationColumns()`. Pull the new image or rebuild and restart normally.
- **Cloudflare Workers + D1**: Apply the additive notification migration **before** deploying the new Worker bundle for a zero-downtime rollout:
  ```bash
  npx wrangler d1 execute specloop-db --remote --file=./server/db/migrations/002_enhance_notifications.sql
  pnpm cf:deploy
  ```
  *(This release also adds a zero-overhead lazy self-healing fallback if an existing D1 database is upgraded before running the SQL file, though proactive execution remains recommended.)*

### Added

- **RACI `action` / `fyi` Workflow Notification Engine & `/notifications` Inbox**:
  - Dedicated `/notifications` inbox view with `All` / `Unread` / `Action` / `FYI` tabs, project & event filters, cursor pagination, per-category mark-all-read, read/unread toggle, and read cleanup.
  - Role-routed RACI delivery with global actor self-suppression, 5-minute QA rejection coalescing, and lazy retention pruning (30-day read TTL, 90-day unread TTL, 500-item per-user cap).
  - Bilingual (`en` / `zh-CN`) structured notification rendering (`meta_json`) with graceful fallback for legacy notification rows.
  - Database migration [`server/db/migrations/002_enhance_notifications.sql`](./server/db/migrations/002_enhance_notifications.sql) (`category`, `meta_json`, `updated_at`, and composite inbox index) plus zero-overhead D1 lazy self-healing.
- **Full Mobile & Narrow-Viewport Responsive Overhaul**:
  - Viewport zoom lock, slide-out navigation drawer, mobile bottom sheets, `ImageLightboxDialog`, backdrop/Escape dialog dismissal helpers, and Stage 1–5 responsive workspace layouts.
  - Compact 2-row Markdown toolbar for narrow viewports in `MarkdownToolbarEditor`.
- **Deployment & Contributor Documentation**:
  - Rewritten bilingual deployment guides ([`docs/DEPLOYMENT.md`](./docs/DEPLOYMENT.md) / [`docs/DEPLOYMENT.zh-CN.md`](./docs/DEPLOYMENT.zh-CN.md)) prioritizing GHCR prebuilt images, adding a Linux `systemd` deployment option, documenting Cloudflare D1 upgrades, standardizing `/opt/spec-loop`, and cataloging all 27 environment variables.
  - Added [`CHANGELOG.md`](./CHANGELOG.md), [`CONTRIBUTING.md`](./CONTRIBUTING.md), and a GitHub PR checklist template.

### Changed

- Updated `NotificationBell` popover to highlight `Action` vs `FYI` unread counts and link directly into `/notifications`.
- Improved Stage 1–5 mobile ergonomics across PRD editing, design artboard inspection, multi-repo dev handoff, QA test execution, and release attachments.

## [1.0.0] - 2026-12-01

### Added

- Initial open-source MIT release of **SpecLoop** Community Edition.
- End-to-end 5-stage AI delivery workflow (Stage 1 PM PRD Studio -> Stage 2 Design Readiness & Multimodal Vision Audit -> Stage 3 Dev Spec Sync & Multi-Repo Handoff -> Stage 4 AI QA Checklist Gate -> Stage 5 Release Automation & Dual-Tier Inbound Webhooks).
- Dual-runtime architecture running on **Cloudflare Workers + D1 + R2** and **Docker / Node.js + SQLite**, built with **BalmJS 6**, **Vue 3**, and **Hono**.
- Agile & Compliance per-project role governance, passwordless OTP/Magic Link authentication (Resend / SMTP / console fallback), vendor-neutral OpenAI-compatible LLM router with PII masking, 7-platform outbound IM bots, and neutral `SpecLoopPlugin` SPI.
- Official GHCR multi-arch (`linux/amd64`, `linux/arm64`) Docker publish workflow.

[Unreleased]: https://github.com/balmjs/spec-loop/compare/v1.3.0...HEAD
[1.3.0]: https://github.com/balmjs/spec-loop/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/balmjs/spec-loop/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/balmjs/spec-loop/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/balmjs/spec-loop/releases/tag/v1.0.0
