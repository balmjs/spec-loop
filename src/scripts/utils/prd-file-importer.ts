import { unzipSync, strFromU8 } from 'fflate';

export interface ParsedPrdImportFile {
  kind: 'markdown' | 'bundle';
  filename: string;
  markdown: string;
  title?: string;
  sourceUrl?: string;
  assets: Array<{ filename: string; base64: string }>;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|svg)$/i;
const MARKDOWN_EXT_RE = /\.(md|markdown|txt)$/i;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Parses a locally dropped/selected `.md` / `.markdown` / `.txt` file
 * or a PageSpec `.specbundle.zip` archive into Markdown + optional binary assets.
 */
export async function parseLocalPrdFile(file: File): Promise<ParsedPrdImportFile> {
  const lower = file.name.toLowerCase();

  if (lower.endsWith('.zip')) {
    const buf = new Uint8Array(await file.arrayBuffer());
    const entries = unzipSync(buf);
    const names = Object.keys(entries).filter((n) => !n.endsWith('/') && !n.startsWith('__MACOSX/'));

    let manifest: { title?: string; markdownFile?: string; sourceUrl?: string } | null = null;
    const manifestKey = names.find((n) => n === 'manifest.json' || n.endsWith('/manifest.json'));
    if (manifestKey && entries[manifestKey]) {
      try {
        manifest = JSON.parse(strFromU8(entries[manifestKey]!));
      } catch {
        manifest = null;
      }
    }

    let mdKey = '';
    if (manifest?.markdownFile) {
      mdKey =
        names.find((n) => n === manifest!.markdownFile || n.endsWith(`/${manifest!.markdownFile}`)) || '';
    }
    if (!mdKey) {
      mdKey = names.find((n) => MARKDOWN_EXT_RE.test(n) && !n.toLowerCase().includes('diff')) || '';
    }
    if (!mdKey || !entries[mdKey]) {
      throw new Error('压缩包内未找到有效的 Markdown (.md) 文档');
    }

    const markdown = strFromU8(entries[mdKey]!);
    const assets: Array<{ filename: string; base64: string }> = [];
    for (const name of names) {
      if (IMAGE_EXT_RE.test(name) && entries[name]) {
        assets.push({
          filename: name,
          base64: bytesToBase64(entries[name]!),
        });
      }
    }

    return {
      kind: 'bundle',
      filename: file.name,
      markdown,
      title: manifest?.title || file.name.replace(/\.specbundle\.zip$|\.zip$/i, ''),
      sourceUrl: manifest?.sourceUrl || '',
      assets,
    };
  }

  if (!MARKDOWN_EXT_RE.test(lower)) {
    throw new Error('仅支持导入 .md / .markdown / .txt 或 PageSpec .specbundle.zip 文件');
  }

  const markdown = (await file.text()).replace(/^\uFEFF/, '');
  if (!markdown.trim()) {
    throw new Error(`文件 "${file.name}" 内容为空`);
  }

  return {
    kind: 'markdown',
    filename: file.name,
    markdown,
    title: file.name.replace(MARKDOWN_EXT_RE, ''),
    assets: [],
  };
}
