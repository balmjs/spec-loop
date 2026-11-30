import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSpecLoopApp } from '../server/app.js';
import { bootstrapNodeServices } from '../server/node-entry.js';
import { sanitizeSvgText } from '../server/utils/svg-sanitizer.js';
import { bytesToBase64 } from '../server/utils/crypto.js';

const TINY_PNG_B64 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';

const TINY_WEBP_B64 = bytesToBase64(new Uint8Array([82, 73, 70, 70, 12, 0, 0, 0, 87, 69, 66, 80]));

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SVG Stored-XSS Sanitizer', () => {
  it('strips script, iframe, foreignObject, event handlers, SMIL handlers, and javascript URIs while keeping clean shapes', () => {
    const hostileSvg = `<?xml version="1.0"?>
<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)" viewBox="0 0 100 100">
  <script>alert('xss')</script>
  <svg:script>alert('ns-xss')</svg:script>
  <foreignObject width="100" height="100"><body xmlns="http://www.w3.org/1999/xhtml"><iframe src="https://evil.example.com"></iframe></body></foreignObject>
  <set attributeName="onmouseover" to="alert(2)" />
  <a href="java&#x09;script:alert(3)"><rect width="50" height="50" fill="#4f46e5" onclick="evil()" style="background: expression(alert(4))" /></a>
  <circle cx="50" cy="50" r="20" fill="#22d3ee" />
</svg>`;

    const res = sanitizeSvgText(hostileSvg);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    expect(res.svg).not.toMatch(/<script/i);
    expect(res.svg).not.toMatch(/<svg:script/i);
    expect(res.svg).not.toMatch(/<foreignObject/i);
    expect(res.svg).not.toMatch(/<iframe/i);
    expect(res.svg).not.toMatch(/<!DOCTYPE/i);
    expect(res.svg).not.toMatch(/<!ENTITY/i);
    expect(res.svg).not.toMatch(/\bonload\s*=/i);
    expect(res.svg).not.toMatch(/\bonclick\s*=/i);
    expect(res.svg).not.toMatch(/onmouseover/i);
    expect(res.svg).not.toMatch(/javascript:/i);
    expect(res.svg).not.toMatch(/expression\s*\(/i);
    expect(res.svg).toContain('<rect width="50" height="50" fill="#4f46e5"');
    expect(res.svg).toContain('<circle cx="50" cy="50" r="20" fill="#22d3ee" />');
  });

  it('rejects non-SVG HTML disguised as .svg', () => {
    const fakeSvg = '<html><body><script>alert(1)</script></body></html>';
    const res = sanitizeSvgText(fakeSvg);
    expect(res.ok).toBe(false);
  });
});

