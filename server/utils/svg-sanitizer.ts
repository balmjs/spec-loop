/**
 * Workers-Pure SVG Stored-XSS Sanitizer (Node.js + Cloudflare Workers compatible)
 * Strips active script tags, embedded frames/foreignObjects, inline on* handlers,
 * javascript:/vbscript:/data:text/html URIs, entity declarations, and CSS expressions.
 */

const DANGEROUS_ELEMENTS = [
  'script',
  'iframe',
  'foreignObject',
  'object',
  'embed',
  'applet',
  'base',
  'meta',
  'link',
  'handler',
  'listener',
];

function decodeNumericEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-f]+);?/gi, (_m, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#([0-9]+);?/g, (_m, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : '';
    });
}

function isDangerousUriValue(rawValue: string): boolean {
  const decoded = decodeNumericEntities(rawValue)
    .replace(/[\u0000-\u0020]+/g, '')
    .toLowerCase();
  return (
    decoded.startsWith('javascript:') ||
    decoded.startsWith('vbscript:') ||
    decoded.startsWith('data:text/html') ||
    decoded.startsWith('data:application/xhtml') ||
    decoded.startsWith('data:image/svg+xml')
  );
}

function sanitizeInlineCss(css: string): string {
  return css
    .replace(/expression\s*\([^)]*\)/gi, '')
    .replace(/-moz-binding\s*:[^;"]*/gi, '')
    .replace(/@import\b[^;]*(;|$)/gi, '')
    .replace(/url\s*\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, _q: string, target: string) => {
      return isDangerousUriValue(target) ? 'none' : full;
    });
}

export function isSvgUpload(filenameOrKey: string, dataUrlPrefix = ''): boolean {
  const lowerKey = (filenameOrKey || '').trim().toLowerCase();
  const lowerPrefix = (dataUrlPrefix || '').trim().toLowerCase();
  return lowerKey.endsWith('.svg') || lowerPrefix.startsWith('data:image/svg+xml');
}

export function sanitizeSvgText(rawSvg: string): { ok: true; svg: string } | { ok: false; error: string } {
  if (!rawSvg || !/<(?:[a-z0-9_-]+:)?svg\b/i.test(rawSvg)) {
    return { ok: false, error: 'Invalid SVG file: missing <svg> root element' };
  }

  let cleaned = rawSvg;

  // 1. Strip DOCTYPE & ENTITY declarations (blocks XXE / entity expansion)
  cleaned = cleaned.replace(/<!DOCTYPE\b[\s\S]*?(?:\]>|>)/gi, '');
  cleaned = cleaned.replace(/<!ENTITY\b[\s\S]*?>/gi, '');

  // 2. Strip active / dangerous paired & self-closing elements (with optional XML namespace prefix)
  for (const tag of DANGEROUS_ELEMENTS) {
    const pairedRe = new RegExp(
      `<(?:[a-z0-9_-]+:)?${tag}\\b[^>]*>[\\s\\S]*?<\\/(?:[a-z0-9_-]+:)?${tag}\\s*>`,
      'gi'
    );
    const singleRe = new RegExp(`<(?:[a-z0-9_-]+:)?${tag}\\b[^>]*\\/?>`, 'gi');
    cleaned = cleaned.replace(pairedRe, '');
    cleaned = cleaned.replace(singleRe, '');
  }

  // 3. Strip SMIL animation elements targeting event handlers or href attributes
  cleaned = cleaned.replace(
    /<(?:[a-z0-9_-]+:)?(?:set|animate|animateTransform|animateMotion)\b[^>]*\battributeName\s*=\s*(?:"(?:on[a-z]+|href|xlink:href)"|'(?:on[a-z]+|href|xlink:href)'|(?:on[a-z]+|href|xlink:href))[^>]*\/?>/gi,
    ''
  );

  // 4. Strip inline on* event handler attributes (double-quoted, single-quoted, or unquoted)
  cleaned = cleaned.replace(
    /\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+)/gi,
    ''
  );

  // 5. Strip dangerous URI schemes in link/reference/animation attributes
  cleaned = cleaned.replace(
    /(\s+(?:(?:xlink:)?href|src|action|formaction|from|to|values)\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi,
    (full, _prefix: string, dq?: string, sq?: string, uq?: string) => {
      const val = dq ?? sq ?? uq ?? '';
      return isDangerousUriValue(val) ? '' : full;
    }
  );

  // 6. Sanitize <style> blocks and inline style attributes inside SVG
  cleaned = cleaned.replace(
    /(<(?:[a-z0-9_-]+:)?style\b[^>]*>)([\s\S]*?)(<\/(?:[a-z0-9_-]+:)?style\s*>)/gi,
    (_m, open: string, body: string, close: string) => `${open}${sanitizeInlineCss(body)}${close}`
  );
  cleaned = cleaned.replace(
    /(\s+style\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi,
    (_m, prefix: string, dq?: string, sq?: string) => {
      const quote = dq !== undefined ? '"' : "'";
      const val = dq ?? sq ?? '';
      return `${prefix}${quote}${sanitizeInlineCss(val)}${quote}`;
    }
  );

  if (!/<(?:[a-z0-9_-]+:)?svg\b/i.test(cleaned)) {
    return { ok: false, error: 'SVG rejected after security sanitization' };
  }

  return { ok: true, svg: cleaned };
}

export function sanitizeSvgBytes(
  bytes: Uint8Array
): { ok: true; bytes: Uint8Array } | { ok: false; error: string } {
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const res = sanitizeSvgText(text);
  if (!res.ok) return res;
  return { ok: true, bytes: new TextEncoder().encode(res.svg) };
}
