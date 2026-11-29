'use client';

import { unstable_rethrow } from 'next/navigation';
import { Component, type ReactNode } from 'react';
import {
  type ActionThrownState,
  actionThrownStateFrom,
} from './action-thrown-state';

/** What the boundary mounts its form in: never an answer of the action itself. */
export type ActionFormInitialState =
  { readonly kind: 'idle' } | ActionThrownState;

type ActionFormBoundaryProps = {
  readonly children: (initialState: ActionFormInitialState) => ReactNode;
};

type ActionFormBoundaryState = {
  readonly initialState: ActionFormInitialState;
};

/**
 * The error boundary around a form whose Server Action can throw (ADR 0015 Addendum 1f-iv-c2). Next's
 * signals (a redirect) pass on through `unstable_rethrow`. Every other throw mounts the form again in
 * `actionThrownStateFrom(error)`, the one check of the throttle text: `throttled` only for the
 * proxy's exact 429 body (OTA-207), `failed` for anything else, so the page keeps its form instead of
 * an error page. React never reuses the children of a boundary that caught, so the form's
 * `useActionState` starts again from that state. Nothing is reported from the browser: a visitor can
 * cause it, and a throw in the action is reported by the server. Keep the wrapped form pure (state
 * from `useActionState` only, no effect that reports or writes): it is remounted after every throw.
 */
export class ActionFormBoundary extends Component<
  ActionFormBoundaryProps,
  ActionFormBoundaryState
> {
  state: ActionFormBoundaryState = { initialState: { kind: 'idle' } };

  static getDerivedStateFromError(error: unknown): ActionFormBoundaryState {
    unstable_rethrow(error);
    return { initialState: actionThrownStateFrom(error) };
  }

  render() {
    return this.props.children(this.state.initialState);
  }
}
