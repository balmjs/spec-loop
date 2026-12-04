# SpecLoop Webhook Integrations Guide

[简体中文](./WEBHOOKS.zh-CN.md) | **English**

SpecLoop connects to chat channels, deployment servers, and CI/CD pipelines through **three independent webhook mechanisms**—all adhering to a **Zero Git Write-Token** architecture (SpecLoop never holds SSH/Git push keys or mutates your source repositories).

---

## 0. Mental Model: Which Webhook Does What?

```text
                ┌───────────────────┐
                │     SpecLoop      │
                └────┬────┬────▲────┘
                     │    │    │
  1) Outbound IM     │    │    │  3) Inbound Release Webhook
  (Stage events)     │    │    │     (Deployment receipt -> "Released")
                     ▼    │    │
            [Chat Groups] │    │
         Slack / Discord  │    │
         Telegram / Feishu│    │
         DingTalk / WeCom │    │
         Generic / n8n    │    │
                          │    │
          2) Outbound Deploy Trigger
          (Stage 5 Final Launch 2-step confirm)
                          ▼    │
               [Your Server / CI Pipeline]
               Generic Webhook Receiver (Linux / macOS / Windows / Coolify / Jenkins)
               GitLab Pipeline Trigger API
               GitHub Actions (workflow_dispatch / repository_dispatch)
```

| Integration | Direction | Where to Configure | Purpose | When to Use |
| :--- | :--- | :--- | :--- | :--- |
| **1. IM Notification Bot** | Outbound (`SpecLoop → Chat`) | Project Settings → Webhook Integrations | Push real-time stage alerts to team channels | Optional; suitable for any collaborative team |
| **2. Outbound Auto-Release Deploy Trigger** | Outbound (`SpecLoop → Server/CI`) | Project Settings → Webhook Integrations | Fire a signed deployment request **only** when Stage 5 Final Launch is confirmed in the 2-step modal | Ideal when you want a human launch gate (`PM / QA / Owner` clicks Release → server/CI updates production) |
| **3. Inbound Release Webhook** | Inbound (`Server/CI/Git → SpecLoop`) | `/admin` (Global Org) or Project Settings (Per-Project) | Receive deployment completion receipts and flip tasks from `ready_to_release` → `released` | Used both as the callback target for #2 (`callbackUrl`) and for push-triggered CI pipelines |

> **Important Anti-Gotcha Rule**: If you enable **#2 Outbound Deploy Trigger** (human-confirmed launch in Stage 5), **do NOT** configure a GitLab/GitHub `Push Hook` pointing directly to **#3 Inbound Release Webhook** on the same branch—otherwise pushing code to `release` will mark the task `released` immediately before PM/QA clicks the final launch button. Let your deploy receiver or CI pipeline call back `callbackUrl` after deployment completes instead.

---

## 1. IM Notification Bot (Outbound)

Single-slot adaptive configuration per project (`projects.im_config_json`). Credentials (`webhookUrl`, `botToken`, `chatId`, `signingSecret`) are automatically redacted for non-owner project members.

### 1.1 Supported Platforms

| Provider | Required Fields | Optional Security / Routing | Message Format |
| :--- | :--- | :--- | :--- |
| **Slack** | Incoming Webhook URL | — | Rich Block Kit cards with deep link back to task |
| **Discord** | Channel Webhook URL | — | Color-coded Embed cards (red on QA reject, emerald on live release) |
| **Telegram** | Bot Token (`<id>:<secret>`), Chat ID (`-100...` or `@channel`) | Topic ID (`message_thread_id`) for Forum supergroups | HTML formatted message with inline URL buttons |
| **Feishu / Lark** | Custom Bot Webhook URL | Signing Secret (HMAC-SHA256) | Interactive Card with `[SpecLoop]` prefix (passes custom-keyword rules) |
| **DingTalk** | Custom Bot Webhook URL | Signing Secret (`SEC...`, HMAC-SHA256 URL sign) | Markdown message with `[SpecLoop]` prefix |
| **WeCom (Enterprise WeChat)** | Group Bot Webhook URL | — | Markdown message (external WeChat bridge compatible) |
| **Generic JSON** | Target HTTP(S) URL | Signing Secret (`X-SpecLoop-Signature-256`) | Structured JSON for `n8n`, Zapier, Make, Microsoft Teams, or custom relays |

