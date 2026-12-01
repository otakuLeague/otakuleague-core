import { EMAIL_VERIFICATION_LINK } from '@otakuleague/shared-types';
import type { ClientNetwork } from '../api/client-ip';
import {
  takeOnBothTiers,
  type ActionThrottle,
  type ActionThrottleConfig,
  type ActionThrottleKey,
} from './action-throttle';
import {
  PROXY_GUARD_PASS,
  throttleClientOf,
  type ActionClientSource,
  type ProxyGuardVerdict,
} from './action-throttle-guard';
import { EMAIL_LINK_LANDINGS, linkRequestKindOf } from './email-link';
import { seeOtherFromProxy } from './see-other';
import type { WebPublicUrl } from './web-public-url';

/**
 * 10 opened links per IPv4 or IPv6 /64 every 15 minutes, the API's confirm limit, on this
 * instance alone (OTA-223). A counter of its own: action POSTs never spend it, nor it theirs.
 */
export const VERIFY_LINK_THROTTLE_CONFIG: ActionThrottleConfig = {
  limit: 10,
  windowMs: 15 * 60_000,
  maxEntries: 10_000,
};

/** Each IPv6 /48 also gets 50 openings a window, five /64s spending their whole cap (OTA-226). */
export const VERIFY_LINK_SITE_THROTTLE_CONFIG: ActionThrottleConfig = {
  ...VERIFY_LINK_THROTTLE_CONFIG,
  limit: 50,
};

export interface VerifyLinkThrottleGuardOptions {
  /** The keyer under this instance's secret, shared with the action guard. */
  readonly keyOf: (network: ClientNetwork) => ActionThrottleKey;
  /** 10 per IPv4 or IPv6 /64 (`VERIFY_LINK_THROTTLE_CONFIG`). */
  readonly perNetwork: ActionThrottle;
  /** 50 per IPv6 /48 (`VERIFY_LINK_SITE_THROTTLE_CONFIG`); never the action guard's. */
  readonly perSite: ActionThrottle;
  /** Read on each request it counts, never at build. */
  readonly clientSource: () => ActionClientSource;
  /** `readOptionalWebPublicUrl(process.env)`: the origin of the over-cap `Location`. */
  readonly webPublicUrl: () => WebPublicUrl | undefined;
}

/**
 * The path as Next matches it: it invokes the proxy on the percent-decoded path too, so
 * `/auth/%76erify` is compared decoded and counted, the safe direction; one trailing `/` ignored.
 * A path that cannot be decoded is not the link.
 */
function routedPathOf(rawPathname: string): string | undefined {
  try {
    const decoded = decodeURIComponent(rawPathname);
    return decoded.length > 1 && decoded.endsWith('/')
      ? decoded.slice(0, -1)
      : decoded;
  } catch {
    return undefined;
  }
}

/**
 * A person opening the link (`navigate`, a GET only, checked first so an action POST parses no
 * URL) on its path, whatever the query: a prefetch, HEAD or image tag passes uncounted (the handler
 * answers it with 0 calls), but a missing or malformed token counts. The query is never read,
 * since the proxy does not see the one the handler reads: Next's proxy adapter (16.4.6,
 * `server/web/adapter.js`) moves each `nxtP`/`nxtI`-prefixed key onto its unprefixed name, so
 * `?token=<valid>&nxtPtoken=x` reaches the proxy as `?token=x`, and a repeated prefixed key deletes
 * that name outright, so `?token=<valid>&nxtPtoken=x&nxtPtoken=y` reaches it with no query at all,
 * while the handler still reads `token=<valid>` and calls the API.
 */
function isLinkOpening(request: Request): boolean {
  return (
    linkRequestKindOf(request) === 'navigate' &&
    routedPathOf(new URL(request.url).pathname) === EMAIL_VERIFICATION_LINK.path
  );
}

/**
 * The proxy's throttle on `GET /auth/verify` (OTA-223). Each pass drops ended windows. A link
 * opening without a known client passes uncounted: the handler's credential call then refuses
 * with 0 calls (`client_ip_unknown`, reported there); so does one without a valid
 * `WEB_PUBLIC_URL` (the handler lands on try-again or `/auth`, 0 calls). Else it counts on its /64
 * (or IPv4) and its IPv6 /48 together, or on neither (`takeOnBothTiers`; IPv4, IPv4-mapped and
 * loopback have no /48); over either cap it gets the handler's try-again answer with an absolute
 * `Location` under that origin, never the request's (`seeOtherFromProxy`: bodiless 303,
 * `no-store`, no Referer, no token), so the handler never runs and nothing reaches the API. No
 * I/O, no log.
 */
export function createVerifyLinkThrottleGuard({
  keyOf,
  perNetwork,
  perSite,
  clientSource,
  webPublicUrl,
}: VerifyLinkThrottleGuardOptions): (request: Request) => ProxyGuardVerdict {
  return (request) => {
    perNetwork.forgetEnded();
    perSite.forgetEnded();
    if (!isLinkOpening(request)) return PROXY_GUARD_PASS;
    const client = throttleClientOf(request.headers, clientSource());
    if (client.kind === 'unknown') return PROXY_GUARD_PASS;
    const origin = webPublicUrl();
    if (origin === undefined) return PROXY_GUARD_PASS;
    const decision = takeOnBothTiers(
      perNetwork,
      perSite,
      keyOf(client.network),
      client.site === undefined ? undefined : keyOf(client.site),
    );
    return decision.kind === 'allowed'
      ? PROXY_GUARD_PASS
      : {
          kind: 'answer',
          response: seeOtherFromProxy(origin, EMAIL_LINK_LANDINGS.tryAgain),
        };
  };
}
