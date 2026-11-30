import { PASSWORD_RESET_LINK } from '@otakuleague/shared-types';
import { act, cleanup, render } from '@testing-library/react';
import { Activity, StrictMode, type ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTION_THROTTLED_TEXT } from './action-throttle-text';
import type { openPasswordResetLinkAction } from './open-password-reset-link-action';
import {
  captureResetLinkFragment,
  takeResetLinkFragment,
} from './reset-link-fragment';
import type { OpenResetLinkState, ResetLinkState } from './reset-link-state';
import type { ResetTokenFingerprint } from './reset-token-fingerprint-format';
import { useResetLink } from './use-reset-link';

const mocks = vi.hoisted(() => ({
  openPasswordResetLinkAction: vi.fn<typeof openPasswordResetLinkAction>(),
}));
vi.mock('./open-password-reset-link-action', () => ({
  openPasswordResetLinkAction: mocks.openPasswordResetLinkAction,
}));
// The real gate, counted: a fresh mount then reads `absent`, as in a browser.
vi.mock('./reset-link-fragment', async (importOriginal) => {
  const gate = await importOriginal<typeof import('./reset-link-fragment')>();
  return { ...gate, takeResetLinkFragment: vi.fn(gate.takeResetLinkFragment) };
});

const TOKEN = 'rT-9_Kq2Lm7Wv4Bn8Hr3Td6Yp1Fs0Zx5Cj2Gh7Uk4Ae';
const READY: OpenResetLinkState = {
  kind: 'ready',
  fingerprint: 'b1b93932' as ResetTokenFingerprint,
};
const INITIAL_URL = window.location.href;
const { path, tokenParam } = PASSWORD_RESET_LINK;
const takes = vi.mocked(takeResetLinkFragment);
const action = mocks.openPasswordResetLinkAction;

/** The address bar on the mailed link, then the 1h gate, as `instrumentation-client.ts` runs it. */
function openLink(rest: string): void {
  window.history.replaceState(null, '', `${path}${rest}`);
  captureResetLinkFragment(window);
}

/** Renders the whole state, so a token in it would show in the DOM. */
function Probe() {
  return <output>{JSON.stringify(useResetLink())}</output>;
}

const shown = () =>
  JSON.parse(
    document.querySelector('output')?.textContent ?? 'null',
  ) as ResetLinkState;

/** Runs `step` in an awaited `act`, so the action's answer lands before the next check. */
const settled = (step: () => void) =>
  act(() => {
    step();
    return Promise.resolve();
  });
const strict = (ui: ReactNode) => <StrictMode>{ui}</StrictMode>;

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

const inActivity = (mode: 'visible' | 'hidden') => (
  <Activity mode={mode}>
    <Probe />
  </Activity>
);

const expectTokenNowhere = () => {
  expect(document.documentElement.outerHTML).not.toContain(TOKEN);
  expect(window.location.href).not.toContain(TOKEN);
  expect([localStorage.length, sessionStorage.length]).toEqual([0, 0]);
};

beforeEach(() => {
  vi.clearAllMocks();
  action.mockResolvedValue(READY);
});

afterEach(() => {
  cleanup();
  takeResetLinkFragment();
  window.history.replaceState(null, '', INITIAL_URL);
});

