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
               通用部署脚本（VPS / Mac / Coolify / Jenkins）
               GitLab Pipeline Trigger API
               GitHub Actions（workflow_dispatch / repository_dispatch）
```

| 集成模块 | 请求方向 | 配置位置 | 核心职责 | 什么时候需要配 |
| :--- | :--- | :--- | :--- | :--- |
| **1. IM 群机器人通知** | 出站（`SpecLoop → 群`） | 项目设置 → Webhook 外部集成 | 将 PRD 定稿、提测、QA 打回、分支就绪、发版完成实时推送到群聊 | 可选；推荐所有协作团队开启 |
| **2. 出站自动发布触发器** | 出站（`SpecLoop → 服务器/CI`） | 项目设置 → Webhook 外部集成 | **仅在** Stage 5 最终发布二次确认弹窗点击提交时，向外发送签名部署指令 | **强烈推荐**：需要「开发推完正式分支 → 通知 PM/QA → 人工点击最终发布按钮才更新线上」的人工发版闸门时使用 |
| **3. 入站 Release Webhook** | 入站（`服务器/CI/Git → SpecLoop`） | `/admin`（组织全局）或项目设置（单项目） | 接收部署完成回执，将任务状态从 `ready_to_release` 自动翻转为 `released` 并点亮线上地址 | 既作为 #2 触发后的异步回执地址（`callbackUrl`），也兼容传统 `git push` 触发 CI 后主动回调 |

> **最容易踩的坑（防抢跑原则）**：一旦启用了 **#2 出站自动发布触发器**，**切勿**在 GitLab / GitHub 仓库里同时给同一发布分支配一个 `Push Hook` 直接打到 **#3 入站 Release Webhook**——否则开发刚 `git push release`，任务就会在 PM/QA 点最终发布按钮之前被提前标成「已发布上线」。正确做法是只让部署脚本或 CI 流水线在真正部署完成后回调 `callbackUrl`。

---

## 1. IM 群机器人通知（出站）

单项目采用单槽自适应配置（存入 `projects.im_config_json`），所有敏感凭据（`webhookUrl`、`botToken`、`chatId`、`signingSecret`）对非 Owner 项目成员自动脱敏隐藏。

### 1.1 支持的 7 大平台对照

| 平台 | 必填项 | 可选加签 / 路由 | 消息样式特性 |
| :--- | :--- | :--- | :--- |
| **飞书 / Lark** | 自定义机器人 Webhook URL | 加签密钥（HMAC-SHA256） | 交互式富文本卡片，自动带 `[SpecLoop]` 前缀（免配直接过自定义关键词校验） |
| **钉钉** | 自定义机器人 Webhook URL | 加签密钥（`SEC...`，HMAC-SHA256 URL 签名） | Markdown 消息，自动带 `[SpecLoop]` 前缀 |
| **企业微信** | 群机器人 Webhook URL | — | Markdown 消息（个人微信可通过企微互通群合规接收） |
| **Slack** | Incoming Webhook URL | — | Block Kit 富文本卡片 + 任务直达链接 |
| **Discord** | 频道 Webhook URL | — | 按事件自动着色 Embed 卡片（驳回红色、上线绿色） |
| **Telegram** | Bot Token（`<id>:<secret>`）、Chat ID（`-100...` 或 `@channel`） | Topic ID（超级群话题 `message_thread_id`） | HTML 卡片 + 跳转按钮 |
| **通用 JSON Webhook** | 目标 HTTP(S) URL | 加签密钥（`X-SpecLoop-Signature-256`） | 标准结构化 JSON，适合对接 `n8n`、Zapier、Teams、Server酱或自建中转服务 |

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
| `release_triggered` | Stage 5 二次确认点击最终自动发布，已向部署机/CI 发出指令 |
| `release_deployed` | 入站回执、同步触发或手动确认上线完成 |

### 1.3 通用 JSON Webhook 载荷与验签说明

选择 **通用 JSON Webhook** 时，SpecLoop 发出的请求包含：
- **请求头**：
  - `Content-Type: application/json`
  - `X-SpecLoop-Event: <eventType>`（点「发送测试消息」时为 `test`）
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
2. **Step 2 · Dev Branch Ready**：开发在**自己电脑**把测试通过的代码合入并 push 到正式目标分支（SpecLoop 全程零写库私钥），然后在 Stage 5 点击「**正式分支已准备完毕 · 通知 PM & QA**」（`POST /api/v1/tasks/:id/release-branch-ready`）。多仓任务支持逐仓或一键标记，全部仓库就绪后统一通知 PM 与 QA。
3. **Step 3 · Final Launch**：PM / QA / 负责人点击「**触发最终自动发布**」，在原生 `<dialog>` 二次确认弹窗中核对仓库、目标分支与发布前 SQL/配置附件（未勾选执行的 `before_deploy` 附件会被硬拦截），确认后调用 `POST /api/v1/tasks/:id/trigger-release`。
   - *治理模式差异*：**合规门禁模式**强校验先由 `DEV/Owner` 标记分支就绪，再由 `PM/QA/Owner` 触发最终发布；**敏捷模式**全员均可一步触发。
4. **Step 4 · Live Callback**：
   - **异步模式（默认）**：接收端返回 `202` 或任意 `2xx` → 任务进入「自动部署中 (`deploying`)」，等待部署完成后反向回调 `callbackUrl` 点亮绿灯。
   - **同步快路径（仅通用 Webhook）**：若接收端在部署完成后直接同步返回 HTTP `200` 且响应 JSON 含 `{"status":"deployed","commit_sha":"...","environment_url":"..."}`，SpecLoop 将即时标为「已发布上线」。

### 2.2 四种协议怎么选？

| 协议类型 | 最适合的场景 | 目标机要跑轻量接收脚本吗 | 凭据权限要求 |
| :--- | :--- | :--- | :--- |
| **`generic`（通用部署 Webhook）** | 无 CI/Runner 的 VPS / 本机 Mac、或对接 Jenkins / Coolify / Dokploy / Render / n8n | 需要（或接现成 PaaS Deploy Hook） | 可选 Bearer / 自定义 Header + 可选 HMAC 密钥 |
| **`gitlab_trigger`（GitLab Pipeline Trigger）** | 自建内网或云端 GitLab，且**已装 GitLab Runner** | **不需要**（Runner 干活） | GitLab **Pipeline Trigger Token**（仅能触发流水线，零写库权限） |
| **`github_workflow`（GitHub `workflow_dispatch`）** | 代码托管在 GitHub，用 GitHub 云端 Runner 跑 `deploy.yml` | **不需要** | GitHub Fine-Grained Token，**仅勾 `Actions: Read & Write`** |
| **`github_dispatch`（GitHub `repository_dispatch`）** | GitHub 多仓统一编排，需要完整 `repos[]` 与发版备注 JSON | **不需要** | GitHub Fine-Grained Token，**仅勾 `Actions: Read & Write`** |

---

### 用例 A：通用部署 Webhook + 只读 Deploy Key（VPS / 纯内网 / Mac 零 Runner 最佳实践）

最适合没有配 GitLab Runner 或不想在 GitHub Secrets 里塞服务器 SSH 私钥的场景。部署服务器只需一把**只读 Deploy Key** 拉私库 + 一个极简 Node 接收脚本（监听 `127.0.0.1` 不对外暴露端口）。

#### 1. 给目标部署机配只读 Deploy Key（零个人账号、零写库风险）
```bash
# 在部署服务器上生成专用密钥
ssh-keygen -t ed25519 -f ~/.ssh/deploy_web_app -N ""
cat ~/.ssh/deploy_web_app.pub
# 将公钥粘到内网 GitLab（Settings -> Repository -> Deploy keys）或 GitHub（Settings -> Deploy keys）
# 注意：不要勾选「Grant write permissions」，保持纯只读！

