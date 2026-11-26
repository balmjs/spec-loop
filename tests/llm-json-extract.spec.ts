import { describe, it, expect } from 'vitest';
import { extractJsonBlock } from '../server/ai/llm-router.js';

describe('extractJsonBlock', () => {
  const payload = {
    prdMarkdown:
      '# 活动报名\n\n```mermaid\nflowchart LR\n  A[入口] --> B{是否满员?}\n  B -->|否| C[提交]\n```\n',
    auditQuestions: [{ id: 'q1', question: '测试追问', options: ['A', 'B'] }],
  };

  it('parses clean JSON containing nested mermaid code fences with curly braces', () => {
    const raw = JSON.stringify(payload, null, 2);
    expect(extractJsonBlock(raw)).toEqual(payload);
  });

  it('parses outer ```json fenced payload containing nested ```mermaid fences', () => {
    const raw = '```json\n' + JSON.stringify(payload, null, 2) + '\n```';
    expect(extractJsonBlock(raw)).toEqual(payload);
  });

  it('parses prose-wrapped ```json payload containing nested ```mermaid fences', () => {
    const raw = '好的，以下是标准 PRD：\n```json\n' + JSON.stringify(payload, null, 2) + '\n```\n请查收。';
    expect(extractJsonBlock(raw)).toEqual(payload);
  });
});
