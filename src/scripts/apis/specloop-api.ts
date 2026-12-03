/**
 * Unified HTTP Client for SpecLoop /api/v1/* endpoints
 */

type HeaderProvider = () => Record<string, string>;
const extraHeaderProviders: HeaderProvider[] = [];

export function registerApiHeaderProvider(provider: HeaderProvider): void {
  extraHeaderProviders.push(provider);
}

export async function apiFetch<T = any>(
  path: string,
  options: { method?: string; body?: any; priority?: 'high' | 'low' | 'auto' } = {}
): Promise<T> {
  const headers: Record<string, string> = {};
  for (const provide of extraHeaderProviders) {
    Object.assign(headers, provide());
  }
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const fetchInit: RequestInit & { priority?: 'high' | 'low' | 'auto' } = {
    method: options.method || 'GET',
    credentials: 'include',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  };
  if (options.priority) {
    fetchInit.priority = options.priority;
  }

  const resp = await fetch(`/api/v1${path.startsWith('/') ? path : `/${path}`}`, fetchInit);

  const text = await resp.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }

  if (!resp.ok) {
    const err = new Error(data?.error || data?.message || `请求失败 (HTTP ${resp.status})`) as Error & {
      status?: number;
      payload?: any;
    };
    err.status = resp.status;
    err.payload = data;
    throw err;
  }

  return data as T;
}
