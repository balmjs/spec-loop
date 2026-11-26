import { describe, it, expect } from 'vitest';
import {
  buildStarterPrdTemplate,
  detectActiveFormats,
  detectAtMention,
  formatDesignResourceMarkdown,
  replaceRangeWithSnippet,
  toggleInlineFormat,
  toggleLineFormat,
} from '../src/scripts/utils/markdown-editor-ops.js';

describe('markdown-editor-ops', () => {
  it('detects and toggles H1 / H2 / H3 headings cleanly without stacking prefixes', () => {
    const doc = '## 1. 背景与目标\n正文内容';
    // Cursor inside H2 heading
    expect(detectActiveFormats(doc, 5, 5).h1).toBe(false);
    expect(detectActiveFormats(doc, 5, 5).h2).toBe(true);
    expect(detectActiveFormats(doc, 5, 5).h3).toBe(false);

    // Switch H2 -> H1 cleanly
    const toH1 = toggleLineFormat(doc, 5, 5, 'h1', '文档主标题');
    expect(toH1.value).toBe('# 1. 背景与目标\n正文内容');
    expect(toH1.start).toBe(4);
    expect(detectActiveFormats(toH1.value, toH1.start, toH1.end).h1).toBe(true);
    expect(detectActiveFormats(toH1.value, toH1.start, toH1.end).h2).toBe(false);

    // Toggle H1 OFF back to plain paragraph
    const offH1 = toggleLineFormat(toH1.value, toH1.start, toH1.end, 'h1', '文档主标题');
    expect(offH1.value).toBe('1. 背景与目标\n正文内容');
    expect(offH1.start).toBe(2);

    // Clicking H2 toggles OFF while preserving cursor offset
    const off = toggleLineFormat(doc, 5, 5, 'h2', '标题');
    expect(off.value).toBe('1. 背景与目标\n正文内容');
    expect(off.start).toBe(2);
    expect(off.end).toBe(2);

    // Clicking H3 on an H2 line switches cleanly to H3 (not ### ## ...)
    const switched = toggleLineFormat(doc, 5, 5, 'h3', '子标题');
    expect(switched.value).toBe('### 1. 背景与目标\n正文内容');
    expect(switched.start).toBe(6);
    expect(detectActiveFormats(switched.value, switched.start, switched.end).h3).toBe(true);
  });

  it('detects and toggles bold, italic, and inline code independently', () => {
    const doc = '这是 **重点内容** 和 *斜体* 以及 `field_id`';
    // Cursor inside **重点内容**
    const boldIdx = doc.indexOf('重点') + 1;
    const boldFlags = detectActiveFormats(doc, boldIdx, boldIdx);
    expect(boldFlags.bold).toBe(true);
    expect(boldFlags.italic).toBe(false);

    // Toggle bold OFF with collapsed cursor inside bold span
    const unbold = toggleInlineFormat(doc, boldIdx, boldIdx, 'bold', '重点');
    expect(unbold.value).toBe('这是 重点内容 和 *斜体* 以及 `field_id`');
    expect(unbold.start).toBe(boldIdx - 2);
    expect(unbold.end).toBe(boldIdx - 2);

    // Cursor inside *斜体*
    const italicIdx = doc.indexOf('斜体') + 1;
    const italicFlags = detectActiveFormats(doc, italicIdx, italicIdx);
    expect(italicFlags.italic).toBe(true);
    expect(italicFlags.bold).toBe(false);

    const unitalic = toggleInlineFormat(doc, italicIdx, italicIdx, 'italic', '斜体');
    expect(unitalic.value).toBe('这是 **重点内容** 和 斜体 以及 `field_id`');

    // Cursor inside `field_id`
    const codeIdx = doc.indexOf('field_id') + 2;
    expect(detectActiveFormats(doc, codeIdx, codeIdx).code).toBe(true);
    const uncode = toggleInlineFormat(doc, codeIdx, codeIdx, 'code', 'code');
    expect(uncode.value).toBe('这是 **重点内容** 和 *斜体* 以及 field_id');
  });

  it('switches and toggles lists and blockquotes cleanly across multi-line selections', () => {
    const doc = '- 第一条\n- 第二条';
    expect(detectActiveFormats(doc, 0, doc.length).ul).toBe(true);
    expect(detectActiveFormats(doc, 0, doc.length).todo).toBe(false);

    // Switch UL -> Todo without stacking "- [ ] - "
    const toTodo = toggleLineFormat(doc, 0, doc.length, 'todo', '验收');
    expect(toTodo.value).toBe('- [ ] 第一条\n- [ ] 第二条');
    expect(detectActiveFormats(toTodo.value, toTodo.start, toTodo.end).todo).toBe(true);
    expect(detectActiveFormats(toTodo.value, toTodo.start, toTodo.end).ul).toBe(false);

    // Toggle Todo OFF
    const offTodo = toggleLineFormat(toTodo.value, toTodo.start, toTodo.end, 'todo', '验收');
    expect(offTodo.value).toBe('第一条\n第二条');

    // Toggle Quote ON and OFF
    const quoted = toggleLineFormat(offTodo.value, 0, offTodo.value.length, 'quote', '备注');
    expect(quoted.value).toBe('> 第一条\n> 第二条');
    expect(detectActiveFormats(quoted.value, quoted.start, quoted.end).quote).toBe(true);

    const unquoted = toggleLineFormat(quoted.value, quoted.start, quoted.end, 'quote', '备注');
    expect(unquoted.value).toBe('第一条\n第二条');
  });

  it('detects @ mentions cleanly while ignoring emails, inline code, and stray spaces', () => {
    expect(detectAtMention('@', 1)).toEqual({ triggerIndex: 0, endIndex: 1, query: '' });
    expect(detectAtMention('参考设计稿 @首页', '参考设计稿 @首页'.length)).toEqual({
      triggerIndex: 6,
      endIndex: 9,
      query: '首页',
    });
    expect(detectAtMention('详见（@login', '详见（@login'.length)).toEqual({
      triggerIndex: 3,
      endIndex: 9,
      query: 'login',
    });

    // Reject email addresses and word-prefixed @
    expect(detectAtMention('联系 alice@specloop.demo', '联系 alice@specloop.demo'.length)).toBeNull();
    expect(detectAtMention('user@', 5)).toBeNull();

    // Reject inside inline code or after whitespace following @
    expect(detectAtMention('`@home', 6)).toBeNull();
    expect(detectAtMention('见 @ 首页', 6)).toBeNull();
  });

  it('formats Design Asset image/link Markdown and replaces mention ranges accurately', () => {
    const imgMd = formatDesignResourceMarkdown({
      kind: 'artboard',
      label: 'Home [v2]',
      url: '/uploads/tasks/t1/design/ast-1-home.png',
    });
    expect(imgMd).toBe('![Home \\[v2\\]](/uploads/tasks/t1/design/ast-1-home.png)');

    const linkMd = formatDesignResourceMarkdown(
      {
        kind: 'artboard',
        label: 'Home',
        url: '/uploads/tasks/t1/design/ast-1-home.png',
      },
      true
    );
    expect(linkMd).toBe('[Home](/uploads/tasks/t1/design/ast-1-home.png)');

    const externalLinkMd = formatDesignResourceMarkdown({
      kind: 'link',
      label: 'Design Link',
      url: 'https://example.com/design (v1)',
    });
    expect(externalLinkMd).toBe('[Design Link](<https://example.com/design (v1)>)');

    const replaced = replaceRangeWithSnippet('查看 @ho 画板', 3, 6, imgMd);
    expect(replaced.value).toBe(`查看 ${imgMd} 画板`);
    expect(replaced.start).toBe(3 + imgMd.length);
    expect(replaced.end).toBe(3 + imgMd.length);
  });

  it('builds bilingual starter PRD templates compatible with Section 4 audit injection', () => {
    const zh = buildStarterPrdTemplate('活动报名', 'zh-CN');
    expect(zh).toContain('# 活动报名');
    expect(zh).toContain('## 4. 异常分支与边界条件');

    const en = buildStarterPrdTemplate('Event Registration', 'en');
    expect(en).toContain('# Event Registration');
    expect(en).toContain('## 4. Edge Cases & Error Handling');
  });
});
