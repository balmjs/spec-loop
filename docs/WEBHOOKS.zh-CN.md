# SpecLoop Webhook 外部集成与自动发布指南

[English](./WEBHOOKS.md) | **简体中文**

SpecLoop 通过 **三套职责清晰、互不干扰的 Webhook 机制** 串联群通知、服务器部署与上线回执，且全程坚持 **零服务端 Git 写库私钥** 架构（SpecLoop 绝不托管 Git 推送私钥，也不会直接操控代码库）。

---

## 0. 一张图看懂三套 Webhook 的分工

```text
                ┌───────────────────┐
                │     SpecLoop      │
                └────┬────┬────▲────┘
                     │    │    │
  1) 出站 IM 机器人   │    │    │  3) 入站 Release Webhook
  (各阶段流转提醒)     │    │    │     (接收部署回执 -> 点亮「已发布上线」)
                     ▼    │    │
               [团队群聊] │    │
         飞书 / 钉钉 / 企微│    │
         Slack / Discord  │    │
         Telegram / n8n   │    │
                          │    │
          2) 出站自动发布触发器
          (Stage 5 二次确认点击最终发布)
                          ▼    │
               [你的服务器 / CI 流水线]
               通用部署接收服务（Linux / macOS / Windows / Coolify / Jenkins）
               GitLab Pipeline Trigger API
               GitHub Actions（workflow_dispatch / repository_dispatch）
```

| 集成模块 | 请求方向 | 配置位置 | 核心职责 | 适用场景 |
| :--- | :--- | :--- | :--- | :--- |
| **1. IM 群机器人通知** | 出站（`SpecLoop → 群`） | 项目设置 → Webhook 外部集成 | 将 PRD 定稿、提测、QA 打回、分支就绪、发版完成实时推送到群聊 | 可选；适合任意协作团队开启 |
| **2. 出站自动发布触发器** | 出站（`SpecLoop → 服务器/CI`） | 项目设置 → Webhook 外部集成 | **仅在** Stage 5 最终发布二次确认弹窗点击提交时，向外发送签名部署指令 | 适合需要人工发版闸门（`PM / QA / Owner` 确认发布后才更新线上）的团队 |
| **3. 入站 Release Webhook** | 入站（`服务器/CI/Git → SpecLoop`） | `/admin`（组织全局）或项目设置（单项目） | 接收部署完成回执，将任务状态从 `ready_to_release` 自动翻转为 `released` 并点亮线上地址 | 既作为 #2 触发后的异步回执地址（`callbackUrl`），也兼容传统 `git push` 触发 CI 后主动回调 |

> **重要防抢跑原则**：一旦启用了 **#2 出站自动发布触发器**，**切勿**在 GitLab / GitHub 仓库里同时给同一发布分支配置一个 `Push Hook` 直接打到 **#3 入站 Release Webhook**——否则开发刚 `git push release`，任务就会在 PM/QA 点击最终发布按钮之前提前标记为「已发布上线」。正确做法是仅由部署接收服务或 CI 流水线在部署完成后回调 `callbackUrl`。

---

## 1. IM 群机器人通知（出站）

单项目采用单槽自适应配置（存入 `projects.im_config_json`），所有敏感凭据（`webhookUrl`、`botToken`、`chatId`、`signingSecret`）对非 Owner 项目成员自动脱敏隐藏。

### 1.1 支持的 7 大平台对照

| 平台 | 必填项 | 可选加签 / 路由 | 消息样式特性 |
| :--- | :--- | :--- | :--- |
| **飞书 / Lark** | 自定义机器人 Webhook URL | 加签密钥（HMAC-SHA256） | 交互式富文本卡片，自动带 `[SpecLoop]` 前缀（免配直接通过自定义关键词校验） |
| **钉钉** | 自定义机器人 Webhook URL | 加签密钥（`SEC...`，HMAC-SHA256 URL 签名） | Markdown 消息，自动带 `[SpecLoop]` 前缀 |
| **企业微信** | 群机器人 Webhook URL | — | Markdown 消息（兼容企微互通群接收） |
| **Slack** | Incoming Webhook URL | — | Block Kit 富文本卡片 + 任务直达链接 |
| **Discord** | 频道 Webhook URL | — | 按事件自动着色 Embed 卡片（驳回红色、上线绿色） |
| **Telegram** | Bot Token（`<id>:<secret>`）、Chat ID（`-100...` 或 `@channel`） | Topic ID（超级群话题 `message_thread_id`） | HTML 卡片 + 跳转按钮 |
| **通用 JSON Webhook** | 目标 HTTP(S) URL | 加签密钥（`X-SpecLoop-Signature-256`） | 标准结构化 JSON，适合对接 `n8n`、Zapier、Make、Microsoft Teams 或自定义中转服务 |

