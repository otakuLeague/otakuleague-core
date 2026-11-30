import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { PASSWORD_RESET_LINK } from '@otakuleague/shared-types';
import { act, cleanup, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTION_THROTTLED_TEXT } from '../../../src/auth/action-throttle-text';
import type { openPasswordResetLinkAction } from '../../../src/auth/open-password-reset-link-action';
import {
  captureResetLinkFragment,
  takeResetLinkFragment,
} from '../../../src/auth/reset-link-fragment';
import type { OpenResetLinkState } from '../../../src/auth/reset-link-state';
import type { ResetTokenFingerprint } from '../../../src/auth/reset-token-fingerprint-format';
import ResetPage, { metadata } from './page';

const mocks = vi.hoisted(() => ({
  openPasswordResetLinkAction: vi.fn<typeof openPasswordResetLinkAction>(),
}));
vi.mock('../../../src/auth/open-password-reset-link-action', () => ({
  openPasswordResetLinkAction: mocks.openPasswordResetLinkAction,
}));
// The real gate, counted: the page must take the fragment through its one mount, once.
vi.mock('../../../src/auth/reset-link-fragment', async (importOriginal) => {
  const gate =
    await importOriginal<
      typeof import('../../../src/auth/reset-link-fragment')
    >();
  return { ...gate, takeResetLinkFragment: vi.fn(gate.takeResetLinkFragment) };
});

const TOKEN = 'pG-4_Wd8Ns1Qx6Vb3Lk9Rt2Hm7Jc5Ze0Fy4Ua8Ki1Oe';
const READY: OpenResetLinkState = {
  kind: 'ready',
  fingerprint: '6d940608' as ResetTokenFingerprint,
};
const INITIAL_URL = window.location.href;
const { path: linkPath, tokenParam } = PASSWORD_RESET_LINK;
const takes = vi.mocked(takeResetLinkFragment);
const action = mocks.openPasswordResetLinkAction;
const APP_DIR = path.resolve(__dirname, '../..');

/** The address bar on the mailed link, then the 1h gate, as `instrumentation-client.ts` runs it. */
function openLink(rest: string): void {
  window.history.replaceState(null, '', `${linkPath}${rest}`);
  captureResetLinkFragment(window);
}

/** Runs `step` in an awaited `act`, so the action's answer lands before the next check. */
const settled = (step: () => void) =>
  act(() => {
    step();
    return Promise.resolve();
  });

const strictPage = () => (
  <StrictMode>
    <ResetPage />
  </StrictMode>
);

const heading = () => screen.getByRole('heading', { level: 1 }).textContent;
const counts = () => [takes.mock.calls.length, action.mock.calls.length];

/** The action's answer, held until the test sends it. */
function pendingAnswer(): (state: OpenResetLinkState) => void {
  let answer: (state: OpenResetLinkState) => void = () => undefined;
  action.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  return (state) => answer(state);
}

const spyOnConsole = () =>
  (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
    vi.spyOn(console, method),
  );

const expectTokenNowhere = () => {
  expect(document.documentElement.outerHTML).not.toContain(TOKEN);
  expect(window.location.href).not.toContain(TOKEN);
  expect([localStorage.length, sessionStorage.length]).toEqual([0, 0]);
};

/** Every module a file imports, `type:` in front of a type-only import. */
const importsOf = (file: string) =>
  [
    ...readFileSync(file, 'utf8').matchAll(
      /^import\s+(type\s+)?(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]/gm,
    ),
  ].map(
    ([, typeOnly, from]) => `${typeOnly === undefined ? '' : 'type:'}${from}`,
  );

beforeEach(() => {
  vi.clearAllMocks();
  action.mockResolvedValue(READY);
});

afterEach(() => {
  cleanup();
  takeResetLinkFragment();
  window.history.replaceState(null, '', INITIAL_URL);
  vi.restoreAllMocks();
});

