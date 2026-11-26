/**
 * Node.js / Docker Local Disk Storage Adapter (${DATA_DIR}/uploads)
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import {
  inferContentType,
  sanitizeStorageKey,
  type StorageAdapter,
  type StoredObject,
} from './storage-adapter.js';

export async function createLocalStorageAdapter(uploadsRoot: string): Promise<StorageAdapter> {
  await fs.mkdir(uploadsRoot, { recursive: true });
  const absRoot = path.resolve(uploadsRoot);

  const resolveSafePath = (key: string): string => {
    const safeKey = sanitizeStorageKey(key);
    const full = path.resolve(absRoot, safeKey);
    if (!full.startsWith(absRoot + path.sep) && full !== absRoot) {
      throw new Error('Storage path traversal blocked');
    }
    return full;
  };

  return {
    async put(key: string, data: Uint8Array): Promise<void> {
      const full = resolveSafePath(key);
      await fs.mkdir(path.dirname(full), { recursive: true });
      await fs.writeFile(full, data);
    },
    async get(key: string): Promise<StoredObject | null> {
      try {
        const full = resolveSafePath(key);
        const buf = await fs.readFile(full);
        return {
          body: new Uint8Array(buf),
          contentType: inferContentType(key),
        };
      } catch {
        return null;
      }
    },
    async delete(key: string): Promise<void> {
      try {
        const full = resolveSafePath(key);
        await fs.unlink(full);
      } catch {
        // ignore missing files
      }
    },
  };
}
