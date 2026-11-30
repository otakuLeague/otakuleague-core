import { isSessionToken, PASSWORD_RESET_LINK } from '@otakuleague/shared-types';
import { afterEach, describe, expect, it, vi } from 'vitest';

const ORIGIN = 'https://otakuleague.test';
const TOKEN = 'fake-reset_token-Zx9Kq2Lm7Wv4Bn8Hr3Td6Yp1Fs';
const { path } = PASSWORD_RESET_LINK;
const ROUTER_STATE = { __NA: true };

/** A fresh module, so the held fragment never leaks between tests. */
async function freshGate() {
  vi.resetModules();
  return import('./reset-link-fragment');
}

/** Fake location and history; `replaceState` moves the fake location, as a browser does. */
function fakeWindow(href: string) {
  const url = new URL(href, ORIGIN);
  const location = {
    pathname: url.pathname,
    search: url.search,
    hash: url.hash,
    reload: vi.fn(),
  };
  const replaceState = vi.fn((...args: [unknown, string, string]) => {
    const next = new URL(args[2], ORIGIN);
    Object.assign(location, { pathname: next.pathname, search: '', hash: '' });
  });
  const events = new EventTarget();
  const addEventListener = vi.fn(
    (type: 'hashchange' | 'pagehide', listener: () => void) => {
      events.addEventListener(type, listener);
    },
  );
  const fire = (type: 'hashchange' | 'pagehide') =>
    events.dispatchEvent(new Event(type));
  const history = { state: ROUTER_STATE, replaceState };
  return { win: { location, history, addEventListener }, fire };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('captureResetLinkFragment (ADR 0021 Addendum 1h)', () => {
  it.each([
    ['the mailed link', `#token=${TOKEN}`],
    ['an extra key a mail rewriter added', `#token=${TOKEN}&x=1`],
    ['a query as well', `?token=${TOKEN}#token=${TOKEN}`],
  ])(
    'holds the token from %s, strips once, hands it over once',
    async (_case, rest) => {
      const gate = await freshGate();
      const { win } = fakeWindow(`${path}${rest}`);

      gate.captureResetLinkFragment(win);

      expect(win.history.replaceState.mock.calls).toEqual([
        [ROUTER_STATE, '', path],
      ]);
      expect(win.history.replaceState.mock.calls[0]?.[0]).toBe(ROUTER_STATE);
      expect(gate.takeResetLinkFragment()).toEqual({
        kind: 'token',
        token: TOKEN,
      });
      expect(gate.takeResetLinkFragment()).toEqual({ kind: 'absent' });
    },
  );

  it.each([
    ['two token keys', `#token=${TOKEN}&token=${TOKEN}`],
    ['42 characters', `#token=${TOKEN.slice(1)}`],
    ['44 characters', `#token=${TOKEN}A`],
    ['a raw +', `#token=${TOKEN.slice(1)}+`],
    ['an encoded +', `#token=${TOKEN.slice(1)}%2B`],
    ['a bare token', `#${TOKEN}`],
    ['an empty token', '#token='],
    ['another key', '#other=x'],
    ['a query alone', `?token=${TOKEN}`],
  ])('strips an unusable link (%s)', async (_case, rest) => {
    const gate = await freshGate();
    const { win } = fakeWindow(`${path}${rest}`);

    gate.captureResetLinkFragment(win);

    expect(win.history.replaceState.mock.calls).toEqual([
      [ROUTER_STATE, '', path],
    ]);
    expect(gate.takeResetLinkFragment()).toEqual({ kind: 'unusable' });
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
    expect(win.addEventListener.mock.calls.map(([type]) => type)).toEqual([
      'hashchange',
      'pagehide',
    ]);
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

  it('drops the token on pagehide, and when taken from another path', async () => {
    for (const leave of ['pagehide', 'navigate'] as const) {
      const gate = await freshGate();
      const { win, fire } = fakeWindow(`${path}#token=${TOKEN}`);
      gate.captureResetLinkFragment(win);

      if (leave === 'pagehide') fire('pagehide');
      else win.location.pathname = '/faq';
      expect(gate.takeResetLinkFragment()).toEqual({ kind: 'absent' });
      win.location.pathname = path;
      expect(gate.takeResetLinkFragment()).toEqual({ kind: 'absent' });
    }
  });

  it('reloads once when a token fragment arrives on the reset page, never for another hash or page', async () => {
    const gate = await freshGate();
    const { win, fire } = fakeWindow(`${path}#token=${TOKEN}`);
    gate.captureResetLinkFragment(win);

    fire('hashchange');
    win.location.hash = '#main';
    fire('hashchange');
    win.location.hash = `#token=${TOKEN}`;
    fire('hashchange');
    win.location.pathname = '/faq';
    fire('hashchange');

    expect(win.location.reload).toHaveBeenCalledTimes(1);
  });

  it('reloads when the link arrives after a client navigation to the reset page', async () => {
    const gate = await freshGate();
    const { win, fire } = fakeWindow('/faq');
    gate.captureResetLinkFragment(win);

    win.location.pathname = path;
    win.location.hash = `#token=${TOKEN}`;
    fire('hashchange');

    expect(win.location.reload).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an encoded token key', `#token%3D${TOKEN}`],
    ['a bare token', `#${TOKEN}`],
    ['another key', `#x=${TOKEN}`],
    ['a 44-character run', `#${TOKEN}A`],
  ])(
    'reloads once when a late hash holds a token-shaped run (%s, Addendum 1j J4)',
    async (_case, hash) => {
      const gate = await freshGate();
      const { win, fire } = fakeWindow(path);
      gate.captureResetLinkFragment(win);

      win.location.hash = hash;
      fire('hashchange');

      expect(win.location.reload).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ['a 42-character run', path, `#${TOKEN.slice(1)}`],
    ['an anchor', path, '#main'],
    ['an empty hash', path, ''],
    ['the sign-in page', '/auth', `#${TOKEN}`],
    ['another page', '/faq', `#${TOKEN}`],
    ['the page below the link', `${path}/password`, `#${TOKEN}`],
  ])('never reloads for %s', async (_case, pathname, hash) => {
    const gate = await freshGate();
    const { win, fire } = fakeWindow(pathname);
    gate.captureResetLinkFragment(win);

    win.location.hash = hash;
    fire('hashchange');

    expect(win.location.reload).not.toHaveBeenCalled();
  });

  // The run is the token's shape: a change to `isSessionToken` (length or alphabet) fails here.
  it('reloads for a run of every character isSessionToken accepts, at its length, and for no other', async () => {
    const gate = await freshGate();
    const lateHashReloads = (hash: string) => {
      const { win, fire } = fakeWindow(path);
      gate.captureResetLinkFragment(win);
      win.location.hash = hash;
      fire('hashchange');
      return win.location.reload.mock.calls.length === 1;
    };
    const tokenLength = TOKEN.length;
    const visibleAscii = Array.from({ length: 94 }, (_, code) =>
      String.fromCharCode(code + 33),
    );

    expect(isSessionToken(TOKEN)).toBe(true);
    expect(
      [tokenLength - 1, tokenLength + 1].map((length) =>
        isSessionToken('A'.repeat(length)),
      ),
    ).toEqual([false, false]);
    expect(lateHashReloads(`#${'A'.repeat(tokenLength - 1)}`)).toBe(false);
    expect(
      visibleAscii.filter(
        (character) =>
          lateHashReloads(`#${character.repeat(tokenLength)}`) !==
          isSessionToken(character.repeat(tokenLength)),
      ),
    ).toEqual([]);
    expect(
      visibleAscii.filter((character) =>
        isSessionToken(character.repeat(tokenLength)),
      ),
    ).toHaveLength(64);
  });

  it('does nothing on import, even with no window', async () => {
    vi.stubGlobal('window', undefined);
    const gate = await freshGate();

    expect(gate.takeResetLinkFragment()).toEqual({ kind: 'absent' });
  });

  it('puts the token in no console call and throws nothing', async () => {
    const consoleCalls = (
      ['log', 'info', 'warn', 'error', 'debug'] as const
    ).map((method) => vi.spyOn(console, method));
    for (const rest of [`#token=${TOKEN}`, `?token=${TOKEN}`, `#${TOKEN}`]) {
      const gate = await freshGate();
      const { win, fire } = fakeWindow(`${path}${rest}`);
      win.history.replaceState.mockImplementation(() => {
        throw new Error('replaceState refused');
      });

      expect(() => {
        gate.captureResetLinkFragment(win);
        fire('hashchange');
        fire('pagehide');
      }).not.toThrow();
    }

    expect(consoleCalls.flatMap((spy) => spy.mock.calls)).toEqual([]);
  });
});