### 1.2 可订阅的 8 个流转事件

可在项目设置按需勾选订阅：

| 事件键名 | 触发时机 |
| :--- | :--- |
| `prd_finalized` | Stage 1 PRD 定稿 |
| `design_ready` | Stage 2 设计资源就绪 |
| `submitted_to_qa` | Stage 3 开发绑定分支提交测试 |
| `qa_rejected` | Stage 4 QA 标记用例失败打回 |
| `qa_approved_for_release` | Stage 4 QA 100% 通过放行进入 Stage 5 |
| `release_branch_ready` | Stage 5 开发标记正式发布分支已准备完毕，通知 PM & QA 复核 |
| `release_triggered` | Stage 5 二次确认点击最终自动发布，已向部署服务器/CI 发出指令 |
| `release_deployed` | 入站回执、同步触发或手动确认上线完成 |

### 1.3 通用 JSON Webhook 载荷与验签说明

选择 **通用 JSON Webhook** 时，SpecLoop 发出的请求包含：

- **请求头**：
  - `Content-Type: application/json`
  - `X-SpecLoop-Event: <eventType>`（点击「发送测试消息」时为 `test`）
  - `X-SpecLoop-Timestamp: <unix秒级时间戳>` *（配置加签密钥时附带）*
  - `X-SpecLoop-Signature-256: sha256=<hex>` *（以加签密钥对 `${timestamp}.${rawBody}` 计算 HMAC-SHA256）*
- **请求体示例**：
  ```json
  {
    "source": "specloop",
    "eventType": "release_branch_ready",
    "projectId": "PROJ-ABC123",
    "taskId": "TASK-XYZ789",
    "stage": "ready_to_release",
    "locale": "zh-CN",
    "title": "[SpecLoop] 📦 正式发布分支已备齐·待确认发版：结账页改版",
    "content": "开发 张三 已将正式代码分支更新完毕（web-app: release），请 PM / QA 在 Stage 5 复核后点击最终发布按钮。",
    "taskUrl": "https://specloop.example.com/tasks/TASK-XYZ789",
    "releasedUrl": null,
    "text": "...",
    "timestamp": "2026-12-03T08:00:00.000Z"
  }
  ```

---

## 2. 出站自动发布触发器（Stage 5 最终发布按钮）

### 2.1 Stage 5 四步发布流转与角色门禁

1. **Step 1 · QA Gate**：QA 勾选 100% 测试项通过并点击「测试完成 · 通知开发发布」。
2. **Step 2 · Dev Branch Ready**：开发在**本地开发环境**把测试通过的代码合入、构建并推送至正式目标分支（SpecLoop 全程零写库私钥），然后在 Stage 5 点击「**正式分支已准备完毕 · 通知 PM & QA**」（`POST /api/v1/tasks/:id/release-branch-ready`）。多仓任务支持逐仓或一键标记，全部仓库就绪后统一通知 PM 与 QA。
3. **Step 3 · Final Launch**：PM / QA / 负责人点击「**触发最终自动发布**」，在原生 `<dialog>` 二次确认弹窗中核对仓库、目标分支与发布前 SQL/配置附件（未勾选执行的 `before_deploy` 附件会被硬拦截），确认后调用 `POST /api/v1/tasks/:id/trigger-release`。
   - *治理模式差异*：**合规门禁模式**强校验先由 `DEV/Owner` 标记分支就绪，再由 `PM/QA/Owner` 触发最终发布；**敏捷模式**全员均可一步触发。
4. **Step 4 · Live Callback**：
   - **异步模式（默认）**：接收端返回 `202` 或任意 `2xx` → 任务进入「自动部署中 (`deploying`)」，等待部署完成后反向回调 `callbackUrl` 点亮绿灯。
   - **同步快路径（仅通用 Webhook）**：若接收端在部署完成后直接同步返回 HTTP `200` 且响应 JSON 含 `{"status":"deployed","commit_sha":"...","environment_url":"..."}`，SpecLoop 将即时标为「已发布上线」。

### 2.2 四种协议选型对照

