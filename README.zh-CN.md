<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/specloop-wordmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/specloop-wordmark-light.svg" />
    <img alt="SpecLoop" src="./docs/assets/specloop-wordmark-light.svg" height="52" />
  </picture>
</p>

<p align="center">
  <b>产·设·研·测·自动发布全链路 AI 规范闭环平台</b><br />
  <sub><a href="README.md">English</a> | 简体中文 · <a href="https://spec.balmjs.com">官方网站与部署文档</a> · <a href="https://loop.balmjs.com">在线免登沙盘</a></sub>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT" /></a>
  <a href="https://balmjs.com/"><img src="https://img.shields.io/badge/Bundler-BalmJS_6-2196f3.svg" alt="BalmJS 6" /></a>
  <a href="https://spec.balmjs.com"><img src="https://img.shields.io/badge/Companion-PageSpec-6366f1.svg" alt="PageSpec" /></a>
</p>

---

**SpecLoop** 专为打通研发团队在 AI 时代的「需求 ➔ 设计 ➔ 研发 ➔ 实测 ➔ 自动发布」断层而生。基于 **BalmJS 6** + **Vue 3** + **Hono** 双栖架构构建，同一套代码既可零服务器成本部署于 **Cloudflare Workers + D1 + R2**，也可通过 **Docker / Node.js + SQLite** 在企业内网一键私有化落地。

## 核心特性