describe('Stage 2 Per-Artboard Vision Audit, SVG Sandbox Serving & designUrl API', () => {
  it('sanitizes uploaded SVGs, serves SVG with CSP sandbox, enforces explicit 1..3 artboard selection, blocks silent >4MB drops, passes sibling boundary context, and persists per-artboard reports independently', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'specloop-stage2-'));
    const boot = await bootstrapNodeServices({
      DATA_DIR: tmpDir,
      SQLITE_DB_PATH: path.join(tmpDir, 'test.db'),
      APP_BASE_URL: 'http://localhost:8080',
      AUTH_JWT_SECRET: 'test-stage2-secret-key-32-chars-minimum',
      AUTH_ALLOWED_EMAILS: '*',
      ADMIN_GRANTS: 'admin@example.com',
      MAIL_PROVIDER: 'console',
      LLM_BASE_URL: 'https://mock-llm.example.com/v1',
      LLM_API_KEY: 'mock-key',
      LLM_DEFAULT_MODEL: 'gpt-4o-mini',
    });

    const app = createSpecLoopApp(() => boot.services);

    try {
      // Authenticate as real admin user and create a workspace
      const otpRes = await app.request('/api/v1/auth/request-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@example.com' }),
      });
      const { devOtpCode } = (await otpRes.json()) as { devOtpCode: string };
      const verifyRes = await app.request('/api/v1/auth/verify-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@example.com', code: devOtpCode }),
      });
      const authCookie = (verifyRes.headers.get('set-cookie') || '').split(';')[0]!;
      const authHeaders = {
        'Content-Type': 'application/json',
        Cookie: authCookie,
      };

      const projRes = await app.request('/api/v1/projects', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ name: 'Stage 2 Audit Workspace', workflowMode: 'agile' }),
      });
      expect(projRes.status).toBe(200);
      const { project } = (await projRes.json()) as { project: { id: string } };

      // 1. Create task using generalized `designUrl` field
      const createRes = await app.request('/api/v1/tasks', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          projectId: project.id,
          title: 'Multi-Artboard Checkout Audit',
          rawRequirementInput: 'Checkout page with cart list, coupon modal, and empty state.',
          designUrl: 'https://www.figma.com/file/checkout-spec',
        }),
      });
      expect(createRes.status).toBe(200);
      const { taskId } = (await createRes.json()) as { taskId: string };

      const detail0Res = await app.request(`/api/v1/tasks/${taskId}`, { headers: authHeaders });
      const detail0 = (await detail0Res.json()) as any;
      expect(detail0.task.designUrl).toBe('https://www.figma.com/file/checkout-spec');
      expect(detail0.task.lanhuUrl).toBe('https://www.figma.com/file/checkout-spec');

      // 2. Upload 3 bitmap artboards + 1 hostile SVG icon
      const uploadAsset = async (name: string, filename: string, base64: string) => {
        const res = await app.request(`/api/v1/tasks/${taskId}/assets`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ artboardName: name, filename, base64 }),
        });
        expect(res.status).toBe(200);
        return ((await res.json()) as any).asset;
      };

      const a1 = await uploadAsset('Cart Main State', 'cart-main.png', TINY_PNG_B64);
      const a2 = await uploadAsset('Cart Empty State', 'cart-empty.png', TINY_PNG_B64);
      const a3 = await uploadAsset('Coupon Drawer', 'coupon-drawer.png', TINY_PNG_B64);
      const svgRaw = `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><rect width="10" height="10"/></svg>`;
      const svgAsset = await uploadAsset(
        'Brand Vector Icon',
        'brand-icon.svg',
        `data:image/svg+xml;base64,${bytesToBase64(new TextEncoder().encode(svgRaw))}`
      );
      expect(svgAsset.isSvg).toBe(true);

      // 3. Verify SVG served via /uploads/* is sanitized AND carries CSP: sandbox + nosniff
      const svgServeRes = await app.request(svgAsset.imageUrl);
      expect(svgServeRes.status).toBe(200);
      expect(svgServeRes.headers.get('Content-Security-Policy')).toBe('sandbox');
      expect(svgServeRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
      const servedSvgText = await svgServeRes.text();
      expect(servedSvgText).not.toContain('<script');
      expect(servedSvgText).not.toContain('onload');
      expect(servedSvgText).toContain('<rect width="10" height="10"/>');

      // PNG asset should NOT receive CSP: sandbox
      const pngServeRes = await app.request(a1.imageUrl);
      expect(pngServeRes.status).toBe(200);
      expect(pngServeRes.headers.get('Content-Security-Policy')).toBeNull();

      // 4. Validation gates: empty assetIds (400), > 3 assetIds (400), pure SVG selection (400)
      const emptyAuditRes = await app.request(`/api/v1/tasks/${taskId}/ai/vision-audit`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ assetIds: [] }),
      });
      expect(emptyAuditRes.status).toBe(400);

      const tooManyAuditRes = await app.request(`/api/v1/tasks/${taskId}/ai/vision-audit`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ assetIds: [a1.id, a2.id, a3.id, svgAsset.id] }),
      });
      expect(tooManyAuditRes.status).toBe(400);

      const svgOnlyAuditRes = await app.request(`/api/v1/tasks/${taskId}/ai/vision-audit`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ assetIds: [svgAsset.id] }),
      });
      expect(svgOnlyAuditRes.status).toBe(400);

      // 5. Mock LLM gateway and verify single-artboard audit passes sibling boundary context & isolates storage
      const llmRequests: any[] = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
        const parsed = JSON.parse(String(init?.body || '{}'));
        llmRequests.push(parsed);
        const callIndex = llmRequests.length;
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: `### Audit Result #${callIndex}\n- ✅ Verified artboard scope cleanly.`,
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      });

      const audit1Res = await app.request(`/api/v1/tasks/${taskId}/ai/vision-audit`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ assetIds: [a1.id] }),
      });
      expect(audit1Res.status).toBe(200);
      const audit1 = (await audit1Res.json()) as any;
      expect(audit1.auditedAssetIds).toEqual([a1.id]);
      expect(audit1.report).toContain('Audit Result #1');

      // Inspect sent multimodal payload: 1 image + out-of-scope sibling names in text prompt
      const sentContent1 = llmRequests[0].messages[1].content;
      expect(Array.isArray(sentContent1)).toBe(true);
      expect(sentContent1.filter((p: any) => p.type === 'image_url')).toHaveLength(1);
      expect(sentContent1[0].text).toContain('Cart Main State');
      expect(sentContent1[0].text).toContain('Cart Empty State');
      expect(sentContent1[0].text).toContain('Coupon Drawer');

      // 6. Audit artboard #2 mixed with SVG -> skips SVG with warning banner, preserves artboard #1 report untouched!
      const audit2Res = await app.request(`/api/v1/tasks/${taskId}/ai/vision-audit`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ assetIds: [a2.id, svgAsset.id] }),
      });
      expect(audit2Res.status).toBe(200);
      const audit2 = (await audit2Res.json()) as any;
      expect(audit2.auditedAssetIds).toEqual([a2.id]);
      expect(audit2.skippedSvgNames).toEqual(['Brand Vector Icon']);
      expect(audit2.report).toContain('Brand Vector Icon');
      expect(audit2.report).toContain('Audit Result #2');

      const detailAfter = (await (
        await app.request(`/api/v1/tasks/${taskId}`, { headers: authHeaders })
      ).json()) as any;
      const d1 = detailAfter.designAssets.find((x: any) => x.id === a1.id);
      const d2 = detailAfter.designAssets.find((x: any) => x.id === a2.id);
      const d3 = detailAfter.designAssets.find((x: any) => x.id === a3.id);
      expect(d1.visionAuditReport).toContain('Audit Result #1');
      expect(d2.visionAuditReport).toContain('Audit Result #2');
      expect(d3.visionAuditReport).toBe('');

      // 7. Oversized raw bitmap (>= 4MB) MUST fail with explicit 400 if no client WebP copy is supplied (no silent drop!)
      const bigBytes = new Uint8Array(4 * 1024 * 1024 + 256);
      bigBytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
      const bigKey = `tasks/${taskId}/design/ast_big-hero.png`;
      await boot.services.storage.put(bigKey, bigBytes, 'image/png');
      await boot.services.db.run(
        `INSERT INTO task_design_assets (id, task_id, artboard_name, source_type, origin_url, storage_key, created_at)
         VALUES ('ast_big', ?, 'Ultra HD Hero', 'upload', '', ?, ?)`,
        [taskId, bigKey, new Date().toISOString()]
      );

      const bigRawFailRes = await app.request(`/api/v1/tasks/${taskId}/ai/vision-audit`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ assetIds: ['ast_big'] }),
      });
      expect(bigRawFailRes.status).toBe(400);
      const bigRawErr = (await bigRawFailRes.json()) as any;
      expect(bigRawErr.error).toContain('4MB');

      // Providing a client-compressed WebP copy succeeds cleanly!
      const bigCompressedOkRes = await app.request(`/api/v1/tasks/${taskId}/ai/vision-audit`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          assetIds: ['ast_big'],
          auditImages: [
            {
              assetId: 'ast_big',
              mimeType: 'image/webp',
              base64: TINY_WEBP_B64,
            },
          ],
        }),
      });
      expect(bigCompressedOkRes.status).toBe(200);
      const bigOkData = (await bigCompressedOkRes.json()) as any;
      expect(bigOkData.auditedAssetIds).toEqual(['ast_big']);
    } finally {
      boot.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
