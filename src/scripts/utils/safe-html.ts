/**
 * Safe HTML Sanitization Utility (modern-web-guidance: sanitize-untrusted-html)
 * Prefers native Element.prototype.setHTML() Sanitizer API; lazily code-splits DOMPurify
 * only in browsers lacking native support, configured to match native Sanitizer rules.
 */

import { marked } from 'marked';

const ALLOWED_ELEMENTS = [
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'br',
  'hr',
  'strong',
  'b',
  'em',
  'i',
  'del',
  'code',
  'pre',
  'ul',
  'ol',
  'li',
  'blockquote',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'a',
  'img',
  'span',
  'div',
];

const ALLOWED_ATTRIBUTES = ['href', 'src', 'alt', 'title', 'class', 'target', 'rel'];

let domPurifyPromise: Promise<any> | null = null;
let mermaidPromise: Promise<any> | null = null;
let mermaidRenderId = 0;
let renderSeq = 0;

function loadDOMPurify() {
  domPurifyPromise ??= import('dompurify').then((mod) => mod.default ?? mod);
  return domPurifyPromise;
}

function loadMermaid() {
  mermaidPromise ??= import('mermaid').then((mod) => {
    const m = mod.default ?? mod;
    m.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'default',
      suppressErrorRendering: true,
    });
    return m;
  });
  return mermaidPromise;
}

async function enhanceMermaidBlocks(el: HTMLElement, seq: string): Promise<void> {
  const codeNodes = Array.from(
    el.querySelectorAll<HTMLElement>('pre > code.language-mermaid')
  );
  if (codeNodes.length === 0) return;

  let mermaid: any;
  try {
    mermaid = await loadMermaid();
  } catch {
    return;
  }

  if (el.dataset.slRenderSeq !== seq) return;

  for (const codeEl of codeNodes) {
    if (el.dataset.slRenderSeq !== seq) return;
    const preEl = codeEl.parentElement;
    if (!preEl || !preEl.isConnected) continue;

    const diagramSource = (codeEl.textContent || '').trim();
    if (!diagramSource) continue;

    try {
      const id = `sl-mmd-${++mermaidRenderId}`;
      const { svg } = await mermaid.render(id, diagramSource);
      if (el.dataset.slRenderSeq !== seq || !preEl.isConnected) return;

      const wrapper = document.createElement('div');
      wrapper.className = 'sl-mermaid-diagram';
      wrapper.innerHTML = svg;
      preEl.replaceWith(wrapper);
    } catch {
      if (el.dataset.slRenderSeq !== seq || !preEl.isConnected) return;
      const fallback = document.createElement('div');
      fallback.className = 'sl-mermaid-fallback';
      const hint = document.createElement('div');
      hint.className = 'sl-mermaid-fallback__hint';
      hint.textContent = '流程图语法待完善（暂按源码展示）';
      fallback.appendChild(hint);
      preEl.replaceWith(fallback);
      fallback.appendChild(preEl);
    }
  }
}

export async function safeSetHtml(el: HTMLElement, rawHtml: string): Promise<void> {
  if ('setHTML' in Element.prototype && typeof (el as any).setHTML === 'function') {
    (el as any).setHTML(rawHtml, {
      sanitizer: {
        elements: ALLOWED_ELEMENTS,
        attributes: ALLOWED_ATTRIBUTES,
      },
    });
    return;
  }

  const DOMPurify = await loadDOMPurify();
  el.innerHTML = DOMPurify.sanitize(rawHtml, {
    ALLOWED_TAGS: [...ALLOWED_ELEMENTS, '#text'],
    ALLOWED_ATTR: ALLOWED_ATTRIBUTES,
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
    KEEP_CONTENT: false,
  });
}

export async function renderSafeMarkdown(el: HTMLElement, markdown: string): Promise<void> {
  const seq = String(++renderSeq);
  el.dataset.slRenderSeq = seq;
  const html = await marked.parse(markdown || '', { async: true, gfm: true, breaks: true });
  if (el.dataset.slRenderSeq !== seq) return;
  await safeSetHtml(el, html);
  if (el.dataset.slRenderSeq !== seq) return;
  await enhanceMermaidBlocks(el, seq);
}
