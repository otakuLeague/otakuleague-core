import type { FormEvent } from 'react';
import type { ResendVerificationFormState } from './resend-verification-state';
import { retryWaitCopy } from './sign-in-form-view';

type ResendVerificationFormViewProps = {
  readonly state: ResendVerificationFormState;
  readonly pending: boolean;
  readonly formAction: (formData: FormData) => void;
  /** True when the form's boundary mounted it again after a throw: focus goes back to the button. */
  readonly autoFocus: boolean;
};

type ResendFailureState = Exclude<
  ResendVerificationFormState,
  { readonly kind: 'idle' | 'sent' }
>;

type AlertCopy = {
  readonly title: string;
  readonly detail: string;
  readonly tone: 'bad' | 'wait' | 'info';
};

// One copy for every 202, whatever the address (N41).
const SENT_TITLE = 'Request received.';
const SENT_DETAIL =
  'If a sign-up is waiting for this address, a new link is on its way. Only the newest link works.';

// Copy from ADR 0015 Addendum 1f-vii decision 6; `throttled` and `failed` say what sign-out's do
// ("a minute" holds while both throttle windows are 60 s at most; only a reload clears a stale
// action id).
function alertCopy(state: ResendFailureState): AlertCopy {
  switch (state.kind) {
    case 'rate_limited':
      return {
        title: "That's a lot of emails.",
        detail: `Try again ${retryWaitCopy(state.retryAfterSeconds)}. A link we already sent still works.`,
        tone: 'wait',
      };
    case 'sign_up_closed':
      return {
        title: "New accounts aren't open yet.",
        detail: 'No email can be sent right now.',
        tone: 'info',
      };
    case 'no_address':
      return {
        title: "We can't resend from here.",
        detail:
          'Use the link in the email we already sent, or sign up again with another username.',
        tone: 'info',
      };
    case 'unavailable':
      return {
        title: "We couldn't send a new link right now.",
        detail:
          'Something went wrong on our side. Try again in a little while.',
        tone: 'bad',
      };
    case 'off_on_preview':
      return {
        title: 'Email is off on preview deployments',
        detail: 'Use the live site to resend the link.',
        tone: 'info',
      };
    case 'throttled':
      return {
        title: 'Too many requests from your network.',
        detail: 'Wait a minute, then try again.',
        tone: 'wait',
      };
    case 'failed':
      return {
        title: "We couldn't send your request.",
        detail: 'Reload the page, then try again.',
        tone: 'bad',
      };
  }
}

/**
 * "Resend email" on "Check your email" (ADR 0015 Addendum 1f-vii decision 7): one secondary button
 * and no field, so the address is only the flash the action reads. The answer sits under the button,
 * so it never moves the button under the pointer. The status region is always there (a polite
 * message is announced only in a region that already exists); `sent` fills it, a failure is its own
 * `role="alert"`. Both are hidden while pending, so a repeated answer is announced again. A second
 * submit while pending is cancelled; never `disabled`. After `sent` the button stays: another press
 * is another mail, bounded by the API's per-IP limit.
 */
export function ResendVerificationFormView({
  state,
  pending,
  formAction,
  autoFocus,
}: ResendVerificationFormViewProps) {
  const sent = !pending && state.kind === 'sent';
  const alert =
    pending || state.kind === 'idle' || state.kind === 'sent'
      ? null
      : alertCopy(state);
  return (
    <form
      className="au-resend"
      action={formAction}
      aria-busy={pending}
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        if (pending) {
          event.preventDefault();
        }
      }}
    >
      <button
        type="submit"
        className="ol-btn ol-btn--secondary au-btn"
        aria-disabled={pending}
        autoFocus={autoFocus}
      >
        {pending && <span className="au-spin" aria-hidden="true" />}
        {pending ? 'Sending…' : 'Resend email'}
      </button>
      <div role="status">
        {sent && (
          <div className="au-alert" data-tone="ok">
            <strong>{SENT_TITLE}</strong>
            <span>{SENT_DETAIL}</span>
          </div>
        )}
      </div>
      {alert && (
        <div className="au-alert" data-tone={alert.tone} role="alert">
          <strong>{alert.title}</strong>
          <span>{alert.detail}</span>
        </div>
      )}
    </form>
  );
}
