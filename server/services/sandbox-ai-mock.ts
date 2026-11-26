/**
 * Zero-Cost Sandbox AI Simulation Engine (Workers-pure)
 * Used when SANDBOX_AI_MODE=mock or when public demo daily/IP real LLM quota is exhausted,
 * keeping interactive Demo UX uninterrupted while guaranteeing a hard $0 ceiling on abuse.
 */

import type {
  GeneratedPrdPayload,
  GeneratedTestItemInput,
  UiStateChecklistItem,
} from '../ai/llm-router.js';
import { extractMarkdownH2Headings } from '../utils/crypto.js';

export type SimulationReason = 'mock_mode' | 'daily_limit' | 'ip_hourly_limit' | 'unconfigured';

function buildSimulationNote(reason: SimulationReason): string {
  if (reason === 'daily_limit') {
    return 'Demo 沙盘今日真实 AI 体验总配额已用完，已自动切换为内置零成本演示仿真引擎';
  }
  if (reason === 'ip_hourly_limit') {
    return '当前访客本小时真实 AI 体验次数已达上限，已自动切换为内置演示仿真引擎';
  }
  if (reason === 'unconfigured') {
    return '当前沙盘未配置上游 LLM_BASE_URL，已使用内置演示仿真引擎';
  }
  return '当前沙盘运行于零成本仿真模式（SANDBOX_AI_MODE=mock），私有化部署后可直连任意 OpenAI 兼容模型';
}

export function buildSimulatedPrd(params: {
  title: string;
  rawInput: string;
  existingPrd?: string;
  reason: SimulationReason;
}): GeneratedPrdPayload {
  const note = buildSimulationNote(params.reason);
  const summary = params.rawInput.trim().slice(0, 320) || params.title;
  const prdMarkdown = params.existingPrd?.trim()
    ? `${params.existingPrd.trim()}\n\n## 补充迭代说明（Demo 仿真润色）\n> ℹ️ ${note}\n\n- 已纳入最新补充诉求：${summary}\n- 强化幂等防重、异常提示与空态兜底交互约束。`
    : `# ${params.title}

> ℹ️ ${note}

## 1. 背景与目标
围绕「${params.title}」落地可闭环交付的最小可用版本，核心需求摘要：${summary}

## 2. 核心业务流程
\`\`\`mermaid
flowchart LR
  A[用户进入功能入口] --> B{权限与前置校验}
  B -- 通过 --> C[提交核心业务操作]
  B -- 未通过 --> D[展示明确引导提示]
  C --> E{服务端幂等校验}
  E -- 成功 --> F[更新视图并同步状态]
  E -- 冲突/异常 --> G[展示可重试错误反馈]
\`\`\`

## 3. 页面功能与字段规则
| 字段/模块 | 类型 | 必填 | 校验与交互规则 |
| :--- | :--- | :---: | :--- |
| 核心标题 / 标识 | String | 是 | 2–64 字符，自动去除首尾空白 |
| 状态切换 / 提交动作 | Action | 是 | 提交期间按钮置灰防连点，返回明确成功/失败提示 |
| 列表与筛选视图 | List | 是 | 默认按更新时间倒序，支持空态占位引导 |

## 4. 异常分支与边界条件
- **并发防重**：客户端提交期禁用主按钮，服务端基于唯一键/版本号校验返回 \`409 Conflict\`。
- **空数据状态**：列表为空时展示统一空态占位组件与主操作入口。
- **弱网与超时**：请求超时或返回 5xx 时保留用户已填表单内容，允许一键重试。

## 5. 验收指标与埋点诉求
- 主流程端到端操作零未捕获 Console 报错与 5xx 响应；
- 关键按钮点击、提交成功与失败原因上报基础埋点。`;

  return {
    model: 'demo-simulator',
    provider: 'demo-simulator',
    maskedCount: 0,
    prdMarkdown,
    auditQuestions: [
      {
        id: 'q1',
        question: `「${params.title}」在并发重复提交时应如何处理？`,
        options: ['返回 409 并提示已存在（推荐）', '静默幂等覆盖旧记录'],
        resolved: false,
      },
      {
        id: 'q2',
        question: '无数据或接口超时时前端如何兜底展示？',
        options: ['展示标准空态组件 + 一键重试按钮（推荐）', '仅展示纯文字提示'],
        resolved: false,
      },
      {
        id: 'q3',
        question: '无权限角色访问该模块入口时如何交互？',
        options: ['接口返回 403 且前端隐藏/禁用写操作按钮（推荐）', '允许进入但提交时报错'],
        resolved: false,
      },
    ],
  };
}

