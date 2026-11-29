import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { Activity } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ACTION_THROTTLED_TEXT } from './action-throttle-text';
import type { resendVerificationAction } from './resend-verification-action';
import { ResendVerificationForm } from './resend-verification-form';
import { ResendVerificationFormView } from './resend-verification-form-view';
import type {
  ResendVerificationFormState,
  ResendVerificationState,
} from './resend-verification-state';

const mocks = vi.hoisted(() => ({
  resendVerificationAction: vi.fn<typeof resendVerificationAction>(),
}));
vi.mock('./resend-verification-action', () => ({
  resendVerificationAction: mocks.resendVerificationAction,
}));

const SENT =
  'Request received.If a sign-up is waiting for this address, a new link is on its way. Only the newest link works.';

const view = (state: ResendVerificationFormState, pending = false) => (
  <ResendVerificationFormView
    state={state}
    pending={pending}
    formAction={vi.fn()}
    autoFocus={false}
  />
);
const button = () => screen.getByRole('button');
const statusText = () => screen.getByRole('status').textContent;

describe('ResendVerificationFormView', () => {
  afterEach(cleanup);

  it('shows one secondary "Resend email" submit, no field and no message before a submit', () => {
    const { container } = render(view({ kind: 'idle' }));

    expect(button().textContent).toBe('Resend email');
    expect(button().getAttribute('type')).toBe('submit');
    expect(button().className).toContain('ol-btn--secondary');
    expect(button().getAttribute('aria-disabled')).toBe('false');
    expect(container.querySelectorAll('input, select, textarea')).toHaveLength(
      0,
    );
    expect(statusText()).toBe('');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says only "Request received." after a 202, in the status region, with the button kept', () => {
    render(view({ kind: 'sent' }));

    expect(statusText()).toBe(SENT);
    expect(
      screen.getByRole('status').firstElementChild?.getAttribute('data-tone'),
    ).toBe('ok');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(button().textContent).toBe('Resend email');
    expect(button().getAttribute('aria-disabled')).toBe('false');
  });

  it.each<[ResendVerificationFormState, string, string]>([
    [
      { kind: 'rate_limited', retryAfterSeconds: 2400 },
      "That's a lot of emails.Try again in 40 minutes. A link we already sent still works.",
      'wait',
    ],
    [
      { kind: 'rate_limited', retryAfterSeconds: null },
      "That's a lot of emails.Try again in a few minutes. A link we already sent still works.",
      'wait',
    ],
    [
      { kind: 'sign_up_closed' },
      "New accounts aren't open yet.No email can be sent right now.",
      'info',
    ],
    [
      { kind: 'no_address' },
      "We can't resend from here.Use the link in the email we already sent, or sign up again with another username.",
      'info',
    ],
    [
      { kind: 'unavailable' },
      "We couldn't send a new link right now.Something went wrong on our side. Try again in a little while.",
      'bad',
    ],
    [
      { kind: 'off_on_preview' },
      'Email is off on preview deployments' +
        'Use the live site to resend the link.',
      'info',
    ],
    [
      { kind: 'throttled' },
      'Too many requests from your network.Wait a minute, then try again.',
      'wait',
    ],
    [
      { kind: 'failed' },
      "We couldn't send your request.Reload the page, then try again.",
      'bad',
    ],
  ])('announces %o as an alert with its own copy', (state, copy, tone) => {
    render(view(state));

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe(copy);
    expect(alert.getAttribute('data-tone')).toBe(tone);
    expect(statusText()).toBe('');
    expect(button().nextElementSibling).toBe(screen.getByRole('status'));
  });

  it.each<ResendVerificationFormState>([
    { kind: 'sent' },
    { kind: 'no_address' },
    { kind: 'throttled' },
  ])(
    'hides %o while pending, so the same answer is announced again',
    (state) => {
      const message = () =>
        screen.getByRole('status').firstElementChild ??
        screen.getByRole('alert');
      const { rerender } = render(view(state));
      const first = message();

      rerender(view(state, true));
      expect(statusText()).toBe('');
      expect(screen.queryByRole('alert')).toBeNull();
      rerender(view(state));
      expect(message().textContent).toBe(first.textContent);
      expect(message()).not.toBe(first);
    },
  );

  it('marks the button busy while pending and cancels a second submit, without disabling it', () => {
    render(view({ kind: 'sent' }, true));
    const form = button().closest('form');

    expect(button().textContent).toBe('Sending…');
    expect(form?.getAttribute('aria-busy')).toBe('true');
    expect(button().getAttribute('aria-disabled')).toBe('true');
    expect(button().hasAttribute('disabled')).toBe(false);
    expect(form && fireEvent.submit(form)).toBe(false);
  });
});