describe('the reset link page (ADR 0021 Addendum 1j)', () => {
  it('has exactly the title as metadata: no canonical, no state, no token', () => {
    expect(metadata).toEqual({ title: 'Reset your password' });
  });

  it('renders the opening screen on the server, with 0 takes and 0 POSTs', () => {
    openLink(`#${tokenParam}=${TOKEN}`);
    const html = renderToString(<ResetPage />);

    expect(html).toContain('Opening your link</h1>');
    expect(html).not.toContain(TOKEN);
    expect(counts()).toEqual([0, 0]);
  });

  it('under StrictMode takes once and posts once, shows opening while the answer is held, then Link opened', async () => {
    openLink(`#${tokenParam}=${TOKEN}`);
    const answer = pendingAnswer();

    const { rerender } = render(strictPage());

    expect(heading()).toBe('Opening your link');
    expect(takes).toHaveBeenCalledTimes(1);
    expect(action.mock.calls).toEqual([[TOKEN]]);
    expectTokenNowhere();
    await settled(() => answer(READY));
    expect(heading()).toBe('Link opened');
    expect(document.activeElement).toBe(
      screen.getByRole('heading', { level: 1 }),
    );
    await settled(() => rerender(strictPage()));
    expect(heading()).toBe('Link opened');
    expect(counts()).toEqual([1, 1]);
    expectTokenNowhere();
  });

  it('shows the API 429 with its wait, the h1 focused, after 1 POST (J5)', async () => {
    openLink(`#${tokenParam}=${TOKEN}`);
    action.mockResolvedValue({ kind: 'rate_limited', retryAfterSeconds: 540 });
    await settled(() => render(strictPage()));

    expect(heading()).toBe('Too many requests');
    expect(document.activeElement).toBe(
      screen.getByRole('heading', { level: 1 }),
    );
    expect(
      screen.getByText(/Open the link from your email again in 9 minutes\.$/),
    ).toBeTruthy();
    expect(counts()).toEqual([1, 1]);
    expectTokenNowhere();
  });

  it.each([
    ['no fragment', '', 'Reset your password'],
    ['a short token', `#${tokenParam}=short`, "This link doesn't work anymore"],
  ])('shows %s as %o with 0 POSTs', async (_, rest, shown) => {
    openLink(rest);
    await settled(() => render(strictPage()));

    expect(heading()).toBe(shown);
    expect(counts()).toEqual([1, 0]);
  });

  it.each([
    [
      'the proxy throttle',
      new Error(ACTION_THROTTLED_TEXT),
      'Too many requests',
      'Too many requests from your network. Wait a minute, then open the link from your email again.',
    ],
    [
      'a network failure',
      new Error('Failed to fetch'),
      "We couldn't open your link",
      'Check your connection, then open the link from your email again.',
    ],
  ])(
    'shows %s as its own copy, never retried, with no console call',
    async (_, thrown, shown, sentence) => {
      const consoleCalls = spyOnConsole();
      openLink(`#${tokenParam}=${TOKEN}`);
      action.mockRejectedValue(thrown);
      await settled(() => render(strictPage()));

      expect(heading()).toBe(shown);
      expect(screen.getByText(sentence)).toBeTruthy();
      expect(counts()).toEqual([1, 1]);
      expect(consoleCalls.flatMap((spy) => spy.mock.calls)).toEqual([]);
      expectTokenNowhere();
    },
  );
});

describe('the reset link route folder (Addendum 1j, J2)', () => {
  const FOLDER = path.join(APP_DIR, ...linkPath.split('/').filter(Boolean));
  const PAGE = path.join(FOLDER, 'page.tsx');
  // Next's files that wrap or remount a page: any of them here would remount the one mount.
  const BOUNDARY_FILE =
    /^(layout|template|loading|error|not-found|forbidden|unauthorized|default|global-error|route)\.[cm]?[jt]sx?$/;

  it('serves the mailed link path from this page', () => {
    expect(PAGE).toBe(path.join(__dirname, 'page.tsx'));
    expect(existsSync(PAGE)).toBe(true);
  });

  it('holds no boundary file beside the page or in app/auth, and the root keeps its known set', () => {
    const boundaries = (dir: string) =>
      readdirSync(dir).filter((file) => BOUNDARY_FILE.test(file));

    expect(boundaries(FOLDER)).toEqual([]);
    expect(boundaries(path.dirname(FOLDER))).toEqual([]);
    // A new root file is reviewed here: `error.tsx` remounts the page as `absent` (accepted, J2).
    expect(boundaries(APP_DIR).sort()).toEqual([
      'error.tsx',
      'global-error.tsx',
      'layout.tsx',
      'not-found.tsx',
    ]);
  });

  it('is a sync static shell that renders the mount directly, with nothing around it', () => {
    const source = readFileSync(PAGE, 'utf8');

    expect(importsOf(PAGE).sort()).toEqual(['./reset-link', 'type:next']);
    expect(source).not.toMatch(
      /\bSuspense\b|\bkey\s*=|['"]use client['"]|\basync\b|\bawait\b|searchParams|\bheaders\(|\bcookies\(|\bconnection\(/,
    );
    expect(source).toMatch(/return <ResetLink \/>;/);
  });

  it('mounts the hook in one client file that imports only the hook and the view', () => {
    const file = path.join(FOLDER, 'reset-link.tsx');

    expect(importsOf(file).sort()).toEqual([
      '../../../src/auth/use-reset-link',
      './reset-link-view',
    ]);
    expect(readFileSync(file, 'utf8')).toMatch(/^'use client';\n/);
  });
});
