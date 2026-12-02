<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/specloop-wordmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/specloop-wordmark-light.svg" />
    <img alt="SpecLoop" src="./docs/assets/specloop-wordmark-light.svg" height="52" />
  </picture>
</p>

<p align="center">
  <b>End-to-End Spec-Driven AI Delivery Platform (PM · UI · DEV · QA · Auto-Release)</b><br />
  <sub>English | <a href="README.zh-CN.md">简体中文</a> · <a href="https://spec.balmjs.com">Official Portal & Docs</a> · <a href="https://loop.balmjs.com">Live Sandbox</a></sub>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
  <a href="https://balmjs.com/"><img src="https://img.shields.io/badge/Bundler-BalmJS_6-2196f3.svg" alt="BalmJS 6" /></a>
  <a href="https://spec.balmjs.com"><img src="https://img.shields.io/badge/Companion-PageSpec-6366f1.svg" alt="PageSpec" /></a>
</p>

---

**SpecLoop** closes the collaboration gap across Product, Design, Engineering, QA, and Release in AI-assisted software teams. Powered by **BalmJS 6**, **Vue 3**, and a dual-runtime **Hono** backend, the exact same codebase runs at zero server cost on **Cloudflare Workers + D1 + R2** or fully self-hosted inside corporate intranets via **Docker / Node.js + SQLite**.

## Key Capabilities

- **5-Stage Closed-Loop Workflow**:
  1. **Stage 1 · Product Spec (PM)**: Streaming AI Markdown PRD synthesis with interactive gap-probing cards and `@` design asset references.
  2. **Stage 2 · Design Readiness (UI)**: Dual-track design asset hub—1-click bidirectional sync from mainstream design platforms (Figma, Zeplin, Sketch, MasterGo, Lanhu, Mockplus, Pixso) via [**PageSpec**](https://github.com/balmjs/page-spec) OR direct designer uploads (`PNG / JPG / SVG / WebP`)—paired with AI edge-state checklists and multimodal visual inspection.
  3. **Stage 3 · Local Spec Sync & Dev Handoff (DEV)**: Structured `<project-root>/specs/{prd,design,api,qa}` export and multi-repository branch submission (`task_repos`).
  4. **Stage 4 · AI QA Checklist Gate (QA)**: AI-generated interactive test checklist requiring 100% pass verification (with separation-of-duties enforcement in Compliance mode) and 1-click live bug bundle capture via PageSpec.
  5. **Stage 5 · Zero-Black-Box Release**: Real-time in-app & outbound IM notifications (`Slack`, `Discord`, `Telegram`, `Feishu`, `DingTalk`, `WeCom`, `Generic`) plus dual-tier inbound release webhooks (org-wide & per-project) that automatically mark tasks live once all bound repositories deploy.
- **Agile & Compliance Governance**: Switch per project between fast-moving **Agile** mode and strict **Compliance** role-separation mode (DEV cannot self-approve QA).
- **Passwordless Dual-Track Auth & User Directory**: 6-digit OTP + Magic Link email authentication (Resend / intranet SMTP / console fallback) paired with a standalone `/users` company directory supporting CSV / Excel roster bulk import, default functional roles, instant account disable/revocation, and two-tier `ADMIN_GRANTS` root governance.
- **Vendor-Neutral LLM Router**: Connect any OpenAI-compatible gateway (`OpenAI`, `DeepSeek`, `OpenRouter`, `OneAPI`, `Ollama`, `vLLM`) with automatic `/models` discovery and outbound PII masking.

## Quick Start (Local Development)

```bash
# 1. Install dependencies
pnpm install

# 2. Configure local environment (prints 6-digit login OTP in terminal when RESEND_API_KEY is empty)
cp .env.example .env

# 3. Initialize SQLite schema
pnpm db:migrate

# 4. Launch full-stack dev server (BalmJS 6 :8080 + Hono API :3000)
pnpm dev
```

## Production & Self-Hosting Scripts

```bash
pnpm lint:style               # Verify zero <style> blocks inside .vue components
pnpm typecheck                # Strict Vue + Server TypeScript verification
pnpm test                     # Run Vitest unit, security & end-to-end workflow suite
pnpm build                    # BalmJS 6 fingerprinted web build + server compilation
pnpm start                    # Start standalone Node.js production server
docker compose -f docker-compose.ghcr.yml up -d  # Recommended: self-host with official GHCR multi-arch image
docker compose up -d --build                     # Build & self-host from local source
pnpm cf:deploy                                   # Deploy to Cloudflare Workers (Static Assets + D1 + R2)
```

## Documentation & Ecosystem

- **Deployment Guide (Docker / Cloudflare Workers / systemd)**: [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md)
- **Changelog & Upgrade Notes**: [CHANGELOG.md](./CHANGELOG.md)
- **Contributing Guide**: [CONTRIBUTING.md](./CONTRIBUTING.md)
- **Official Website & Full Deployment Guide**: [https://spec.balmjs.com/docs](https://spec.balmjs.com/docs)
- **Interactive Multi-Persona Live Sandbox**: [https://loop.balmjs.com](https://loop.balmjs.com)
- **PageSpec Browser Extension**: [https://github.com/balmjs/page-spec](https://github.com/balmjs/page-spec)

## License

[MIT](./LICENSE) © BalmJS