describe('useResetLink', () => {
  it('under StrictMode takes the fragment once, posts the token once, then goes from opening to ready', async () => {
    openLink(`#${tokenParam}=${TOKEN}`);
    const answer = pendingAnswer();

    render(strict(<Probe />));

    expect(shown()).toEqual({ kind: 'opening' });
    expect(takes).toHaveBeenCalledTimes(1);
    expect(action.mock.calls).toEqual([[TOKEN]]);
    expectTokenNowhere();
    await settled(() => answer(READY));
    expect(shown()).toEqual(READY);
    expect(action).toHaveBeenCalledTimes(1);
    expectTokenNowhere();
  });

  it.each([
    ['no fragment', '', { kind: 'absent' }],
    ['a short token', `#${tokenParam}=short`, { kind: 'dead' }],
    [
      'two tokens',
      `#${tokenParam}=${TOKEN}&${tokenParam}=${TOKEN}`,
      { kind: 'dead' },
    ],
    ['a token in the query', `?${tokenParam}=${TOKEN}`, { kind: 'dead' }],
  ])('shows %s as %o with 0 POSTs', async (_, rest, state) => {
    openLink(rest);
    await settled(() => render(strict(<Probe />)));

    expect(shown()).toEqual(state);
    expect(takes).toHaveBeenCalledTimes(1);
    expect(action).not.toHaveBeenCalled();
  });

  it.each<OpenResetLinkState>([
    READY,
    { kind: 'dead' },
    { kind: 'unavailable' },
    { kind: 'off_on_preview' },
  ])('shows the answer %o', async (state) => {
    openLink(`#${tokenParam}=${TOKEN}`);
    action.mockResolvedValue(state);
    await settled(() => render(<Probe />));

    expect(shown()).toEqual(state);
  });

  it.each([
    ['the proxy throttle', new Error(ACTION_THROTTLED_TEXT), 'throttled'],
    ['a network failure', new Error('Failed to fetch'), 'failed'],
    ['a stale action id', new Error('Server Action not found'), 'failed'],
    ['a non-Error throw', 'offline', 'failed'],
  ])(
    'turns %s into %s, never retried, with no console call',
    async (_, thrown, kind) => {
      const consoleCalls = spyOnConsole();
      openLink(`#${tokenParam}=${TOKEN}`);
      action.mockRejectedValue(thrown);
      await settled(() => render(strict(<Probe />)));

      expect(shown()).toEqual({ kind });
      expect(action).toHaveBeenCalledTimes(1);
      expect(consoleCalls.flatMap((spy) => spy.mock.calls)).toEqual([]);
      expectTokenNowhere();
    },
  );

  it('takes and posts nothing more on a re-render or an Activity hide; a fresh mount reads absent', async () => {
    openLink(`#${tokenParam}=${TOKEN}`);
    const { rerender, unmount } = render(inActivity('visible'));
    await settled(() => {
      rerender(inActivity('visible'));
      rerender(inActivity('hidden'));
      rerender(inActivity('visible'));
    });

    expect(shown()).toEqual(READY);
    expect([takes.mock.calls.length, action.mock.calls.length]).toEqual([1, 1]);
    unmount();
    await settled(() => render(<Probe />));
    expect(shown()).toEqual({ kind: 'absent' });
    expect([takes.mock.calls.length, action.mock.calls.length]).toEqual([2, 1]);
  });

  it('keeps an answer that lands while hidden in an Activity, with one POST', async () => {
    openLink(`#${tokenParam}=${TOKEN}`);
    const answer = pendingAnswer();
    const { rerender } = render(inActivity('visible'));
    rerender(inActivity('hidden'));
    await settled(() => answer(READY));
    await settled(() => rerender(inActivity('visible')));

    expect(shown()).toEqual(READY);
    expect([takes.mock.calls.length, action.mock.calls.length]).toEqual([1, 1]);
  });

  it('unmounted before the answer, throws nothing and logs nothing', async () => {
    const consoleCalls = spyOnConsole();
    openLink(`#${tokenParam}=${TOKEN}`);
    const answer = pendingAnswer();
    render(strict(<Probe />)).unmount();
    await settled(() => answer(READY));

    expect(action).toHaveBeenCalledTimes(1);
    expect(consoleCalls.flatMap((spy) => spy.mock.calls)).toEqual([]);
  });

  it('renders opening on the server, with 0 takes and 0 POSTs', () => {
    openLink(`#${tokenParam}=${TOKEN}`);
    const html = renderToString(<Probe />);

    expect(html).toBe(
      `<output>${JSON.stringify({ kind: 'opening' }).replaceAll('"', '&quot;')}</output>`,
    );
    expect(takes).not.toHaveBeenCalled();
    expect(action).not.toHaveBeenCalled();
  });
});