describe('ResendVerificationForm', () => {
  beforeEach(() => {
    mocks.resendVerificationAction.mockReset();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const submit = () => fireEvent.click(button());

  it('calls the action once per press and keeps the button after "sent", so a press resends', async () => {
    mocks.resendVerificationAction.mockResolvedValue({ kind: 'sent' });
    render(<ResendVerificationForm />);
    expect(document.activeElement).toBe(document.body);

    submit();
    await waitFor(() => expect(statusText()).toBe(SENT));
    expect(mocks.resendVerificationAction).toHaveBeenCalledTimes(1);
    submit();

    await waitFor(() =>
      expect(mocks.resendVerificationAction).toHaveBeenCalledTimes(2),
    );
    await waitFor(() => expect(statusText()).toBe(SENT));
  });

  it('shows idle again, not the last answer, when the route is hidden in an Activity and shown again', async () => {
    mocks.resendVerificationAction.mockResolvedValue({ kind: 'sent' });
    const inActivity = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <ResendVerificationForm />
      </Activity>
    );
    const { rerender } = render(inActivity('visible'));
    submit();
    await waitFor(() => expect(statusText()).toBe(SENT));

    rerender(inActivity('hidden'));
    rerender(inActivity('visible'));

    await waitFor(() => expect(statusText()).toBe(''));
    expect(button().textContent).toBe('Resend email');
    expect(mocks.resendVerificationAction).toHaveBeenCalledTimes(1);
  });

  it('cancels a second press while the first is pending: one call', async () => {
    const answer = Promise.withResolvers<ResendVerificationState>();
    mocks.resendVerificationAction.mockReturnValue(answer.promise);
    render(<ResendVerificationForm />);

    submit();
    await waitFor(() =>
      expect(button().getAttribute('aria-disabled')).toBe('true'),
    );
    submit();
    submit();
    answer.resolve({ kind: 'no_address' });

    expect((await screen.findByRole('alert')).textContent).toMatch(
      /^We can't resend from here\./,
    );
    expect(mocks.resendVerificationAction).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      "the proxy throttle's 429",
      new Error(ACTION_THROTTLED_TEXT),
      /^Too many requests from your network\./,
    ],
    [
      'any other throw',
      new Error('Failed to fetch'),
      /^We couldn't send your request\./,
    ],
    [
      'the throttle text with a trailing space',
      new Error(`${ACTION_THROTTLED_TEXT} `),
      /^We couldn't send/,
    ],
  ])(
    'after %s, shows its alert with a focused button that presses again',
    async (_label, thrown, copy) => {
      // React logs every error a boundary catches.
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      mocks.resendVerificationAction
        .mockRejectedValueOnce(thrown)
        .mockResolvedValueOnce({ kind: 'sent' });
      render(<ResendVerificationForm />);

      submit();
      expect((await screen.findByRole('alert')).textContent).toMatch(copy);
      expect(document.activeElement).toBe(button());
      submit();

      await waitFor(() => expect(statusText()).toBe(SENT));
      expect(screen.queryByRole('alert')).toBeNull();
      expect(mocks.resendVerificationAction).toHaveBeenCalledTimes(2);
    },
  );
});
