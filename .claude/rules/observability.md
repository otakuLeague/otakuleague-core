---
paths:
  - "**/observability/**"
  - "apps/web/instrumentation*.ts"
  - "apps/web/app/hikari/**"
  - "apps/web/app/debug/**"
  - "apps/api/src/debug/**"
  - "apps/web/app/*error*.tsx"
---
# Logs and error tracking (ADR 0004; moved from CLAUDE.md)

- API logs are one JSON object per line; lines written during a request carry `requestId`, also returned as the `X-Request-Id` header. Pipe through `jq` to read them.
- Sentry is off until `SENTRY_DSN` (API) or `NEXT_PUBLIC_SENTRY_DSN` (web) is set in the root `.env`. `SENTRY_ENVIRONMENT` defaults to `NODE_ENV`, `SENTRY_RELEASE` to the git commit.
- Browser events go through the web app's `/hikari` tunnel (OTA-87), never straight to sentry.io. It forwards only envelopes for `NEXT_PUBLIC_SENTRY_DSN`, up to 1 MiB; `src/observability/sentry-tunnel.ts` is the only file besides `client.ts` where ESLint allows `fetch`.
- Deliberate test errors, outside production only: `curl localhost:3001/debug/error`, and in a browser `localhost:3000/debug/server-error` and `localhost:3000/debug/client-error` (click the button).
- Never log raw headers, bodies or query strings, and never put a secret in a URL path: redaction (`redactValue` in shared-types) is a safety net, not a guarantee.
- URL fragments (ADR 0021 Decision 6, the reset link's `#token=`): no server sees one, but the browser SDK does (page URL, navigation, fetch and XHR breadcrumbs), and its `urlQueryParams: false` filter keeps it; only `scrubErrorEvent` and `scrubBreadcrumb` cut it (`sentry-browser.test.ts`). `beforeSend` never runs on a transaction, so browser tracing and Replay stay off until they get their own scrubbing: `sentry-browser.test.ts` pins the exact key list of `BROWSER_SENTRY_OPTIONS`, that `instrumentation-client.ts` calls `Sentry.init(BROWSER_SENTRY_OPTIONS)` only and imports exactly the gate, `@sentry/nextjs` and `./sentry` (they evaluate before the gate), and `config.test.ts` pins `excludeTracing: true`. `sentry-import.test.ts` (ADR 0021 Addendum 1i, I6) traps `location`, `document` (and what a measured access hands back), `navigation` and `frames` while those three imports evaluate on a reset link, with `fetch` and `XMLHttpRequest` throwing (and counted: 0 attempts): 0 URL reads through location/document/navigation/frames (a read through another global is not seen), every other access exactly the measured set (SDK 11.12.0, all from the Next 16.4.6 modules it pulls in: `next/dist/shared/lib/deployment-id.js`, `next/dist/client/route-loader.js`), then the gate, `init`, a navigation and one error with no token in the raw event, breadcrumbs (a navigation one included) or envelopes. Keep it its own file, per-file isolation on, value imports `node:*` and `vitest` only (pinned). A red exact-set assertion on an SDK or Next upgrade is a security review of the new access; `PAGE_URL_READ` and the 0-URL-read assertion are never loosened. Never copy a reset URL or its hash into another parameter (`next`), tag or message: percent-encoded (`%23token%3D`) it escapes `redactText`.
