# Error pages with a mascot (OTA-212)

Mockups for the four error pages, all with one original OtakuLeague mascot. Styles: `errors.css` on top of `tokens.css`, `components.css` and `../global-shell/shell.css`. Motion: `motion.md`. Screenshots (1440 and 390 px): `shots/`.

## Direction
- Make the way out obvious: one plain sentence on what happened, then Home plus the one action that helps (search, Try again).
- Hierarchy: art → small code eyebrow (`404 · Page not found`) → playful headline → plain sentence → actions. The art replaces global-shell's big gradient "404" numeral; the code stays as a small mono label.
- Memorable moment: the mascot, a gradient tile with an antenna spark (the logo mark come alive), in a different pose per page. It floats slowly; nothing else moves.
- Removed: the bare unstyled pages, the "?" / "…" glyph marks of `ol-state`, and the "This season" primary button on 404 (Home is primary; browse is secondary).

## States
| Mockup | Page | Mascot pose | Headline | Actions |
| --- | --- | --- | --- | --- |
| `mockup-NotFound.html` | 404, unknown URL (guest) | Lost: map with a dashed route, "?" | This page wandered off | search form (`/search?q=`, once OTA-98 ships) + Search, **Go home**, Browse this season |
| `mockup-AnimeNotFound.html` | `/anime/<bad-slug>` (signed in, worst-case long slug) | Searching: magnifier over one eye, footprints | We searched every shelf | search form prefilled from the slug + **Search**, Go home (secondary); before OTA-98: **Browse this season**, Go home |
| `mockup-Error.html` | `error.tsx` (signed in, full shell) | Confused: spiral eyes, sparks orbiting | Something tripped us up | **Try again**, Go home, reference line (digest) |
| `mockup-GlobalError.html` / `mockup-GlobalErrorDark.html` | `global-error.tsx` (no layout; follows the system theme: light / dark) | Confused (reused) | Something tripped us up | **Try again**, Go home, reference line (digest) |
| `mockup-RateLimit.html` | 429 import busy on `/anime/<slug>`, in context (state header + tabs), retry time known (top) / unknown (bottom) | Sleepy: eyes closed, z's, hourglass | Taking a short breather | **Try again**, Go home |
| `mockup-Light.html` | the four pages in the light theme | | | |
| `mockup-Slot.html` | art slot spec + all poses, dark and light, + a commissioned-art placeholder in the same block | | | |

429 copy: "This anime isn’t in our library yet, and we can only add so many at a time." (no queue exists and the cap is also per visitor, so no "waiting its turn" or "lots of new anime"), then the wait. Known wait (`Retry-After`, valid range 1–86,400 s) → "Try again in about N seconds/minutes/hours.", always rounded **up**: under 60 s to the next 10 s (minimum 10; 51–59 s gives 60, shown as "about 1 minute"); from 60 s on, the same rule as `retryWaitCopy` in `apps/web/src/auth/sign-in-form-view.tsx`: whole minutes rounded up, and whole hours rounded up past 60 minutes. Unknown wait → "Try again in a minute or two." The import 429 does send `Retry-After` today (`apps/api/src/anime/anime-import.service.ts`: 20 s global cap, 1–40 s per visitor), so the known copy is the usual one. The button is always enabled (a disabled button hides why); no live countdown (no per-second screen-reader noise, no ticking motion).

