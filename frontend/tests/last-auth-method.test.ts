import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  LAST_AUTH_METHOD_KEY,
  PENDING_OAUTH_METHOD_KEY,
  parseAuthMethod,
  extractAuthMethodFromSession,
  getLastAuthMethod,
  saveLastAuthMethod,
  setPendingOAuthMethod,
  consumePendingOAuthMethod,
  clearPendingOAuthMethod,
} from '../src/utils/lastAuthMethod.ts';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window');

function setMockWindow(mockWindow: unknown) {
  Object.defineProperty(globalThis, 'window', {
    value: mockWindow,
    writable: true,
    configurable: true,
  });
}

describe('Last Used Auth Method Persistence & Helpers', () => {
  afterEach(() => {
    if (originalWindowDescriptor) {
      Object.defineProperty(globalThis, 'window', originalWindowDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, 'window');
    }
  });

  it('parses valid auth methods case-insensitively and rejects unknown values', () => {
    assert.equal(parseAuthMethod('email'), 'email');
    assert.equal(parseAuthMethod(' GOOGLE '), 'google');
    assert.equal(parseAuthMethod('GitHub'), 'github');
    assert.equal(parseAuthMethod('apple'), null);
    assert.equal(parseAuthMethod(''), null);
    assert.equal(parseAuthMethod(undefined), null);
    assert.equal(parseAuthMethod(123), null);
  });

  it('extracts provider from a Supabase session safely', () => {
    assert.equal(
      extractAuthMethodFromSession({ user: { app_metadata: { provider: 'google' } } }),
      'google'
    );
    assert.equal(
      extractAuthMethodFromSession({ user: { app_metadata: { provider: 'github' } } }),
      'github'
    );
    assert.equal(
      extractAuthMethodFromSession({ user: { app_metadata: { provider: 'email' } } }),
      'email'
    );
    assert.equal(extractAuthMethodFromSession(null), null);
    assert.equal(
      extractAuthMethodFromSession({ user: { app_metadata: { provider: 'magic_link' } } }),
      null
    );
  });

  it('persists and reads lastAuthMethod via localStorage', () => {
    const localStorage = createMemoryStorage();
    const sessionStorage = createMemoryStorage();
    setMockWindow({ localStorage, sessionStorage });

    assert.equal(getLastAuthMethod(), null);

    saveLastAuthMethod('google');
    assert.equal(localStorage.getItem(LAST_AUTH_METHOD_KEY), 'google');
    assert.equal(getLastAuthMethod(), 'google');

    saveLastAuthMethod('email');
    assert.equal(getLastAuthMethod(), 'email');
  });

  it('sets, consumes once, and clears pending OAuth method via sessionStorage', () => {
    const localStorage = createMemoryStorage();
    const sessionStorage = createMemoryStorage();
    setMockWindow({ localStorage, sessionStorage });

    setPendingOAuthMethod('github');
    assert.equal(sessionStorage.getItem(PENDING_OAUTH_METHOD_KEY), 'github');
    assert.equal(consumePendingOAuthMethod(), 'github');
    assert.equal(sessionStorage.getItem(PENDING_OAUTH_METHOD_KEY), null);
    assert.equal(consumePendingOAuthMethod(), null);

    setPendingOAuthMethod('google');
    clearPendingOAuthMethod();
    assert.equal(consumePendingOAuthMethod(), null);
  });

  it('degrades safely when window is missing or storage throws', () => {
    assert.equal(getLastAuthMethod(), null);
    saveLastAuthMethod('email');
    setPendingOAuthMethod('google');
    assert.equal(consumePendingOAuthMethod(), null);
    clearPendingOAuthMethod();

    const brokenStorage = {
      getItem() {
        throw new Error('SecurityError');
      },
      setItem() {
        throw new Error('QuotaExceededError');
      },
      removeItem() {
        throw new Error('SecurityError');
      },
    };
    setMockWindow({ localStorage: brokenStorage, sessionStorage: brokenStorage });

    assert.equal(getLastAuthMethod(), null);
    assert.doesNotThrow(() => saveLastAuthMethod('github'));
    assert.doesNotThrow(() => setPendingOAuthMethod('google'));
    assert.equal(consumePendingOAuthMethod(), null);
    assert.doesNotThrow(() => clearPendingOAuthMethod());
  });
});
