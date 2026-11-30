/**
 * Web-Standard Cryptography & String Utilities (100% compatible with Cloudflare Workers & Node 20+)
 */

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function randomHex(byteLength = 24): string {
  const buf = new Uint8Array(byteLength);
  crypto.getRandomValues(buf);
  return Array.from(buf)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function generateOtpCode(): string {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  const num = (buf[0]! % 900000) + 100000;
  return String(num);
}

export function createId(prefix: string): string {
  return `${prefix}_${randomHex(8)}`;
}

export function sanitizeFilename(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return cleaned.slice(0, 64) || 'untitled-spec';
}

export function slugify(raw: string): string {
  const ascii = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 32);
  return ascii || `proj-${randomHex(4)}`;
}

export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
  if (!clean) return new Uint8Array(0);
  try {
    const bin = atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  } catch {
    return new Uint8Array(0);
  }
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

/**
 * Extract Markdown H2 headings (e.g. "## 3. 页面功能") for design anchor mapping & diff stale detection.
 */
export function extractMarkdownH2Headings(markdown: string): string[] {
  const headings: string[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const m = line.match(/^##\s+(.+?)\s*$/);
    if (m?.[1]) {
      headings.push(m[1].trim());
    }
  }
  return headings;
}

/**
 * Detect which H2 section headings changed between two Markdown versions.
 */
export function detectChangedMarkdownSections(oldMd: string, newMd: string): string[] {
  const splitSections = (md: string): Map<string, string> => {
    const map = new Map<string, string>();
    let current = '__intro__';
    let lines: string[] = [];
    for (const line of md.split(/\r?\n/)) {
      const m = line.match(/^##\s+(.+?)\s*$/);
      if (m?.[1]) {
        map.set(current, lines.join('\n').trim());
        current = m[1].trim();
        lines = [];
      } else {
        lines.push(line);
      }
    }
    map.set(current, lines.join('\n').trim());
    return map;
  };

  const oldMap = splitSections(oldMd);
  const newMap = splitSections(newMd);
  const changed: string[] = [];

  for (const [heading, content] of newMap.entries()) {
    if (heading === '__intro__') continue;
    if (!oldMap.has(heading) || oldMap.get(heading) !== content) {
      changed.push(heading);
    }
  }
  for (const heading of oldMap.keys()) {
    if (heading !== '__intro__' && !newMap.has(heading)) {
      changed.push(heading);
    }
  }
  return changed;
}
