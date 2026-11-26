/**
 * Dual-Runtime Binary Asset Storage Interface + Cloudflare R2 Implementation
 * (100% Workers-pure: zero Node.js filesystem imports)
 */

export interface StoredObject {
  body: Uint8Array;
  contentType: string;
}

export interface StorageAdapter {
  put(key: string, data: Uint8Array, contentType?: string): Promise<void>;
  get(key: string): Promise<StoredObject | null>;
  delete(key: string): Promise<void>;
}

export function sanitizeStorageKey(key: string): string {
  const cleaned = key.replace(/\\/g, '/').replace(/^\/+/, '');
  if (cleaned.includes('..') || !cleaned) {
    throw new Error(`Invalid storage key: ${key}`);
  }
  return cleaned;
}

export function inferContentType(key: string): string {
  const lower = key.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.md')) return 'text/markdown; charset=utf-8';
  return 'application/octet-stream';
}

/**
 * Cloudflare R2 Adapter
 */
export function createR2StorageAdapter(bucket: R2Bucket): StorageAdapter {
  return {
    async put(key: string, data: Uint8Array, contentType?: string): Promise<void> {
      const safeKey = sanitizeStorageKey(key);
      await bucket.put(safeKey, data, {
        httpMetadata: { contentType: contentType || inferContentType(safeKey) },
      });
    },
    async get(key: string): Promise<StoredObject | null> {
      const safeKey = sanitizeStorageKey(key);
      const obj = await bucket.get(safeKey);
      if (!obj) return null;
      const buf = new Uint8Array(await obj.arrayBuffer());
      return {
        body: buf,
        contentType: obj.httpMetadata?.contentType || inferContentType(safeKey),
      };
    },
    async delete(key: string): Promise<void> {
      const safeKey = sanitizeStorageKey(key);
      await bucket.delete(safeKey);
    },
  };
}
