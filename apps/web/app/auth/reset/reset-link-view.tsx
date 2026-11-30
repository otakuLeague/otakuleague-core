import type { ResetLinkState } from '../../../src/auth/reset-link-state';
import { retryWaitCopy } from '../../../src/auth/sign-in-form-view';
import { EmailLinkScreen } from '../verify/email-link-screen';

type ResetLinkScreen = {
  readonly tone: 'ok' | 'wait';
  readonly heading: string;
  readonly sentence: string;
};

/**
 * ADR 0021 Addendum 1j, J3: the fixed copy per state; `rate_limited` adds its wait (`screenOf`). No
 * screen tells the member to reload (a reload reads `absent`), except the no-JavaScript line.
 */
const RESET_LINK_SCREENS = {
  opening: {
    tone: 'wait',
    heading: 'Opening your link',
    sentence:
      'This takes a moment. If nothing changes after a few seconds, open the link from your email again.',
  },
  absent: {
    tone: 'wait',
    heading: 'Reset your password',
    sentence:
      'Open the link from your email. For your safety the link is removed from the address bar, so this page cannot be reloaded.',
  },
  dead: {
    tone: 'wait',
    heading: "This link doesn't work anymore",
    sentence:
      'It has expired, was already used or is incomplete. Use the link in our newest email.',
  },
  ready: {
    tone: 'ok',
    heading: 'Link opened',
    sentence: 'Your reset link is open in this browser.',
  },
  unavailable: {
    tone: 'wait',
    heading: "We couldn't open your link",
    sentence:
      'Your link was not used up. Wait a minute, then open the link from your email again.',
  },
  failed: {
    tone: 'wait',
    heading: "We couldn't open your link",
    sentence:
      'Check your connection, then open the link from your email again.',
  },
  throttled: {
    tone: 'wait',
    heading: 'Too many requests',
    sentence:
      'Too many requests from your network. Wait a minute, then open the link from your email again.',
  },
  off_on_preview: {
    tone: 'wait',
    heading: 'Password reset is off on preview deployments',
    sentence: 'Use the live site to reset your password.',
  },
} as const satisfies Record<
  Exclude<ResetLinkState['kind'], 'rate_limited'>,
  ResetLinkScreen
>;

/**
 * The API's 429 (J5) waits for its Retry-After and is never "doesn't work anymore"; `throttled` is
 * the web proxy's own minute, a different source, so it keeps its own copy.
 */
function screenOf(state: ResetLinkState): ResetLinkScreen {
  if (state.kind === 'rate_limited') {
    return {
      tone: 'wait',
      heading: 'Too many requests',
      sentence: `Too many reset attempts from your network. Nothing was used up. Open the link from your email again ${retryWaitCopy(state.retryAfterSeconds)}.`,
    };
  }
  return RESET_LINK_SCREENS[state.kind];
}

/** Shown only in the `opening` screen (the server render): the fragment is still in the address bar. */
const RESET_LINK_NOSCRIPT =
  'JavaScript is off, so nothing will change. Turn it on, then reload this page: your link is still in the address bar.';

const BACK_TO_SIGN_IN = {
  href: '/auth',
  label: 'Back to sign in',
  look: 'back',
} as const;

/**
 * One screen per reset link state (ADR 0021 Addendum 1j, J2 and J3). Keyed by kind, so each change
 * remounts the screen and its `FocusHeading` focuses the new `h1` (no live region). Never holds a token.
 */
export function ResetLinkView({ state }: { readonly state: ResetLinkState }) {
  const screen = screenOf(state);
  return (
    <EmailLinkScreen
      key={state.kind}
      tone={screen.tone}
      heading={screen.heading}
      sentence={screen.sentence}
      link={BACK_TO_SIGN_IN}
    >
      {state.kind === 'opening' ? (
        <noscript>
          <p className="au-hint">{RESET_LINK_NOSCRIPT}</p>
        </noscript>
      ) : null}
    </EmailLinkScreen>
  );
}
