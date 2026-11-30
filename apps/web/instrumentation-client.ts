import { captureResetLinkFragment } from './src/auth/reset-link-fragment';
import * as Sentry from '@sentry/nextjs';
import { BROWSER_SENTRY_OPTIONS, SENTRY_DSN } from './src/observability/sentry';

// First, before Sentry or the router read the address bar (ADR 0021 Addendum 1h). The imports above
// still evaluate before it; they read no URL through location, document, navigation or frames
// (src/observability/sentry-import.test.ts re-checks it on every SDK or Next upgrade).
captureResetLinkFragment(window);

if (SENTRY_DSN !== undefined) {
  Sentry.init(BROWSER_SENTRY_OPTIONS);
}
