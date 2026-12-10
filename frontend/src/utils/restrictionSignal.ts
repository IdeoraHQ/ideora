type RestrictionRecheckListener = () => void;

const listeners = new Set<RestrictionRecheckListener>();
let lastSignalAt = 0;
const DEBOUNCE_MS = 1500;

export function signalAccountStatusRecheck(): void {
  const now = Date.now();
  if (now - lastSignalAt < DEBOUNCE_MS) return;
  lastSignalAt = now;

  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Listener errors must never disrupt network callers
    }
  }
}

export function onAccountStatusRecheck(
  listener: RestrictionRecheckListener
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetRestrictionSignalCooldownForTests(): void {
  lastSignalAt = 0;
}

export async function inspectResponseForAccountRestriction(
  requestUrl: string,
  status: number,
  cloneText?: () => Promise<string>
): Promise<boolean> {
  // Never misinterpret sign-in/signup/token-refresh auth endpoints as active-session eviction
  const normalizedUrl = requestUrl.toLowerCase();
  if (
    normalizedUrl.includes('/auth/v1/token') ||
    normalizedUrl.includes('/auth/v1/signup') ||
    normalizedUrl.includes('/auth/v1/recover') ||
    normalizedUrl.includes('rpc/get_my_account_restriction') ||
    normalizedUrl.includes('rpc/is_active_user')
  ) {
    return false;
  }

  if (status === 401 || status === 403) {
    signalAccountStatusRecheck();
    return true;
  }

  if (status >= 400 && cloneText) {
    try {
      const bodyText = (await cloneText()).toLowerCase();
      if (
        bodyText.includes('account is suspended or banned') ||
        bodyText.includes('account is not active') ||
        bodyText.includes('"code":"42501"') ||
        bodyText.includes('"code": "42501"')
      ) {
        signalAccountStatusRecheck();
        return true;
      }
    } catch {
      // Ignore stream clone errors safely
    }
  }

  return false;
}