| 协议类型 | 适用场景 | 目标机是否需要轻量接收服务 | 凭据权限要求 |
| :--- | :--- | :--- | :--- |
| **`generic`（通用部署 Webhook）** | 无 CI Runner 的自建服务器（Linux / macOS / Windows），或对接 Jenkins / Coolify / Dokploy / Render / Vercel Deploy Hooks / n8n | 需要（轻量 HTTP 接收服务）或对接现成 PaaS Deploy Hook | 可选 Bearer / 自定义 Header + 可选 HMAC 密钥 |
| **`gitlab_trigger`（GitLab Pipeline Trigger）** | 自建内网或云端 GitLab，且**已配置 GitLab Runner** | 不需要（由 GitLab Runner 执行） | GitLab **Pipeline Trigger Token**（仅能触发流水线，零写库权限） |
| **`github_workflow`（GitHub `workflow_dispatch`）** | 代码托管在 GitHub，使用 **GitHub Actions** 运行 `deploy.yml` | 不需要（由 GitHub Actions 执行） | GitHub Fine-Grained PAT，**仅勾 `Actions: Read & Write`** |
| **`github_dispatch`（GitHub `repository_dispatch`）** | GitHub 多仓统一编排，需要 `client_payload` 中完整的 `repos[]` 与发版备注 JSON | 不需要（由 GitHub Actions 执行） | GitHub Fine-Grained PAT，**仅勾 `Actions: Read & Write`** |

---

### 用例 A：通用部署 Webhook + 只读 Deploy Key（自建主机 / 无 CI）

适合目标部署服务器（云服务器、企业内网主机或 Linux / macOS / Windows 物理机）**没有配置 CI Runner**、且不希望在外部 CI Secrets 中存放服务器 SSH 写权限私钥的场景。

> **`http://127.0.0.1:9002/specloop-deploy` 是什么服务？从哪来？**  
> SpecLoop 主容器**不内置**远程部署守护进程，您需要自行在目标部署机运行一个轻量 HTTP 接收服务（或直接填写已有的 PaaS/Jenkins/Coolify Hook）。文档中的 `127.0.0.1:9002/specloop-deploy` 只是官方零依赖参考脚本 [`examples/specloop-deploy-agent.mjs`](../examples/specloop-deploy-agent.mjs) 在与 SpecLoop 同机部署时的默认回环监听地址；您可以通过环境变量 `DEPLOY_HOST`、`DEPLOY_PORT`、`DEPLOY_PATH` 自由修改监听地址，或在跨机部署时前置 Nginx/Caddy 暴露 HTTPS 入口。

#### 第 1 步：在目标部署机绑定只读 Deploy Key（零个人账号、零写库风险）

```bash
# 在目标部署服务器上生成专用 SSH 密钥
ssh-keygen -t ed25519 -f ~/.ssh/deploy_web_app -N ""
cat ~/.ssh/deploy_web_app.pub
# 将公钥粘贴到 GitLab（Settings -> Repository -> Deploy keys）或 GitHub（Settings -> Deploy keys）
# 注意：切勿勾选「Grant write permissions」，保持纯只读权限。

# 首次克隆时通过 GIT_SSH_COMMAND 显式指定新生成的非默认密钥，避免克隆鉴权失败
GIT_SSH_COMMAND="ssh -i ~/.ssh/deploy_web_app -o IdentitiesOnly=yes" \
  git clone git@git.example.com:team/web-app.git /var/www/web-app

# 将 core.sshCommand 持久化写入仓库配置，供后续 git fetch 自动复用
cd /var/www/web-app
git config core.sshCommand "ssh -i ~/.ssh/deploy_web_app -o IdentitiesOnly=yes"
```

#### 第 2 步：部署 Webhook 接收服务（方案 A / 方案 B 二选一）

##### 方案 A：下载并启动官方 Node.js 加固参考脚本（Node.js >= 20，零依赖）

SpecLoop 仓库提供了安全加固的零依赖参考实现 [`examples/specloop-deploy-agent.mjs`](../examples/specloop-deploy-agent.mjs)，内置：
- 常量时间 HMAC-SHA256 验签（`X-SpecLoop-Signature-256`）+ **5 分钟时间戳防重放窗口**（`X-SpecLoop-Timestamp`）；
- 严格 Git 分支名正则校验 + 数组传参 `execFileSync('git', ...)`（杜绝 Shell 拼接注入）；
- 1 MB 请求体上限、JSON 容错解析、`release.test` 探活响应与按仓串行部署队列。