### 1.2 Subscribable Workflow Events

You can subscribe to any subset of these 8 workflow events in Project Settings:

| Event Key | Trigger Moment |
| :--- | :--- |
| `prd_finalized` | Stage 1 PRD finalized |
| `design_ready` | Stage 2 design assets & specs ready |
| `submitted_to_qa` | Stage 3 developer submitted branches to QA |
| `qa_rejected` | Stage 4 QA marked a checklist item failed |
| `qa_approved_for_release` | Stage 4 QA passed 100% and unlocked Stage 5 |
| `release_branch_ready` | Stage 5 developer marked all target release branches ready for PM & QA review |
| `release_triggered` | Stage 5 final 2-step launch confirmed and deploy trigger dispatched |
| `release_deployed` | Deployment confirmed live via inbound webhook, sync trigger, or manual confirm |

### 1.3 Generic IM Webhook Payload & Signature Verification

When using the **Generic JSON** IM provider, SpecLoop sends:

- **Headers**:
  - `Content-Type: application/json`
  - `X-SpecLoop-Event: <eventType>` (or `test` during connectivity test)
  - `X-SpecLoop-Timestamp: <unix_seconds>` *(when Signing Secret is configured)*
  - `X-SpecLoop-Signature-256: sha256=<hex>` *(HMAC-SHA256 over `${timestamp}.${rawBody}`)*
- **Body**:
  ```json
  {
    "source": "specloop",
    "eventType": "release_branch_ready",
    "projectId": "PROJ-ABC123",
    "taskId": "TASK-XYZ789",
    "stage": "ready_to_release",
    "locale": "en",
    "title": "[SpecLoop] 📦 Release Branch Ready · Awaiting Final Launch: Checkout v2",
    "content": "Alex prepared the target release branch (web-app: release). PM / QA can now review Stage 5 and trigger the final release.",
    "taskUrl": "https://specloop.example.com/tasks/TASK-XYZ789",
    "releasedUrl": null,
    "text": "...",
    "timestamp": "2026-12-03T08:00:00.000Z"
  }
  ```

---

## 2. Outbound Auto-Release Deploy Trigger (Stage 5 Final Launch)

### 2.1 Stage 5 Four-Step Flow & Role Gates

1. **Step 1 · QA Gate**: QA marks 100% of checklist items passed and clicks **QA Passed · Notify Dev to Release**.
2. **Step 2 · Dev Branch Ready**: Developers merge, build, and push the `Target Release Branch` from their local development environment (zero Git write keys on SpecLoop), then click **Release Branch Ready · Notify PM & QA** (`POST /api/v1/tasks/:id/release-branch-ready`). Multi-repo tasks support per-repo readiness; PM & QA are notified once all bound repos are ready.
3. **Step 3 · Final Launch Confirmation**: PM / QA / Owner clicks **Trigger Auto Release** and confirms the native 2-step `<dialog>` modal (`POST /api/v1/tasks/:id/trigger-release`). Unexecuted `before_deploy` SQL/config attachments are enforced before dispatch.
   - *Governance difference*: **Compliance mode** requires Step 2 (`DEV`/`Owner`) before unlocking Step 3 (`PM`/`QA`/`Owner`). **Agile mode** lets any project member trigger Step 3 directly.
4. **Step 4 · Live Deployment & Callback**:
   - **Async mode (default)**: Target returns `202` / any `2xx` → task enters `deploying` until your server/CI calls back `callbackUrl`.
   - **Sync fast-path (`generic` only)**: If your webhook replies HTTP `200` with JSON `{"status":"deployed","commit_sha":"...","environment_url":"..."}`, SpecLoop marks the task `released` immediately.

### 2.2 Which Protocol Should I Pick?