git clone git@git.example.com:team/web-app.git /var/www/web-app
cd /var/www/web-app
git config core.sshCommand "ssh -i ~/.ssh/deploy_web_app -o IdentitiesOnly=yes"
```

#### 2. 启动零依赖部署接收脚本（Node >= 20，支持单仓与多仓字典映射）
保存为 `/opt/specloop-deploy-agent.mjs`：

```js
import http from 'node:http';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';

const PORT = 9002;
const SIGNING_SECRET = process.env.DEPLOY_SIGNING_SECRET || 'replace-with-strong-secret';
const REPO_DIRS = {
  'web-app': { dir: '/var/www/web-app', previewUrl: 'https://app.example.com', buildCmd: '' },
};

function verifyHmac(secret, ts, rawBody, sig) {
  if (!secret) return true;
  if (!ts || !sig || !sig.startsWith('sha256=')) return false;
  const expected =
    'sha256=' + crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(sig);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

http
  .createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/specloop-deploy') {
      res.writeHead(404).end('Not Found');
      return;
    }
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const ts = String(req.headers['x-specloop-timestamp'] || '');
      const sig = String(req.headers['x-specloop-signature-256'] || '');
      if (!verifyHmac(SIGNING_SECRET, ts, raw, sig)) {
        res.writeHead(401).end('Invalid signature');
        return;
      }

      const payload = JSON.parse(raw || '{}');
      // 响应项目设置里的「测试连通性」，不拉代码
      if (payload.event === 'release.test') {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true }));
        return;
      }

      // 先回 202 让 Stage 5 展示「自动部署中」，更新完毕后异步回调 callbackUrl
      res.writeHead(202, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({ status: 'accepted' })
      );

      const targets =
        Array.isArray(payload.repos) && payload.repos.length > 0
          ? payload.repos
          : [{ repoName: Object.keys(REPO_DIRS)[0], targetBranch: payload.branch || 'release' }];

      (async () => {
        for (const repo of targets) {
          const entry = REPO_DIRS[repo.repoName];
          if (!entry) continue;
          const branch = repo.targetBranch || payload.branch || 'release';
          execSync(`git fetch origin && git checkout ${branch} && git reset --hard origin/${branch}`, {
            cwd: entry.dir,
            stdio: 'inherit',
          });
          if (entry.buildCmd) execSync(entry.buildCmd, { cwd: entry.dir, stdio: 'inherit' });
          const sha = execSync('git rev-parse HEAD', { cwd: entry.dir }).toString().trim();

          if (payload.callbackUrl) {
            await fetch(payload.callbackUrl, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                provider: 'specloop-deploy-agent',
                branch,
                commit_sha: sha,
                status: 'deployed',
                environment_url: entry.previewUrl,
                repo_url: repo.repoUrl || '',
                repo_name: repo.repoName || '',
              }),
            });
          }
        }
      })().catch((err) => console.error('[Deploy Agent Error]', err));
    });
  })
  .listen(PORT, '127.0.0.1', () => {
    console.log(`Listening on http://127.0.0.1:${PORT}/specloop-deploy`);
  });