export function buildSimulatedUiChecklist(params: {
  title: string;
  reason: SimulationReason;
}): { model: string; provider: string; checklist: UiStateChecklistItem[] } {
  return {
    model: 'demo-simulator',
    provider: 'demo-simulator',
    checklist: [
      {
        id: 'ui1',
        state: '核心主态与信息层级',
        priority: 'P0',
        note: `确保「${params.title}」核心操作主按钮在首屏可见，状态徽章对比度 >= 4.5:1`,
        reuseTip: '复用项目现有卡片容器、主次按钮与状态徽章 Token',
        done: false,
      },
      {
        id: 'ui2',
        state: '空态占位与新手引导',
        priority: 'P0',
        note: '当列表或关联数据为空时展示明确空态插画与下一步创建 CTA',
        reuseTip: '复用标准 .sl-empty-state 空态布局组件',
        done: false,
      },
      {
        id: 'ui3',
        state: '加载中 / 禁用防连点态',
        priority: 'P1',
        note: '异步提交期间按钮展示 loading 文案并置灰，防止重复请求',
        reuseTip: '使用按钮原生 :disabled 状态样式与聚焦轮廓',
        done: false,
      },
      {
        id: 'ui4',
        state: '错误告警与二次确认弹窗',
        priority: 'P1',
        note: '区分表单字段级报错与顶栏接口异常告警，破坏性操作使用原生确认弹窗',
        reuseTip: '复用原生 <dialog> 与 .sl-alert--error 语义提示条',
        done: false,
      },
    ],
  };
}

export function buildSimulatedVisionAudit(params: {
  title: string;
  selectedArtboards: Array<{ name: string; sectionAnchor?: string }>;
  otherArtboardNames: string[];
  skippedSvgNames: string[];
  reason: SimulationReason;
}): { model: string; provider: string; report: string; visionDegraded: boolean } {
  const note = buildSimulationNote(params.reason);
  const boardList = params.selectedArtboards.map((a) => `\`${a.name}\``).join('、');
  const skippedBanner =
    params.skippedSvgNames.length > 0
      ? `> ℹ️ 已自动跳过纯矢量 SVG 资源：${params.skippedSvgNames.map((n) => `\`${n}\``).join('、')}\n\n`
      : '';
  const scopeHint =
    params.otherArtboardNames.length > 0
      ? `\n- **边界隔离校验**：已排除同任务其余画板（${params.otherArtboardNames.slice(0, 4).join('、')}），未做跨页误报。`
      : '';

  const report = `${skippedBanner}> 🧪 **Demo 演示仿真走查**（${note}）

### 针对画板 ${boardList} 的局部视觉走查结论

#### ① 已对齐项（✅）
- 主界面核心布局、主操作按钮与任务「${params.title}」PRD 主流程节点对应清晰。
- 关键状态标识与字段分组结构满足开发拆解要求。${scopeHint}

#### ② 当前画板疑似遗漏的边缘状态（⚠️）
- 建议确认提交按钮的 **Loading 防连点态** 与 **接口报错提示条** 是否已在当前页或关联态画板补齐。
- 建议核对超长标题/多行文案在窄屏下的截断（\`text-overflow: ellipsis\`）或折行表现。

#### ③ 前端实现与组件复用注意事项（💡）
- 优先复用项目统一 SCSS 变量与原生 \`<dialog>\` / \`:focus-visible\` 焦点规范，严禁在 \`.vue\` 文件中编写 \`<style>\` 块。`;

  return {
    model: 'demo-simulator',
    provider: 'demo-simulator',
    report,
    visionDegraded: false,
  };
}

export function buildSimulatedTestList(params: {
  title: string;
  prdMarkdown: string;
  reason: SimulationReason;
}): { model: string; provider: string; items: GeneratedTestItemInput[] } {
  const sections = extractMarkdownH2Headings(params.prdMarkdown);
  const s1 = sections[1] || sections[0] || '核心业务流程';
  const s2 = sections[2] || s1;
  const s3 = sections[3] || s1;

  return {
    model: 'demo-simulator',
    provider: 'demo-simulator',
    items: [
      {
        category: '正向主流程',
        boundSection: s1,
        title: `「${params.title}」核心主路径端到端操作成功`,
        steps: '1. 使用具备权限的角色进入功能页面\n2. 填写合法必填字段并提交\n3. 刷新页面确认状态持久化',
        expectedResult: '接口返回 200 且页面立即呈现最新状态，刷新后数据不丢失',
        priority: 'P0',
      },
      {
        category: 'UI与设计图对齐',
        boundSection: s2,
        title: '空态占位与关键按钮状态符合设计规范',
        steps: '1. 切换至无数据条件查看空态\n2. 检查桌面端与窄屏下按钮与文案换行',
        expectedResult: '空态引导展示完整，无元素重叠、溢出或控制台报错',
        priority: 'P1',
      },
      {
        category: '异常与边界值',
        boundSection: s3,
        title: '非法空值与连续快速双击提交防重拦截',
        steps: '1. 留空必填项直接提交\n2. 填合法值后快速连续双击主操作按钮',
        expectedResult: '空值给出明确校验提示；连续点击仅发出 1 次有效写入或返回 409',
        priority: 'P0',
      },
      {
        category: '接口与权限安全',
        boundSection: s3,
        title: '未登录与越权角色写操作被服务端严格拦截',
        steps: '1. 清除登录态调用写接口\n2. 在合规模式下使用非对应角色尝试执行受限阶段操作',
        expectedResult: '未登录返回 401，越权操作返回 403 且数据未被篡改',
        priority: 'P0',
      },
    ],
  };
}