## Art slot (the replaceable block)
- One element per page: `<div class="err-art" aria-hidden="true">` holding the SVG (or later an `<img alt="">`). Nothing outside it depends on the drawing.
- Aspect ratio **1:1**. Size **200 × 200 CSS px** at ≥ 768 px, **160 × 160** below. `flex: none`, so text never reflows when the art changes.
- Drawing area: viewBox `0 0 200 200`, **safe area 12 viewBox units (6 %)** on every side, so it scales with the slot; ground (shadow) line at y ≈ 181. Every part of the four poses is inside it (checked by measuring each shape's box). The float motion is on the slot, so it applies to any art.
- Decorative: `aria-hidden="true"` (or `alt=""`), `focusable="false"`; the headline and sentence carry the meaning.

## Art brief (for a commissioned version)
- **Character:** a small, friendly, rounded-square creature (corners ~35 % of its width), slightly taller than wide, with two oval eyes, a tiny mouth, pink cheek dots, two short stubby arms, two pill-shaped feet, and one thin curved antenna ending in a four-point spark. No ears, no tail, no face screen or visor, no floating orb, no letters on the body. Must not resemble any existing anime character, game or brand mascot (ADR 0006); the artist confirms the work is original and assigns the rights.
- **Colours:** body is a diagonal gradient from brand purple (top-left) to brand cyan (bottom-right); eyes and mouth in the page background colour; spark in mint accent; props in neutral greys. Dark theme: `#a78bfa → #22d3ee`, eyes `#12101a`, spark and accent props `#4fd1b5` (`--accent-ink`), cheeks `#ff6fae` at 80 %. Light theme: `#6d28d9 → #0e7490`, eyes `#f3efe6`, spark and accent props `#0b6b59` (`--accent-ink`; the mint `#4fd1b5` is only 1.6:1 on cream), cheeks `#b3246a` at 80 %. Preferred: one SVG per pose using `currentColor`/CSS variables so one file serves both themes; otherwise one file per theme.
- **Poses (4):** lost (holding a map, looking up, "?"), searching (magnifier over one eye), confused (spiral eyes, sparks circling the head), sleepy (eyes closed, "z", beside an hourglass). Same proportions and line weight in all four; flat shapes, no outlines thicker than 4 px at 200 px.
- **Format:** SVG, viewBox `0 0 200 200`, transparent background, no embedded raster, under 8 KB each, inside the 6 % safe area, feet on y ≈ 181. Fallback: PNG 600 × 600 (3x), transparent.

## Prerequisites and scope for OTA-213
These pieces are shown in the mockups but do not exist in `apps/web` yet. OTA-213 builds the first three; the last two wait for OTA-98.
- **Skip link and `main#main`:** apps/web has no skip link and no `id="main"` today. OTA-213 adds the skip link to the root layout and `id="main"` to each error page's `main` (the 429 state lives inside the anime page's `main`, which gets the id too). Every page keeps one `h1` and its `metadata.title` as today.
- **Header search hidden on 404 pages:** the shell has no per-page switch. Use CSS on the page's own field: `body:has(.err-search) .sh-header .sh-search { display: none; }` (no prop drilling, server-only). This only matters once the header search exists (OTA-98).
- **`.err-search` page class:** the page's field uses its own `.err-search` / `.err-search__field` rules from `errors.css`, never the header's `.sh-search`: `apps/web/app/styles/shell.css` hides every bare `.sh-search` under 1100 px and 768 px.
- **`/search` (OTA-98):** the route does not exist yet. Until it ships, OTA-213 renders **no search form** (a form posting to a 404 is worse than none): 404 keeps Go home (primary) + Browse this season; anime-not-found makes **Browse this season (`/season`) primary** and Go home secondary. When OTA-98 lands, the form and the slug prefill below are added and Search becomes primary on anime-not-found, as mocked.
- **`/` shortcut and `.sh-kbd` hint:** not implemented anywhere. The page field shows no hint; the `/` shortcut and its hint belong to the header search in OTA-98.

## Build notes (current files)
- **Breakpoint:** `errors.css` uses `@media (max-width: 767.98px)`, like apps/web `shell.css`; the app has no size container, so a `@container` query would never fire.
- **404** → `apps/web/app/not-found.tsx`: full shell, Go home (primary), Browse this season (`/season`); after OTA-98, a real `<form role="search" action="/search">` with `name="q"`, `maxLength={100}` and a Search submit, above the actions.
- **Anime not found** → `apps/web/src/anime/not-found-view.tsx`, rendered by `apps/web/app/anime/[slug]/not-found.tsx` and `apps/web/app/anime-not-found/not-found.tsx` (the proxy rewrite target; `page.tsx` only calls `notFound()`). Replace the `ol-state` block with this page; it stays a server component. The sentence no longer repeats the path. Before OTA-98: Browse this season primary, Go home secondary (see above). After OTA-98, the search form with a slug prefill in a small client island `SlugSearchField`:
  - `not-found.tsx` receives no params, and `anime-not-found` is prerendered with no slug while the URL bar shows `/anime/<slug>`, so the server HTML cannot know the slug. Render the field **empty on the server** and fill it **after mount**: read `window.location.pathname` through `useSyncExternalStore` with an empty server snapshot (no hydration mismatch), and set the value only if the field is still empty (never overwrite typing).
  - Slug = the **first** segment after `/anime/` (so `/anime/<slug>/episodes` gives `<slug>`, not `episodes`); decode it with `decodeURIComponent` inside `try/catch` (a malformed `%` escape leaves the field empty), hyphens → spaces, cut to 100 characters. The input has `maxLength={100}` (the API rejects `q` longer than 100). Any path that is not `/anime/<slug>` leaves the field empty.
