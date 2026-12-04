# SpecLoop Deployment Guide

English | [简体中文](DEPLOYMENT.zh-CN.md)

> Applies to: `SpecLoop v1.0+`  
> Stack: BalmJS 6 + Vue 3 + Hono dual-runtime (Docker / Cloudflare Workers / Node.js)

This guide covers the three official deployment options for SpecLoop: **Option 1 (Docker Compose: official GHCR multi-arch image & source build)**, **Option 2 (Cloudflare Workers + D1 + R2)**, and **Option 3 (Source Build + Linux `systemd`)**.

---

## Choosing a Deployment Option

| Option | Best For | Database & Storage | Mail & LLM Support |
| :--- | :--- | :--- | :--- |
| **Option 1: Docker Compose (Recommended)** | **SMB & team production**, cloud VMs, self-hosted servers, corporate intranets | Host `./data` (SQLite WAL + local uploads) | Resend or intranet SMTP; public API or intranet Ollama/vLLM |
| **Option 2: Cloudflare Workers + D1 + R2** | Solo devs & early-stage teams wanting **$0 server cost** | Cloudflare D1 + R2 | Resend HTTPS API + public OpenAI-compatible gateway |
| **Option 3: Source Build + Linux `systemd`** | Restricted Linux VMs where Docker is prohibited | Local `./data` (SQLite WAL + local uploads) | Same as Option 1 |

> **Why Docker Compose is recommended first for teams & SMBs**  
> All SQLite data and design assets stay on your own host under `./data` for straightforward backup and intranet compliance (with support for intranet SMTP, private Ollama/vLLM models, and internal IM webhooks). Using the official multi-arch GHCR image (`linux/amd64` + `linux/arm64`) requires zero Node.js/pnpm toolchain on the server, and upgrades are a single `docker compose pull && docker compose up -d`.

---

## Table of Contents