```bash
# 下载参考脚本（支持 Linux / macOS / Windows，要求 Node.js >= 20）
mkdir -p /opt/specloop-deploy-agent && cd /opt/specloop-deploy-agent
curl -fsSL https://raw.githubusercontent.com/balmjs/spec-loop/main/examples/specloop-deploy-agent.mjs -o specloop-deploy-agent.mjs

# 生成共享 HMAC 加签密钥（保存好，稍后填入 SpecLoop 项目设置）
export DEPLOY_SIGNING_SECRET="$(openssl rand -hex 32)"
echo "$DEPLOY_SIGNING_SECRET"

# 按 Stage 3 中的 repoName 映射本地目录、预览地址与可选本地构建/重启命令
export DEPLOY_REPOS_JSON='{"web-app":{"dir":"/var/www/web-app","previewUrl":"https://app.example.com","buildCmd":""}}'

# 启动服务，默认监听 http://127.0.0.1:9002/specloop-deploy（可通过 DEPLOY_HOST / DEPLOY_PORT / DEPLOY_PATH 覆盖）
node specloop-deploy-agent.mjs
```

<details>
<summary>可选：使用 Linux systemd（或 PM2 / Windows 服务）常驻托管接收脚本</summary>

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
Environment=DEPLOY_SIGNING_SECRET=<粘贴上面生成的密钥>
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

*（在 macOS 或 Windows 主机上，可使用 `pm2`、`launchd`、Windows 任务计划程序或 NSSM 托管同一脚本。）*
</details>

##### 方案 B：用 AI 提示词生成自定义接收服务（Python / Go / Docker / Windows）

如果您不使用 Node.js，可将下方提示词直接发给 Claude Code、Cursor、Codex 或任意 AI 助手，按您的实际环境一键生成安全加固的接收服务：

```text
请用 [Node.js / Python FastAPI / Go / Docker] 为我实现一个面向 [Linux systemd / macOS / Windows] 的 SpecLoop Stage 5 通用部署 Webhook 接收服务，需满足以下生产安全要求：
1. 监听 POST /specloop-deploy（主机与端口通过环境变量配置，默认 127.0.0.1:9002），限制请求体不超过 1 MB 并做好 JSON 解析容错。
2. 使用环境变量 DEPLOY_SIGNING_SECRET 对 `${X-SpecLoop-Timestamp}.${rawBody}` 计算 HMAC-SHA256，常量时间比对请求头 `X-SpecLoop-Signature-256: sha256=<hex>`，并拒绝时间戳偏差超过 300 秒的重放请求。
3. 当 `payload.event === "release.test"` 时，直接返回 HTTP 200 `{"ok":true}`，不执行任何部署命令。
4. 当 `payload.event === "release.trigger"` 时，严格校验分支名正则（禁止 Shell 特殊字符、`..` 及 `-` 开头），仅允许部署本地白名单中配置的 `repoName`；先返回 HTTP 202 `{"status":"accepted"}`，再以参数数组方式（禁止 Shell 拼接）执行 `git fetch origin --prune` 与 `git checkout -B <branch> origin/<branch>`，运行我的本地构建/重启命令 [填写你的构建与重启命令]，完成后向 `payload.callbackUrl` POST `{"provider":"custom-agent","branch","commit_sha","status":"deployed","environment_url","repo_url","repo_name"}`。
5. 一并输出对应操作系统的守护进程启动配置。
```

#### 第 3 步：在 SpecLoop 项目设置完成接入与测试

- 若接收服务监听在 `127.0.0.1` 或内网 IP，请在 SpecLoop `.env` 设置 `ALLOW_PRIVATE_WEBHOOKS=true` 并重启。*(若 SpecLoop 在 Docker 容器内而接收服务在宿主机，请在 `docker-compose.yml` 添加 `extra_hosts: ["host.docker.internal:host-gateway"]`，URL 填写 `http://host.docker.internal:9002/specloop-deploy`。)*
- 在 **项目设置 → 出站自动发布触发器**：
  - 触发协议：`通用部署 Webhook`
  - URL：`http://127.0.0.1:9002/specloop-deploy`（或您的 HTTPS 入口地址）
  - HMAC 加签密钥：与 `DEPLOY_SIGNING_SECRET` 一致
  - 点击 **测试连通性** 通过 → 点击 **保存项目配置**。

#### 协议参考：通用部署 Webhook 带签 HTTP 契约

当 **Stage 5 最终发布** 二次确认提交（或项目设置点击「测试连通性」）时，SpecLoop 发出如下请求：

