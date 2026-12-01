# SpecLoop 部署指南

[English](DEPLOYMENT.md) | 简体中文

> 适用版本：`SpecLoop v1.0+`  
> 技术栈：BalmJS 6 + Vue 3 + Hono 双栖运行时（Cloudflare Workers / Docker / Node.js）

本文档记录经实操验证的 SpecLoop 部署流程。当前已完成 **方案一（Cloudflare Workers + D1 + R2）** 的完整验证；Docker Compose 与源码 + PM2 方案将在实测通过后陆续补全。

---

## 目录

1. [前置准备：无密码登录邮件服务 (Resend) 与大模型网关 (`LLM_*`)](#一前置准备无密码登录邮件服务与大模型网关)
2. [方案一：Cloudflare Workers + D1 + R2 全栈部署（已实测通过）](#二方案一cloudflare-workers--d1--r2-全栈部署)
3. [方案二：Docker Compose 私有化部署（待补充）](#三方案二docker-compose-私有化部署待补充)
4. [方案三：源码 Clone + PM2 手动部署（待补充）](#四方案三源码-clone--pm2-手动部署待补充)

---

## 一、前置准备：无密码登录邮件服务与大模型网关

### 1.1 配置 Resend 无密码登录发码服务

SpecLoop 使用无密码登录（6 位验证码 / Magic Link），内部流转通知已收敛为站内信与 IM 群机器人，邮件服务仅在登录时调用：

1. 注册并登录 [Resend](https://resend.com)（免费版提供每月 3,000 封、每日 100 封）。
2. 在 **API Keys -> Create API Key** 创建以 `re_` 开头的密钥，作为 `RESEND_API_KEY`。
3. 配置发信域名：
   - **生产/正式测试**：在 **Domains -> Add Domain** 添加自有发信子域（如 `auth.example.com`），完成 SPF / DKIM DNS 验证后，发件人设为 `SpecLoop <noreply@auth.example.com>`。
   - **快速冒烟测试**：可直接使用 Resend 沙盒发件人 `SpecLoop <onboarding@resend.dev>`，但仅支持向注册该 Resend 账号的同一邮箱发送邮件。

### 1.2 配置 OpenAI 兼容大模型网关（`LLM_*`）

SpecLoop 通过标准 OpenAI 兼容接口（`/chat/completions` 与可选 `/models`）接入任意公网或私有模型：

- `LLM_BASE_URL`（必填）：API 基地址，不带末尾 `/chat/completions`（例如 `https://api.openai.com/v1`、`https://api.deepseek.com/v1`、`https://openrouter.ai/api/v1`）。
- `LLM_API_KEY`（条件必填）：对应网关的 API Key。
- `LLM_DEFAULT_MODEL`（建议填写）：默认模型 ID（如 `gpt-4o-mini`、`deepseek-chat`；若需使用 Stage 2 视觉走查，请选用支持图像输入的多模态模型）。
- `LLM_MODELS`（可选）：逗号分隔的模型白名单；留空时后端会自动探测 `GET {LLM_BASE_URL}/models`。

---

## 二、方案一：Cloudflare Workers + D1 + R2 全栈部署

### 2.1 架构与前置条件

- **架构**：采用 **Cloudflare Workers with Static Assets** 单体同域架构，BalmJS 6 构建产物 `./dist` 与 Hono API（`/api/*`、`/uploads/*`）运行在同一域名下，免 CORS、HttpOnly Cookie 开箱即用。
- **本机环境**：Node.js `>= 22`、`pnpm >= 9`。
- **Cloudflare 账号前置**：登录 Cloudflare Dashboard，进入左侧 **R2 Object Storage** 并点击一次 **Enable R2** 完成首次激活（免费额度内无需扣费；未激活前执行 `wrangler r2 bucket create` 会报错）。

### 2.2 逐步部署步骤

#### 第 1 步：Clone 仓库、安装依赖并登录 Wrangler

```bash
git clone https://github.com/balmjs/spec-loop.git
cd spec-loop
pnpm install --frozen-lockfile
npx wrangler login
```

> 若你是从 Fork 的公开仓库进行测试，建议单独切一个不推送到远端的本地分支（例如 `git checkout -b local/cf-deploy`），避免将真实的 `database_id`、邮箱或域名误提交到公开仓库。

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

- `AUTH_ALLOWED_EMAILS`：公开试用可保持 `"*"`；如需限制登录范围，可填写逗号分隔的邮箱或域名后缀（如 `"admin@example.com,@example.com"`）。
- `ADMIN_GRANTS`：填写管理员登录邮箱，该账号登录后可访问 `/admin` 管理面板。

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

该命令依次执行 `pnpm lint:style && pnpm lint:clean && pnpm build:web && wrangler deploy`。部署完成后终端会输出线上访问地址（例如 `https://spec-loop.<your-subdomain>.workers.dev`）。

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

## 三、方案二：Docker Compose 私有化部署（待补充）

> 实测完成后补充完整步骤与注意事项。

---

## 四、方案三：源码 Clone + PM2 手动部署（待补充）

> 实测完成后补充完整步骤与注意事项。