| Protocol | Best For | Target Server Receiver Needed? | Token Scope Required |
| :--- | :--- | :--- | :--- |
| **`generic`** | Self-hosted servers (Linux / macOS / Windows) without a CI runner, or Jenkins / Coolify / Dokploy / Render / Vercel Deploy Hooks / n8n | Yes (lightweight HTTP receiver) or existing PaaS Deploy Hook | Optional Bearer / Custom Header + optional HMAC secret |
| **`gitlab_trigger`** | Self-hosted or cloud GitLab with an active **GitLab Runner** | No (executed by GitLab Runner) | GitLab **Pipeline Trigger Token** (trigger-only, zero Git write access) |
| **`github_workflow`** | GitHub repos deploying via **GitHub Actions** (`deploy.yml`) | No (executed by GitHub Actions) | GitHub Fine-Grained PAT with **`Actions: Read & Write`** only |
| **`github_dispatch`** | Multi-repo GitHub orchestration needing full `repos[]` + `releaseNote` JSON in `client_payload` | No (executed by GitHub Actions) | GitHub Fine-Grained PAT with **`Actions: Read & Write`** only |

---

### Recipe A: Generic Deploy Webhook + Read-Only Deploy Key (Self-Hosted / No CI)

Suitable when your target server (cloud VM, corporate intranet host, or bare-metal Linux / macOS / Windows machine) has **no CI runner** and you want **zero SSH write keys stored in external CI secrets**.

> **Where does `http://127.0.0.1:9002/specloop-deploy` come from?**  
> SpecLoop does **not** bundle a remote deploy daemon inside the main container—you run a lightweight HTTP listener on your deployment host (or point to an existing PaaS/Jenkins/Coolify hook). `127.0.0.1:9002/specloop-deploy` is simply the default loopback bind address of our zero-dependency reference script [`examples/specloop-deploy-agent.mjs`](../examples/specloop-deploy-agent.mjs) when SpecLoop and the deployment receiver share the same host. You can change the host, port, and route path via `DEPLOY_HOST`, `DEPLOY_PORT`, and `DEPLOY_PATH`, or expose it over HTTPS behind Nginx/Caddy for remote servers.

#### Step 1: Bind a Read-Only Deploy Key on the Target Server

```bash
# Generate a dedicated SSH key pair on your deployment server
ssh-keygen -t ed25519 -f ~/.ssh/deploy_web_app -N ""
cat ~/.ssh/deploy_web_app.pub
# Add this public key to GitLab (Settings -> Repository -> Deploy keys) or GitHub (Settings -> Deploy keys)
# Leave "Grant write permissions" UNCHECKED (strictly read-only).

# Pass GIT_SSH_COMMAND during the initial clone so Git uses the new non-default key immediately
GIT_SSH_COMMAND="ssh -i ~/.ssh/deploy_web_app -o IdentitiesOnly=yes" \
  git clone git@git.example.com:team/web-app.git /var/www/web-app

# Persist core.sshCommand inside the repository so future `git fetch` calls use the same read-only key
cd /var/www/web-app
git config core.sshCommand "ssh -i ~/.ssh/deploy_web_app -o IdentitiesOnly=yes"
```

#### Step 2: Start a Webhook Receiver (Choose Option A or Option B)

##### Option A: Download & Run the Official Node.js Receiver (Node.js >= 20, Zero Dependencies)

SpecLoop ships an official, security-hardened reference receiver at [`examples/specloop-deploy-agent.mjs`](../examples/specloop-deploy-agent.mjs) that enforces:
- Constant-time HMAC-SHA256 verification (`X-SpecLoop-Signature-256`) with a **5-minute replay window** (`X-SpecLoop-Timestamp`),
- Strict Git branch name validation + array-based `execFileSync('git', ...)` (no shell interpolation / command injection),
- 1 MB request body cap, safe JSON parsing, `release.test` ping support, and per-repo serial deployment queuing.

