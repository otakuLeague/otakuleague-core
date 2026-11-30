// @vitest-environment node
import { PASSWORD_RESET_LINK } from '@otakuleague/shared-types';
import { expect, it } from 'vitest';
import { robotsHeaders } from '../seo/indexing';
import { FRAME_DENY_RULE, RESET_LINK_OPENER_RULE } from './frame-headers';

// Wired after the robots rules in next.config.ts: checked as text in src/api/config.test.ts.
it('denies every frame on every path, with exactly the two headers', () => {
  expect(FRAME_DENY_RULE).toEqual({
    source: '/:path*',
    headers: [
      { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
      { key: 'X-Frame-Options', value: 'DENY' },
    ],
  });
});

// W1 (ADR 0021 Addendum 1j, K2): the robots rule's source, so the page and the form share one policy.
it('isolates the reset link page and the steps below it from their opener, with exactly one header', () => {
  expect(RESET_LINK_OPENER_RULE).toEqual({
    source: `${PASSWORD_RESET_LINK.path}/:path*`,
    headers: [{ key: 'Cross-Origin-Opener-Policy', value: 'same-origin' }],
  });
  expect(RESET_LINK_OPENER_RULE.source).toBe('/auth/reset/:path*');
  expect(robotsHeaders('allowed').map(({ source }) => source)).toContain(
    RESET_LINK_OPENER_RULE.source,
  );
});
