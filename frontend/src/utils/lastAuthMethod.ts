export type AuthMethod = 'email' | 'google' | 'github';

export const LAST_AUTH_METHOD_KEY = 'ideora:last_auth_method';
export const PENDING_OAUTH_METHOD_KEY = 'ideora:pending_oauth_method';

export function parseAuthMethod(raw: unknown): AuthMethod | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'email' || normalized === 'google' || normalized === 'github') {
    return normalized;
  }
  return null;
}

export function extractAuthMethodFromSession(
  session: { user?: { app_metadata?: Record<string, unknown> } } | null | undefined
): AuthMethod | null {
  return parseAuthMethod(session?.user?.app_metadata?.provider);
}

export function getLastAuthMethod(): AuthMethod | null {
  if (typeof window === 'undefined') return null;
  try {
    return parseAuthMethod(window.localStorage.getItem(LAST_AUTH_METHOD_KEY));
  } catch {
    return null;
  }
}

export function saveLastAuthMethod(method: AuthMethod): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LAST_AUTH_METHOD_KEY, method);
  } catch {
    // Ignore storage errors (e.g. private browsing restrictions)
  }
}

export function setPendingOAuthMethod(method: 'google' | 'github'): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(PENDING_OAUTH_METHOD_KEY, method);
  } catch {
    // Ignore storage errors
  }
}

export function consumePendingOAuthMethod(): 'google' | 'github' | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(PENDING_OAUTH_METHOD_KEY);
    window.sessionStorage.removeItem(PENDING_OAUTH_METHOD_KEY);
    const parsed = parseAuthMethod(raw);
    return parsed === 'google' || parsed === 'github' ? parsed : null;
  } catch {
    return null;
  }
}

export function clearPendingOAuthMethod(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(PENDING_OAUTH_METHOD_KEY);
  } catch {
    // Ignore storage errors
  }
}
