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
          vision_audit_report: '',
        }),
        all: async () => [
          {
            id: 'ast_1',
            task_id: 'tsk_demo',
            artboard_name: 'Checkout UI',
            storage_key: storageKey,
            width: 1440,
            height: 900,
            section_anchor: '',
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
  });
});
