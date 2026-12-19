import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  NEW_ACCOUNT_AUTO_TOUR_WINDOW_MS,
  ORA_TOUR_PENDING_SIGNUP_KEY,
  ORA_TOUR_STEPS,
  ORA_TOUR_STORAGE_PREFIX,
  clearOraTourStatus,
  consumePendingSignupTour,
  emitOraTourVisibility,
  getOraTourStatus,
  isOraTourRouteEligible,
  markPendingSignupTour,
  onOraTourVisibility,
  saveOraTourStatus,
  shouldAutoStartOraTour,
} from '../src/utils/oraTour.ts';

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

describe('ORA Guided Website Tour Configuration & State', () => {
  afterEach(() => {
    if (originalWindowDescriptor) {
      Object.defineProperty(globalThis, 'window', originalWindowDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, 'window');
    }
  });

  it('covers all core website destinations including Ideora Match with rich guidance', () => {
    const routes = ORA_TOUR_STEPS.map((s) => s.route);
    assert.ok(routes.includes('/dashboard'));
    assert.ok(routes.includes('/explore'));
    assert.ok(routes.includes('/match'));
    assert.ok(routes.includes('/people'));
    assert.ok(routes.includes('/ideas/new'));
    assert.ok(routes.includes('/projects'));

    const matchStep = ORA_TOUR_STEPS.find((s) => s.route === '/match');
    assert.ok(matchStep, 'Tour must include a dedicated Ideora Match step');
    assert.match(matchStep.title, /Ideora Match/i);
    assert.ok(matchStep.highlights.length >= 2);

    for (const step of ORA_TOUR_STEPS) {
      assert.ok(step.id.length > 0);
      assert.ok(step.title.length > 0);
      assert.ok(step.oraMessage.length > 20);
      assert.ok(step.highlights.length >= 2);
      assert.ok(step.tip.length > 10);
    }
  });

  it('auto-starts only for newly created or pending-signup accounts and respects completion/skip', () => {
    const now = Date.UTC(2026, 11, 18, 12, 0, 0);
    const freshCreatedAt = new Date(now - 5 * 60 * 1000).toISOString();
    const oldCreatedAt = new Date(now - NEW_ACCOUNT_AUTO_TOUR_WINDOW_MS - 60_000).toISOString();

    assert.equal(
      shouldAutoStartOraTour({
        userId: 'user-1',
        createdAt: freshCreatedAt,
        status: null,
        nowMs: now,
      }),
      true
    );

    assert.equal(
      shouldAutoStartOraTour({
        userId: 'user-1',
        createdAt: oldCreatedAt,
        status: null,
        hasPendingSignupFlag: true,
        nowMs: now,
      }),
      true
    );

    assert.equal(
      shouldAutoStartOraTour({
        userId: 'user-1',
        createdAt: oldCreatedAt,
        status: null,
        hasPendingSignupFlag: false,
        nowMs: now,
      }),
      false
    );

    assert.equal(
      shouldAutoStartOraTour({
        userId: 'user-1',
        createdAt: freshCreatedAt,
        status: 'completed',
        hasPendingSignupFlag: true,
        nowMs: now,
      }),
      false
    );

    assert.equal(
      shouldAutoStartOraTour({
        userId: 'user-1',
        createdAt: freshCreatedAt,
        status: 'skipped',
        hasPendingSignupFlag: true,
        nowMs: now,
      }),
      false
    );

    assert.equal(
      shouldAutoStartOraTour({
        userId: null,
        createdAt: freshCreatedAt,
        status: null,
        hasPendingSignupFlag: true,
        nowMs: now,
      }),
      false
    );
  });

  it('evaluates eligible and excluded routes accurately', () => {
    assert.equal(isOraTourRouteEligible('/dashboard'), true);
    assert.equal(isOraTourRouteEligible('/explore'), true);
    assert.equal(isOraTourRouteEligible('/match'), true);
    assert.equal(isOraTourRouteEligible('/people'), true);
    assert.equal(isOraTourRouteEligible('/ideas/new'), true);
    assert.equal(isOraTourRouteEligible('/projects'), true);

    assert.equal(isOraTourRouteEligible('/auth'), false);
    assert.equal(isOraTourRouteEligible('/auth/callback'), false);
    assert.equal(isOraTourRouteEligible('/account-restricted'), false);
    assert.equal(isOraTourRouteEligible('/forgot-password'), false);
    assert.equal(isOraTourRouteEligible('/reset-password'), false);
    assert.equal(isOraTourRouteEligible('/admin'), false);
    assert.equal(isOraTourRouteEligible('/admin/users'), false);
    assert.equal(isOraTourRouteEligible('/privacy'), false);
    assert.equal(isOraTourRouteEligible('/terms'), false);
  });

  it('persists, clears, and safely degrades storage for tour status and signup flags', () => {
    const localStorage = createMemoryStorage();
    const sessionStorage = createMemoryStorage();
    setMockWindow({ localStorage, sessionStorage });

    assert.equal(getOraTourStatus('user-42'), null);
    saveOraTourStatus('user-42', 'completed');
    assert.equal(localStorage.getItem(`${ORA_TOUR_STORAGE_PREFIX}user-42`), 'completed');
    assert.equal(getOraTourStatus('user-42'), 'completed');

    saveOraTourStatus('user-42', 'skipped');
    assert.equal(getOraTourStatus('user-42'), 'skipped');

    clearOraTourStatus('user-42');
    assert.equal(getOraTourStatus('user-42'), null);

    markPendingSignupTour();
    assert.equal(sessionStorage.getItem(ORA_TOUR_PENDING_SIGNUP_KEY), '1');
    assert.equal(consumePendingSignupTour(), true);
    assert.equal(consumePendingSignupTour(), false);

    const brokenStorage = {
      getItem() {
        throw new Error('Blocked');
      },
      setItem() {
        throw new Error('Blocked');
      },
      removeItem() {
        throw new Error('Blocked');
      },
    };
    setMockWindow({ localStorage: brokenStorage, sessionStorage: brokenStorage });

    assert.equal(getOraTourStatus('user-42'), null);
    assert.doesNotThrow(() => saveOraTourStatus('user-42', 'completed'));
    assert.doesNotThrow(() => clearOraTourStatus('user-42'));
    assert.doesNotThrow(() => markPendingSignupTour());
    assert.equal(consumePendingSignupTour(), false);
  });

  it('emits and subscribes to tour visibility changes and degrades safely', () => {
    Reflect.deleteProperty(globalThis, 'window');
    assert.doesNotThrow(() => emitOraTourVisibility(true));
    const noopCleanup = onOraTourVisibility(() => {
      assert.fail('Should not invoke listener when window is missing');
    });
    assert.doesNotThrow(() => noopCleanup());

    const listeners = new Map<string, Set<(event: Event) => void>>();
    const mockWindow = {
      addEventListener(type: string, cb: (event: Event) => void) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)?.add(cb);
      },
      removeEventListener(type: string, cb: (event: Event) => void) {
        listeners.get(type)?.delete(cb);
      },
      dispatchEvent(event: Event) {
        for (const cb of listeners.get(event.type) ?? []) {
          cb(event);
        }
        return true;
      },
    };
    setMockWindow(mockWindow);

    const observed: boolean[] = [];
    const unsubscribe = onOraTourVisibility((isOpen) => {
      observed.push(isOpen);
    });

    emitOraTourVisibility(true);
    emitOraTourVisibility(false);
    unsubscribe();
    emitOraTourVisibility(true);

    assert.deepEqual(observed, [true, false]);

    setMockWindow({
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        throw new Error('Dispatch blocked');
      },
    });
    assert.doesNotThrow(() => emitOraTourVisibility(true));
  });
});