```bash
# Download the reference script (works on Linux, macOS, and Windows with Node.js >= 20)
mkdir -p /opt/specloop-deploy-agent && cd /opt/specloop-deploy-agent
curl -fsSL https://raw.githubusercontent.com/balmjs/spec-loop/main/examples/specloop-deploy-agent.mjs -o specloop-deploy-agent.mjs

# Generate a shared HMAC secret (save this value for SpecLoop Project Settings)
export DEPLOY_SIGNING_SECRET="$(openssl rand -hex 32)"
echo "$DEPLOY_SIGNING_SECRET"

# Map each Stage 3 repoName to its local directory, preview URL, and optional local build/restart command
export DEPLOY_REPOS_JSON='{"web-app":{"dir":"/var/www/web-app","previewUrl":"https://app.example.com","buildCmd":""}}'

# Start locally on http://127.0.0.1:9002/specloop-deploy (override with DEPLOY_HOST / DEPLOY_PORT / DEPLOY_PATH)
node specloop-deploy-agent.mjs
```

<details>
<summary>Optional: Keep the receiver running as a Linux systemd service (or PM2 / Windows service)</summary>

```ini
# /etc/systemd/system/specloop-deploy-agent.service
[Unit]
Description=SpecLoop Generic Deploy Webhook Receiver
After=network-online.target

[Service]
Type=simple
User=deploy
WorkingDirectory=/opt/specloop-deploy-agent
Environment=DEPLOY_HOST=127.0.0.1
Environment=DEPLOY_PORT=9002
Environment=DEPLOY_SIGNING_SECRET=<paste-generated-secret>
Environment=DEPLOY_REPOS_JSON={"web-app":{"dir":"/var/www/web-app","previewUrl":"https://app.example.com","buildCmd":""}}
ExecStart=/usr/bin/node /opt/specloop-deploy-agent/specloop-deploy-agent.mjs
Restart=on-failure
RestartSec=5
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
```

```bash
systemctl daemon-reload && systemctl enable --now specloop-deploy-agent
```

*(On macOS or Windows hosts, you can run the same script under `pm2`, `launchd`, Windows Task Scheduler, or NSSM.)*
</details>

##### Option B: Generate a Custom Receiver via AI Prompt (Python / Go / Docker / Windows)

If you prefer another runtime or OS service setup, paste the prompt below into Claude Code, Cursor, Codex, or any LLM assistant to generate a hardened receiver tailored to your server stack:

```text
Implement a lightweight, production-hardened HTTP webhook receiver for SpecLoop Stage 5 Generic Deploy Trigger in [Node.js / Python FastAPI / Go / Docker] targeting [Linux systemd / macOS / Windows].

Requirements:
1. Listen on POST /specloop-deploy (configurable host/port via env, default 127.0.0.1:9002), enforce a 1 MB request body limit, and parse JSON safely.
2. Verify HMAC-SHA256 header `X-SpecLoop-Signature-256: sha256=<hex>` computed over `${X-SpecLoop-Timestamp}.${rawBody}` using `DEPLOY_SIGNING_SECRET` with constant-time comparison, and reject requests whose timestamp skew exceeds 300 seconds.
3. If `payload.event === "release.test"`, immediately reply HTTP 200 `{"ok":true}` without executing any deploy command.
4. For `payload.event === "release.trigger"`, validate every target branch against a strict safe Git branch regex (no shell metacharacters, no `..`, no leading `-`), map `repoName` strictly against a local allowlist, reply HTTP 202 `{"status":"accepted"}`, run `git fetch origin --prune` and `git checkout -B <branch> origin/<branch>` using argument arrays (never shell string interpolation), run my local build/restart command [INSERT YOUR BUILD/RESTART COMMAND], and POST `{"provider":"custom-agent","branch","commit_sha","status":"deployed","environment_url","repo_url","repo_name"}` back to `payload.callbackUrl`.
5. Include the corresponding service unit or startup configuration for my OS.
```

#### Step 3: Configure & Test in SpecLoop Project Settings

