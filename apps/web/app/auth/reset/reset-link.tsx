'use client';

import { useResetLink } from '../../../src/auth/use-reset-link';
import { ResetLinkView } from './reset-link-view';

/**
 * The one mount of the reset link hook (ADR 0021 Addendum 1j, J2): the page renders this directly,
 * with nothing around it that can remount it (a remount reads `absent`), and everything that changes
 * with the state sits below it, so the link is taken and posted at most once per document load.
 */
export function ResetLink() {
  return <ResetLinkView state={useResetLink()} />;
}
