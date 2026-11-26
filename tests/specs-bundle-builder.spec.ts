import { describe, it, expect } from 'vitest';
import {
  buildTaskSpecsPayload,
  rewritePrdDesignAssetLinks,
} from '../server/services/specs-bundle-builder.js';
import type { AppServices } from '../server/types.js';

describe('specs-bundle-builder PRD design asset path rewriting', () => {
  it('rewrites /uploads design links (image & anchor) to relative ../design paths without touching external links', () => {
    const map = new Map<string, string>([
      [
        '/uploads/tasks/tsk_1/design/ast_1-home.png',
        '../design/assets/event-portal/design-001-home.png',
      ],
    ]);
    const prd = [
      '# Event Portal',
      '![Home](/uploads/tasks/tsk_1/design/ast_1-home.png)',
      'See [Home link](/uploads/tasks/tsk_1/design/ast_1-home.png) and [External](https://example.com/mock.png).',
    ].join('\n');

    const rewritten = rewritePrdDesignAssetLinks(prd, map);
    expect(rewritten).toContain('![Home](../design/assets/event-portal/design-001-home.png)');
    expect(rewritten).toContain(
      'See [Home link](../design/assets/event-portal/design-001-home.png) and [External](https://example.com/mock.png).'
    );
  });

  it('rewrites referenced design assets inside buildTaskSpecsPayload to match exported specs/design files', async () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const storageKey = 'tasks/tsk_demo/design/ast_1-checkout.png';

    const mockServices = {
      db: {
        get: async () => ({
          id: 'tsk_demo',
          title: 'Checkout Flow',
          sanitized_title: 'checkout-flow',
          lanhu_url: 'https://example.com/design/checkout',
          prd_markdown: `# Checkout Flow\n\n![Checkout UI](/uploads/${storageKey})\n`,
          api_spec_markdown: '',
          ui_state_checklist: JSON.stringify([
            {
              id: 'ui1',
              state: 'Empty Cart State',
              priority: 'P0',
              note: 'Show browse CTA when cart has 0 items',
              reuseTip: 'Reuse .sl-empty-state component',
              done: true,
            },
          ]),
          vision_audit_report: 'Legacy fallback summary that should not duplicate',
        }),
        all: async () => [
          {
            id: 'ast_1',
            task_id: 'tsk_demo',
            artboard_name: 'Checkout UI',
            storage_key: storageKey,
            width: 1440,
            height: 900,
            section_anchor: '3. UI & Field Rules',
            vision_audit_report: '- ✅ Submit CTA matches PRD section 3\n- ⚠️ Add inline coupon error state',
            vision_audit_model: 'gpt-4o-mini',
            vision_audit_at: '2026-11-26T00:00:00.000Z',
          },
        ],
      },
      storage: {
        get: async (key: string) =>
          key === storageKey ? { body: pngBytes, contentType: 'image/png' } : null,
      },
    } as unknown as AppServices;

    const payload = await buildTaskSpecsPayload(mockServices, 'tsk_demo');
    expect(payload).not.toBeNull();
    expect(payload!.design?.assets).toHaveLength(1);
    const exportedAssetPath = payload!.design!.assets[0]!.filename;
    expect(exportedAssetPath).toBe('assets/checkout-flow/design-001-Checkout-UI.png');
    expect(payload!.prd?.markdown).toContain(`![Checkout UI](../design/${exportedAssetPath})`);
    expect(payload!.prd?.markdown).not.toContain(`/uploads/${storageKey}`);

    // Verify generalized Design URL, UI edge-state checklist, and co-located per-artboard vision audit
    const designMd = payload!.design!.markdown;
    expect(designMd).toContain('设计稿地址 (Design URL)');
    expect(designMd).not.toContain('原始蓝湖地址');
    expect(designMd).toContain('## UI 边缘状态与组件复用约束');
    expect(designMd).toContain('- [x] **[P0] Empty Cart State**');
    expect(designMd).toContain('Reuse .sl-empty-state component');
    expect(designMd).toContain('### 视觉走查结论 (AI Vision Audit)');
    expect(designMd).toContain('Add inline coupon error state');
    expect(designMd).not.toContain('Legacy fallback summary that should not duplicate');
  });
});
