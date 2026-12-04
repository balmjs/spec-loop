# SpecLoop 部署指南

[English](DEPLOYMENT.md) | 简体中文

> 适用版本：`SpecLoop v1.0+`  
> 技术栈：BalmJS 6 + Vue 3 + Hono 双栖运行时（Docker / Cloudflare Workers / Node.js）

本文档提供 SpecLoop 三套官方部署方案：**方案一（Docker Compose：GHCR 多架构预构建镜像 & 源码构建）**、**方案二（Cloudflare Workers + D1 + R2）** 与 **方案三（源码构建 + Linux `systemd`）**。

---

## 部署方案选型建议

| 方案 | 推荐场景 | 数据库与存储 | 邮件与大模型 |
| :--- | :--- | :--- | :--- |
| **方案一：Docker Compose（推荐）** | **中小企业正式生产落地**、云服务器、自有服务器、企业内网主机 | 宿主机 `./data`（SQLite WAL + 本地附件） | Resend 或内网企业 SMTP；公网 API 或内网 Ollama/vLLM |
| **方案二：Cloudflare Workers + D1 + R2** | 个人、小团队 **¥0 服务器成本** 快速上云与试用 | Cloudflare D1 + R2 | Resend HTTPS API + 公网 OpenAI 兼容网关 |
| **方案三：源码构建 + Linux `systemd`** | 禁止安装 Docker 的受管内网传统 Linux 虚拟机 | 本地 `./data`（SQLite WAL + 本地附件） | 同方案一 |

> **为什么面向中小企业首选 Docker Compose？**  
> 数据完全留在自有服务器 `./data` 目录，满足企业合规与内网隔离需求（支持内网 SMTP、内网私有模型与内网 IM 机器人）；配合 GHCR 预构建多架构镜像（`linux/amd64` + `linux/arm64`），无需在服务器安装 Node.js / pnpm 编译环境，升级仅需一条 `docker compose pull && docker compose up -d`。

---

## 目录

