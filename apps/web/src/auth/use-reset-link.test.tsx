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

const expectTokenNowhere = () => {
  expect(document.documentElement.outerHTML).not.toContain(TOKEN);
  expect(window.location.href).not.toContain(TOKEN);
  expect([localStorage.length, sessionStorage.length]).toEqual([0, 0]);
};

beforeEach(() => {
  vi.clearAllMocks();
  action.mockResolvedValue({ kind: 'ready' });
});

afterEach(() => {
  cleanup();
  takeResetLinkFragment();
  window.history.replaceState(null, '', INITIAL_URL);
});

describe('useResetLink', () => {
  it('under StrictMode takes the fragment once, posts the token once, then goes from opening to ready', async () => {
    openLink(`#${tokenParam}=${TOKEN}`);
    let answer: (state: OpenResetLinkState) => void = () => undefined;
    action.mockReturnValue(new Promise((resolve) => (answer = resolve)));

    render(strict(<Probe />));

    expect(shown()).toEqual({ kind: 'opening' });
    expect(takes).toHaveBeenCalledTimes(1);
    expect(action.mock.calls).toEqual([[TOKEN]]);
    expectTokenNowhere();
    await settled(() => answer({ kind: 'ready' }));
    expect(shown()).toEqual({ kind: 'ready' });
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

  it.each(['ready', 'dead', 'unavailable', 'off_on_preview'] as const)(
    'shows the answer %s',
    async (kind) => {
      openLink(`#${tokenParam}=${TOKEN}`);
      action.mockResolvedValue({ kind });
      await settled(() => render(<Probe />));

      expect(shown()).toEqual({ kind });
    },
  );

  it.each([
    ['the proxy throttle', new Error(ACTION_THROTTLED_TEXT), 'throttled'],
    ['a network failure', new Error('Failed to fetch'), 'failed'],
    ['a stale action id', new Error('Server Action not found'), 'failed'],
    ['a non-Error throw', 'offline', 'failed'],
  ])(
    'turns %s into %s, never retried, with no console call',
    async (_, thrown, kind) => {
      const consoleCalls = (
        ['log', 'info', 'warn', 'error', 'debug'] as const
      ).map((method) => vi.spyOn(console, method));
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
    const view = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <Probe />
      </Activity>
    );
    const { rerender, unmount } = render(view('visible'));
    await settled(() => {
      rerender(view('visible'));
      rerender(view('hidden'));
      rerender(view('visible'));
    });

    expect(shown()).toEqual({ kind: 'ready' });
    expect([takes.mock.calls.length, action.mock.calls.length]).toEqual([1, 1]);
    unmount();
    await settled(() => render(<Probe />));
    expect(shown()).toEqual({ kind: 'absent' });
    expect([takes.mock.calls.length, action.mock.calls.length]).toEqual([2, 1]);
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