- **Error** → `apps/web/app/error.tsx` (client component): keep the `reportRenderError(error)` effect. Try again calls `retry`, Go home is a `Link`. Reference line shows `error.digest` when present, omitted otherwise; never the message. For the digest to be findable in Sentry, OTA-213 must tag it: `instrumentation.ts` uses plain `onRequestError = Sentry.captureRequestError`, which does not set a `digest` tag; wrap it to add `error.digest` as a tag. Until `/contact` ships, the "contact us" link uses `CONTACT_HREF` (mailto).
- **Contact constants:** move `CONTACT_EMAIL` and `CONTACT_HREF` out of `src/shell/site-footer.tsx` (which pulls in `next/link`, `Logo` and `ThemeSwitch`) into a leaf constants module with no imports (e.g. `src/shell/contact.ts`); `site-footer.tsx`, the legal pages, `error.tsx` and `global-error.tsx` import it from there.
- **Global error** → `apps/web/app/global-error.tsx`: renders without the root layout. It keeps `import './globals.css'`, `APP_NAME` and the `reportRenderError` effect; the page's own styles, the few tokens it needs and the mascot SVG are inlined in a `<style>` and the markup (see `mockup-GlobalError.html`), so it renders correctly even if globals.css or tokens fail to load: no `next/font`, no image request, no imports beyond these and the leaf contact constants module. Theme follows `prefers-color-scheme` only. Add the `Error` eyebrow, the digest reference line (when present) and the Go home link (plain `<a href="/">`, a full reload is the point). Its accent colour and focus rings are `--accent-ink`, inlined per theme.
- **429** → `ImportBusyState` in `apps/web/app/anime/[slug]/header.tsx` (the `api_error` 429 branch). Today it renders `HeaderState`: a `<header>` holding the anime page's only `h1`, inside the layout's Suspense, with `TabsNav` still below. The mockup shows exactly that: the state block is the `<header>` (art, eyebrow, `h1`, sentence, actions) and the tabs follow. No `role=alert` (an expected state, as today). `ImportBusyState` has two call sites: `header.tsx:372` and `apps/web/app/anime/anilist/[id]/[[...tab]]/page.tsx:19` (wrapped in `main.anime-page`, no tabs). Give it a `retryAfterSeconds?: number` prop and pass it from both; the web client already exposes `retryAfterSeconds` on a 429 failure (`src/api/client.ts`, set only with a valid `Retry-After`). For the second call site, `seasonRedirect` (`apps/web/src/anime/season-redirect.ts`) returns only the string `'import_limit_reached'` today, so passing the wait changes its return type (e.g. `{ kind: 'import_limit_reached', retryAfterSeconds? }`) and its tests. Without a wait, the unknown copy. Try again re-requests the page (`router.refresh()`).
- **Mascot component:** one server component `ErrorArt({ pose })` with the four inline SVGs and the `.m-*` classes from `errors.css`; gradient ids must be unique per render (`useId`). Pose strings: `lost | searching | confused | sleepy`.
- Eyebrows: `404 · Page not found`, `404 · Anime not found`, `Error`, `429 · Busy right now`. Single pages show the shell footer.

## Decisions
- Art replaces the giant "404" numeral; the code survives as a small eyebrow so it is still searchable and readable.
- Home is the primary action on 404 (the ticket's way out); search is the primary on anime-not-found once `/search` exists (OTA-98), Browse this season until then; Try again on errors.
- No search form until OTA-98: a form that posts to a missing route would send people to a second 404.
- Copy keeps "This page wandered off" for 404; other headlines are new. Each sentence says what happened in plain words.
- Global error is dependency-free and follows the system theme only (the theme cookie is not read there). It reuses the confused pose from the error page instead of a fifth pose.
- Float over blink: it survives a commissioned image and needs no SVG part animation.
- Arms are a darker mix of the brand colours so they read against the body in both themes.
- Mascot accent parts (spark, map route, lens, sand, orbit dot) use `--accent-ink`, not `--accent`, so they stay visible on cream.
- 429 is mocked in context on the anime page, matching how `header.tsx` renders it today.
- Single-page mockups show the shell footer, so the desktop page does not end in empty space.

## Accessibility check
- Text contrast (WCAG): dark ink 15.7, muted 7.1, accent-ink link 10.0; light ink 14.5, muted 6.7, accent-ink 5.6; button text on accent 10.0, secondary buttons ≥ 12.9. All ≥ 4.5:1. The mascot is decorative; no meaning is carried by colour or art.
- Search forms: real `<form role="search">` with a labelled field and a submit button.
- Focus: the new rules (page search field `:focus-within`, reference link, global-error buttons and link) use a 2 px `--accent-ink` outline + 2 px offset, never `--accent`: mint is 1.65:1 on the light ground (`--accent-ink` 5.6:1). `.ol-btn:focus-visible` in `components.css` still uses `--accent`, so the shared buttons on these pages have the weak ring in the light theme; follow-up ticket: switch `.ol-btn:focus-visible` (and the shell's focus rules) to `--accent-ink` system-wide.
- Links: the inline "contact us" link sets `text-decoration: underline` explicitly (globals.css removes underlines), so it is not marked by colour alone.
- Targets: below 768 px every button and the search field are full width and 44 px tall. The inline "contact us" link in the reference sentence is exempt (inline text, WCAG 2.5.8).
- Reduced motion: the float is off (`prefers-reduced-motion: no-preference` gate); nothing else animates. The float loops forever with no pause control; this is accepted: it is small (5 px), slow and decorative, and `prefers-reduced-motion` is the stop mechanism.

## Open questions for Farouk
1. Name for the mascot (working name "Tilo", not shown in the UI)? It could later appear elsewhere (empty states, onboarding).
2. Commission an artist for the final art, or ship this geometric version as v1?