1. [Prerequisites: Auth Email Delivery & LLM Gateway (`LLM_*`)](#1-prerequisites-auth-email-delivery--llm-gateway)
2. [Option 1: Docker Compose Self-Hosting (Recommended)](#2-option-1-docker-compose-self-hosting-recommended)
3. [Option 2: Cloudflare Workers + D1 + R2](#3-option-2-cloudflare-workers--d1--r2)
4. [Option 3: Source Build + Linux `systemd`](#4-option-3-source-build--linux-systemd)
5. [Environment Variables Reference (`.env.example`)](#5-environment-variables-reference)
6. [Backups & Common Troubleshooting](#6-backups--common-troubleshooting)

---

## 1. Prerequisites: Auth Email Delivery & LLM Gateway

### 1.1 Configure Passwordless Login Email

SpecLoop uses passwordless login (6-digit OTP / Magic Link). Workflow notifications are delivered via the in-app inbox and IM webhooks, so email is only sent during login:

- **Public Internet — Resend (Recommended)** (free tier: 3,000 emails/month, 100 emails/day):
  1. Sign up / log in at [Resend](https://resend.com) and create a `re_...` key under **API Keys -> Create API Key** for `RESEND_API_KEY`.
  2. **Production**: Add a sending subdomain (e.g., `auth.example.com`) under **Domains -> Add Domain**, complete SPF/DKIM DNS verification, and set `AUTH_EMAIL_FROM` to `SpecLoop <noreply@auth.example.com>`.
  3. **Quick Smoke Test**: You may use Resend's sandbox sender `SpecLoop <onboarding@resend.dev>`, which only delivers to the email address registered with your Resend account.
- **Air-Gapped / Corporate Intranet — SMTP (Docker / Node only)**:
  Set `MAIL_PROVIDER=smtp` and configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, and `SMTP_PASS`.

### 1.2 Configure an OpenAI-Compatible LLM Gateway (`LLM_*`)

SpecLoop connects to any public or private model provider via standard OpenAI-compatible endpoints (`/chat/completions` and optional `/models`):

- `LLM_BASE_URL` (Required): Base API URL without trailing `/chat/completions` (e.g., `https://api.openai.com/v1`, `https://api.deepseek.com/v1`, `https://openrouter.ai/api/v1`, or intranet `http://10.0.0.10:11434/v1`).
- `LLM_API_KEY` (Conditionally required): API key for the gateway (leave blank for unauthenticated intranet Ollama / vLLM).
- `LLM_DEFAULT_MODEL` (Recommended): Default model ID (e.g., `gpt-4o-mini`, `deepseek-chat`; choose a vision-capable multimodal model for Stage 2 design audits).
- `LLM_MODELS` (Optional): Comma-separated model allowlist. When omitted, the backend auto-discovers models via `GET {LLM_BASE_URL}/models`.

---

## 2. Option 1: Docker Compose Self-Hosting (Recommended)

Choose **Method A (Recommended)** to pull the official pre-built GHCR image with zero source code, or **Method B** to build locally from source.

### 2.1 Prerequisites

- A Linux server or cloud VM (1 vCPU / 1 GB RAM is sufficient to run; if building from source in Method B, `>= 2 GB` RAM or a 2 GB swap file is recommended).
- Docker and Docker Compose v2 (`docker compose version`).

### 2.2 Method A: Pre-Built Official GHCR Image (Zero Source · Recommended)

The official image `ghcr.io/balmjs/spec-loop:latest` ships multi-arch builds (`linux/amd64` and `linux/arm64`) with no Node.js or build tools required on the host.

> 💡 **Panel Compatibility**: Any Docker Compose-compatible server panel (**1Panel**, **Coolify**, **Portainer**, etc.) can directly import [`docker-compose.ghcr.yml`](../docker-compose.ghcr.yml) alongside your `.env` file.

#### Step 1: Create Service Directory & Set Volume Ownership

> ⚠️ **Required on Linux hosts**: The container runs as non-root user `node` (`uid=1000, gid=1000`). Set ownership of `./data` to `1000:1000` before starting, otherwise SQLite initialization will fail with `EACCES: permission denied` (do not use `chmod 777`).

```bash
mkdir -p /opt/spec-loop/data/uploads
cd /opt/spec-loop
chown -R 1000:1000 ./data
```

*(Adjust the directory path to match your convention, e.g. `/srv/spec-loop` or a dedicated data volume.)*

#### Step 2: Download Compose Template & `.env` Example

```bash
curl -fsSL https://raw.githubusercontent.com/balmjs/spec-loop/main/docker-compose.ghcr.yml -o docker-compose.yml
curl -fsSL https://raw.githubusercontent.com/balmjs/spec-loop/main/.env.example -o .env
```

#### Step 3: Edit `.env`

`docker-compose.yml` pins `NODE_ENV=production`, `RUNTIME=node`, `PORT=3000`, and `DATA_DIR=/app/data` at the container level. Update the following application & security settings in `.env` (for all 27 options including intranet SMTP and private webhooks, see [Section 5: Environment Variables Reference](#5-environment-variables-reference)):

```dotenv
# Must match the exact protocol and domain used in your browser (no trailing slash)
APP_BASE_URL=https://specloop.example.com

# Generate with: openssl rand -hex 32
AUTH_JWT_SECRET=<replace-with-64-char-random-hex>
AUTH_EMAIL_FROM="SpecLoop <noreply@auth.example.com>"
# Comma-separated emails, @domain suffixes, or * for open sign-in
AUTH_ALLOWED_EMAILS=@example.com
# System admin email(s) granted /admin access
ADMIN_GRANTS=admin@example.com

# Mail provider: resend for public internet, smtp for intranet, or console to inspect OTPs in container logs
MAIL_PROVIDER=resend
RESEND_API_KEY=re_xxxxxxxxxxxx

# OpenAI-compatible LLM gateway
LLM_BASE_URL=https://api.openai.com/v1
LLM_API_KEY=sk-xxxxxxxxxxxx
LLM_DEFAULT_MODEL=gpt-4o-mini
```

#### Step 4: Pull Image & Start

```bash
docker compose pull
docker compose up -d
```

#### Step 5: Expose Over HTTPS (Choose One)

`docker-compose.yml` binds strictly to `127.0.0.1:3000:3000` by default. Expose it over HTTPS via either:

- **Cloudflare Tunnel (Zero open firewall ports, automatic HTTPS)**:
  Point your public hostname (e.g., `specloop.example.com`) to `http://127.0.0.1:3000` on the host (or `http://specloop-app:3000` if `cloudflared` shares a Docker network).
- **Nginx / Caddy Reverse Proxy**:
  Terminate TLS and proxy to `http://127.0.0.1:3000` (allow `50m` uploads for high-res design artboards, disable buffering, and raise `proxy_read_timeout` to avoid 504 timeouts during AI vision audits):
  ```nginx
  client_max_body_size 50m;

  location / {
      proxy_pass http://127.0.0.1:3000;
      proxy_http_version 1.1;
      proxy_set_header Host $host;
      proxy_set_header X-Real-IP $remote_addr;
      proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
      proxy_set_header X-Forwarded-Proto $scheme;
      proxy_buffering off;
      proxy_cache off;
      proxy_read_timeout 300s;
  }
  ```

#### Step 6: Smoke Verification & Upgrades

```bash
# 1. Check container health
docker compose ps
curl -fsS http://127.0.0.1:3000/api/v1/health
# Expected: {"ok":true,"service":"spec-loop","runtime":"node","timestamp":"..."}

# 2. Inspect startup logs
docker compose logs --tail=30 specloop
```

Open your `https://` URL in a browser and verify:
1. Passwordless login with your `ADMIN_GRANTS` email and access to `/admin`.
2. Model list discovery via `/api/v1/llm/models`.
3. Create a project and upload a design image; verify `./data/specloop.db` and `./data/uploads/` exist on the host and survive `docker compose restart`.

**Upgrading to a newer release**:

```bash
cd /opt/spec-loop

# Optional: hot-backup SQLite before a major upgrade (requires the `sqlite3` CLI on host)
sqlite3 ./data/specloop.db ".backup './data/specloop.bak-$(date +%F-%H%M).db'"

# Use `&&` (NOT single `&`) so `up -d` runs only after the new image finishes pulling
docker compose pull && docker compose up -d

# Verify the running container version & health
docker exec specloop-app node -p "require('./package.json').version"
curl -fsS http://127.0.0.1:3000/api/v1/health

# Optional: remove old dangling image layers
docker image prune -f
```

> **Automatic SQLite Migration**: On startup, the container idempotently applies `schema.sql` and all incremental column upgrades (`ensure*Columns()` / `ensureWorkflowUpgradeSchema()`), so Docker upgrades require zero manual SQL scripts. If you prefer pinning a release instead of tracking `:latest`, change `image:` in `docker-compose.yml` to a specific tag (e.g., `ghcr.io/balmjs/spec-loop:1.3.0`) before running `docker compose pull && docker compose up -d`.
>
> **CDN / Reverse Proxy Cache Note**: If exposed through Cloudflare Tunnel or a CDN/reverse proxy, make sure HTML responses (`/` / `index.html`) **bypass edge caching** (`Cache-Control` / Cloudflare Cache Rules). A `Cache Everything` rule will keep serving the previous `index.html` (and old hashed JS bundles) even after the container upgrades—run **Purge Everything** in Cloudflare if `curl -I https://<your-domain>/` returns `cf-cache-status: HIT`.

---

### 2.3 Method B: Build Locally from Source (For Custom Forks / Modifications)

```bash
git clone https://github.com/balmjs/spec-loop.git /opt/spec-loop
cd /opt/spec-loop
cp .env.example .env
# Edit .env as described in Step 3 of Method A

mkdir -p ./data/uploads
chown -R 1000:1000 ./data

# If the host has <= 1 GB RAM, add a 2 GB swap file before building better-sqlite3 / BalmJS 6
docker compose up -d --build
```

Verify using the same checks as Method A.

**Upgrading a local source build**:

```bash
cd /opt/spec-loop
git pull                                 # or: git fetch --tags && git checkout v1.3.0
docker compose up -d --build             # rebuilds web + server and auto-migrates SQLite on startup
docker exec specloop-app node -p "require('./package.json').version"
docker image prune -f                    # optional: clean up previous untagged image layers
```

---

## 3. Option 2: Cloudflare Workers + D1 + R2

Ideal for solo developers and early-stage teams looking for **$0 server cost** serverless hosting. Static assets built by BalmJS 6 are served directly from the edge and do not count toward the free 100,000 requests/day Worker quota.

### 3.1 Prerequisites

- Local workstation tooling (Linux / macOS / Windows): Node.js `>= 20` (`22` recommended), `pnpm >= 9`.
- Cloudflare Account setup: Open the Cloudflare Dashboard, go to **R2 Object Storage**, and click **Enable R2** once (no charge within free tier; `wrangler r2 bucket create` will fail until R2 is enabled).

### 3.2 Step-by-Step Deployment

#### Step 1: Clone the Repository, Install Dependencies & Authenticate Wrangler

```bash
git clone https://github.com/balmjs/spec-loop.git
cd spec-loop
pnpm install --frozen-lockfile
npx wrangler login
```

> If you are deploying from a public fork, create a local-only branch (e.g., `git checkout -b local/cf-deploy`) and do not push `wrangler.toml` changes containing your real `database_id`, email, or domain.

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

### 3.3 Upgrading an Existing Cloudflare Workers / D1 Deployment

When upgrading an existing Cloudflare Workers deployment, apply all additive D1 migrations added since your currently deployed version **in numerical order before** deploying the new Worker bundle so the rollout stays zero-downtime:

| Version Jump | Required Remote D1 Migration File(s) |
| :--- | :--- |
| Fresh install (any version) | `server/db/schema.sql` **only** (never re-run `migrations/`) |
| Pre-`v1.0.0` → `v1.0.0` | `001_add_design_asset_vision_audit.sql` |
| `v1.0.0` → `v1.1.0` | `002_enhance_notifications.sql` |
| `v1.1.0` → `v1.2.0` | `003_user_directory.sql` |
| `v1.2.0` → `v1.3.0` | `004_workflow_closed_loop.sql` |
| Multi-version jump (e.g. `v1.0.0` → `v1.3.0`) | Apply every intermediate file sequentially (`002`, `003`, then `004`) |

```bash
# 1. Preserve local wrangler.toml edits, pull the latest release & install deps
git stash push -m "local wrangler.toml" wrangler.toml
git pull
# If deploying from a fork that hasn't synced yet, pull directly from upstream:
# git pull https://github.com/balmjs/spec-loop.git v1.3.0
git stash pop
pnpm install --frozen-lockfile

# 2. Apply ONLY the new additive migrations added since your previous version (always include --remote)
# Example: upgrading from v1.0.0 -> v1.3.0 requires 002, 003, and 004 in order:
npx wrangler d1 execute specloop-db --remote --file=./server/db/migrations/002_enhance_notifications.sql
npx wrangler d1 execute specloop-db --remote --file=./server/db/migrations/003_user_directory.sql
npx wrangler d1 execute specloop-db --remote --file=./server/db/migrations/004_workflow_closed_loop.sql

# 3. Rebuild static assets and deploy Worker
pnpm cf:deploy

# 4. Verify live health (purge Cloudflare cache if you use a Cache Everything rule)
curl -fsS https://<your-live-domain>/api/v1/health
```

> **Important Notes**:
> - **Do not re-run already applied migrations**: SQLite `ALTER TABLE ... ADD COLUMN` fails with a duplicate-column error if that migration was already applied.
> - **Zero-Overhead Self-Healing Fallback**: The notification engine (`v1.1.0+`), user directory (`v1.2.0+`), and workflow closed-loop + Stage 5 deploy trigger upgrade (`v1.3.0+`) include zero-cost lazy schema self-healing if a Workers instance encounters a pre-migration table. Running the SQL migration file(s) proactively before `pnpm cf:deploy` is still recommended for clean auditability and predictable cold starts. See [`server/db/migrations/README.md`](../server/db/migrations/README.md) for the complete version-to-migration index.

---

## 4. Option 3: Source Build + Linux `systemd`

For restricted intranet Linux VMs (Ubuntu / Debian / Rocky / AlmaLinux) where Docker is unavailable. Uses native Linux `systemd` as a single-process supervisor—**zero third-party process manager dependencies**, and avoids accidental multi-process cluster locking (`SQLITE_BUSY`) against SQLite WAL.

### 4.1 Prerequisites

- Node.js `>= 20` (`22` recommended), `pnpm >= 9` (`pnpm@12` recommended), and C++ build tools for compiling `better-sqlite3`:
  ```bash
  # Ubuntu / Debian example
  apt-get update && apt-get install -y build-essential python3 curl git
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
  npm install -g pnpm@12
  ```
- Note the absolute path printed by `which node` (typically `/usr/bin/node`) for the `systemd` unit below.

### 4.2 Clone, Build & Initialize SQLite

```bash
# 1. Create a dedicated non-login system user
id -u specloop >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin specloop

# 2. Clone repository and configure .env (edit APP_BASE_URL, AUTH_*, MAIL_*, LLM_* as in Option 1 Step 3)
git clone https://github.com/balmjs/spec-loop.git /opt/spec-loop
cd /opt/spec-loop
cp .env.example .env
vim .env

# 3. Install dependencies, build web + server, and initialize SQLite schema
pnpm install --frozen-lockfile
pnpm build
pnpm db:migrate

# 4. Prepare data directory and assign ownership
mkdir -p ./data/uploads
chown -R specloop:specloop /opt/spec-loop
```

### 4.3 Configure & Enable `systemd` Service

> `dist-server/node-entry.js` automatically loads `.env` from `WorkingDirectory`, while `Environment=` directives in the unit file take precedence over `.env`—preventing `.env.example`'s `NODE_ENV=development` from leaking into production.

```bash
cat <<'EOF' > /etc/systemd/system/specloop.service
[Unit]
Description=SpecLoop AI Delivery Platform
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=specloop
Group=specloop
WorkingDirectory=/opt/spec-loop
Environment=NODE_ENV=production
Environment=RUNTIME=node
Environment=PORT=3000
Environment=DATA_DIR=/opt/spec-loop/data
ExecStart=/usr/bin/node dist-server/node-entry.js
Restart=on-failure
RestartSec=5
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now specloop
```

### 4.4 Health Check, HTTPS Proxy & Upgrades

```bash
# 1. Inspect service state and logs
systemctl status specloop --no-pager
journalctl -u specloop -n 30 --no-pager

# 2. Verify health endpoint
curl -fsS http://127.0.0.1:3000/api/v1/health
# Expected: {"ok":true,"service":"spec-loop","runtime":"node","timestamp":"..."}
```

- **HTTPS Entry & Firewall**: Use the same HTTPS entry as Option 1 (Cloudflare Tunnel or Nginx / Caddy reverse proxy to `http://127.0.0.1:3000`). Ensure your host firewall **blocks direct public access to port `3000`** so traffic only enters over HTTPS.
- **Upgrading to a newer release**:
  ```bash
  cd /opt/spec-loop

  # Optional: hot-backup SQLite before upgrading (requires the `sqlite3` CLI on host)
  sqlite3 ./data/specloop.db ".backup './data/specloop.bak-$(date +%F-%H%M).db'"

  git pull                                 # or: git fetch --tags && git checkout v1.3.0
  pnpm install --frozen-lockfile
  pnpm build
  pnpm db:migrate                          # idempotently applies schema.sql & all ensure*Columns() checks
  chown -R specloop:specloop /opt/spec-loop
  systemctl restart specloop

  # Verify running version & service health
  node -p "require('./package.json').version"
  systemctl status specloop --no-pager
  curl -fsS http://127.0.0.1:3000/api/v1/health
  ```
  *(If fronted by Cloudflare Tunnel or a CDN with edge caching, ensure `/` and `index.html` bypass cache or purge cache after restart.)*

---

## 5. Environment Variables Reference

The tables below document all 27 configuration variables from [`.env.example`](../.env.example). On Cloudflare Workers, variables marked **Secret** must be stored with `npx wrangler secret put <KEY>` rather than plaintext in `wrangler.toml`.

### 5.1 Core Runtime & Base URL

> `docker-compose.ghcr.yml`, `docker-compose.yml`, and `specloop.service` automatically pin `NODE_ENV`, `RUNTIME`, `PORT`, and `DATA_DIR` for production—you only need to configure `APP_BASE_URL`.

| Variable | Scope | Default | Description |
| :--- | :--- | :--- | :--- |
| `APP_BASE_URL` *(Required)* | All | `http://localhost:8080` | Exact public origin (`https://...`, no trailing slash) used for `Secure` cookies, Magic Links, and Webhook URLs |
| `NODE_ENV` | All | `development` / `production` | Runtime mode (`production` enforces production cookie behavior; auto-pinned in Docker / `systemd`) |
| `RUNTIME` | All | `node` | Runtime adapter: `node` (Docker / `systemd`) or `cloudflare` (Workers + D1 + R2) |
| `PORT` | Docker / `systemd` | `3000` | Internal HTTP port bound by the Node.js server |
| `DATA_DIR` | Docker / `systemd` | `./data` | Persistent directory for `specloop.db` and `uploads/` (locked to `/app/data` in Docker) |

### 5.2 Passwordless Auth, Security & Workspace Policy

| Variable | Scope | Default | Description |
| :--- | :--- | :--- | :--- |
| `AUTH_JWT_SECRET` *(Required · Secret)* | All | Dev fallback | High-entropy 64-char hex (`openssl rand -hex 32`) signing HttpOnly sessions and PageSpec PATs |
| `AUTH_EMAIL_FROM` | All | `SpecLoop <noreply@specloop.local>` | Verified sender identity for OTP / Magic Link emails |
| `AUTH_ALLOWED_EMAILS` | All | `*` | Comma-separated exact emails, `@domain` suffixes, `*`, or `none` / empty string (disables wildcard baseline for strict `/users` directory + project-invite access) |
| `ADMIN_GRANTS` | All | *(empty)* | Comma-separated root administrator email(s) locked via env (`ENV LOCKED`): full `/admin` & `/users` control, cannot be disabled/demoted/deleted in UI |
| `PROJECT_CREATION_POLICY` | All | `members` | `members` (whitelisted members + admins can create projects) or `admins_only` (system admins only) |
| `AUTH_OTP_TTL_SECONDS` | All | `600` | Validity window in seconds for 6-digit login OTPs and Magic Links (min `60`) |
| `AUTH_SESSION_TTL_DAYS` | All | `7` | Persistent login session duration in days (min `1`) |
| `NOTIFICATION_POLL_ENABLED` | All | `false` | Background inbox polling switch (`false` preserves Cloudflare 100k/day quota; on-demand refresh always stays active) |
| `NOTIFICATION_POLL_INTERVAL_SECONDS` | All | `30` | Polling interval in seconds when enabled (clamped `>= 10`; `0` disables) |
| `ALLOW_PRIVATE_WEBHOOKS` | Docker / `systemd` | `false` | Outbound webhook SSRF guard (covers IM bots and Stage 5 Deploy Triggers): blocks private/loopback IPs by default; set `true` only on trusted intranets to reach internal IM bots, `n8n`, or loopback/LAN deploy receivers |
| `GLOBAL_RELEASE_WEBHOOK_SECRET` *(Secret)* | All | *(auto in DB)* | Optional static secret for `/api/v1/webhooks/release/global`; leave blank to auto-generate and rotate from `/admin` |

### 5.3 Login Email Delivery

| Variable | Scope | Default | Description |
| :--- | :--- | :--- | :--- |
| `MAIL_PROVIDER` | All | `auto` | `auto` \| `resend` \| `smtp` (Docker/Node only) \| `console` (prints 6-digit OTP to server logs) |
| `RESEND_API_KEY` *(Secret)* | All | *(empty)* | Resend HTTPS API key (`re_...`) for public internet deployments |
| `SMTP_HOST` | Docker / `systemd` | *(empty)* | Corporate intranet SMTP server hostname (e.g. `smtp.exmail.qq.com`) |
| `SMTP_PORT` | Docker / `systemd` | `465` | SMTP port (`465` for implicit TLS, `587` for STARTTLS) |
| `SMTP_SECURE` | Docker / `systemd` | `true` | `true` for TLS on port `465`, `false` for STARTTLS on port `587` |
| `SMTP_USER` | Docker / `systemd` | *(empty)* | SMTP login username / sender mailbox |
| `SMTP_PASS` *(Secret)* | Docker / `systemd` | *(empty)* | SMTP password or app-specific authorization code |

### 5.4 OpenAI-Compatible LLM Gateway

| Variable | Scope | Default | Description |
| :--- | :--- | :--- | :--- |
| `LLM_BASE_URL` *(Required)* | All | *(empty)* | OpenAI-compatible API base URL without trailing `/chat/completions` (OpenAI, DeepSeek, OpenRouter, Ollama, vLLM, etc.) |
| `LLM_API_KEY` *(Secret)* | All | *(empty)* | Gateway API key (leave empty for unauthenticated intranet Ollama / vLLM) |
| `LLM_DEFAULT_MODEL` | All | *(first discovered)* | Default model ID (pick a vision-capable multimodal model for Stage 2 design audits) |
| `LLM_MODELS` | All | *(auto via `/models`)* | Optional comma-separated model allowlist; overrides `/models` auto-discovery and restricts selectable models |

---

## 6. Backups & Common Troubleshooting

### 6.1 Zero-Downtime SQLite Hot Backup (Docker / `systemd`)

*(Requires the `sqlite3` CLI on the host, e.g. `apt-get install -y sqlite3`.)*

```bash
# Daily 03:00 hot backup with 14-day retention (add to crontab)
0 3 * * * mkdir -p /opt/spec-loop/backups && sqlite3 /opt/spec-loop/data/specloop.db ".backup '/opt/spec-loop/backups/specloop-$(date +\%F).db'" && find /opt/spec-loop/backups -name "*.db" -mtime +14 -delete
```

*(Also back up `./data/uploads/` to preserve uploaded design assets.)*

### 6.2 Common Issues

1. **Login succeeds with OTP, but immediately redirects back to `/login`?**
   - Verify that the protocol in `APP_BASE_URL` matches your browser URL. When `APP_BASE_URL` starts with `https://`, the server sets `Secure` HttpOnly cookies, which browsers discard over plain `http://`.
2. **Startup logs show `EACCES: permission denied` or `SQLITE_CANTOPEN`?**
   - For Docker, ensure `./data` is owned by `1000:1000` (`chown -R 1000:1000 ./data`). For `systemd`, ensure the directory is owned by `specloop:specloop`.
3. **How to test login locally/on an intranet without configuring email?**
   - Set `MAIL_PROVIDER=console` (or leave `RESEND_API_KEY` and `SMTP_HOST` empty), then read the 6-digit OTP printed in `docker compose logs` or `journalctl -u specloop`.
4. **Upgraded Docker / `systemd` / Workers, but the browser still renders the previous version even after a hard refresh?**
   - **Check `&&` vs `&` (Docker)**: `docker compose pull & docker compose up -d` (single `&`) backgrounds `pull` and runs `up -d` immediately against the old cached image. Always use `docker compose pull && docker compose up -d` and verify with `docker exec specloop-app node -p "require('./package.json').version"`.
   - **Check CDN / Cloudflare Edge Cache**: Run `curl -I https://<your-domain>/`. If `cf-cache-status: HIT` appears on HTML, Cloudflare cached the old `index.html` pointing to legacy hashed JS files. Click **Caching -> Configuration -> Purge Everything** and configure your Cache Rules to **Bypass cache** for HTML / `/` while caching only fingerprinted static assets.
   - **Compare origin vs public domain**: Compare `curl -s http://127.0.0.1:3000/ | grep -oE 'src="[^"]+\.js"'` against `curl -s https://<your-domain>/ | grep -oE 'src="[^"]+\.js"'` to verify your Tunnel / reverse proxy / DNS is pointing to the upgraded instance rather than another deployment.
