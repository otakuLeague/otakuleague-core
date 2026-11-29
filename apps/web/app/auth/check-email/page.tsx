import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { FocusHeading } from '../../../src/auth/focus-heading';
import { ResendVerificationForm } from '../../../src/auth/resend-verification-form';
import { CheckEmailAddress, CheckEmailLede } from './check-email-lede';
import '../../styles/auth.css';

// A title only: no canonical, and the noindex comes from robotsHeaders (ADR 0015 Addendum 1f-v2).
export const metadata: Metadata = { title: 'Check your email' };

/**
 * "Check your email" (OTA-139 1f-v2a). Static shell with no API call and no cookie write: only
 * `CheckEmailAddress` reads the flash cookie, and its fallback is the whole screen without an
 * address, so the prerendered HTML never holds one. "Resend email" (1f-vii-b) sits in the shell,
 * outside the hole: always rendered, with JavaScript or without, and with no field of its own (the
 * action reads the flash itself; a cold visitor gets `no_address`).
 */
export default function CheckEmailPage() {
  return (
    <main className="au-page">
      <div className="au-badge" aria-hidden="true">
        {'✉︎'}
      </div>
      <FocusHeading>Check your email</FocusHeading>
      <Suspense fallback={<CheckEmailLede email={undefined} />}>
        <CheckEmailAddress />
      </Suspense>
      <ResendVerificationForm />
      <p className="au-hint">
        Not there after a few minutes? Check spam and promotions, then resend.
      </p>
      <p className="au-foot">
        <Link href="/auth">Back to sign in</Link>
      </p>
    </main>
  );
}