```text
POST http://127.0.0.1:9002/specloop-deploy
Content-Type: application/json
X-SpecLoop-Event: release.trigger
X-SpecLoop-Timestamp: 1764748800
X-SpecLoop-Signature-256: sha256=<对_${timestamp}.${rawBody}_计算的_hmac_hex>

{
  "source": "specloop",
  "event": "release.trigger",
  "projectId": "PROJ-101",
  "projectName": "结账平台",
  "taskId": "TASK-101",
  "taskTitle": "结账页改版",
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
  "triggeredBy": { "email": "pm@example.com", "displayName": "张三" },
  "releaseNote": "",
  "triggeredAt": "2026-12-03T08:00:00.000Z"
}
```

- **连通性测试**：`event === "release.test"` → 直接返回 HTTP `200` 与 `{"ok":true}`，不执行拉取与构建。
- **异步部署（默认）**：先返回 HTTP `202` 与 `{"status":"accepted"}`，部署完成后再向 `callbackUrl` 发送 `POST` JSON（`{"provider":"custom-agent","branch":"...","commit_sha":"...","status":"deployed","environment_url":"...","repo_url":"...","repo_name":"..."}`）。
- **同步快路径**：若在 15 秒内即可完成部署，可直接返回 HTTP `200` 与 `{"status":"deployed","commit_sha":"...","environment_url":"..."}`，SpecLoop 将即时标绿。

---

### 用例 B：内网 / 自建 GitLab + GitLab Runner（`GitLab Pipeline Trigger API`）

1. 在 GitLab 目标项目进入 **Settings → CI/CD → Pipeline trigger tokens → Add new token** 生成触发令牌。
2. 在 SpecLoop 项目设置选择 **GitLab Pipeline Trigger API**，填入 GitLab 实例地址（如 `https://gitlab.example.com`）、Project ID（如 `42` 或 `team/web-app`）和 Trigger Token；点击「测试连通性」仅执行只读 `GET /api/v4/version` 探活，不会误触发流水线。
3. 在仓库 `.gitlab-ci.yml` 中用 **`$CI_PIPELINE_SOURCE == "trigger"`** 锁住发版 Job，防止开发 `git push release` 时提前上线：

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

> **SpecLoop 自动注入的流水线变量**：`SPECLOOP_TASK_ID`、`SPECLOOP_PROJECT_ID`、`SPECLOOP_CALLBACK_URL`、`SPECLOOP_TRIGGERED_BY`、`SPECLOOP_REPO_URL`、`SPECLOOP_RELEASE_NOTE`。
> **备选回调方式**：也可省略上方 `curl`，改为在 GitLab 项目配置一条 **Pipeline events** Webhook（切勿勾选 Push events）指向 `/api/v1/webhooks/release/global`，流水线状态变为 `success` 时 SpecLoop 将原生自动点亮「已发布上线」。

---

### 用例 C：GitHub Actions（`workflow_dispatch`）

1. 在 GitHub 生成 **Fine-Grained Personal Access Token**：仅选中目标仓库，权限**只勾 `Actions: Read and write`**（不授予任何代码写权限）。
2. 在 SpecLoop 项目设置选择 **GitHub Actions (`workflow_dispatch`)**，填入 Owner、Repo、Workflow 文件名（如 `deploy.yml`）和 Token；点击「测试连通性」会执行只读 `GET` 校验 Token 与工作流存在性，不触发实际运行。
3. 在仓库新增 `.github/workflows/deploy.yml`（仅响应 `workflow_dispatch`，不配置 `on: push`）：

