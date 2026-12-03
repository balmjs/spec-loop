/**
 * Client-side SemVer comparison & on-demand update checker for SpecLoop Admin Console.
 * Zero automatic network traffic: invoked strictly on explicit admin click, with graceful
 * fallback when running in air-gapped intranets or when only git tags exist without a Release.
 */

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
  raw: string;
}

export type UpdateCheckStatus = 'update_available' | 'up_to_date' | 'ahead';

export type UpdateCheckErrorReason =
  | 'timeout'
  | 'rate_limited'
  | 'network_error'
  | 'invalid_response';

export type UpdateCheckResult =
  | {
      ok: true;
      status: UpdateCheckStatus;
      currentVersion: string;
      latestVersion: string;
      releaseUrl: string;
      publishedAt: string;
      source: 'release' | 'tag_fallback' | 'manifest';
    }
  | {
      ok: false;
      reason: UpdateCheckErrorReason;
      statusCode?: number;
    };

export interface CheckUpdateOptions {
  currentVersion: string;
  updateCheckUrl: string;
  releasesUrl: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const SEMVER_RE =
  /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseSemver(raw: string): ParsedSemver | null {
  const trimmed = String(raw || '').trim();
  const match = trimmed.match(SEMVER_RE);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const prerelease = match[4] ? match[4].split('.').filter(Boolean) : [];
  return {
    major,
    minor,
    patch,
    prerelease,
    raw: `${major}.${minor}.${patch}${prerelease.length ? `-${prerelease.join('.')}` : ''}`,
  };
}

/**
 * Standard SemVer 2.0 comparison.
 * Returns 1 if a > b, -1 if a < b, 0 if equal.
 */
export function compareSemver(a: ParsedSemver, b: ParsedSemver): -1 | 0 | 1 {
  if (a.major !== b.major) return a.major > b.major ? 1 : -1;
  if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1;
  if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1;

  const aPre = a.prerelease;
  const bPre = b.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    const idA = aPre[i];
    const idB = bPre[i];
    if (idA === undefined) return -1;
    if (idB === undefined) return 1;
    if (idA === idB) continue;

    const numA = /^\d+$/.test(idA) ? Number(idA) : null;
    const numB = /^\d+$/.test(idB) ? Number(idB) : null;
    if (numA !== null && numB !== null) {
      return numA > numB ? 1 : -1;
    }
    if (numA !== null && numB === null) return -1;
    if (numA === null && numB !== null) return 1;
    return idA > idB ? 1 : -1;
  }
  return 0;
}

function sanitizeHttpUrl(candidate: unknown, fallback: string): string {
  if (typeof candidate === 'string' && candidate.trim()) {
    try {
      const parsed = new URL(candidate.trim());
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.toString();
      }
    } catch {
      // ignore invalid remote URL
    }
  }
  return fallback;
}

function formatIsoDate(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const match = raw.trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : '';
}

function resolveComparisonStatus(
  current: ParsedSemver,
  latest: ParsedSemver
): UpdateCheckStatus {
  const cmp = compareSemver(latest, current);
  if (cmp > 0) return 'update_available';
  if (cmp < 0) return 'ahead';
  return 'up_to_date';
}

function isRateLimitedResponse(res: Response, bodyText?: string): boolean {
  if (res.status === 429) return true;
  if (res.status === 403) {
    if (res.headers.get('x-ratelimit-remaining') === '0') return true;
    if (bodyText && /rate limit/i.test(bodyText)) return true;
  }
  return false;
}

async function fetchJsonWithTimeout(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<{ ok: true; res: Response } | { ok: false; reason: 'timeout' | 'network_error' }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/vnd.github+json, application/json' },
      cache: 'no-store',
      signal: controller.signal,
    });
    return { ok: true, res };
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return { ok: false, reason: 'timeout' };
    }
    return { ok: false, reason: 'network_error' };
  } finally {
    clearTimeout(timer);
  }
}

