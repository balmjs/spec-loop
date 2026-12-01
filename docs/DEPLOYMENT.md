# SpecLoop Deployment Guide

English | [简体中文](DEPLOYMENT.zh-CN.md)

> Applies to: `SpecLoop v1.0+`  
> Stack: BalmJS 6 + Vue 3 + Hono dual-runtime (Cloudflare Workers / Docker / Node.js)

This guide documents verified deployment workflows for SpecLoop. **Option 1 (Cloudflare Workers + D1 + R2)** has been verified end-to-end; Docker Compose and Source + PM2 sections will be added once verified.

---

## Table of Contents

1. [Prerequisites: Passwordless Auth Email (Resend) & LLM Gateway (`LLM_*`)](#1-prerequisites-passwordless-auth-email-resend--llm-gateway)
2. [Option 1: Cloudflare Workers + D1 + R2 (Verified)](#2-option-1-cloudflare-workers--d1--r2)
3. [Option 2: Docker Compose Self-Hosting (Coming Soon)](#3-option-2-docker-compose-self-hosting-coming-soon)
4. [Option 3: Source Clone + PM2 (Coming Soon)](#4-option-3-source-clone--pm2-coming-soon)

---

## 1. Prerequisites: Passwordless Auth Email & LLM Gateway

### 1.1 Configure Resend for Passwordless Login

SpecLoop uses passwordless login (6-digit OTP / Magic Link). Workflow notifications are handled via in-app inbox and IM webhooks, so email is only sent during login:

1. Sign up / log in at [Resend](https://resend.com) (free tier: 3,000 emails/month, 100 emails/day).
2. Go to **API Keys -> Create API Key** to generate a `re_...` key for `RESEND_API_KEY`.
3. Configure your sender address:
   - **Production / Custom Domain**: Go to **Domains -> Add Domain**, add a subdomain (e.g., `auth.example.com`), complete SPF/DKIM DNS verification, and set `AUTH_EMAIL_FROM` to `SpecLoop <noreply@auth.example.com>`.
   - **Quick Smoke Test**: You can use Resend's sandbox sender `SpecLoop <onboarding@resend.dev>`, which only delivers to the email address registered with your Resend account.

### 1.2 Configure an OpenAI-Compatible LLM Gateway (`LLM_*`)

SpecLoop connects to any public or private model provider via standard OpenAI-compatible endpoints (`/chat/completions` and optional `/models`):

- `LLM_BASE_URL` (Required): Base API URL without trailing `/chat/completions` (e.g., `https://api.openai.com/v1`, `https://api.deepseek.com/v1`, `https://openrouter.ai/api/v1`).
- `LLM_API_KEY` (Conditionally required): API key for the gateway.
- `LLM_DEFAULT_MODEL` (Recommended): Default model ID (e.g., `gpt-4o-mini`, `deepseek-chat`; use a vision-capable multimodal model for Stage 2 design audits).
- `LLM_MODELS` (Optional): Comma-separated model allowlist. When omitted, the backend auto-discovers models via `GET {LLM_BASE_URL}/models`.

---

## 2. Option 1: Cloudflare Workers + D1 + R2

### 2.1 Architecture & Prerequisites

- **Architecture**: Single-origin **Cloudflare Workers with Static Assets**. The BalmJS 6 build (`./dist`) and Hono backend (`/api/*`, `/uploads/*`) run on the same origin—zero CORS issues and HttpOnly cookies work out of the box.
- **Local Tooling**: Node.js `>= 22`, `pnpm >= 9`.
- **Cloudflare Account Setup**: Open the Cloudflare Dashboard, go to **R2 Object Storage**, and click **Enable R2** once (no charge within free tier; `wrangler r2 bucket create` will fail until R2 is enabled).

### 2.2 Step-by-Step Deployment

#### Step 1: Clone the Repository, Install Dependencies & Authenticate Wrangler

```bash
git clone https://github.com/balmjs/spec-loop.git
cd spec-loop
pnpm install --frozen-lockfile
npx wrangler login
```

> If you are testing from a public fork, create a local-only branch (e.g., `git checkout -b local/cf-deploy`) and do not push `wrangler.toml` changes containing your real `database_id`, email, or domain.

#### Step 2: Create D1 Database & R2 Bucket

```bash
# 1. Create D1 database (note the database_id printed in the output)
npx wrangler d1 create specloop-db

# 2. Create R2 bucket (requires R2 to be enabled in the Dashboard first)
npx wrangler r2 bucket create specloop-assets
```

#### Step 3: Update `wrangler.toml`

Edit the following fields in [`wrangler.toml`](../wrangler.toml) (leave the rest as defaults):

```toml
[[d1_databases]]
binding = "DB"
database_name = "specloop-db"
database_id = "<replace-with-database_id-from-step-2>"

[vars]
NODE_ENV = "production"
RUNTIME = "cloudflare"
# Must match your live URL; if using *.workers.dev first, backfill the assigned URL after Step 6 and re-deploy
APP_BASE_URL = "https://specloop.example.com"
AUTH_EMAIL_FROM = "SpecLoop <noreply@auth.example.com>"
AUTH_ALLOWED_EMAILS = "*"
ADMIN_GRANTS = "admin@example.com"
LLM_BASE_URL = "https://api.openai.com/v1"
LLM_DEFAULT_MODEL = "gpt-4o-mini"
# LLM_MODELS = "gpt-4o-mini,gpt-4o"
```

- `AUTH_ALLOWED_EMAILS`: Keep `"*"` for open trials, or restrict by comma-separated emails/domain suffixes (e.g., `"admin@example.com,@example.com"`).
- `ADMIN_GRANTS`: Email address(es) granted `/admin` access.

#### Step 4: Initialize Remote D1 Schema

```bash
npx wrangler d1 execute specloop-db --remote --file=./server/db/schema.sql
```

> For a fresh D1 database, running `schema.sql` alone is sufficient—do not re-run `migrations/`.

#### Step 5: Set Encrypted Secrets

Run each command and paste the corresponding secret when prompted:

```bash
# JWT secret for HttpOnly cookies and PageSpec PATs
openssl rand -hex 32 | npx wrangler secret put AUTH_JWT_SECRET

# Resend API key
npx wrangler secret put RESEND_API_KEY

# LLM gateway API key
npx wrangler secret put LLM_API_KEY
```

Optional: to pin the global inbound Release Webhook secret via environment instead of auto-generating in DB:

```bash
openssl rand -hex 24 | npx wrangler secret put GLOBAL_RELEASE_WEBHOOK_SECRET
```

#### Step 6: Build Static Assets & Deploy Worker

```bash
pnpm cf:deploy
```

This runs `pnpm lint:style && pnpm lint:clean && pnpm build:web && wrangler deploy` and prints your live URL (e.g., `https://spec-loop.<your-subdomain>.workers.dev`).

> **Note**: If you are using the default `*.workers.dev` URL and used a placeholder for `APP_BASE_URL` in Step 3, update `APP_BASE_URL` in `wrangler.toml` with the actual `https://...workers.dev` URL printed in Step 6, then run `npx wrangler deploy` once more.

#### Step 7: Custom Domain (Optional) & Smoke Verification

1. **Custom Domain (Optional)**: In **Cloudflare Dashboard -> Workers & Pages -> `spec-loop` -> Settings -> Domains & Routes**, add your domain (e.g., `specloop.example.com`) and ensure `APP_BASE_URL` in `wrangler.toml` matches it.
2. **Health Check**:
   ```bash
   curl -fsS https://<your-live-domain>/api/v1/health
   # Expected: {"ok":true,"service":"spec-loop","runtime":"cloudflare","timestamp":"..."}
   ```
3. **Functional Smoke Test**:
   - Open `https://<your-live-domain>` and test passwordless login (6-digit OTP / Magic Link) with your `ADMIN_GRANTS` email.
   - Verify `/admin` access and LLM model auto-discovery (`/api/v1/llm/models`).
   - Create a project and upload a design image to verify R2 writes and `/uploads/*` reads.

---

## 3. Option 2: Docker Compose Self-Hosting (Coming Soon)

> Full verified steps will be added after end-to-end testing.

---

## 4. Option 3: Source Clone + PM2 (Coming Soon)

> Full verified steps will be added after end-to-end testing.
