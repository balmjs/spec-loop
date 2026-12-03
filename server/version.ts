/**
 * SpecLoop Runtime Version & Release Metadata (Dual-Runtime Pure: Node.js + Cloudflare Workers)
 * Zero Node built-in imports; kept strictly in sync with package.json via Vitest SSoT guard.
 */

import type { AppServices } from './types.js';

export const SPECLOOP_VERSION = '1.3.0';
export const SPECLOOP_DEFAULT_EDITION = 'Community Edition';
export const SPECLOOP_REPO_URL = 'https://github.com/balmjs/spec-loop';
export const SPECLOOP_RELEASES_URL = `${SPECLOOP_REPO_URL}/releases`;
export const SPECLOOP_CHANGELOG_URL = `${SPECLOOP_REPO_URL}/blob/main/CHANGELOG.md`;
export const SPECLOOP_UPDATE_CHECK_URL =
  'https://api.github.com/repos/balmjs/spec-loop/releases/latest';

// Optional build-time defines injected by esbuild (e.g. Cloudflare Workers release bundles)
declare const __SPECLOOP_COMMIT_SHA__: string | undefined;
declare const __SPECLOOP_BUILD_DATE__: string | undefined;

export interface AppBuildMeta {
  commitSha: string;
  builtAt: string;
}

export interface AppReleaseInfo {
  version: string;
  commitSha: string;
  builtAt: string;
  edition: string;
  pluginId: string;
  pluginVersion: string;
  releasesUrl: string;
  changelogUrl: string;
  updateCheckUrl: string;
  updateCheckDisabled: boolean;
}

function sanitizeCommitSha(raw?: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  const match = trimmed.match(/^[0-9a-fA-F]{4,40}$/);
  return match ? trimmed.slice(0, 7).toLowerCase() : '';
}

function sanitizeBuildDate(raw?: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  // Accept YYYY-MM-DD or full ISO timestamp; keep compact YYYY-MM-DD when ISO date prefix is present
  const isoPrefix = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  return isoPrefix ? isoPrefix[1] : trimmed.slice(0, 32);
}

function sanitizeOptionalUrl(raw: string | undefined, fallback: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return fallback;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // fall back to default URL
  }
  return fallback;
}

export function resolveBuildMeta(
  env?: Record<string, string | undefined>
): AppBuildMeta {
  const envCommit = sanitizeCommitSha(env?.SPECLOOP_COMMIT_SHA);
  const definedCommit =
    typeof __SPECLOOP_COMMIT_SHA__ === 'string'
      ? sanitizeCommitSha(__SPECLOOP_COMMIT_SHA__)
      : '';

  const envBuiltAt = sanitizeBuildDate(env?.SPECLOOP_BUILD_DATE);
  const definedBuiltAt =
    typeof __SPECLOOP_BUILD_DATE__ === 'string'
      ? sanitizeBuildDate(__SPECLOOP_BUILD_DATE__)
      : '';

  return {
    commitSha: envCommit || definedCommit,
    builtAt: envBuiltAt || definedBuiltAt,
  };
}

export function formatStartupVersionLabel(
  env?: Record<string, string | undefined>
): string {
  const { commitSha } = resolveBuildMeta(env);
  return commitSha ? `v${SPECLOOP_VERSION} (${commitSha})` : `v${SPECLOOP_VERSION}`;
}

export async function resolveAppReleaseInfo(
  services: AppServices
): Promise<AppReleaseInfo> {
  const { commitSha, builtAt } = resolveBuildMeta(services.env);
  const plugin = services.plugin;
  const pluginMeta = plugin.getReleaseMeta
    ? await plugin.getReleaseMeta({ services })
    : undefined;

  const edition =
    (pluginMeta?.edition || plugin.editionLabel || '').trim() ||
    SPECLOOP_DEFAULT_EDITION;
  const pluginVersion = (pluginMeta?.pluginVersion || plugin.version || '').trim();

  return {
    version: SPECLOOP_VERSION,
    commitSha,
    builtAt,
    edition,
    pluginId: plugin.id,
    pluginVersion,
    releasesUrl: sanitizeOptionalUrl(pluginMeta?.releasesUrl, SPECLOOP_RELEASES_URL),
    changelogUrl: sanitizeOptionalUrl(pluginMeta?.changelogUrl, SPECLOOP_CHANGELOG_URL),
    updateCheckUrl: sanitizeOptionalUrl(
      pluginMeta?.updateCheckUrl,
      SPECLOOP_UPDATE_CHECK_URL
    ),
    updateCheckDisabled: Boolean(pluginMeta?.updateCheckDisabled),
  };
}
