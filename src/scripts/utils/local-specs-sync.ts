/**
 * Local Project specs/{prd,design,api,qa} Sync Utility (100% aligned with PageSpec v1.2!)
 * Uses browser File System Access API with smart anti-nesting & legacy requirements/ detection.
 */

export interface RemoteSpecsPayload {
  taskId: string;
  title: string;
  sanitizedTitle: string;
  devGuidelines?: string;
  prd?: { markdown: string; assets: Array<{ filename: string; base64: string }> };
  design?: { markdown: string; assets: Array<{ filename: string; base64: string }> };
  api?: { markdown: string };
}

export interface RemoteQaFailuresPayload {
  taskId: string;
  title: string;
  sanitizedTitle: string;
  failedCount: number;
  markdown: string;
  assets: Array<{ filename: string; base64: string }>;
}

export function isLocalFsSupported(): boolean {
  return typeof window !== 'undefined' && 'showDirectoryPicker' in window;
}

async function dirExists(parent: FileSystemDirectoryHandle, name: string): Promise<boolean> {
  try {
    await parent.getDirectoryHandle(name, { create: false });
    return true;
  } catch {
    return false;
  }
}

async function writeText(dir: FileSystemDirectoryHandle, filename: string, content: string) {
  const fh = await dir.getFileHandle(filename, { create: true });
  const w = await (fh as any).createWritable();
  await w.write(content);
  await w.close();
}

async function writeNestedBinary(dir: FileSystemDirectoryHandle, relPath: string, base64: string) {
  const parts = relPath.replace(/^\.?\/+/, '').split('/').filter(Boolean);
  let cur = dir;
  for (let i = 0; i < parts.length - 1; i++) {
    cur = await cur.getDirectoryHandle(parts[i]!, { create: true });
  }
  const fh = await cur.getFileHandle(parts[parts.length - 1]!, { create: true });
  const w = await (fh as any).createWritable();
  const clean = base64.replace(/^data:[^;]+;base64,/, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  await w.write(bytes);
  await w.close();
}

export async function syncSpecsPayloadToLocalProject(payload: RemoteSpecsPayload): Promise<{
  rootName: string;
  writtenFiles: string[];
  assetsWritten: number;
  aiPrompt: string;
}> {
  if (!isLocalFsSupported()) {
    throw new Error('当前浏览器不支持本地目录写入，请使用右侧 ZIP 下载方式');
  }

  const picked: FileSystemDirectoryHandle = await (window as any).showDirectoryPicker({
    mode: 'readwrite',
  });

  const lower = picked.name.toLowerCase();
  let specsRoot: FileSystemDirectoryHandle;
  let rootName: string;

  if (lower === 'specs' || lower === 'requirements') {
    specsRoot = picked;
    rootName = picked.name;
  } else {
    const hasSpecs = await dirExists(picked, 'specs');
    const hasLegacy = !hasSpecs && (await dirExists(picked, 'requirements'));
    rootName = hasLegacy ? 'requirements' : 'specs';
    specsRoot = await picked.getDirectoryHandle(rootName, { create: true });
  }

  const writtenFiles: string[] = [];
  let assetsWritten = 0;

  if (payload.prd?.markdown) {
    const prdDir = await specsRoot.getDirectoryHandle('prd', { create: true });
    const file = `${payload.sanitizedTitle}.md`;
    await writeText(prdDir, file, payload.prd.markdown);
    writtenFiles.push(`${rootName}/prd/${file}`);
    for (const a of payload.prd.assets || []) {
      await writeNestedBinary(prdDir, a.filename, a.base64);
      assetsWritten++;
    }
  }

  if (payload.design?.markdown) {
    const designDir = await specsRoot.getDirectoryHandle('design', { create: true });
    const file = `${payload.sanitizedTitle}.md`;
    await writeText(designDir, file, payload.design.markdown);
    writtenFiles.push(`${rootName}/design/${file}`);
    for (const a of payload.design.assets || []) {
      await writeNestedBinary(designDir, a.filename, a.base64);
      assetsWritten++;
    }
  }

  if (payload.api?.markdown) {
    const apiDir = await specsRoot.getDirectoryHandle('api', { create: true });
    const file = `${payload.sanitizedTitle}.md`;
    await writeText(apiDir, file, payload.api.markdown);
    writtenFiles.push(`${rootName}/api/${file}`);
  }

  const devGuidelines = (payload.devGuidelines || '').trim();
  if (devGuidelines) {
    await writeText(specsRoot, 'dev-guidelines.md', `# Project Dev Guidelines\n\n${devGuidelines}\n`);
    writtenFiles.push(`${rootName}/dev-guidelines.md`);
  }

  const refs = writtenFiles.map((f) => `@${f}`).join(' ');
  const aiPrompt = devGuidelines
    ? `${refs} 请严格按照以上需求规格、设计画板、接口定义以及项目研发规范完成开发实现。\n\n[Project Dev Guidelines]\n${devGuidelines}`
    : `${refs} 请严格按照以上需求规格、设计画板与接口定义完成开发实现。`;

  return { rootName, writtenFiles, assetsWritten, aiPrompt };
}

export async function syncQaFailuresToLocalProject(
  payload: RemoteQaFailuresPayload,
  devGuidelines?: string
): Promise<{
  rootName: string;
  writtenFiles: string[];
  assetsWritten: number;
  aiPrompt: string;
}> {
  if (!isLocalFsSupported()) {
    throw new Error('当前浏览器不支持本地目录写入，请使用终端 CLI 拉取方式');
  }
  const picked: FileSystemDirectoryHandle = await (window as any).showDirectoryPicker({
    mode: 'readwrite',
  });
  const lower = picked.name.toLowerCase();
  let specsRoot: FileSystemDirectoryHandle;
  let rootName: string;
  if (lower === 'specs' || lower === 'requirements') {
    specsRoot = picked;
    rootName = picked.name;
  } else {
    const hasSpecs = await dirExists(picked, 'specs');
    const hasLegacy = !hasSpecs && (await dirExists(picked, 'requirements'));
    rootName = hasLegacy ? 'requirements' : 'specs';
    specsRoot = await picked.getDirectoryHandle(rootName, { create: true });
  }

  const qaDir = await specsRoot.getDirectoryHandle('qa', { create: true });
  const file = `${payload.sanitizedTitle}-qa-failures.md`;
  await writeText(qaDir, file, payload.markdown);
  const writtenFiles = [`${rootName}/qa/${file}`];
  let assetsWritten = 0;
  for (const a of payload.assets || []) {
    await writeNestedBinary(qaDir, a.filename, a.base64);
    assetsWritten++;
  }

  const guidelines = (devGuidelines || '').trim();
  const aiPrompt = guidelines
    ? `@${writtenFiles[0]} 请逐条排查并修复以上 ${payload.failedCount} 项 QA 失败问题，并遵守以下项目编码规范：\n\n${guidelines}`
    : `@${writtenFiles[0]} 请逐条排查并修复以上 ${payload.failedCount} 项 QA 失败问题，修复后补充必要的回归测试。`;

  return { rootName, writtenFiles, assetsWritten, aiPrompt };
}