- If the receiver listens on `127.0.0.1` or a private LAN IP, set `ALLOW_PRIVATE_WEBHOOKS=true` in SpecLoop `.env` and restart. *(If SpecLoop runs inside Docker while the receiver runs on the Docker host, add `extra_hosts: ["host.docker.internal:host-gateway"]` in `docker-compose.yml` and target `http://host.docker.internal:9002/specloop-deploy`.)*
- In **Project Settings → Outbound Auto-Release Deploy Trigger**:
  - Protocol: **Generic Deploy Webhook**
  - URL: `http://127.0.0.1:9002/specloop-deploy` (or your HTTPS endpoint)
  - HMAC Signing Secret: same value as `DEPLOY_SIGNING_SECRET`
  - Click **Test Connectivity** → confirm success → **Save**.

#### Reference: Signed HTTP Payload Contract

When **Stage 5 Final Launch** is confirmed (or **Test Connectivity** is clicked in Project Settings), SpecLoop sends:

```text
POST http://127.0.0.1:9002/specloop-deploy
Content-Type: application/json
X-SpecLoop-Event: release.trigger
X-SpecLoop-Timestamp: 1764748800
X-SpecLoop-Signature-256: sha256=<hmac_hex_over_${timestamp}.${rawBody}>

{
  "source": "specloop",
  "event": "release.trigger",
  "projectId": "PROJ-101",
  "projectName": "Checkout Platform",
  "taskId": "TASK-101",
  "taskTitle": "Checkout v2",
  "branch": "release",
  "repos": [
    {
      "id": "repo_1",
      "repoName": "web-app",
      "repoUrl": "git@git.example.com:team/web-app.git",
      "sourceBranch": "feat/v2",
      "targetBranch": "release",
      "deployNotes": ""
    }
  ],
  "callbackUrl": "https://specloop.example.com/api/v1/webhooks/release/whsec_...",
  "productionUrl": "https://app.example.com",
  "triggeredBy": { "email": "pm@example.com", "displayName": "Alex" },
  "releaseNote": "",
  "triggeredAt": "2026-12-03T08:00:00.000Z"
}
```

- **Connectivity test**: `event === "release.test"` → return HTTP `200` with `{"ok":true}` without deploying.
- **Async deploy (default)**: return HTTP `202` with `{"status":"accepted"}`, finish deployment, then `POST` JSON (`{"provider":"custom-agent","branch":"...","commit_sha":"...","status":"deployed","environment_url":"...","repo_url":"...","repo_name":"..."}`) to `callbackUrl`.
- **Sync fast-path**: return HTTP `200` within 15 seconds with `{"status":"deployed","commit_sha":"...","environment_url":"..."}` to mark the task `released` immediately.

---

### Recipe B: GitLab Pipeline Trigger API (Self-Hosted / Cloud GitLab + Runner)

1. In your GitLab project: **Settings → CI/CD → Pipeline trigger tokens → Add new token**.
2. In SpecLoop **Project Settings → Outbound Auto-Release Deploy Trigger**:
   - Protocol: **GitLab Pipeline Trigger API**
   - GitLab Base URL: `https://gitlab.example.com`
   - GitLab Project ID: numeric ID (e.g. `42`) or path (`team/web-app`)
   - Pipeline Trigger Token: paste the `glptt-...` token
   - Click **Test Connectivity** (performs a safe read-only `GET /api/v4/version` reachability check—never starts a fake pipeline).
3. In your repository `.gitlab-ci.yml`, guard the production deploy job with **`$CI_PIPELINE_SOURCE == "trigger"`** so pushing to `release` does NOT deploy prematurely:

```yaml
stages:
  - deploy

deploy_production:
  stage: deploy
  rules:
    - if: '$CI_PIPELINE_SOURCE == "trigger"'
  script:
    - pnpm install --frozen-lockfile && pnpm build
    - rsync -az --delete dist/ deploy@prod.example.com:/var/www/web-app/
    - |
      if [ -n "$SPECLOOP_CALLBACK_URL" ]; then
        curl -fsS -X POST "$SPECLOOP_CALLBACK_URL" \
          -H "Content-Type: application/json" \
          -d "{\"provider\":\"gitlab-ci\",\"branch\":\"$CI_COMMIT_REF_NAME\",\"commit_sha\":\"$CI_COMMIT_SHA\",\"status\":\"deployed\",\"environment_url\":\"https://app.example.com\",\"pipeline_url\":\"$CI_PIPELINE_URL\"}"
      fi
```

