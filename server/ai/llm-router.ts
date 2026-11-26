/**
 * Unified OpenAI-Compatible LLM Client & Model Catalog Discovery
 * Configured exclusively via LLM_BASE_URL, LLM_API_KEY, LLM_DEFAULT_MODEL, and optional LLM_MODELS allowlist.
 */

import type { AppConfig } from '../types.js';
import { sanitizeForLlm, restoreFromLlm } from './privacy-sanitizer.js';
import { extractMarkdownH2Headings } from '../utils/crypto.js';

export interface AuditQuestion {
  id: string;
  question: string;
  options: string[];
  selected?: string;
  resolved?: boolean;
}

export interface GeneratedPrdPayload {
  model: string;
  provider: string;
  maskedCount: number;
  prdMarkdown: string;
  auditQuestions: AuditQuestion[];
}

export interface UiStateChecklistItem {
  id: string;
  state: string;
  priority: 'P0' | 'P1' | 'P2';
  note: string;
  reuseTip: string;
  done: boolean;
}

export interface GeneratedTestItemInput {
  category: '正向主流程' | 'UI与设计图对齐' | '异常与边界值' | '接口与权限安全';
  boundSection: string;
  title: string;
  steps: string;
  expectedResult: string;
  priority: 'P0' | 'P1' | 'P2';
}

export interface LlmModelCatalog {
  configured: boolean;
  defaultModel: string;
  models: string[];
  source: 'env' | 'remote' | 'fallback_default' | 'unconfigured';
  selectable: boolean;
  warning?: string;
}

export class LlmError extends Error {
  constructor(
    message: string,
    public readonly status: 400 | 502 | 503 = 502
  ) {
    super(message);
    this.name = 'LlmError';
  }
}

const MODELS_CACHE_TTL_MS = 5 * 60 * 1000;
const MODELS_FETCH_TIMEOUT_MS = 5000;
const NON_CHAT_MODEL_PATTERN =
  /(^|[/:_-])(embed|embedding|embeddings|rerank|reranker|bge-|whisper|tts|speech|transcribe|audio|moderation|dall-e|flux|sdxl|stable-diffusion|imagen|veo|sora|text-embedding|jina-embeddings|m3e)/i;

const remoteModelsCache = new Map<string, { expiresAt: number; models: string[] }>();

export function clearLlmModelsCache(): void {
  remoteModelsCache.clear();
}

function dedupeWithDefaultFirst(defaultModel: string, list: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  if (defaultModel) {
    seen.add(defaultModel);
    out.push(defaultModel);
  }
  for (const item of list) {
    const trimmed = item.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function buildAuthHeaders(apiKey: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

function extractMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part: any) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
      .join('\n')
      .trim();
  }
  return '';
}

export function extractJsonBlock(raw: string): any {
  const trimmed = raw.trim();
  const candidates: string[] = [];

  // 1. Direct valid JSON (most common with response_format: json_object)
  candidates.push(trimmed);

  // 2. Strip outermost ```json ... ``` or ``` ... ``` wrapper (greedy so inner ```mermaid``` fences are preserved!)
  const outerFenced = trimmed.match(/^```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?```\s*$/i);
  if (outerFenced?.[1]) {
    candidates.push(outerFenced[1].trim());
  }

  // 3. Prose surrounding a ```json ... ``` block (match up to the LAST ```)
  const jsonFenceStart = trimmed.search(/```json\b/i);
  if (jsonFenceStart >= 0) {
    const afterOpen = trimmed.slice(jsonFenceStart).replace(/^```json[^\r\n]*\r?\n?/i, '');
    const lastFence = afterOpen.lastIndexOf('```');
    if (lastFence > 0) {
      candidates.push(afterOpen.slice(0, lastFence).trim());
    }
  }

  // 4. Fallback: outermost { ... } across the whole response (ignoring inner code blocks)
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  let lastErr: unknown;
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      return JSON.parse(candidate);
    } catch (err) {
      lastErr = err;
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('无法从模型响应中提取合法 JSON');
}