async function tryGithubTagsFallback(
  releasesLatestUrl: string,
  releasesUrl: string,
  current: ParsedSemver,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<UpdateCheckResult> {
  const tagsUrl = releasesLatestUrl.replace(/\/releases\/latest\/?$/, '/tags?per_page=15');
  const attempt = await fetchJsonWithTimeout(tagsUrl, fetchImpl, timeoutMs);
  if (!attempt.ok) {
    return { ok: false, reason: attempt.reason };
  }
  const { res } = attempt;
  if (!res.ok) {
    const bodyText = await res.text().catch(() => '');
    if (isRateLimitedResponse(res, bodyText)) {
      return { ok: false, reason: 'rate_limited', statusCode: res.status };
    }
    return { ok: false, reason: 'network_error', statusCode: res.status };
  }

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    return { ok: false, reason: 'invalid_response' };
  }
  if (!Array.isArray(data)) {
    return { ok: false, reason: 'invalid_response' };
  }

  const candidates: Array<{ tagName: string; parsed: ParsedSemver }> = [];
  for (const item of data) {
    const tagName = typeof (item as any)?.name === 'string' ? (item as any).name.trim() : '';
    const parsed = parseSemver(tagName);
    if (parsed) {
      candidates.push({ tagName, parsed });
    }
  }
  if (!candidates.length) {
    return { ok: false, reason: 'invalid_response' };
  }

  const stable = candidates.filter((c) => c.parsed.prerelease.length === 0);
  const pool = stable.length > 0 ? stable : candidates;
  pool.sort((a, b) => compareSemver(b.parsed, a.parsed));
  const best = pool[0];

  const baseReleases = releasesUrl.replace(/\/+$/, '');
  return {
    ok: true,
    status: resolveComparisonStatus(current, best.parsed),
    currentVersion: current.raw,
    latestVersion: best.parsed.raw,
    releaseUrl: sanitizeHttpUrl(`${baseReleases}/tag/${encodeURIComponent(best.tagName)}`, releasesUrl),
    publishedAt: '',
    source: 'tag_fallback',
  };
}

export async function checkForSpecLoopUpdate(
  options: CheckUpdateOptions
): Promise<UpdateCheckResult> {
  const current = parseSemver(options.currentVersion);
  if (!current) {
    return { ok: false, reason: 'invalid_response' };
  }

  const safeCheckUrl = sanitizeHttpUrl(options.updateCheckUrl, '');
  if (!safeCheckUrl) {
    return { ok: false, reason: 'invalid_response' };
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return { ok: false, reason: 'network_error' };
  }

  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0 ? options.timeoutMs : 8000;

  const attempt = await fetchJsonWithTimeout(safeCheckUrl, fetchImpl, timeoutMs);
  if (!attempt.ok) {
    return { ok: false, reason: attempt.reason };
  }

  const { res } = attempt;
  if (res.status === 404 && /\/releases\/latest\/?$/.test(safeCheckUrl)) {
    return tryGithubTagsFallback(
      safeCheckUrl,
      options.releasesUrl,
      current,
      fetchImpl,
      timeoutMs
    );
  }

  if (!res.ok) {
    const bodyText = await res.text().catch(() => '');
    if (isRateLimitedResponse(res, bodyText)) {
      return { ok: false, reason: 'rate_limited', statusCode: res.status };
    }
    return { ok: false, reason: 'network_error', statusCode: res.status };
  }

  let payload: any;
  try {
    payload = await res.json();
  } catch {
    return { ok: false, reason: 'invalid_response' };
  }

  const isGithubRelease = typeof payload?.tag_name === 'string';
  const rawLatest = isGithubRelease
    ? payload.tag_name
    : typeof payload?.version === 'string'
      ? payload.version
      : '';
  const latest = parseSemver(rawLatest);
  if (!latest) {
    return { ok: false, reason: 'invalid_response' };
  }

  const releaseUrl = sanitizeHttpUrl(
    isGithubRelease ? payload.html_url : payload.releaseUrl || payload.url,
    options.releasesUrl
  );
  const publishedAt = formatIsoDate(
    isGithubRelease ? payload.published_at : payload.publishedAt
  );

  return {
    ok: true,
    status: resolveComparisonStatus(current, latest),
    currentVersion: current.raw,
    latestVersion: latest.raw,
    releaseUrl,
    publishedAt,
    source: isGithubRelease ? 'release' : 'manifest',
  };
}