> **Variables injected automatically by SpecLoop**: `SPECLOOP_TASK_ID`, `SPECLOOP_PROJECT_ID`, `SPECLOOP_CALLBACK_URL`, `SPECLOOP_TRIGGERED_BY`, `SPECLOOP_REPO_URL`, `SPECLOOP_RELEASE_NOTE`.
> **Alternative callback option**: Instead of the `curl` block above, you can configure a GitLab **Pipeline events** Webhook (never Push events) pointing to `/api/v1/webhooks/release/global`—SpecLoop natively marks the task `released` when the pipeline reaches `status: success`.

---

### Recipe C: GitHub Actions (`workflow_dispatch`)

1. Create a GitHub **Fine-Grained Personal Access Token** scoped strictly to the target repository with **`Actions: Read and write`** permission (no `Contents` write access).
2. In SpecLoop **Project Settings → Outbound Auto-Release Deploy Trigger**:
   - Protocol: **GitHub Actions (`workflow_dispatch`)**
   - Owner / Repo / Workflow Filename (e.g. `deploy.yml`) / Fine-Grained Token.
   - Click **Test Connectivity** (runs read-only `GET .../actions/workflows/deploy.yml` to verify token + workflow existence without launching a run).
3. Add `.github/workflows/deploy.yml` (triggered strictly by `workflow_dispatch`, NOT `push`):

```yaml
name: Production Release (SpecLoop)
on:
  workflow_dispatch:
    inputs:
      specloop_task_id:
        description: SpecLoop Task ID
        required: false
        type: string
      specloop_callback_url:
        description: SpecLoop Inbound Release Webhook URL
        required: false
        type: string
      specloop_triggered_by:
        description: SpecLoop Actor Email
        required: false
        type: string

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Build & Deploy
        run: echo "Run your production build & deploy steps here"
      - name: Notify SpecLoop
        if: ${{ inputs.specloop_callback_url != '' }}
        env:
          CALLBACK_URL: ${{ inputs.specloop_callback_url }}
        run: |
          curl -fsS -X POST "$CALLBACK_URL" \
            -H "Content-Type: application/json" \
            -d "{\"provider\":\"github-actions\",\"branch\":\"${GITHUB_REF_NAME}\",\"commit_sha\":\"${GITHUB_SHA}\",\"status\":\"deployed\",\"environment_url\":\"https://app.example.com\",\"pipeline_url\":\"${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}\"}"
```

---

### Recipe D: GitHub Actions (`repository_dispatch`) for Multi-Repo Orchestration

Choose `repository_dispatch` when a central Ops repository needs full structured metadata (`repos[]`, `releaseNote`, `taskTitle`, `productionUrl`) inside `github.event.client_payload`:

```yaml
name: Multi-Repo Release Hub
on:
  repository_dispatch:
    types: [specloop_release]

jobs:
  orchestrate:
    runs-on: ubuntu-latest
    steps:
      - name: Inspect SpecLoop Payload
        env:
          TASK_ID: ${{ github.event.client_payload.taskId }}
          BRANCH: ${{ github.event.client_payload.branch }}
          REPOS_JSON: ${{ toJSON(github.event.client_payload.repos) }}
        run: |
          echo "Deploying task $TASK_ID on branch $BRANCH"
          echo "$REPOS_JSON"
```

---

## 3. Inbound Release Webhook (Dual-Tier Deployment Receipts)

SpecLoop supports two inbound webhook tiers to automatically flip tasks in `ready_to_release` → `released`:

