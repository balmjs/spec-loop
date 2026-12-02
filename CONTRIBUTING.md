# Contributing to SpecLoop

Thanks for helping improve **SpecLoop**. Keep pull requests focused, well-tested, and aligned with the repository rules below so reviews stay fast.

## Local Development Setup

**Prerequisites**: Node.js `>= 20` (`22` recommended) and `pnpm >= 9`.

```bash
git clone https://github.com/balmjs/spec-loop.git
cd spec-loop
pnpm install
cp .env.example .env
pnpm db:migrate
pnpm dev
```

- Web UI (BalmJS 6): `http://localhost:8080`
- API Server (Hono): `http://localhost:3000`
- Leave `RESEND_API_KEY` and `SMTP_HOST` empty locally to receive 6-digit login OTPs directly in the API terminal (`MAIL_PROVIDER=console`).

## Architecture Guardrails (Hard Rules)

Every PR is checked against these invariants:

1. **Zero `<style>` blocks in `.vue` files**: Manage all styles in `src/styles/*.scss` using `.sl-` BEM classes. Verified automatically by `pnpm lint:style`.
2. **BalmJS 6 only**: Do not introduce Vite, webpack, or alternate frontend bundlers.
3. **Dual-Runtime Workers-Pure Core**:
   - Never import Node-only built-ins (`node:fs`, `node:path`, `node:crypto`, `better-sqlite3`, `nodemailer`, etc.) inside `server/routes/`, `server/services/`, `server/ai/`, or `server/worker-entry.ts`.
   - Runtime-specific code belongs strictly in `server/adapters/` and `server/node-entry.ts`.
   - Keep `spec-loop` 100% pure open-source core (`pnpm lint:clean`); environment-specific extensions must integrate via the neutral `SpecLoopPlugin` SPI (`server/plugin/`, `src/scripts/plugin/`).
4. **Bilingual UI Parity (`en` & `zh-CN`)**: Add matching English and Simplified Chinese strings in `src/scripts/utils/i18n.ts` (and `src/scripts/utils/notification-format.ts` when adding notification copy) for any user-visible UI change.
5. **Additive Database Migrations**: Any SQLite / D1 schema change must:
   - Update `server/db/schema.sql` for fresh installs,
   - Add an incremental SQL script under `server/db/migrations/NNN_<description>.sql` for existing Cloudflare D1 deployments, and
   - Include an idempotent startup/self-heal helper wired into `server/db/migrate.ts` & `server/node-entry.ts` (and zero-overhead fallback for Workers where applicable).

## Commit Convention

Use [Conventional Commits](https://www.conventionalcommits.org/):

- `feat(scope): ...` — backward-compatible feature additions
- `fix(scope): ...` — bug fixes and security hardening
- `docs: ...` — documentation updates
- `refactor(scope): ...` — internal restructuring without behavior change
- `test(scope): ...` — adding or improving tests
- `chore(scope): ...` — tooling, CI, or release housekeeping

## Mandatory Pre-PR Verification Gate

Run and pass all checks locally before opening a pull request:

```bash
pnpm lint:style && pnpm lint:clean && pnpm typecheck && pnpm test && pnpm build
```

- Add or update Vitest coverage under `tests/` for new server logic, security rules, or utility edge cases.
- Update `docs/DEPLOYMENT.md` & `docs/DEPLOYMENT.zh-CN.md` if you add or change environment variables or migration steps.

## Reporting Security Issues

Please do **not** open public GitHub Issues for undisclosed security vulnerabilities (auth bypass, SSRF, XSS, RCE, or secret exposure). Use GitHub's **Report a vulnerability** (Private Security Advisory) on this repository instead.
