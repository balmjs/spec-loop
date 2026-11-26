/**
 * Pure Markdown Selection State Detection & Toggle Operations
 * Enables stateful toolbar button highlighting, toggle ON/OFF, mutual format switching,
 * and exact cursor/selection preservation without jumping to document end.
 */

export interface EditResult {
  value: string;
  start: number;
  end: number;
}

export interface ActiveMarkdownFormats {
  h1: boolean;
  h2: boolean;
  h3: boolean;
  bold: boolean;
  italic: boolean;
  code: boolean;
  ul: boolean;
  ol: boolean;
  todo: boolean;
  quote: boolean;
}

export type InlineFormatKind = 'bold' | 'italic' | 'code';
export type LineFormatKind = 'h1' | 'h2' | 'h3' | 'ul' | 'ol' | 'todo' | 'quote';

interface InlineSpan {
  outerStart: number;
  outerEnd: number;
  markerLen: number;
}

const HEADING_RE = /^(#{1,6})\s+/;
const TODO_RE = /^(\s*)-\s+\[[ xX]\]\s+/;
const UL_RE = /^(\s*)[-*+]\s+/;
const OL_RE = /^(\s*)\d+\.\s+/;
const QUOTE_RE = /^(\s*)>\s?/;

function getLineBounds(value: string, start: number, end: number): { lineStart: number; lineEnd: number } {
  const safeStart = Math.max(0, Math.min(start, value.length));
  const safeEnd = Math.max(safeStart, Math.min(end, value.length));
  const lineStart = value.lastIndexOf('\n', Math.max(0, safeStart - 1)) + 1;
  // If multi-line selection ends right after a newline (column 0 of next line), don't include that trailing line
  const effectiveEnd =
    safeEnd > safeStart && value[safeEnd - 1] === '\n' ? safeEnd - 1 : safeEnd;
  const nextNl = value.indexOf('\n', effectiveEnd);
  const lineEnd = nextNl === -1 ? value.length : nextNl;
  return { lineStart, lineEnd };
}

function findInlineSpanOnLine(
  value: string,
  start: number,
  end: number,
  kind: InlineFormatKind
): InlineSpan | null {
  const safeStart = Math.max(0, Math.min(start, value.length));
  const safeEnd = Math.max(safeStart, Math.min(end, value.length));
  if (value.slice(safeStart, safeEnd).includes('\n')) return null;

  const { lineStart, lineEnd } = getLineBounds(value, safeStart, safeEnd);
  const line = value.slice(lineStart, lineEnd);
  const relStart = safeStart - lineStart;
  const relEnd = safeEnd - lineStart;

  if (kind === 'code') {
    let i = 0;
    while (i < line.length) {
      if (line[i] === '`') {
        let ticks = 0;
        while (i + ticks < line.length && line[i + ticks] === '`') ticks++;
        if (ticks === 1) {
          const close = line.indexOf('`', i + 1);
          if (close > i + 1 && line[close + 1] !== '`') {
            const spanStart = i;
            const spanEnd = close + 1;
            if (relStart >= spanStart && relEnd <= spanEnd) {
              return {
                outerStart: lineStart + spanStart,
                outerEnd: lineStart + spanEnd,
                markerLen: 1,
              };
            }
            i = spanEnd;
            continue;
          }
        }
        i += ticks;
        continue;
      }
      i++;
    }
    return null;
  }

  // Handle * / ** / *** runs cleanly on the line
  const spans: Array<{ start: number; end: number; stars: number }> = [];
  let i = 0;
  while (i < line.length) {
    if (line[i] === '*') {
      let openLen = 0;
      while (i + openLen < line.length && line[i + openLen] === '*') openLen++;
      if (openLen >= 1 && openLen <= 3) {
        // Look for matching closing run of same star length (or larger containing run)
        const target = '*'.repeat(openLen);
        let searchFrom = i + openLen;
        let closedAt = -1;
        while (searchFrom < line.length) {
          const idx = line.indexOf(target, searchFrom);
          if (idx === -1) break;
          const prevStar = idx > 0 && line[idx - 1] === '*';
          const nextStar = idx + openLen < line.length && line[idx + openLen] === '*';
          if (!prevStar && !nextStar && idx > i + openLen) {
            closedAt = idx;
            break;
          }
          searchFrom = idx + 1;
        }
        if (closedAt !== -1) {
          spans.push({ start: i, end: closedAt + openLen, stars: openLen });
          i = closedAt + openLen;
          continue;
        }
      }
      i += openLen;
      continue;
    }
    i++;
  }

  for (const s of spans) {
    if (relStart < s.start || relEnd > s.end) continue;
    if (kind === 'bold' && (s.stars === 2 || s.stars === 3)) {
      return {
        outerStart: lineStart + s.start,
        outerEnd: lineStart + s.end,
        markerLen: 2,
      };
    }
    if (kind === 'italic' && (s.stars === 1 || s.stars === 3)) {
      return {
        outerStart: lineStart + s.start,
        outerEnd: lineStart + s.end,
        markerLen: 1,
      };
    }
  }

  // Also check nested case like **foo *bar* baz** where italic is inside bold
  if (kind === 'italic') {
    const boldOuter = spans.find((s) => s.stars === 2 && relStart >= s.start + 2 && relEnd <= s.end - 2);
    if (boldOuter) {
      const innerLine = line.slice(boldOuter.start + 2, boldOuter.end - 2);
      const innerRelStart = relStart - (boldOuter.start + 2);
      const innerRelEnd = relEnd - (boldOuter.start + 2);
      const nested = findInlineSpanOnLine(innerLine, innerRelStart, innerRelEnd, 'italic');
      if (nested) {
        return {
          outerStart: lineStart + boldOuter.start + 2 + nested.outerStart,
          outerEnd: lineStart + boldOuter.start + 2 + nested.outerEnd,
          markerLen: 1,
        };
      }
    }
  }

  if (kind === 'bold') {
    const italicOuter = spans.find((s) => s.stars === 1 && relStart >= s.start + 1 && relEnd <= s.end - 1);
    if (italicOuter) {
      const innerLine = line.slice(italicOuter.start + 1, italicOuter.end - 1);
      const innerRelStart = relStart - (italicOuter.start + 1);
      const innerRelEnd = relEnd - (italicOuter.start + 1);
      const nested = findInlineSpanOnLine(innerLine, innerRelStart, innerRelEnd, 'bold');
      if (nested) {
        return {
          outerStart: lineStart + italicOuter.start + 1 + nested.outerStart,
          outerEnd: lineStart + italicOuter.start + 1 + nested.outerEnd,
          markerLen: 2,
        };
      }
    }
  }

  return null;
}

export function detectActiveFormats(
  value: string,
  start: number,
  end: number
): ActiveMarkdownFormats {
  const { lineStart, lineEnd } = getLineBounds(value, start, end);
  const rawLines = value.slice(lineStart, lineEnd).split('\n');
  const targetLines = rawLines.filter((l) => l.trim().length > 0);
  const linesToCheck = targetLines.length > 0 ? targetLines : rawLines;

  const h1 = linesToCheck.length > 0 && linesToCheck.every((l) => /^#\s+/.test(l));
  const h2 = linesToCheck.length > 0 && linesToCheck.every((l) => /^##\s+/.test(l));
  const h3 = linesToCheck.length > 0 && linesToCheck.every((l) => /^###\s+/.test(l));
  const todo = linesToCheck.length > 0 && linesToCheck.every((l) => TODO_RE.test(l));
  const ul =
    !todo &&
    linesToCheck.length > 0 &&
    linesToCheck.every((l) => UL_RE.test(l) && !TODO_RE.test(l));
  const ol = linesToCheck.length > 0 && linesToCheck.every((l) => OL_RE.test(l));
  const quote = linesToCheck.length > 0 && linesToCheck.every((l) => QUOTE_RE.test(l));

  return {
    h1,
    h2,
    h3,
    bold: Boolean(findInlineSpanOnLine(value, start, end, 'bold')),
    italic: Boolean(findInlineSpanOnLine(value, start, end, 'italic')),
    code: Boolean(findInlineSpanOnLine(value, start, end, 'code')),
    ul,
    ol,
    todo,
    quote,
  };
}

function mapPositionAfterUnwrap(pos: number, span: InlineSpan): number {
  const innerStart = span.outerStart + span.markerLen;
  const innerEnd = span.outerEnd - span.markerLen;
  if (pos <= span.outerStart) return pos;
  if (pos <= innerStart) return span.outerStart;
  if (pos <= innerEnd) return pos - span.markerLen;
  if (pos <= span.outerEnd) return innerEnd - span.markerLen;
  return pos - span.markerLen * 2;
}

export function toggleInlineFormat(
  value: string,
  start: number,
  end: number,
  kind: InlineFormatKind,
  fallbackText: string
): EditResult {
  const safeStart = Math.max(0, Math.min(start, value.length));
  const safeEnd = Math.max(safeStart, Math.min(end, value.length));
  const marker = kind === 'bold' ? '**' : kind === 'italic' ? '*' : '`';

  const existing = findInlineSpanOnLine(value, safeStart, safeEnd, kind);
  if (existing) {
    const before = value.slice(0, existing.outerStart);
    const inner = value.slice(
      existing.outerStart + existing.markerLen,
      existing.outerEnd - existing.markerLen
    );
    const after = value.slice(existing.outerEnd);
    const nextValue = `${before}${inner}${after}`;
    return {
      value: nextValue,
      start: mapPositionAfterUnwrap(safeStart, existing),
      end: mapPositionAfterUnwrap(safeEnd, existing),
    };
  }

  const selected = value.slice(safeStart, safeEnd);
  const content = selected || fallbackText;
  const nextValue = `${value.slice(0, safeStart)}${marker}${content}${marker}${value.slice(safeEnd)}`;
  return {
    value: nextValue,
    start: safeStart + marker.length,
    end: safeStart + marker.length + content.length,
  };
}

export function toggleLineFormat(
  value: string,
  start: number,
  end: number,
  kind: LineFormatKind,
  fallbackText: string
): EditResult {
  const safeStart = Math.max(0, Math.min(start, value.length));
  const safeEnd = Math.max(safeStart, Math.min(end, value.length));
  const { lineStart, lineEnd } = getLineBounds(value, safeStart, safeEnd);
  const block = value.slice(lineStart, lineEnd);

  // Completely blank single line -> insert prefix + placeholder selected
  if (!block.trim() && !block.includes('\n')) {
    const prefixMap: Record<LineFormatKind, string> = {
      h1: '# ',
      h2: '## ',
      h3: '### ',
      ul: '- ',
      ol: '1. ',
      todo: '- [ ] ',
      quote: '> ',
    };
    const prefix = prefixMap[kind];
    const inserted = `${prefix}${fallbackText}`;
    const nextValue = `${value.slice(0, lineStart)}${inserted}${value.slice(lineEnd)}`;
    return {
      value: nextValue,
      start: lineStart + prefix.length,
      end: lineStart + inserted.length,
    };
  }

  const lines = block.split('\n');
  const nonEmptyLines = lines.filter((l) => l.trim().length > 0);
  const linesToTest = nonEmptyLines.length > 0 ? nonEmptyLines : lines;

  let isAlreadyActive = false;
  if (kind === 'h1') isAlreadyActive = linesToTest.every((l) => /^#\s+/.test(l));
  else if (kind === 'h2') isAlreadyActive = linesToTest.every((l) => /^##\s+/.test(l));
  else if (kind === 'h3') isAlreadyActive = linesToTest.every((l) => /^###\s+/.test(l));
  else if (kind === 'todo') isAlreadyActive = linesToTest.every((l) => TODO_RE.test(l));
  else if (kind === 'ul') isAlreadyActive = linesToTest.every((l) => UL_RE.test(l) && !TODO_RE.test(l));
  else if (kind === 'ol') isAlreadyActive = linesToTest.every((l) => OL_RE.test(l));
  else if (kind === 'quote') isAlreadyActive = linesToTest.every((l) => QUOTE_RE.test(l));

  let olCounter = 0;
  let firstLineDelta = 0;
  let totalDelta = 0;

  const nextLines = lines.map((line, idx) => {
    if (!line.trim()) return line;
    let updated = line;

    if (kind === 'h1' || kind === 'h2' || kind === 'h3') {
      const targetPrefix = kind === 'h1' ? '# ' : kind === 'h2' ? '## ' : '### ';
      if (isAlreadyActive) {
        updated = line.replace(HEADING_RE, '');
      } else if (HEADING_RE.test(line)) {
        updated = line.replace(HEADING_RE, targetPrefix);
      } else {
        updated = `${targetPrefix}${line}`;
      }
    } else if (kind === 'todo' || kind === 'ul' || kind === 'ol') {
      if (isAlreadyActive) {
        if (kind === 'todo') updated = line.replace(TODO_RE, '$1');
        else if (kind === 'ul') updated = line.replace(UL_RE, '$1');
        else updated = line.replace(OL_RE, '$1');
      } else {
        // Switch cleanly from any existing list marker without stacking
        let stripped = line;
        if (TODO_RE.test(stripped)) stripped = stripped.replace(TODO_RE, '$1');
        else if (UL_RE.test(stripped)) stripped = stripped.replace(UL_RE, '$1');
        else if (OL_RE.test(stripped)) stripped = stripped.replace(OL_RE, '$1');

        const indentMatch = stripped.match(/^(\s*)/);
        const indent = indentMatch ? indentMatch[1]! : '';
        const rest = stripped.slice(indent.length);
        if (kind === 'todo') updated = `${indent}- [ ] ${rest}`;
        else if (kind === 'ul') updated = `${indent}- ${rest}`;
        else {
          olCounter += 1;
          updated = `${indent}${olCounter}. ${rest}`;
        }
      }
    } else if (kind === 'quote') {
      updated = isAlreadyActive ? line.replace(QUOTE_RE, '$1') : `> ${line}`;
    }

    const delta = updated.length - line.length;
    if (idx === 0) firstLineDelta = delta;
    totalDelta += delta;
    return updated;
  });

  const transformed = nextLines.join('\n');
  const nextValue = `${value.slice(0, lineStart)}${transformed}${value.slice(lineEnd)}`;

  const nextStart = Math.max(lineStart, safeStart + firstLineDelta);
  const nextEnd = Math.max(nextStart, safeEnd + totalDelta);

  return {
    value: nextValue,
    start: nextStart,
    end: nextEnd,
  };
}

export interface AtMentionMatch {
  triggerIndex: number;
  endIndex: number;
  query: string;
}

const VALID_MENTION_PREFIX_RE = /[\s([{（【「：:,，、;；>\-*/]/;

/**
 * Detects an active `@query` mention immediately preceding `cursor` on the current line.
 * Avoids false triggers inside emails (`a@b.com`), inline code spans, or after `@ `.
 */
export function detectAtMention(value: string, cursor: number): AtMentionMatch | null {
  const safeCursor = Math.max(0, Math.min(cursor, value.length));
  const lineStart = value.lastIndexOf('\n', Math.max(0, safeCursor - 1)) + 1;
  const beforeCursorOnLine = value.slice(lineStart, safeCursor);

  const atRel = beforeCursorOnLine.lastIndexOf('@');
  if (atRel === -1) return null;

  const query = beforeCursorOnLine.slice(atRel + 1);
  if (query.length > 48) return null;
  // Close trigger once user types leading whitespace or closes bracket/code syntax
  if (/^\s/.test(query) || /[\n`\]()<>]/.test(query)) return null;

  // Reject email-like prefixes (word/dot chars directly before `@`)
  if (atRel > 0) {
    const prevChar = beforeCursorOnLine[atRel - 1]!;
    if (!VALID_MENTION_PREFIX_RE.test(prevChar)) return null;
  }

  // Reject if inside an unclosed inline code span on the current line
  const beforeAt = beforeCursorOnLine.slice(0, atRel);
  const backticks = (beforeAt.match(/`/g) || []).length;
  if (backticks % 2 === 1) return null;

  return {
    triggerIndex: lineStart + atRel,
    endIndex: safeCursor,
    query,
  };
}

export function formatDesignResourceMarkdown(
  resource: { kind: 'artboard' | 'link'; label: string; url: string },
  asLinkOnly = false
): string {
  const cleanLabel = (resource.label || 'Design Asset')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .trim();
  const rawUrl = (resource.url || '').trim();
  const safeUrl = /[\s()]/.test(rawUrl) ? `<${rawUrl}>` : rawUrl;

  if (resource.kind === 'link' || asLinkOnly) {
    return `[${cleanLabel}](${safeUrl})`;
  }
  return `![${cleanLabel}](${safeUrl})`;
}

export function replaceRangeWithSnippet(
  value: string,
  rangeStart: number,
  rangeEnd: number,
  snippet: string
): EditResult {
  const safeStart = Math.max(0, Math.min(rangeStart, value.length));
  const safeEnd = Math.max(safeStart, Math.min(rangeEnd, value.length));
  const nextValue = `${value.slice(0, safeStart)}${snippet}${value.slice(safeEnd)}`;
  const cursor = safeStart + snippet.length;
  return {
    value: nextValue,
    start: cursor,
    end: cursor,
  };
}

export function buildStarterPrdTemplate(title: string, locale: 'en' | 'zh-CN'): string {
  const safeTitle = (title || '').trim() || (locale === 'zh-CN' ? '需求规格说明书' : 'Product Requirements Document');
  if (locale === 'zh-CN') {
    return [
      `# ${safeTitle}`,
      '',
      '## 1. 背景与目标',
      '- **业务背景**：描述为什么要做这个需求及当前痛点。',
      '- **核心目标**：明确上线后的可量化指标或预期收益。',
      '',
      '## 2. 用户流程与页面范围',
      '- 描述主要角色、入口路径及核心操作流程（输入 `@` 可直接引用本任务的 Design Assets 画板或设计稿链接）。',
      '',
      '## 3. 核心功能与字段规则',
      '| 模块 / 字段 | 业务规则描述 | 必填与约束 | 交互与校验要求 |',
      '| :--- | :--- | :---: | :--- |',
      '| 示例字段 | 填写具体业务规则 | 必填 | 前端即时校验 + 后端幂等 |',
      '',
      '## 4. 异常分支与边界条件',
      '- **未登录 / 无权限**：拦截并提示对应错误码（401 / 403）。',
      '- **空态 / 弱网 / 并发**：明确空数据占位、按钮防连点及失败重试策略。',
      '',
      '## 5. 验收标准',
      '- [ ] 主流程操作与数据落库符合预期',
      '- [ ] 关键异常分支与边界提示完整',
      '- [ ] 页面样式与 Design Assets 视觉稿保持一致',
    ].join('\n');
  }

  return [
    `# ${safeTitle}`,
    '',
    '## 1. Background & Goals',
    '- **Context**: Explain why this feature is needed and the user problem being solved.',
    '- **Success Criteria**: Define measurable outcomes or release goals.',
    '',
    '## 2. User Flow & Scope',
    '- Outline key user roles, entry points, and happy-path steps (type `@` to link artboards or URLs from Design Assets).',
    '',
    '## 3. Functional & Field Rules',
    '| Field / Module | Business Rule | Required | Validation & UX |',
    '| :--- | :--- | :---: | :--- |',
    '| Sample Field | Describe rule here | Yes | Client validation + server idempotency |',
    '',
    '## 4. Edge Cases & Error Handling',
    '- **Auth & Permissions**: Reject unauthenticated (401) or unauthorized (403) requests clearly.',
    '- **Empty / Loading / Concurrency**: Define empty state copy, double-submit guard, and retry behavior.',
    '',
    '## 5. Acceptance Criteria',
    '- [ ] Core user flow persists and displays expected state',
    '- [ ] Error and edge states match specifications',
    '- [ ] UI matches referenced Design Assets artboards',
  ].join('\n');
}