1. [前置准备：登录发信通道与大模型网关 (`LLM_*`)](#一前置准备登录发信通道与大模型网关)
2. [方案一：Docker Compose 私有化部署（推荐）](#二方案一docker-compose-私有化部署推荐)
3. [方案二：Cloudflare Workers + D1 + R2 免费全栈部署](#三方案二cloudflare-workers--d1--r2-免费全栈部署)
4. [方案三：源码构建 + Linux `systemd` 部署](#四方案三源码构建--linux-systemd-部署)
5. [环境变量完整配置参考 (`.env.example`)](#五环境变量完整配置参考)
6. [日常备份与高频故障排查](#六日常备份与高频故障排查)

---

## 一、前置准备：登录发信通道与大模型网关

### 1.1 配置无密码登录发信服务

SpecLoop 使用无密码登录（6 位验证码 / Magic Link）。业务流转通知已收敛为站内信与 IM 群机器人，邮件服务仅在用户登录时调用：

- **公网环境 — Resend（推荐）**（免费版每月 3,000 封、每日 100 封）：
  1. 注册并登录 [Resend](https://resend.com)，在 **API Keys -> Create API Key** 创建 `re_` 开头的密钥作为 `RESEND_API_KEY`。
  2. **生产环境**：在 **Domains -> Add Domain** 添加自有发信子域（如 `auth.example.com`），完成 SPF / DKIM DNS 验证后，将 `AUTH_EMAIL_FROM` 设为 `SpecLoop <noreply@auth.example.com>`。
  3. **快速冒烟测试**：可临时使用沙盒发件人 `SpecLoop <onboarding@resend.dev>`，但仅支持向注册该 Resend 账号的同一邮箱发送邮件。
- **纯内网离线环境 — 企业 SMTP（仅 Docker / Node 方案）**：
  无需公网 Resend，直接设置 `MAIL_PROVIDER=smtp` 并填写 `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` / `SMTP_USER` / `SMTP_PASS`。

### 1.2 配置 OpenAI 兼容大模型网关（`LLM_*`）

SpecLoop 通过标准 OpenAI 兼容接口（`/chat/completions` 与可选 `/models`）接入任意公网或私有模型：

- `LLM_BASE_URL`（必填）：API 基地址，不带末尾 `/chat/completions`（例如 `https://api.openai.com/v1`、`https://api.deepseek.com/v1`、`https://openrouter.ai/api/v1` 或内网 `http://10.0.0.10:11434/v1`）。
- `LLM_API_KEY`（条件必填）：对应网关 API Key（免密内网 Ollama / vLLM 可留空）。
- `LLM_DEFAULT_MODEL`（建议填写）：默认模型 ID（如 `gpt-4o-mini`、`deepseek-chat`；若需使用 Stage 2 视觉走查，请选用支持图像输入的多模态模型）。
- `LLM_MODELS`（可选）：逗号分隔的模型白名单；留空时后端会自动探测 `GET {LLM_BASE_URL}/models`。

---

## 二、方案一：Docker Compose 私有化部署（推荐）

支持两种启动方式：**方式 A（推荐）直接拉取官方 GHCR 多架构预构建镜像**（零源码、部署和升级最快）；**方式 B 从源码现场构建**（适合定制二次开发或私有内网构建）。

### 2.1 前置条件

- 一台 Linux 服务器或云主机（1 核 1G 内存即可运行；如选择方式 B 源码构建，建议 `>= 2G` 内存或配置 2G Swap）。
- 已安装 Docker 与 Docker Compose v2（执行 `docker compose version` 验证）。

### 2.2 方式 A：使用官方 GHCR 预构建镜像（零源码 · 推荐）

官方镜像 `ghcr.io/balmjs/spec-loop:latest` 原生支持 `linux/amd64` 与 `linux/arm64` 双架构，无需安装 Node.js 或拉取源码。

> 💡 **运维面板兼容提示**：任意支持 Docker Compose 的可视化运维面板（如 **1Panel**、**Coolify**、**Portainer** 等）均可直接导入 [`docker-compose.ghcr.yml`](../docker-compose.ghcr.yml) 与 `.env` 完成部署。

#### 第 1 步：创建服务目录并初始化权限

> ⚠️ **Linux 宿主机必做**：容器内以非特权用户 `node`（`uid=1000, gid=1000`）运行。必须先将 `./data` 属主设为 `1000:1000`，否则容器初始化 SQLite 数据库时会报 `EACCES: permission denied`（切勿使用 `chmod 777`）。

```bash
mkdir -p /opt/spec-loop/data/uploads
cd /opt/spec-loop
chown -R 1000:1000 ./data
```

*(目录路径可按磁盘与运维习惯调整，例如 `/srv/spec-loop` 或独立数据盘目录。)*

#### 第 2 步：下载 Compose 文件与环境变量模板

```bash
curl -fsSL https://raw.githubusercontent.com/balmjs/spec-loop/main/docker-compose.ghcr.yml -o docker-compose.yml
curl -fsSL https://raw.githubusercontent.com/balmjs/spec-loop/main/.env.example -o .env
```

#### 第 3 步：编辑 `.env`

`docker-compose.yml` 已在容器层锁定 `NODE_ENV=production`、`RUNTIME=node`、`PORT=3000` 与 `DATA_DIR=/app/data`，只需修改以下业务与安全配置（其余 27 项完整配置如企业 SMTP、私网 Webhook 等请对照 [第五章：环境变量完整配置参考](#五环境变量完整配置参考)）：

```dotenv
# 必须与浏览器实际访问协议和域名严格一致（不要带末尾斜杠）
APP_BASE_URL=https://specloop.example.com

# 请使用 `openssl rand -hex 32` 生成 64 位随机密钥
AUTH_JWT_SECRET=<替换为随机64位hex密钥>
AUTH_EMAIL_FROM="SpecLoop <noreply@auth.example.com>"
# 逗号分隔，支持精确邮箱、@企业域名通配，或 * 开放登录
AUTH_ALLOWED_EMAILS=@example.com
# 管理员邮箱（登录后拥有 /admin 权限）
ADMIN_GRANTS=admin@example.com

# 邮件通道：公网使用 resend，纯内网使用 smtp，或设为 console 在容器日志查看 6 位验证码
MAIL_PROVIDER=resend
RESEND_API_KEY=re_xxxxxxxxxxxx

# 大模型网关
LLM_BASE_URL=https://api.openai.com/v1
LLM_API_KEY=sk-xxxxxxxxxxxx
LLM_DEFAULT_MODEL=gpt-4o-mini
```

#### 第 4 步：拉取镜像并启动

```bash
docker compose pull
docker compose up -d
```

#### 第 5 步：配置 HTTPS 入口（二选一）

`docker-compose.yml` 默认仅绑定 `127.0.0.1:3000:3000`（不直接向公网暴露明文端口），推荐以下任一方式提供 HTTPS：

- **Cloudflare Tunnel（免开防火墙端口、自动 HTTPS）**：
  在 Cloudflare Zero Trust 创建 Tunnel，将公网域名（如 `specloop.example.com`）指向宿主机 `http://127.0.0.1:3000`（如 `cloudflared` 在同一 Docker 网络中，可指向 `http://specloop-app:3000`），宿主机防火墙无需放行 3000 端口。
- **Nginx / Caddy 反向代理**：
  配置 HTTPS 证书并将请求反向代理至 `http://127.0.0.1:3000`（放宽 `client_max_body_size 50m;` 以支持高清设计稿上传，关闭缓冲并调高超时以防 AI 视觉走查报 504）：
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

#### 第 6 步：上线冒烟校验与后续升级

```bash
# 1. 确认容器健康与镜像来源
docker compose ps
curl -fsS http://127.0.0.1:3000/api/v1/health
# 预期返回：{"ok":true,"service":"spec-loop","runtime":"node","timestamp":"..."}

# 2. 查看启动日志
docker compose logs --tail=30 specloop
```

浏览器访问你的 `https://` 域名，依次验证：
1. 使用 `ADMIN_GRANTS` 邮箱完成无密码登录，并进入 `/admin`。
2. 确认 `/api/v1/llm/models` 可正常拉取模型列表。
3. 创建项目并上传设计图，确认宿主机 `./data/specloop.db` 与 `./data/uploads/` 已落盘；执行 `docker compose restart` 刷新后数据与附件均完整保留。

**后续升级到最新版本**：

```bash
cd /opt/spec-loop

# 可选：大版本升级前对 SQLite 做一次热备份（需宿主机已安装 `sqlite3` 命令行工具）
sqlite3 ./data/specloop.db ".backup './data/specloop.bak-$(date +%F-%H%M).db'"

# 务必使用双 &&（切勿写成单个 &，单个 & 会让 pull 在后台运行、up -d 仍用旧镜像启动）
docker compose pull && docker compose up -d

# 确认容器内实际运行版本与健康状态
docker exec specloop-app node -p "require('./package.json').version"
curl -fsS http://127.0.0.1:3000/api/v1/health

# 可选：清理升级后残留的旧版悬空镜像层
docker image prune -f
```

> **SQLite 自动迁移**：容器启动时会自动幂等执行 `schema.sql` 与全部增量列检查（`ensure*Columns()` / `ensureWorkflowUpgradeSchema()`），Docker 方案升级无需手动执行 SQL 迁移脚本。如需锁死指定版本而非跟随 `:latest`，将 `docker-compose.yml` 中的 `image:` 改为具体标签（如 `ghcr.io/balmjs/spec-loop:1.3.0`）后再执行 `docker compose pull && docker compose up -d`。
>
> **CDN / 反代缓存提醒**：若前置接入了 Cloudflare Tunnel 或反代缓存，请确保 HTML 入口（`/` 与 `index.html`）**绕过边缘缓存（Bypass cache）**。若开启了 `Cache Everything`，升级后仍会返回旧版 `index.html`（指向旧 hash JS）；用 `curl -I https://<你的域名>/` 若看到 `cf-cache-status: HIT`，请去 Cloudflare 后台执行 **Purge Everything** 并排除 HTML 缓存。

---

### 2.3 方式 B：从源码现场构建（适合二次开发或自定义修改）

如果你需要修改源码后自行构建镜像：

```bash
git clone https://github.com/balmjs/spec-loop.git /opt/spec-loop
cd /opt/spec-loop
cp .env.example .env
# 按 2.2 第 3 步编辑 .env

mkdir -p ./data/uploads
chown -R 1000:1000 ./data

# 若服务器内存 <= 1GB，建议先开启 2GB Swap 避免编译 better-sqlite3 / BalmJS 6 时 OOM
docker compose up -d --build
```

验证方式与方式 A 完全一致。

**源码构建后续升级**：

```bash
cd /opt/spec-loop
git pull                                 # 或指定版本：git fetch --tags && git checkout v1.3.0
docker compose up -d --build             # 重新构建前后端镜像，启动时自动幂等升级 SQLite 表结构
docker exec specloop-app node -p "require('./package.json').version"
docker image prune -f                    # 可选：清理旧版悬空镜像层
```

---

## 三、方案二：Cloudflare Workers + D1 + R2 免费全栈部署

适合个人开发者或初创小团队 **¥0 服务器成本** 快速上云（采用 Cloudflare Workers with Static Assets 单体同域架构，前端静态资源直接由边缘节点返回且不计入每日 10 万次 Worker 请求额度）。

### 3.1 前置条件

- 本地开发环境（Linux / macOS / Windows）：Node.js `>= 20`（推荐 `22`）、`pnpm >= 9`。
- Cloudflare 账号前置：登录 Cloudflare Dashboard，进入左侧 **R2 Object Storage** 并点击一次 **Enable R2** 完成首次激活（免费额度内无需扣费；未激活前执行 `wrangler r2 bucket create` 会报错）。

### 3.2 逐步部署步骤

#### 第 1 步：Clone 仓库、安装依赖并登录 Wrangler

```bash
git clone https://github.com/balmjs/spec-loop.git
cd spec-loop
pnpm install --frozen-lockfile
npx wrangler login
```

> 若你是从 Fork 的公开仓库进行部署，建议单独切一个不推送到远端的本地分支（例如 `git checkout -b local/cf-deploy`），避免将真实的 `database_id`、邮箱或域名误提交到公开仓库。

#### 第 2 步：创建 D1 数据库与 R2 存储桶

```bash
# 1. 创建 D1 数据库（记下终端输出的 database_id）
npx wrangler d1 create specloop-db

# 2. 创建 R2 存储桶（需已在 Dashboard 激活过 R2）
npx wrangler r2 bucket create specloop-assets
```

#### 第 3 步：修改根目录 `wrangler.toml`

编辑根目录 [`wrangler.toml`](../wrangler.toml) 中的以下配置项（其余保持默认即可）：

```toml
[[d1_databases]]
binding = "DB"
database_name = "specloop-db"
database_id = "<替换为第 2 步输出的 database_id>"

[vars]
NODE_ENV = "production"
RUNTIME = "cloudflare"
# 必须与实际线上访问 URL 完全一致；若先使用 *.workers.dev 域名，可在第 6 步拿到实际地址后回填并重新 deploy
APP_BASE_URL = "https://specloop.example.com"
AUTH_EMAIL_FROM = "SpecLoop <noreply@auth.example.com>"
AUTH_ALLOWED_EMAILS = "*"
ADMIN_GRANTS = "admin@example.com"
LLM_BASE_URL = "https://api.openai.com/v1"
LLM_DEFAULT_MODEL = "gpt-4o-mini"
# LLM_MODELS = "gpt-4o-mini,gpt-4o"
```

#### 第 4 步：初始化远程 D1 表结构

```bash
npx wrangler d1 execute specloop-db --remote --file=./server/db/schema.sql
```

> 全新 D1 数据库直接执行 `schema.sql` 即可，已包含全部表结构与索引，无需重复执行 `migrations/`。

#### 第 5 步：写入加密 Secrets

逐条执行以下命令并按提示输入对应密钥：

```bash
# 签发 HttpOnly Cookie 与 PageSpec PAT 的 JWT 密钥
openssl rand -hex 32 | npx wrangler secret put AUTH_JWT_SECRET

# Resend 邮件服务密钥
npx wrangler secret put RESEND_API_KEY

# 大模型网关 API Key
npx wrangler secret put LLM_API_KEY
```

可选：如需静态锁定全局入站 Release Webhook 密钥，可执行：

```bash
openssl rand -hex 24 | npx wrangler secret put GLOBAL_RELEASE_WEBHOOK_SECRET
```

#### 第 6 步：构建静态前端并部署 Worker

```bash
pnpm cf:deploy
```

该命令依次执行 `pnpm lint:style && pnpm lint:clean && pnpm build:web && wrangler deploy`，部署完成后终端会输出线上访问地址（例如 `https://spec-loop.<your-subdomain>.workers.dev`）。

> **提示**：如果你使用默认 `*.workers.dev` 域名且第 3 步填的是占位 `APP_BASE_URL`，请将第 6 步输出的真实 `https://...workers.dev` 地址回填到 `wrangler.toml` 的 `APP_BASE_URL`，再执行一次 `npx wrangler deploy` 使环境变量生效。

#### 第 7 步：绑定自定义域名（可选）与上线冒烟校验

1. **绑定自定义域名（可选）**：在 **Cloudflare Dashboard -> Workers & Pages -> `spec-loop` -> Settings -> Domains & Routes** 添加自定义域名（如 `specloop.example.com`），并确保 `wrangler.toml` 中的 `APP_BASE_URL` 与之一致。
2. **健康检查**：
   ```bash
   curl -fsS https://<你的线上域名>/api/v1/health
   # 预期返回：{"ok":true,"service":"spec-loop","runtime":"cloudflare","timestamp":"..."}
   ```
3. **功能冒烟测试**：
   - 打开 `https://<你的线上域名>`，使用 `ADMIN_GRANTS` 中的邮箱测试无密码登录（6 位验证码 / Magic Link）。
   - 验证 `/admin` 管理后台访问权限与模型列表探测（`/api/v1/llm/models`）。
   - 创建项目并上传设计图，确认 R2 写入与 `/uploads/*` 图片读取正常。

### 3.3 升级已有 Cloudflare Workers / D1 部署

当从旧版本升级已有 Cloudflare Workers 部署时，请按「**依次执行当前版本之后新增的全部增量 D1 迁移 SQL → 再发布新 Worker**」的顺序操作；因增量 `ALTER TABLE` 向下兼容旧版 Worker，整个过程可实现零停机：

| 跨版本区间 | 需依次执行的远程 D1 迁移文件 |
| :--- | :--- |
| 全新部署（任意版本） | **仅执行** `server/db/schema.sql`（切勿重复执行 `migrations/`） |
| `v1.0.0` 之前 → `v1.0.0` | `001_add_design_asset_vision_audit.sql` |
| `v1.0.0` → `v1.1.0` | `002_enhance_notifications.sql` |
| `v1.1.0` → `v1.2.0` | `003_user_directory.sql` |
| `v1.2.0` → `v1.3.0` | `004_workflow_closed_loop.sql` |
| 跨多个版本升级（如 `v1.0.0` → `v1.3.0`） | 按编号依次执行中间全部新增文件（先 `002`、`003` 再 `004`） |

```bash
# 1. 暂存本地 wrangler.toml 配置，拉取最新代码并安装依赖
git stash push -m "local wrangler.toml" wrangler.toml
git pull
# 若你从个人 Fork 部署且 Fork 尚未同步上游，可直接从官方仓库拉取对应版本标签：
# git pull https://github.com/balmjs/spec-loop.git v1.3.0
git stash pop
pnpm install --frozen-lockfile

# 2. 对远程 D1 按编号依次执行当前版本之后新增的迁移脚本（务必带 --remote）
# 示例：从 v1.0.0 跨 3 个迭代升至 v1.3.0，依次执行 002、003 与 004：
npx wrangler d1 execute specloop-db --remote --file=./server/db/migrations/002_enhance_notifications.sql
npx wrangler d1 execute specloop-db --remote --file=./server/db/migrations/003_user_directory.sql
npx wrangler d1 execute specloop-db --remote --file=./server/db/migrations/004_workflow_closed_loop.sql

# 3. 重新构建静态资源并发布 Worker
pnpm cf:deploy

# 4. 校验线上健康状态（若配置过 Cache Everything，请顺手在 Cloudflare 后台 Purge Everything）
curl -fsS https://<你的线上域名>/api/v1/health
```

> **升级注意事项**：
> - **切勿重复执行已应用过的迁移脚本**：SQLite 的 `ALTER TABLE ... ADD COLUMN` 在列已存在时会报重复列错误。
> - **零开销自愈兜底**：通知模块（`v1.1.0+`）、用户目录模块（`v1.2.0+`）与工作流闭环及 Stage 5 自动发布触发器升级（`v1.3.0+`）均内置平时 0 额外查询的 D1 缺列自愈机制（即使遗漏执行对应迁移 SQL 也能在首次请求自动补列重试）；但生产环境仍强烈建议按上述顺序先显式执行迁移再发版。完整版本与迁移文件索引见 [`server/db/migrations/README.md`](../server/db/migrations/README.md)。

---

## 四、方案三：源码构建 + Linux `systemd` 部署

适合禁止安装 Docker 的受管内网传统 Linux 虚拟机（Ubuntu / Debian / Rocky / AlmaLinux）。采用 Linux 原生 `systemd` 单进程托管，**零第三方进程守护依赖**，且天然避免多进程集群模式导致单文件 SQLite 锁库（`SQLITE_BUSY`）的风险。

### 4.1 前置环境

- Linux 服务器已安装 Node.js `>= 20`（推荐 `22`）、`pnpm >= 9`（推荐 `pnpm@12`）与 C++ 编译工具链（供 `better-sqlite3` 原生编译）：
  ```bash
  # Ubuntu / Debian 示例
  apt-get update && apt-get install -y build-essential python3 curl git
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
  npm install -g pnpm@12
  ```
- 记下 `which node` 输出的绝对路径（通常为 `/usr/bin/node`），下方配置 `systemd` 时使用。

### 4.2 拉取源码、初始化数据库并编译

```bash
# 1. 创建无登录权限的专用系统用户
id -u specloop >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin specloop

# 2. 拉取源码并准备 .env（按方案一第 3 步修改 APP_BASE_URL、AUTH_*、MAIL_*、LLM_*）
git clone https://github.com/balmjs/spec-loop.git /opt/spec-loop
cd /opt/spec-loop
cp .env.example .env
vim .env

# 3. 安装依赖、构建前后端并初始化 SQLite 表结构
pnpm install --frozen-lockfile
pnpm build
pnpm db:migrate

# 4. 准备数据目录并授权给运行用户
mkdir -p ./data/uploads
chown -R specloop:specloop /opt/spec-loop
```

### 4.3 注册 `systemd` 服务并开机自启

> `dist-server/node-entry.js` 启动时会自动从 `WorkingDirectory` 读取 `.env`，且 `systemd` 中声明的 `Environment=` 优先级高于 `.env`，可防止误将 `.env.example` 的 `NODE_ENV=development` 带入生产。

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

### 4.4 健康检查、HTTPS 接入与后续升级

```bash
# 1. 检查服务运行状态与日志
systemctl status specloop --no-pager
journalctl -u specloop -n 30 --no-pager

# 2. 健康检查
curl -fsS http://127.0.0.1:3000/api/v1/health
# 预期返回：{"ok":true,"service":"spec-loop","runtime":"node","timestamp":"..."}
```

- **HTTPS 入口与防火墙提醒**：前置 HTTPS 接入方式（Cloudflare Tunnel 或 Nginx / Caddy 反代至 `http://127.0.0.1:3000`）与方案一完全一致。裸机 Node 服务默认监听 `3000` 端口，请确保宿主机防火墙**禁止公网直接访问 3000 端口**，仅通过本机反代或 Tunnel 对外提供 HTTPS。
- **后续升级版本**：
  ```bash
  cd /opt/spec-loop

  # 可选：升级前热备 SQLite（需宿主机已安装 `sqlite3` 命令行工具）
  sqlite3 ./data/specloop.db ".backup './data/specloop.bak-$(date +%F-%H%M).db'"

  git pull                                 # 或指定版本：git fetch --tags && git checkout v1.3.0
  pnpm install --frozen-lockfile
  pnpm build
  pnpm db:migrate                          # 幂等应用 schema.sql 与全部增量列检查
  chown -R specloop:specloop /opt/spec-loop
  systemctl restart specloop

  # 确认版本与运行状态
  node -p "require('./package.json').version"
  systemctl status specloop --no-pager
  curl -fsS http://127.0.0.1:3000/api/v1/health
  ```
  *(若前置经过 Cloudflare Tunnel 或 CDN 边缘缓存，请确保 `/` 与 `index.html` 绕过缓存，或在升级后清理缓存。)*

---

## 五、环境变量完整配置参考

下表收录 [`.env.example`](../.env.example) 中的全部 27 个可配置项。标注「密钥」的敏感项在 Cloudflare Workers 方案下须通过 `npx wrangler secret put <KEY>` 加密写入，切勿明文提交到 `wrangler.toml`。

### 5.1 基础运行底座

> Docker Compose（`docker-compose.ghcr.yml` / `docker-compose.yml`）与 `systemd` 单元文件均已锁定 `NODE_ENV`、`RUNTIME`、`PORT` 与 `DATA_DIR`，日常只需修改 `APP_BASE_URL`。

| 变量名 | 适用范围 | 默认值 | 用途说明 |
| :--- | :--- | :--- | :--- |
| `APP_BASE_URL` *(必填)* | 全平台 | `http://localhost:8080` | 浏览器实际访问的协议与域名（`https://...`，不带末尾斜杠），用于签发 `Secure` Cookie、Magic Link 与 Webhook 地址 |
| `NODE_ENV` | 全平台 | `development` / `production` | 运行环境标识（`production` 启用生产安全策略；Docker 与 `systemd` 已锁定） |
| `RUNTIME` | 全平台 | `node` | 运行时适配器：`node`（Docker / `systemd`）或 `cloudflare`（Workers + D1 + R2） |
| `PORT` | Docker / `systemd` | `3000` | Node.js 服务端内部监听端口 |
| `DATA_DIR` | Docker / `systemd` | `./data` | SQLite 数据库（`specloop.db`）与上传附件（`uploads/`）持久化目录（Docker 内锁定为 `/app/data`） |

### 5.2 无密码鉴权、安全与策略开关

| 变量名 | 适用范围 | 默认值 | 用途说明 |
| :--- | :--- | :--- | :--- |
| `AUTH_JWT_SECRET` *(必填 · 密钥)* | 全平台 | 开发默认串 | 64 位高熵密钥（`openssl rand -hex 32` 生成），签发 HttpOnly Cookie 与 PageSpec PAT |
| `AUTH_EMAIL_FROM` | 全平台 | `SpecLoop <noreply@specloop.local>` | 登录验证码与 Magic Link 发件人地址 |
| `AUTH_ALLOWED_EMAILS` | 全平台 | `*` | 逗号分隔的精确邮箱、`@企业域名` 后缀、`*`，或设为 `none`/空串关闭通配符基线（仅 `/users` 目录成员、`ADMIN_GRANTS` 与单项目受邀外部协作者可登录） |
| `ADMIN_GRANTS` | 全平台 | 空 | 环境变量锁定的根超管邮箱列表（逗号分隔，`ENV LOCKED`）：拥有 `/admin` 与 `/users` 最高权限，不可在页面被停用、降权或删除 |
| `PROJECT_CREATION_POLICY` | 全平台 | `members` | `members`（白名单内部成员与超管均可建项目）或 `admins_only`（仅超管可建项目） |
| `AUTH_OTP_TTL_SECONDS` | 全平台 | `600` | 6 位登录验证码与 Magic Link 有效时长（秒，下限 `60`） |
| `AUTH_SESSION_TTL_DAYS` | 全平台 | `7` | 登录态 Cookie 持久化天数（下限 `1`） |
| `NOTIFICATION_POLL_ENABLED` | 全平台 | `false` | 站内信后台定时轮询开关（默认 `false` 防刷 Cloudflare 10 万次/天额度；关闭时仍支持首屏、切回前台与点开铃铛刷新） |
| `NOTIFICATION_POLL_INTERVAL_SECONDS` | 全平台 | `30` | 开启轮询后的刷新间隔（秒，下限 `10`；设为 `0` 等价关闭） |
| `ALLOW_PRIVATE_WEBHOOKS` | Docker / `systemd` | `false` | 出站 Webhook 安全开关（涵盖 IM 机器人与 Stage 5 出站部署触发器）：默认拦截内网/回环 IP 防 SSRF；仅纯内网对接内网机器人、`n8n` 或回环/局域网部署接收服务时设为 `true` |
| `GLOBAL_RELEASE_WEBHOOK_SECRET` *(密钥)* | 全平台 | 自动存库 | 可选：静态锁定全局入站 `/api/v1/webhooks/release/global` 密钥；留空则自动存库并可在 `/admin` 一键轮换 |

### 5.3 登录验证码发信通道

| 变量名 | 适用范围 | 默认值 | 用途说明 |
| :--- | :--- | :--- | :--- |
| `MAIL_PROVIDER` | 全平台 | `auto` | `auto` \| `resend` \| `smtp`（仅 Docker/Node）\| `console`（服务端日志输出 6 位验证码） |
| `RESEND_API_KEY` *(密钥)* | 全平台 | 空 | Resend HTTPS 发信密钥（`re_...`），公网部署首选 |
| `SMTP_HOST` | Docker / `systemd` | 空 | 企业内网 SMTP 服务器地址（如 `smtp.exmail.qq.com`） |
| `SMTP_PORT` | Docker / `systemd` | `465` | SMTP 端口（隐式 TLS 常用 `465`，STARTTLS 常用 `587`） |
| `SMTP_SECURE` | Docker / `systemd` | `true` | 端口 `465` 填 `true`，使用 STARTTLS（`587`）时填 `false` |
| `SMTP_USER` | Docker / `systemd` | 空 | SMTP 发信认证账号 / 发件邮箱 |
| `SMTP_PASS` *(密钥)* | Docker / `systemd` | 空 | SMTP 登录密码或客户端专用授权码 |

### 5.4 统一 OpenAI 兼容大模型网关

| 变量名 | 适用范围 | 默认值 | 用途说明 |
| :--- | :--- | :--- | :--- |
| `LLM_BASE_URL` *(必填)* | 全平台 | 空 | OpenAI 兼容 API 基地址（不带末尾 `/chat/completions`，支持 OpenAI / DeepSeek / OpenRouter / Ollama / vLLM 等） |
| `LLM_API_KEY` *(密钥)* | 全平台 | 空 | 大模型网关 API Key（内网免密 Ollama / vLLM 可留空） |
| `LLM_DEFAULT_MODEL` | 全平台 | 自动取首项 | 默认模型 ID（如需使用 Stage 2 视觉走查，请选择支持图像输入的多模态模型） |
| `LLM_MODELS` | 全平台 | 自动探测 `/models` | 可选：逗号分隔的模型白名单；配置后覆盖自动探测并限制后端仅允许调用白名单模型 |

---

## 六、日常备份与高频故障排查

### 6.1 SQLite 零停机热备份（Docker / `systemd`）

*（需宿主机安装 `sqlite3` 命令行工具，如 `apt-get install -y sqlite3`。）*

```bash
# 每日凌晨 3 点热备并保留最近 14 天（建议写入 crontab）
0 3 * * * mkdir -p /opt/spec-loop/backups && sqlite3 /opt/spec-loop/data/specloop.db ".backup '/opt/spec-loop/backups/specloop-$(date +\%F).db'" && find /opt/spec-loop/backups -name "*.db" -mtime +14 -delete
```

*(如需完整备份设计图附件，一并同步 `./data/uploads/` 目录即可。)*

### 6.2 常见问题

1. **输入验证码登录成功，却立刻跳回 `/login`？**
   - 检查 `.env` 或 `wrangler.toml` 中的 `APP_BASE_URL` 协议是否与浏览器访问地址一致。当 `APP_BASE_URL=https://...` 时，服务端会签发 `Secure` Cookie，若临时通过纯 `http://` 访问会被浏览器丢弃。
2. **启动日志报 `EACCES: permission denied` 或 `SQLITE_CANTOPEN`？**
   - Docker 方案请确认宿主机 `./data` 属主为 `1000:1000`（`chown -R 1000:1000 ./data`）；`systemd` 方案请确认目录属主为 `specloop:specloop`。
3. **无邮件服务时如何本地/内网临时测试登录？**
   - 将 `MAIL_PROVIDER=console`（或留空 `RESEND_API_KEY` 与 `SMTP_HOST`），请求登录验证码后直接从 `docker compose logs` 或 `journalctl -u specloop` 中查看输出的 6 位验证码。
4. **升级 Docker / `systemd` / Workers 后，强刷浏览器页面还是旧版本？**
   - **检查是否误用单个 `&`（Docker）**：`docker compose pull & docker compose up -d` 会把 `pull` 放到后台并立刻拿本地旧镜像执行 `up -d`。务必用 **`&&`**，并用 `docker exec specloop-app node -p "require('./package.json').version"` 确认容器实际版本。
   - **检查 Cloudflare / CDN 边缘缓存**：执行 `curl -I https://<你的域名>/`，若看到 `cf-cache-status: HIT`，说明边缘节点缓存了旧版 `index.html`。前往 Cloudflare **Caching -> Configuration -> Purge Everything** 清理缓存，并在 Cache Rules 中对 HTML / `/` 设置 **Bypass cache**（仅缓存带 hash 的静态资源）。
   - **对比源站与公网域名返回的 JS 文件名**：分别执行 `curl -s http://127.0.0.1:3000/ | grep -oE 'src="[^"]+\.js"'` 与 `curl -s https://<你的域名>/ | grep -oE 'src="[^"]+\.js"'`，若不一致请同时核对 Cloudflare Tunnel / 反代配置与多套部署对应的域名指向。
