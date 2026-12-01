# SpecLoop 部署指南

[English](DEPLOYMENT.md) | 简体中文

> 适用版本：`SpecLoop v1.0+`  
> 技术栈：BalmJS 6 + Vue 3 + Hono 双栖运行时（Docker / Cloudflare Workers / Node.js）

本文档提供 SpecLoop 三套官方部署方案：**方案一（Docker Compose：GHCR 多架构预构建镜像 & 源码构建）**、**方案二（Cloudflare Workers + D1 + R2）** 与 **方案三（源码构建 + Linux `systemd`）**。

---

## 部署方案选型建议

| 方案 | 推荐场景 | 数据库与存储 | 邮件与大模型 |
| :--- | :--- | :--- | :--- |
| **方案一：Docker Compose（首选推荐）** | **中小企业正式生产落地**、云服务器 VPS、公司内网主机 | 宿主机 `./data`（SQLite WAL + 本地附件） | Resend 或内网企业 SMTP；公网 API 或内网 Ollama/vLLM |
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
5. [日常备份与高频故障排查](#五日常备份与高频故障排查)

---

## 一、前置准备：登录发信通道与大模型网关

### 1.1 配置无密码登录发信服务

SpecLoop 使用无密码登录（6 位验证码 / Magic Link）。业务流转通知已收敛为站内信与 IM 群机器人，邮件服务仅在用户登录时调用：

- **公网推荐 — Resend**（免费版每月 3,000 封、每日 100 封）：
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

- 一台 Linux 服务器 / VPS（1 核 1G 内存即可运行；如选择方式 B 源码构建，建议 `>= 2G` 内存或配置 2G Swap）。
- 已安装 Docker 与 Docker Compose v2（执行 `docker compose version` 验证）。

### 2.2 方式 A：使用官方 GHCR 预构建镜像（零源码 · 首选推荐）

官方镜像 `ghcr.io/balmjs/spec-loop:latest` 原生支持 `linux/amd64` 与 `linux/arm64` 双架构，无需安装 Node.js 或拉取源码。

> 💡 **运维面板兼容提示**：任意支持 Docker Compose 的可视化运维面板（如 **1Panel**、**Coolify**、**Portainer** 等）均可直接导入 [`docker-compose.ghcr.yml`](../docker-compose.ghcr.yml) 与 `.env` 完成部署。

#### 第 1 步：创建服务目录并初始化权限

> ⚠️ **Linux 宿主机必做**：容器内以非特权用户 `node`（`uid=1000, gid=1000`）运行。必须先将 `./data` 属主设为 `1000:1000`，否则容器初始化 SQLite 数据库时会报 `EACCES: permission denied`（切勿使用 `chmod 777`）。

```bash
mkdir -p /data/services/spec-loop/data/uploads
cd /data/services/spec-loop
chown -R 1000:1000 ./data
```

*(目录路径可按习惯调整，例如 `/opt/spec-loop`。)*

#### 第 2 步：下载 Compose 文件与环境变量模板

```bash
curl -fsSL https://raw.githubusercontent.com/balmjs/spec-loop/main/docker-compose.ghcr.yml -o docker-compose.yml
curl -fsSL https://raw.githubusercontent.com/balmjs/spec-loop/main/.env.example -o .env
```

#### 第 3 步：编辑 `.env`

`docker-compose.yml` 已在容器层锁定 `NODE_ENV=production`、`RUNTIME=node`、`PORT=3000` 与 `DATA_DIR=/app/data`，只需修改以下业务与安全配置：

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

# 邮件通道：公网使用 resend；纯内网改为 smtp 并填写下方 SMTP_* 参数
MAIL_PROVIDER=resend
RESEND_API_KEY=re_xxxxxxxxxxxx
# 若暂不想配发信服务、仅在日志查看 6 位验证码，可临时设为 MAIL_PROVIDER=console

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

- **Cloudflare Tunnel（免开端口、免配证书，最省心）**：
  在 Cloudflare Zero Trust 创建 Tunnel，将公网域名（如 `specloop.example.com`）指向宿主机 `http://127.0.0.1:3000`（如 `cloudflared` 在同一 Docker 网络中，可指向 `http://specloop-app:3000`），VPS 防火墙无需放行 3000 端口。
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
cd /data/services/spec-loop
docker compose pull
docker compose up -d
```

---

### 2.3 方式 B：从源码现场构建（适合二次开发或自定义修改）

如果你需要修改源码后自行构建镜像：

```bash
git clone https://github.com/balmjs/spec-loop.git /data/services/spec-loop
cd /data/services/spec-loop
cp .env.example .env
# 按 2.2 第 3 步编辑 .env

mkdir -p ./data/uploads
chown -R 1000:1000 ./data

# 若服务器内存 <= 1GB，建议先开启 2GB Swap 避免编译 better-sqlite3 / BalmJS 6 时 OOM
docker compose up -d --build
```

验证方式与方式 A 完全一致。

---

## 三、方案二：Cloudflare Workers + D1 + R2 免费全栈部署

适合个人开发者或初创小团队 **¥0 服务器成本** 快速上云（采用 Cloudflare Workers with Static Assets 单体同域架构，前端静态资源直接由边缘节点返回且不计入每日 10 万次 Worker 请求额度）。

### 3.1 前置条件

- 本机环境：Node.js `>= 22`、`pnpm >= 9`。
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

---

## 四、方案三：源码构建 + Linux `systemd` 部署

适合禁止安装 Docker 的受管内网传统 Linux 虚拟机（Ubuntu / Debian / Rocky / AlmaLinux）。采用 Linux 原生 `systemd` 单进程托管，**零第三方进程守护依赖**，且天然避免多进程集群模式导致单文件 SQLite 锁库（`SQLITE_BUSY`）的风险。

### 4.1 前置环境

- Linux 服务器已安装 Node.js `>= 22`、`pnpm >= 9`（建议 `pnpm@12`）与 C++ 编译工具链（供 `better-sqlite3` 原生编译）：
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
git clone https://github.com/balmjs/spec-loop.git /data/services/spec-loop
cd /data/services/spec-loop
cp .env.example .env
vim .env

# 3. 安装依赖、构建前后端并初始化 SQLite 表结构
pnpm install --frozen-lockfile
pnpm build
pnpm db:migrate

# 4. 准备数据目录并授权给运行用户
mkdir -p ./data/uploads
chown -R specloop:specloop /data/services/spec-loop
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
WorkingDirectory=/data/services/spec-loop
Environment=NODE_ENV=production
Environment=RUNTIME=node
Environment=PORT=3000
Environment=DATA_DIR=/data/services/spec-loop/data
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
  cd /data/services/spec-loop
  git pull
  pnpm install --frozen-lockfile
  pnpm build
  pnpm db:migrate
  chown -R specloop:specloop /data/services/spec-loop
  systemctl restart specloop
  ```

---

## 五、日常备份与高频故障排查

### 5.1 SQLite 零停机热备份（Docker / `systemd`）

```bash
# 每日凌晨 3 点热备并保留最近 14 天（建议写入 crontab）
0 3 * * * mkdir -p /data/services/spec-loop/backups && sqlite3 /data/services/spec-loop/data/specloop.db ".backup '/data/services/spec-loop/backups/specloop-$(date +\%F).db'" && find /data/services/spec-loop/backups -name "*.db" -mtime +14 -delete
```

*(如需完整备份设计图附件，一并同步 `./data/uploads/` 目录即可。)*

### 5.2 常见问题

1. **输入验证码登录成功，却立刻跳回 `/login`？**
   - 检查 `.env` 或 `wrangler.toml` 中的 `APP_BASE_URL` 协议是否与浏览器访问地址一致。当 `APP_BASE_URL=https://...` 时，服务端会签发 `Secure` Cookie，若临时通过纯 `http://` 访问会被浏览器丢弃。
2. **启动日志报 `EACCES: permission denied` 或 `SQLITE_CANTOPEN`？**
   - Docker 方案请确认宿主机 `./data` 属主为 `1000:1000`（`chown -R 1000:1000 ./data`）；`systemd` 方案请确认目录属主为 `specloop:specloop`。
3. **无邮件服务时如何本地/内网临时测试登录？**
   - 将 `MAIL_PROVIDER=console`（或留空 `RESEND_API_KEY` 与 `SMTP_HOST`），请求登录验证码后直接从 `docker compose logs` 或 `journalctl -u specloop` 中查看输出的 6 位验证码。