```

#### 3. 在 SpecLoop 项目设置完成接入
- 若接收脚本在 `127.0.0.1` 或内网 IP，请在 SpecLoop `.env` 设置 `ALLOW_PRIVATE_WEBHOOKS=true` 并重启。*(若 SpecLoop 在 Docker 容器内而脚本在宿主机，请在 `docker-compose.yml` 添加 `extra_hosts: ["host.docker.internal:host-gateway"]`，URL 填 `http://host.docker.internal:9002/specloop-deploy`。)*
- 在 **项目设置 → 出站自动发布触发器**：选 `通用部署 Webhook` → 填 URL 与 HMAC 加签密钥 → 点 **测试连通性** 通过 → 点击 **保存项目配置**。

---

### 用例 B：内网 / 自建 GitLab + GitLab Runner（`GitLab Pipeline Trigger API`）

1. 在 GitLab 目标项目进入 **Settings → CI/CD → Pipeline trigger tokens → Add new token** 生成触发令牌。
2. 在 SpecLoop 项目设置选择 **GitLab Pipeline Trigger API**，填入 GitLab 实例地址（如 `https://gitlab.example.com`）、Project ID（如 `42` 或 `team/web-app`）和 Trigger Token；点「测试连通性」仅做只读 `GET /api/v4/version` 探活，不会误触发流水线。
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
> *进阶省事法*：也可以省略上面 `curl`，改为在 GitLab 项目配一条 **Pipeline events** Webhook（切勿勾 Push events）指向 `/api/v1/webhooks/release/global`，流水线 `success` 时 SpecLoop 会原生自动点亮「已发布上线」。

---

### 用例 C：GitHub Actions（`workflow_dispatch`）

1. 在 GitHub 生成 **Fine-Grained Personal Access Token**：仅选中目标仓库，权限**只勾 `Actions: Read and write`**（不给任何代码写权限）。
2. 在 SpecLoop 项目设置选择 **GitHub Actions (`workflow_dispatch`)**，填入 Owner、Repo、Workflow 文件名（如 `deploy.yml`）和 Token；点「测试连通性」会做只读 `GET` 校验 Token 与工作流存在性，不触发实际运行。
3. 在仓库新增 `.github/workflows/deploy.yml`（仅响应 `workflow_dispatch`，不配 `on: push`）：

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
1. **自定义 CI / 部署脚本 JSON**：包含 `branch` 与（`status: "deployed" | "success"` 或 `provider`），可选 `commit_sha`、`environment_url`、`pipeline_url`、`repo_url`、`repo_name`。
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
| `400` `Blocked private, loopback, or cloud-metadata webhook target` | 目标地址属于本机或局域网，被默认 SSRF 策略拦截 | 在 `.env` 设置 `ALLOW_PRIVATE_WEBHOOKS=true` 并重启服务 |
| `400` `RELEASE_BRANCH_NOT_READY` | 合规模式下开发尚未点击分支就绪 | 由 `DEV` 或 `Owner` 在 Stage 5 先点「正式分支已准备完毕 · 通知 PM & QA」 |
| `400` `PENDING_BEFORE_DEPLOY_ATTACHMENTS` | 存在未勾选执行的「发布前执行」SQL/配置附件 | 先勾选已执行，或在二次确认弹窗填写跳过确认说明 |
| `401` 访问 `/api/v1/webhooks/release/global` | 密钥不一致或反代吞掉了请求头 | 核对 `/admin` 中的 `gwhsec_...`；确认 Nginx 透传 `X-Hub-Signature-256` / `X-Gitlab-Token` |
| `502` 点击最终自动发布失败 | 部署脚本未启动、超时（>15s）或 HMAC 验签不匹配 | 查接收器日志与密钥，修复后直接在 Stage 5 点「重新触发自动发布」重试 |
| `200` 但 `"updatedTaskIds": []` | 任务不在 `ready_to_release`、分支名不一致、或全局模式 `repo_url` 未对齐 | 确认任务已通过 Stage 4 放行，且 Stage 3 绑定的仓库与 `target_branch` 与回调一致 |
| `200` 且任务出现在 `partialTaskIds` | 多仓任务仅部分仓库完成回调 | 等待或触发其余关联仓库完成部署并回执 |