async function fetchRemoteModelIds(config: AppConfig): Promise<string[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MODELS_FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(`${config.llmBaseUrl}/models`, {
      method: 'GET',
      headers: buildAuthHeaders(config.llmApiKey),
      signal: controller.signal,
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    const payload = (await resp.json()) as any;
    const rawEntries: any[] = Array.isArray(payload?.data)
      ? payload.data
      : Array.isArray(payload?.models)
        ? payload.models
        : [];
    const allIds = rawEntries
      .map((entry) => {
        if (typeof entry === 'string') return entry.trim();
        return String(entry?.id || entry?.name || '').trim();
      })
      .filter(Boolean);

    const chatIds = allIds.filter((id) => !NON_CHAT_MODEL_PATTERN.test(id));
    const finalList = chatIds.length > 0 ? chatIds : allIds;
    return Array.from(new Set(finalList)).sort((a, b) => a.localeCompare(b));
  } finally {
    clearTimeout(timer);
  }
}

export async function listAvailableModels(
  config: AppConfig,
  forceRefresh = false
): Promise<LlmModelCatalog> {
  if (!config.llmBaseUrl) {
    return {
      configured: false,
      defaultModel: config.llmDefaultModel,
      models: [],
      source: 'unconfigured',
      selectable: false,
      warning: '未配置 LLM_BASE_URL 环境变量，请先配置 OpenAI 兼容模型接口。',
    };
  }

  // Optional explicit allowlist takes precedence over remote /models
  if (config.llmModels.length > 0) {
    const models = dedupeWithDefaultFirst(config.llmDefaultModel, config.llmModels);
    const defaultModel = config.llmDefaultModel || models[0] || '';
    return {
      configured: true,
      defaultModel,
      models,
      source: 'env',
      selectable: models.length > 1,
    };
  }

  const cacheKey = `${config.llmBaseUrl}::${config.llmApiKey.slice(-8)}`;
  const cached = !forceRefresh ? remoteModelsCache.get(cacheKey) : undefined;
  if (cached && cached.expiresAt > Date.now()) {
    const models = dedupeWithDefaultFirst(config.llmDefaultModel, cached.models);
    const defaultModel = config.llmDefaultModel || models[0] || '';
    return {
      configured: true,
      defaultModel,
      models,
      source: 'remote',
      selectable: models.length > 1,
    };
  }

  try {
    const remoteIds = await fetchRemoteModelIds(config);
    if (remoteIds.length > 0) {
      remoteModelsCache.set(cacheKey, {
        expiresAt: Date.now() + MODELS_CACHE_TTL_MS,
        models: remoteIds,
      });
      const models = dedupeWithDefaultFirst(config.llmDefaultModel, remoteIds);
      const defaultModel = config.llmDefaultModel || models[0] || '';
      return {
        configured: true,
        defaultModel,
        models,
        source: 'remote',
        selectable: models.length > 1,
      };
    }
    throw new Error('上游 /models 返回空模型列表');
  } catch (err: any) {
    const reason = err?.name === 'AbortError' ? '请求超时 (5s)' : err?.message || String(err);
    if (config.llmDefaultModel) {
      return {
        configured: true,
        defaultModel: config.llmDefaultModel,
        models: [config.llmDefaultModel],
        source: 'fallback_default',
        selectable: false,
        warning: `无法获取上游模型列表（${reason}），已使用默认模型 ${config.llmDefaultModel}`,
      };
    }
    return {
      configured: true,
      defaultModel: '',
      models: [],
      source: 'fallback_default',
      selectable: false,
      warning: `无法获取上游模型列表（${reason}），且未设置 LLM_DEFAULT_MODEL`,
    };
  }
}

async function sendChatCompletion(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  imageDataUrls?: string[];
  jsonMode?: boolean;
}): Promise<{ ok: true; content: string } | { ok: false; status: number; errorText: string }> {
  const userContent: any =
    params.imageDataUrls && params.imageDataUrls.length > 0
      ? [
          { type: 'text', text: params.userPrompt },
          ...params.imageDataUrls.slice(0, 6).map((url) => ({
            type: 'image_url',
            image_url: { url },
          })),
        ]
      : params.userPrompt;

  const resp = await fetch(`${params.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: buildAuthHeaders(params.apiKey),
    body: JSON.stringify({
      model: params.model,
      temperature: 0.3,
      ...(params.jsonMode ? { response_format: { type: 'json_object' } } : {}),
      messages: [
        { role: 'system', content: params.systemPrompt },
        { role: 'user', content: userContent },
      ],
    }),
  });

  if (!resp.ok) {
    const errorText = (await resp.text()).slice(0, 300);
    return { ok: false, status: resp.status, errorText };
  }

  const data = (await resp.json()) as any;
  const content = extractMessageText(data?.choices?.[0]?.message?.content);
  if (!content) {
    throw new LlmError(`模型 ${params.model} 返回了空响应，请检查上游服务日志`, 502);
  }
  return { ok: true, content };
}

export class LlmRouter {
  constructor(private config: AppConfig) {}

  private async resolveModel(requestedModel?: string): Promise<string> {
    if (!this.config.llmBaseUrl) {
      throw new LlmError(
        '尚未配置 LLM_BASE_URL 环境变量，请在 .env 或部署平台配置 LLM_BASE_URL、LLM_API_KEY 与 LLM_DEFAULT_MODEL',
        503
      );
    }

    const requested = (requestedModel || '').trim();
    if (this.config.llmModels.length > 0 && requested) {
      const allowed = new Set(dedupeWithDefaultFirst(this.config.llmDefaultModel, this.config.llmModels));
      if (!allowed.has(requested)) {
        throw new LlmError(`模型 "${requested}" 不在 LLM_MODELS 允许列表中`, 400);
      }
    }

    if (requested) return requested;
    if (this.config.llmDefaultModel) return this.config.llmDefaultModel;

    const catalog = await listAvailableModels(this.config);
    if (catalog.defaultModel) return catalog.defaultModel;

    throw new LlmError(
      '尚未配置 LLM_DEFAULT_MODEL，且上游 /models 列表不可用，请在环境变量中明确指定默认模型',
      503
    );
  }

  private async runCompletion(
    systemPrompt: string,
    rawUserPrompt: string,
    options?: {
      model?: string;
      jsonMode?: boolean;
      images?: Array<{ mimeType: string; base64: string }>;
    }
  ): Promise<{ text: string; model: string; maskedCount: number; visionDegraded?: boolean }> {
    const model = await this.resolveModel(options?.model);
    const sanitized = sanitizeForLlm(rawUserPrompt);
    const imageDataUrls =
      options?.images && options.images.length > 0
        ? options.images.map((i) => `data:${i.mimeType};base64,${i.base64}`)
        : undefined;

    let result = await sendChatCompletion({
      baseUrl: this.config.llmBaseUrl,
      apiKey: this.config.llmApiKey,
      model,
      systemPrompt,
      userPrompt: sanitized.sanitizedText,
      imageDataUrls,
      jsonMode: options?.jsonMode,
    });

    // Some OpenAI-compatible gateways/reasoning models reject response_format=json_object with HTTP 400
    if (!result.ok && options?.jsonMode && result.status === 400) {
      result = await sendChatCompletion({
        baseUrl: this.config.llmBaseUrl,
        apiKey: this.config.llmApiKey,
        model,
        systemPrompt,
        userPrompt: sanitized.sanitizedText,
        imageDataUrls,
        jsonMode: false,
      });
    }

    // If vision image_url input is rejected (400/422), retry once as text-only metadata audit
    let visionDegraded = false;
    if (!result.ok && imageDataUrls && (result.status === 400 || result.status === 422)) {
      result = await sendChatCompletion({
        baseUrl: this.config.llmBaseUrl,
        apiKey: this.config.llmApiKey,
        model,
        systemPrompt,
        userPrompt: sanitized.sanitizedText,
        jsonMode: false,
      });
      if (result.ok) {
        visionDegraded = true;
      }
    }

    if (!result.ok) {
      throw new LlmError(
        `LLM 请求失败 (${model}) · HTTP ${result.status}: ${result.errorText || '上游服务返回错误'}`,
        502
      );
    }

    return {
      text: restoreFromLlm(result.content, sanitized.maskMap),
      model,
      maskedCount: sanitized.maskedCount,
      visionDegraded,
    };
  }

  async generatePrd(
    title: string,
    rawInput: string,
    existingPrd?: string,
    model?: string,
    customPrompt?: string
  ): Promise<GeneratedPrdPayload> {
    const extraRules = (customPrompt || '').trim();
    const systemPrompt = `你是资深产研需求架构师。请把用户的产品大白话转化为清晰、严谨、可直接喂给研发 AI 编码的标准 Markdown PRD，同时提出 3 个最容易遗漏的交互/边界漏洞追问。
必须严格输出合法 JSON，不要包含 JSON 以外的解释文字，结构如下：
{
  "prdMarkdown": "# 标题\\n\\n## 1. 背景与目标\\n...\\n## 2. 核心业务流程\\n\`\`\`mermaid\\nflowchart LR\\n...\\n\`\`\`\\n## 3. 页面功能与字段规则\\n...\\n## 4. 异常分支与边界条件\\n...\\n## 5. 验收指标与埋点诉求\\n...",
  "auditQuestions": [
    { "id": "q1", "question": "追问内容", "options": ["推荐方案A", "备选方案B"] }
  ]
}${extraRules ? `\n\n项目级 PM 规范与附加约束（请严格遵循）：\n${extraRules}` : ''}`;

    const userPrompt = existingPrd
      ? `任务标题：${title}\n\n已有 PRD：\n${existingPrd}\n\n用户最新补充/改写诉求：\n${rawInput}`
      : `任务标题：${title}\n\n产品原始想法描述：\n${rawInput}`;

    const res = await this.runCompletion(systemPrompt, userPrompt, { model, jsonMode: true });
    try {
      const parsed = extractJsonBlock(res.text);
      if (!parsed?.prdMarkdown) {
        throw new Error('缺少 prdMarkdown 字段');
      }
      return {
        model: res.model,
        provider: res.model,
        maskedCount: res.maskedCount,
        prdMarkdown: String(parsed.prdMarkdown),
        auditQuestions: Array.isArray(parsed.auditQuestions)
          ? parsed.auditQuestions.map((q: any, idx: number) => ({
              id: String(q.id || `q${idx + 1}`),
              question: String(q.question || ''),
              options: Array.isArray(q.options) ? q.options.map(String) : [],
              resolved: false,
            }))
          : [],
      };
    } catch (err: any) {
      throw new LlmError(
        `模型 (${res.model}) 返回的 PRD JSON 无法解析：${err?.message || String(err)}，请重试或切换模型`,
        502
      );
    }
  }

  async generateUiChecklist(
    title: string,
    prdMarkdown: string,
    componentContext?: string,
    model?: string
  ): Promise<{ model: string; provider: string; checklist: UiStateChecklistItem[] }> {
    const systemPrompt = `你是资深 UI/UX 设计总监。根据 PRD 与团队组件库上下文，输出设计师必须覆盖的 4~6 个界面状态与复用清单。严格输出合法 JSON：
{ "checklist": [{ "id": "ui1", "state": "状态名称", "priority": "P0", "note": "设计要点", "reuseTip": "组件复用建议" }] }`;

    const userPrompt = `任务：${title}\n团队组件库规范：${componentContext || '使用统一 BEM SCSS 令牌与原生语义化交互组件'}\n\nPRD 内容：\n${prdMarkdown.slice(0, 6000)}`;

    const res = await this.runCompletion(systemPrompt, userPrompt, { model, jsonMode: true });
    try {
      const parsed = extractJsonBlock(res.text);
      if (!Array.isArray(parsed?.checklist)) {
        throw new Error('缺少 checklist 数组');
      }
      return {
        model: res.model,
        provider: res.model,
        checklist: parsed.checklist.map((item: any, idx: number) => ({
          id: String(item.id || `ui${idx + 1}`),
          state: String(item.state || '核心界面态'),
          priority: item.priority === 'P0' || item.priority === 'P2' ? item.priority : 'P1',
          note: String(item.note || ''),
          reuseTip: String(item.reuseTip || '复用项目现有设计令牌'),
          done: false,
        })),
      };
    } catch (err: any) {
      throw new LlmError(
        `模型 (${res.model}) 返回的 UI 状态清单 JSON 无法解析：${err?.message || String(err)}`,
        502
      );
    }
  }

  async runVisionAudit(params: {
    title: string;
    prdMarkdown: string;
    selectedArtboards?: Array<{ name: string; sectionAnchor?: string }>;
    artboardNames?: string[];
    otherArtboardNames?: string[];
    skippedSvgNames?: string[];
    images?: Array<{ mimeType: string; base64: string }>;
    designPrompt?: string;
    model?: string;
  }): Promise<{ model: string; provider: string; report: string; visionDegraded: boolean }> {
    const extraRules = (params.designPrompt || '').trim();
    const selectedList: Array<{ name: string; sectionAnchor?: string }> =
      params.selectedArtboards && params.selectedArtboards.length > 0
        ? params.selectedArtboards
        : (params.artboardNames || []).map((name) => ({ name }));
    const selectedSummary = selectedList
      .map((item, idx) =>
        item.sectionAnchor
          ? `${idx + 1}. ${item.name}（锚定 PRD 章节：${item.sectionAnchor}）`
          : `${idx + 1}. ${item.name}`
      )
      .join('\n');
    const otherNames = (params.otherArtboardNames || []).filter(Boolean);

    const systemPrompt = `你是多模态 UI 视觉走查专家。
请严格遵循“按画板局部聚焦”原则执行走查：
1. 先根据本次送审画板名称（若提供锚定 PRD 章节则优先定位该章节）与画面内容，确定当前画板对应 PRD 中的具体页面/状态模块；
2. 仅针对本次送审画板职责范围内，用简洁清晰的 Markdown 分三部分输出：
   - **① 已对齐项（✅）**
   - **② 当前画板疑似遗漏的字段 / 按钮 / 边缘状态（⚠️）**
   - **③ 针对前端实现的视觉与组件复用注意事项（💡）**
3. 若提示中列出了「同任务其余画板目录（不在本次走查范围）」，严禁把归属其他画板/页面的功能模块误报为当前画板遗漏！${extraRules ? `\n\n项目级设计规范与组件复用约束（请一并核查）：\n${extraRules}` : ''}`;

    const userPrompt = [
      `任务名称：${params.title}`,
      `本次送审画板（共 ${selectedList.length} 张）：\n${selectedSummary || '无画板'}`,
      otherNames.length > 0
        ? `同任务其余画板目录（仅作边界背景参考，不在本次走查范围内，切勿将属于这些画板的功能误报为遗漏）：${otherNames.join('、')}`
        : '',
      `PRD 摘要：\n${params.prdMarkdown.slice(0, 5500)}`,
    ]
      .filter(Boolean)
      .join('\n\n');

    const res = await this.runCompletion(systemPrompt, userPrompt, {
      model: params.model,
      images: params.images,
    });

    const banners: string[] = [];
    if (params.skippedSvgNames && params.skippedSvgNames.length > 0) {
      banners.push(
        `> ℹ️ 已自动跳过纯矢量 SVG 资源（不支持多模态位图视觉走查）：${params.skippedSvgNames.map((n) => `\`${n}\``).join('、')}`
      );
    }
    if (res.visionDegraded) {
      banners.push(
        `> ⚠️ 当前所选模型 \`${res.model}\` 不支持图片输入，已自动降级为基于画板元数据的纯文本走查；如需真实看图走查，请在模型下拉框切换多模态视觉模型。`
      );
    }

    const report = banners.length > 0 ? `${banners.join('\n\n')}\n\n${res.text}` : res.text;
    return {
      model: res.model,
      provider: res.model,
      report,
      visionDegraded: Boolean(res.visionDegraded),
    };
  }

  async generateTestList(params: {
    title: string;
    prdMarkdown: string;
    apiSpecMarkdown?: string;
    artboardNames?: string[];
    qaPrompt?: string;
    model?: string;
  }): Promise<{ model: string; provider: string; items: GeneratedTestItemInput[] }> {
    const sections = extractMarkdownH2Headings(params.prdMarkdown);
    const extraRules = (params.qaPrompt || '').trim();
    const systemPrompt = `你是资深 QA 测试架构师。请根据 PRD 需求文档、关联设计画板名称和接口规范，生成 8~14 条可直接逐条勾选验收的结构化测试 TODO 清单。
严格输出合法 JSON：
{
  "items": [
    {
      "category": "正向主流程" | "UI与设计图对齐" | "异常与边界值" | "接口与权限安全",
      "boundSection": "对应的 PRD 二级标题",
      "title": "精炼明确的测试检验项标题",
      "steps": "1. 步骤一\\n2. 步骤二",
      "expectedResult": "可客观判定通过/失败的预期结果",
      "priority": "P0" | "P1" | "P2"
    }
  ]
}${extraRules ? `\n\n项目级 QA 测试基线与附加约束（请优先覆盖）：\n${extraRules}` : ''}`;

    const userPrompt = `任务名称：${params.title}
可用 PRD 章节：${sections.join(' | ') || '核心功能'}
关联设计画板：${(params.artboardNames || []).join('、') || '无额外画板'}

PRD 文档：
${params.prdMarkdown.slice(0, 5500)}

API 接口规格：
${(params.apiSpecMarkdown || '无').slice(0, 2000)}`;

    const res = await this.runCompletion(systemPrompt, userPrompt, {
      model: params.model,
      jsonMode: true,
    });
    try {
      const parsed = extractJsonBlock(res.text);
      if (!Array.isArray(parsed?.items) || parsed.items.length === 0) {
        throw new Error('缺少非空 items 数组');
      }
      const validCats = new Set(['正向主流程', 'UI与设计图对齐', '异常与边界值', '接口与权限安全']);
      return {
        model: res.model,
        provider: res.model,
        items: parsed.items.map((item: any) => ({
          category: validCats.has(item.category) ? item.category : '正向主流程',
          boundSection: String(item.boundSection || sections[0] || ''),
          title: String(item.title || '检验项'),
          steps: String(item.steps || ''),
          expectedResult: String(item.expectedResult || ''),
          priority: item.priority === 'P0' || item.priority === 'P2' ? item.priority : 'P1',
        })),
      };
    } catch (err: any) {
      throw new LlmError(
        `模型 (${res.model}) 返回的测试清单 JSON 无法解析：${err?.message || String(err)}`,
        502
      );
    }
  }
}
