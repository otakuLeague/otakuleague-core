import type { Metadata } from 'next';
import { ResetLink } from './reset-link';

// A title only: no canonical, and the noindex comes from robotsHeaders (ADR 0021 Addendum 1j, R5).
export const metadata: Metadata = { title: 'Reset your password' };

/**
 * The mailed reset link's page (OTA-140 1j-a, ADR 0021 Addendum 1j). A sync static shell: no
 * request-time read, no API call, no preview branch (preview is one more screen). `ResetLink` is
 * its whole body, never wrapped in a boundary or given a key, and this folder holds no loading,
 * template, error or layout file: a remount would read `absent` (J2).
 */
export default function ResetPage() {
  return <ResetLink />;
}
