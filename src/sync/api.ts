/** Same-origin JSON client for the sync server. Credentials are an HttpOnly cookie the app never sees. */
import { CSRF_HEADER, PROTOCOL_HEADER, PROTOCOL_VERSION } from '../../shared/sync/protocol.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

/** Network failure (offline, DNS, TLS, server down) as opposed to an HTTP error. */
export const isNetworkError = (e: unknown) => e instanceof ApiError && e.status === 0;

export async function api<T>(path: string, init: { method?: string; body?: unknown; timeoutMs?: number } = {}): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), init.timeoutMs ?? 30_000);
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: init.method ?? 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: ctrl.signal,
      headers: { 'content-type': 'application/json', [CSRF_HEADER]: '1', [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
  } catch {
    throw new ApiError(0, navigator.onLine === false ? 'offline' : 'network');
  } finally {
    clearTimeout(timer);
  }
  const type = res.headers.get('content-type') ?? '';
  // A static host (e.g. the app without a server) answers /api with the SPA's HTML.
  if (!type.includes('application/json')) throw new ApiError(res.status === 200 ? 404 : res.status, 'no-server');
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new ApiError(res.status, typeof body.error === 'string' ? body.error : 'server-error');
  return body as T;
}