```yaml
name: Production Release (SpecLoop)
on:
  workflow_dispatch:
    inputs:
      specloop_task_id:
        description: SpecLoop 任务 ID
        required: false
        type: string
      specloop_callback_url:
        description: SpecLoop 入站发布回调地址
        required: false
        type: string
      specloop_triggered_by:
        description: 触发发布的成员邮箱
        required: false
        type: string

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Build & Deploy
        run: echo "在此编写你的打包与发布步骤"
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

### 用例 D：GitHub Actions（`repository_dispatch` 多仓统一编排）

当一个中枢运维仓库需要拿到完整结构化上下文（`repos[]`、`releaseNote`、`taskTitle`、`productionUrl`）时，选用 `repository_dispatch`，在 workflow 里读取 `github.event.client_payload`：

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

## 3. 入站 Release Webhook（双层上线回执）

用于将处于 `ready_to_release` 的任务自动翻转为 `released`（已发布上线）：

| 层级 | 接口地址 | 鉴权方式 | 路由范围 |
| :--- | :--- | :--- | :--- |
| **组织级全局 Webhook**（`/admin` 管理） | `POST /api/v1/webhooks/release/global` *(或 `/release/<gwhsec_...>`)* | `X-Hub-Signature-256`（GitHub HMAC）、`X-Gitlab-Token`（GitLab）、`Authorization: Bearer`、`X-SpecLoop-Webhook-Secret` 或路径密钥 | 跨所有真实项目按归一化后的 `repo_url`（或 `repo_name`）+ `target_branch` 精确路由 |
| **单项目专属 Webhook**（项目设置 / Stage 5） | `POST /api/v1/webhooks/release/<whsec_...>` | 路径密钥（支持一键轮换） | 仅作用于当前项目，按 `target_branch`（以及可选的 `repo_url`/`repo_name`）匹配 |

### 原生兼容的 5 种入站格式
1. **自定义 CI / 部署接收服务 JSON**：包含 `branch` 与（`status: "deployed" | "success"` 或 `provider`），可选 `commit_sha`、`environment_url`、`pipeline_url`、`repo_url`、`repo_name`。
2. **GitHub `deployment_status`**（`X-GitHub-Event: deployment_status` 且 `state === "success"`）。
3. **GitHub `push`**（`X-GitHub-Event: push`）。
4. **GitLab `Pipeline Hook`**（`X-Gitlab-Event: Pipeline Hook` 且 `status === "success"`）。
5. **GitLab `Push Hook`**（`X-Gitlab-Event: Push Hook`）。

> **多仓与地址归一化规则**：多仓任务需**全部**关联仓库都收到成功回执才会将任务翻转为 `released`（否则在返回体记录 `partialTaskIds`）。`git@host:org/repo.git`、`ssh://` 与 `https://` 地址会自动归一化匹配，无需担心格式不一致。

---

## 4. 安全防护与常见排查表

### 内置安全护栏
- **SSRF 防护**：出站 IM 机器人与自动发布触发器默认拦截回环地址（`127.0.0.1`、`localhost`、`::1`）、内网私网段（`10.x`、`172.16-31.x`、`192.168.x`）、CGNAT 与云元数据地址（`169.254.169.254`）；仅纯内网自托管时配置 `ALLOW_PRIVATE_WEBHOOKS=true` 放行。
- **非 Owner 脱敏**：非项目负责人仅可见已启用的协议与安全摘要，永远看不到令牌与加签密钥。
- **禁止重定向跳转**：所有出站请求强制 `redirect: 'error'`，杜绝 302 跳转绕过 SSRF 检查。

### 故障速查

| 现象 / 状态码 | 常见原因 | 解决方法 |
| :--- | :--- | :--- |
| `400` `Blocked private, loopback, or cloud-metadata webhook target` | 目标地址属于回环或局域网地址，被默认 SSRF 策略拦截 | 在 `.env` 设置 `ALLOW_PRIVATE_WEBHOOKS=true` 并重启服务 |
| `400` `RELEASE_BRANCH_NOT_READY` | 合规模式下开发尚未点击分支就绪 | 由 `DEV` 或 `Owner` 在 Stage 5 先点击「正式分支已准备完毕 · 通知 PM & QA」 |
| `400` `PENDING_BEFORE_DEPLOY_ATTACHMENTS` | 存在未勾选执行的「发布前执行」SQL/配置附件 | 先勾选已执行，或在二次确认弹窗填写跳过确认说明 |
| `401` 访问 `/api/v1/webhooks/release/global` | 密钥不一致或反代吞掉了请求头 | 核对 `/admin` 中的 `gwhsec_...`；确认 Nginx 透传 `X-Hub-Signature-256` / `X-Gitlab-Token` |
| `502` 点击最终自动发布失败 | 部署接收服务未启动、超时（>15s）或 HMAC 验签不匹配 | 检查接收服务日志与加签密钥，修复后直接在 Stage 5 点击「重新触发自动发布」重试 |
| `200` 但 `"updatedTaskIds": []` | 任务不在 `ready_to_release`、分支名不一致、或全局模式 `repo_url` 未对齐 | 确认任务已通过 Stage 4 放行，且 Stage 3 绑定的仓库与 `target_branch` 与回调一致 |
| `200` 且任务出现在 `partialTaskIds` | 多仓任务仅部分仓库完成回调 | 等待或触发其余关联仓库完成部署并回执 |
