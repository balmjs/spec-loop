# Changelog

All notable changes to **SpecLoop** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

[Unreleased]: https://github.com/balmjs/spec-loop/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/balmjs/spec-loop/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/balmjs/spec-loop/releases/tag/v1.0.0
