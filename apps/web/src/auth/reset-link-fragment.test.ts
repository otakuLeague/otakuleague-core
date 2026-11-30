import { PASSWORD_RESET_LINK } from '@otakuleague/shared-types';
import { afterEach, describe, expect, it, vi } from 'vitest';

const ORIGIN = 'https://otakuleague.test';
const TOKEN = 'fake-reset_token-Zx9Kq2Lm7Wv4Bn8Hr3Td6Yp1Fs';
const { path } = PASSWORD_RESET_LINK;

/** A fresh module, so the held fragment never leaks between tests. */
async function freshGate() {
  vi.resetModules();
  return import('./reset-link-fragment');
}

/** Fake location and history; `replaceState` moves the fake location, as a browser does. */
function fakeWindow(href: string, state: unknown = null) {
  const url = new URL(href, ORIGIN);
  const location = { pathname: url.pathname, hash: url.hash, reload: vi.fn() };
  const replaceState = vi.fn((...args: [unknown, string, string]) => {
    const next = new URL(args[2], ORIGIN);
    location.pathname = next.pathname;
    location.hash = next.hash;
  });
  const events = new EventTarget();
  const addEventListener = vi.fn((type: 'hashchange', listener: () => void) => {
    events.addEventListener(type, listener);
  });
  const fireHashChange = () => events.dispatchEvent(new Event('hashchange'));
  return {
    win: { location, history: { state, replaceState }, addEventListener },
    fireHashChange,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('captureResetLinkFragment (ADR 0021 Addendum 1h)', () => {
  it('holds a well-formed token, strips the entry once, and hands the token over once', async () => {
    const gate = await freshGate();
    const { win } = fakeWindow(`${path}#token=${TOKEN}`);

    gate.captureResetLinkFragment(win);

    expect(win.history.replaceState.mock.calls).toEqual([[null, '', path]]);
    expect(win.location.hash).toBe('');
    expect(gate.takeResetLinkFragment()).toEqual({
      kind: 'token',
      token: TOKEN,
    });
    expect(gate.takeResetLinkFragment()).toEqual({ kind: 'absent' });
  });

  it("passes the router's history state through", async () => {
    const gate = await freshGate();
    const state = { __NA: true };
    const { win } = fakeWindow(`${path}#token=${TOKEN}`, state);

    gate.captureResetLinkFragment(win);

    expect(win.history.replaceState.mock.calls[0]?.[0]).toBe(state);
  });

  it.each([
    ['two token keys', `#token=${TOKEN}&token=${TOKEN}`],
    ['42 characters', `#token=${TOKEN.slice(1)}`],
    ['44 characters', `#token=${TOKEN}A`],
    ['a raw +', `#token=${TOKEN.slice(1)}+`],
    ['an encoded +', `#token=${TOKEN.slice(1)}%2B`],
    ['a bare token', `#${TOKEN}`],
    ['an empty token', '#token='],
    ['another key', '#other=x'],
  ])('strips an unusable fragment (%s)', async (_case, hash) => {
    const gate = await freshGate();
    const { win } = fakeWindow(`${path}${hash}`);

    gate.captureResetLinkFragment(win);

    expect(win.history.replaceState.mock.calls).toEqual([[null, '', path]]);
    expect(gate.takeResetLinkFragment()).toEqual({ kind: 'unusable' });
  });

  it('drops a query along with the fragment', async () => {
    const gate = await freshGate();
    const { win } = fakeWindow(`${path}?token=${TOKEN}#token=${TOKEN}`);

    gate.captureResetLinkFragment(win);

    expect(win.history.replaceState.mock.calls).toEqual([[null, '', path]]);
    expect(gate.takeResetLinkFragment()).toEqual({
      kind: 'token',
      token: TOKEN,
    });
  });

  it.each([
    ['no fragment', path],
    ['an empty fragment', `${path}#`],
    ['another page', `/faq#token=${TOKEN}`],
    ['a page below the link', `${path}/password#token=${TOKEN}`],
    ['the sign-in page', `/auth#token=${TOKEN}`],
  ])('leaves %s alone, listening all the same', async (_case, href) => {
    const gate = await freshGate();
    const { win } = fakeWindow(href);

    gate.captureResetLinkFragment(win);

    expect(win.history.replaceState).not.toHaveBeenCalled();
    expect(win.addEventListener).toHaveBeenCalledTimes(1);
    expect(gate.takeResetLinkFragment()).toEqual({ kind: 'absent' });
  });

  it('swallows a throwing replaceState and still hands the token over', async () => {
    const gate = await freshGate();
    const { win } = fakeWindow(`${path}#token=${TOKEN}`);
    win.history.replaceState.mockImplementation(() => {
      throw new DOMException('replaceState refused', 'SecurityError');
    });

    expect(() => gate.captureResetLinkFragment(win)).not.toThrow();
    expect(gate.takeResetLinkFragment()).toEqual({
      kind: 'token',
      token: TOKEN,
    });
  });

  it('reloads once when a fragment arrives on the reset page, never elsewhere or with none', async () => {
    const gate = await freshGate();
    const { win, fireHashChange } = fakeWindow(`${path}#token=${TOKEN}`);
    gate.captureResetLinkFragment(win);
    expect(win.addEventListener.mock.calls).toEqual([
      ['hashchange', expect.any(Function) as unknown],
    ]);

    fireHashChange();
    win.location.hash = `#token=${TOKEN}`;
    fireHashChange();
    win.location.pathname = '/faq';
    fireHashChange();

    expect(win.location.reload).toHaveBeenCalledTimes(1);
  });

  it('does nothing on import, even with no window', async () => {
    vi.stubGlobal('window', undefined);
    const gate = await freshGate();

    expect(gate.takeResetLinkFragment()).toEqual({ kind: 'absent' });
  });

  it('puts the token in no console call and no thrown message', async () => {
    const consoleCalls = (
      ['log', 'info', 'warn', 'error', 'debug'] as const
    ).map((method) => vi.spyOn(console, method));
    const thrown: unknown[] = [];
    for (const hash of [`#token=${TOKEN}`, `#token=${TOKEN}A`, `#${TOKEN}`]) {
      const gate = await freshGate();
      const { win, fireHashChange } = fakeWindow(`${path}${hash}`);
      win.history.replaceState.mockImplementation(() => {
        throw new Error('replaceState refused');
      });
      try {
        gate.captureResetLinkFragment(win);
        fireHashChange();
      } catch (error) {
        thrown.push(error);
      }
    }

    expect(thrown).toEqual([]);
    expect(consoleCalls.flatMap((spy) => spy.mock.calls)).toEqual([]);
  });
});