- **五步全链路 AI 协同闭环**：
  1. **Stage 1 · 产品需求（PM）**：一句话流式生成结构化 Markdown PRD + AI 边界漏洞追问卡片，支持 `@` 引用设计资产。
  2. **Stage 2 · 设计资源与视觉走查（UI）**：双轨接入设计稿——既支持通过 [**PageSpec**](https://github.com/balmjs/page-spec) 一键同步 Figma / Zeplin / Sketch / 蓝湖 / Mockplus / MasterGo / Pixso 等在线设计画板，也支持设计师直接在平台手动上传 `PNG / JPG / SVG / WebP` 设计资源，并由 AI 自动生成必画状态清单与多模态视觉走查。
  3. **Stage 3 · 本地规范同步与多仓提测（DEV）**：一键导出 `<project-root>/specs/{prd,design,api,qa}` 标准目录，配合 `pnpm pull` CLI 与零依赖 stdio MCP Server（`pnpm mcp`）直连 Claude Code / Cursor / Codex 等 AI IDE，支持单任务绑定多代码仓库、分支与 PR 提测。
  4. **Stage 4 · AI 测试门禁（QA）**：AI 自动生成交互式测试 Checklist，100% 勾选放行门禁（合规模式下强制研测分离），联动 PageSpec 一键回传视口截图与报错缺陷包。
  5. **Stage 5 · 终结手工发版黑盒**：实时站内信 + 七大平台群机器人通知（飞书 / 企微 / 钉钉 / Slack / Discord / Telegram / 通用 Webhook）、人工二次确认**出站自动发布触发器**（通用 Webhook / GitLab Pipeline Trigger / GitHub Actions），配合组织级与项目级双层入站 Release Webhook 在全部关联仓库部署完成后自动点亮上线状态。
- **敏捷 ⇄ 合规双模治理**：按项目自由切换「敏捷模式」与「合规职责分离模式」（开发不可自测放行 QA），内置严格状态机守卫、打回重测轮次（`qa_round`）、任务生命周期控制（挂起 / 作废 / 异常回滚）、阶段指派人、`@mention` 评论区与活动时间线。
- **无密码双轨登录与公司用户目录**：支持 6 位 OTP 验证码 + Magic Link 邮件登录（兼容 Resend、内网 SMTP 与本地终端打印），内置独立的 `/users` 用户管理中心，支持 CSV / Excel 模板批量导入花名册、默认职能预置、账号即时停用吊销与 `ADMIN_GRANTS` 两级超管保护。
- **厂商中立 LLM 网关**：标准 OpenAI 兼容接口无缝对接 DeepSeek、OpenAI、OpenRouter、OneAPI 或内网私有 Ollama / vLLM，内置出站隐私掩码脱敏。

## 快速开始（本地开发）

**前置环境（Linux / macOS / Windows）**：`Node.js >= 20`（推荐 `22`）与 `pnpm >= 9`。

```bash
# 1. 安装依赖
pnpm install

# 2. 复制环境变量模板（本地未配 Resend Key 时自动在终端输出 6 位登录验证码）
cp .env.example .env

# 3. 初始化 SQLite 表结构
pnpm db:migrate

# 4. 启动本地全栈开发服务（BalmJS 6 前端 :8080 + Hono API :3000）
pnpm dev
```

## 终端 CLI（`pnpm pull`）与只读 MCP Server（`pnpm mcp`）

[`scripts/specloop-pull.mjs`](./scripts/specloop-pull.mjs) 与 [`scripts/specloop-mcp.mjs`](./scripts/specloop-mcp.mjs) 均为**零外部依赖的 Node.js（`>= 20`）脚本**，支持在 Linux / macOS / Windows 终端与无头 AI Coding Agent 中直接接入，无需依赖浏览器插件：

1. **获取个人访问令牌（PAT，`slp_...`）**：在浏览器登录你的 SpecLoop 实例，访问 `https://<你的-specloop-域名>/auth/extension-connect` 生成并复制 PAT（也可在任意任务的 Stage 3 面板点击 **CLI / MCP** 直接复制预填命令）。
2. **按需选择终端拉取（方式 A）或 MCP 接入（方式 B）**：
   - **方式 A · 在业务代码仓直接拉取任务规格到 `specs/`**：
     ```bash
     # 在你的目标项目根目录执行（写入 ./specs/{prd,design,api,qa}）
     SPECLOOP_URL=https://specloop.example.com \
     SPECLOOP_TOKEN=slp_your_token \
       node /path/to/spec-loop/scripts/specloop-pull.mjs TASK-2026-1001 --out ./specs --qa-failures
     ```
     *（若在 `spec-loop` 仓库内运行，也可直接执行 `SPECLOOP_URL=... SPECLOOP_TOKEN=... pnpm pull TASK-2026-1001`。）*
   - **方式 B · 接入只读 stdio MCP Server（Claude Code / Cursor / Codex）**：
     ```json
     {
       "mcpServers": {
         "specloop": {
           "command": "node",
           "args": ["/path/to/spec-loop/scripts/specloop-mcp.mjs"],
           "env": {
             "SPECLOOP_URL": "https://specloop.example.com",
             "SPECLOOP_TOKEN": "slp_your_token"
           }
         }
       }
     }
     ```
     提供 4 个只读工具：`specloop_list_tasks`、`specloop_get_task_specs`、`specloop_get_qa_failures`、`specloop_pull_task_to_disk`。

## 常用构建与私有化部署命令

```bash
pnpm pull                     # 使用 PAT 直接拉取任务 specs/{prd,design,api,qa} 到本地目录
pnpm mcp                      # 启动零依赖 stdio MCP Server 对接 AI Coding Agent
pnpm lint:style               # 扫描校验 src/ 下所有 .vue 文件严禁包含 <style> 块
pnpm typecheck                # 全栈 Vue + Server TypeScript 严格类型检查
pnpm test                     # 运行 Vitest 安全脱敏与全链路自动化测试
pnpm build                    # BalmJS 6 生产指纹构建 + 后端编译
pnpm start                    # 启动 Node.js 单体生产服务
docker compose -f docker-compose.ghcr.yml up -d  # 推荐：使用官方 GHCR 多架构镜像一键私有化部署
docker compose up -d --build                     # 基于本地源码构建并启动
pnpm cf:deploy                                   # 发布至 Cloudflare Workers (Static Assets + D1 + R2)
```

## 各部署方式快速升级

- **Docker Compose（官方 GHCR 镜像）**：`docker compose pull && docker compose up -d`（务必使用 `&&` 而非单个 `&`；启动时自动幂等升级 SQLite 表结构）
- **Docker Compose（源码构建）**：`git pull && docker compose up -d --build`
- **Cloudflare Workers + D1**：先 `git stash` 保留本地 `wrangler.toml` 并拉取新代码、安装依赖，再按编号依次执行 [`server/db/migrations/`](./server/db/migrations/) 中新增的远程 D1 迁移（`npx wrangler d1 execute specloop-db --remote --file=...`），最后执行 `pnpm cf:deploy`
- **Linux `systemd`**：`git pull && pnpm install --frozen-lockfile && pnpm build && pnpm db:migrate && chown -R specloop:specloop /opt/spec-loop && systemctl restart specloop`

完整跨版本迁移对照表与缓存排查说明详见 [docs/DEPLOYMENT.zh-CN.md](./docs/DEPLOYMENT.zh-CN.md) 与 [CHANGELOG.md](./CHANGELOG.md)。

## 官方文档与配套生态

- **部署指南（Docker / Cloudflare Workers / systemd）**：[docs/DEPLOYMENT.zh-CN.md](./docs/DEPLOYMENT.zh-CN.md)
- **Webhook 外部集成与自动发布指南（IM 机器人 / Stage 5 出站触发 / 入站回执）**：[docs/WEBHOOKS.zh-CN.md](./docs/WEBHOOKS.zh-CN.md)
- **通用部署 Webhook 零依赖参考接收脚本（Node.js）**：[examples/specloop-deploy-agent.mjs](./examples/specloop-deploy-agent.mjs)
- **版本更新日志与升级说明**：[CHANGELOG.md](./CHANGELOG.md)
- **参与贡献与开发规范**：[CONTRIBUTING.md](./CONTRIBUTING.md)
- **官方网站与全场景部署指南**：[https://spec.balmjs.com/docs](https://spec.balmjs.com/docs)
- **在线免登多角色体验沙盘**：[https://loop.balmjs.com](https://loop.balmjs.com)
- **PageSpec 浏览器规范提取插件**：[GitHub](https://github.com/balmjs/page-spec) · [Chrome 商店](https://chromewebstore.google.com/detail/pagespec-%E2%80%94-web-prd-design/bbfpjmdgmgdgiobkfbnnidjbgnbfaeco) · [Firefox 附加组件](https://addons.mozilla.org/en-US/firefox/addon/page-spec/)

## 开源协议

[MIT](./LICENSE) © BalmJS
