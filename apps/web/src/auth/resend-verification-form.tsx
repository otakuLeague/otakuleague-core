'use client';

import { useActionState, useLayoutEffect, useState } from 'react';
import {
  ActionFormBoundary,
  type ActionFormInitialState,
} from './action-form-boundary';
import { resendVerificationAction } from './resend-verification-action';
import { ResendVerificationFormView } from './resend-verification-form-view';
import type { ResendVerificationFormState } from './resend-verification-state';

function ResendVerificationFormBody({
  initialState,
}: {
  readonly initialState: ActionFormInitialState;
}) {
  // The zero-parameter action ignores the previous state and the FormData React passes (decision 3).
  const [state, formAction, pending] =
    useActionState<ResendVerificationFormState>(
      resendVerificationAction,
      initialState,
    );
  return (
    <ResendVerificationFormView
      state={state}
      pending={pending}
      formAction={formAction}
      autoFocus={initialState.kind !== 'idle'}
    />
  );
}

/**
 * "Resend email" (ADR 0015 Addendum 1f-vii decision 7): the form's state is only the action's last
 * answer, never an address. Inside an `ActionFormBoundary`, so the proxy throttle's 429 shows
 * `throttled` and any other throw `failed`, with the button again, instead of the route's error page.
 * `cacheComponents` keeps a left route in a hidden `<Activity>` with its state: a layout cleanup
 * (hide, back/forward included) bumps the boundary's key, so coming back shows `idle`, never an old
 * answer.
 */
export function ResendVerificationForm() {
  const [visit, setVisit] = useState(0);
  useLayoutEffect(() => () => setVisit((count) => count + 1), []);
  return (
    <ActionFormBoundary key={visit}>
      {(initialState) => (
        <ResendVerificationFormBody initialState={initialState} />
      )}
    </ActionFormBoundary>
  );
}