| Tier | Endpoint | Auth Header / Mechanism | Routing Scope |
| :--- | :--- | :--- | :--- |
| **Global / Org-Level** (managed in `/admin`) | `POST /api/v1/webhooks/release/global` *(or `/release/<gwhsec_...>`)* | `X-Hub-Signature-256` (GitHub HMAC), `X-Gitlab-Token` (GitLab), `Authorization: Bearer`, `X-SpecLoop-Webhook-Secret`, or path secret | Routes across **all** real projects strictly by normalized `repo_url` (or `repo_name`) + `target_branch` |
| **Project-Scoped** (Project Settings / Stage 5) | `POST /api/v1/webhooks/release/<whsec_...>` | Path secret (`whsec_...`, rotatable in Project Settings) | Scoped to one project; matches `target_branch` (and `repo_url`/`repo_name` if provided) |

### Supported Inbound Payloads

1. **Custom CI / Deploy Receiver JSON**: requires `branch` + (`status: "deployed"` / `"success"` or `provider`); optional `commit_sha`, `environment_url`, `pipeline_url`, `repo_url`, `repo_name`.
2. **GitHub `deployment_status`** (`X-GitHub-Event: deployment_status`, `deployment_status.state === "success"`).
3. **GitHub `push`** (`X-GitHub-Event: push`).
4. **GitLab `Pipeline Hook`** (`X-Gitlab-Event: Pipeline Hook`, `object_attributes.status === "success"`).
5. **GitLab `Push Hook`** (`X-Gitlab-Event: Push Hook`).

> **Multi-Repo Rule**: When a task has multiple bound repositories in Stage 3, each repository's `release_state` flips to `released` as its callback arrives; the task itself transitions to `released` only when **all** bound repositories are released (otherwise the response reports `partialTaskIds`). SSH (`git@host:org/repo.git`), `ssh://`, and `https://` repo URLs are automatically normalized to match.

---

## 4. Security, SSRF & Troubleshooting

### Security Controls
- **Default SSRF Blocking**: Outbound IM bots and Deploy Triggers block loopback (`127.0.0.1`, `localhost`, `::1`), RFC1918 LAN IPs (`10.x`, `172.16-31.x`, `192.168.x`), CGNAT, and cloud metadata (`169.254.169.254`). Only set `ALLOW_PRIVATE_WEBHOOKS=true` on trusted private intranets.
- **Credential Redaction**: Non-owner project members only see provider type and a safe host/repo summary—never webhook secrets, bot tokens, or PATs.
- **Redirect Blocking**: Outbound requests set `redirect: 'error'` to prevent redirect-based SSRF bypasses.

### Troubleshooting Matrix

| Symptom / HTTP Status | Cause | Fix |
| :--- | :--- | :--- |
| `400` `Blocked private, loopback, or cloud-metadata webhook target` | SSRF protection active for loopback/LAN target | Set `ALLOW_PRIVATE_WEBHOOKS=true` in `.env` and restart SpecLoop |
| `400` `RELEASE_BRANCH_NOT_READY` | Compliance mode requires Dev to confirm branch readiness first | Have a `DEV` or `Owner` click **Release Branch Ready · Notify PM & QA** in Stage 5 |
| `400` `PENDING_BEFORE_DEPLOY_ATTACHMENTS` | Unexecuted `before_deploy` SQL / config attachment | Check off the attachment(s) or fill the override acknowledgment in the 2-step dialog |
| `401` on `/api/v1/webhooks/release/global` | Secret mismatch or reverse proxy stripped headers | Verify `gwhsec_...` in `/admin`; ensure Nginx preserves `X-Hub-Signature-256` / `X-Gitlab-Token` |
| `502` on Trigger Auto Release | Target receiver offline, timeout (>15s), or HMAC mismatch | Check receiver logs & signing secret, then click **Retry Auto Release** in Stage 5 |
| `200` with `"updatedTaskIds": []` | Task not in `ready_to_release`, branch name mismatch, or `/global` `repo_url` mismatch | Verify task passed Stage 4 QA gate and Stage 3 repo URL + `target_branch` match the callback |
| `200` with task in `partialTaskIds` | Multi-repo task still awaiting callbacks from remaining repos | Trigger/complete deployment for all bound repos in Stage 3 |
