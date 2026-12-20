export interface AuthUser {
  id: string;
  email: string;
  role: 'owner' | 'analyst';
  tenantId: string;
  tenantName: string;
  tenantSlug: string;
  contactEmail?: string | null;
  isDemoTenant: boolean;
}

export interface PublicAppConfig {
  demoMode: boolean;
  otpProviderConfigured: boolean;
  cloudProvider: 'local' | 'azure';
  malwareScannerStatus?: 'HOOK_ONLY_NOT_CONFIGURED' | string;
}

// Strict security improvement: JWT is NEVER persisted to localStorage or sessionStorage.
// Primary auth uses the HttpOnly bc_session cookie; memoryToken is an in-memory fallback only
// for embedded preview iframes that restrict cross-site cookies, cleared on tab close/logout.
let memoryToken: string | null = null;

export function setMemoryToken(token: string | null): void {
  memoryToken = token;
}

export async function apiFetch<T = unknown>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers ?? {});
  // Custom header satisfies server CSRF guard for cookie-authenticated mutating requests
  headers.set('X-Requested-With', 'BreachClock');
  if (memoryToken) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }
  if (!(options.body instanceof FormData) && options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, {
    ...options,
    headers,
    credentials: 'include',
  });
  const contentType = res.headers.get('content-type') ?? '';
  const payload = contentType.includes('application/json') ? await res.json() : await res.text();
  if (!res.ok) {
    const msg =
      typeof payload === 'object' && payload && 'error' in payload
        ? String((payload as { error: unknown }).error)
        : `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return payload as T;
}

/**
 * Formats a server UTC ISO timestamp for display in Indian Standard Time (Asia/Kolkata).
 * Deadlines are NEVER computed on the client — only formatted from server-provided deadline_at.
 */
export function formatIst(utcIso: string | null | undefined): string {
  if (!utcIso) return '—';
  const d = new Date(utcIso);
  if (Number.isNaN(d.getTime())) return '—';
  return (
    new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(d) + ' IST'
  );
}
