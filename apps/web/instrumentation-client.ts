import { captureResetLinkFragment } from './src/auth/reset-link-fragment';
import * as Sentry from '@sentry/nextjs';
import { BROWSER_SENTRY_OPTIONS, SENTRY_DSN } from './src/observability/sentry';

// First, before Sentry or the router read the address bar (ADR 0021 Addendum 1h).
captureResetLinkFragment(window);

if (SENTRY_DSN !== undefined) {
  Sentry.init(BROWSER_SENTRY_OPTIONS);
}
