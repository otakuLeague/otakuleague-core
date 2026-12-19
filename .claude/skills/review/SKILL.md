---
name: review
description: Review code fast and with evidence - the current branch's diff, one PR, several PRs, or a stack (autopilot, Claude or Dependabot PRs). Sorts each change into what Farouk must read (rules, fixes, data model) and what he can skip (plumbing, lint), runs the reviewer subagents, checks rules, tests, reuse, layers, size, slop and forgotten places, and drafts emoji-prefixed comments that are posted only on his yes. Use for "review this", "review PR 185", "review the open PRs", "/review", "/review 181 182", or "/review --coach".
argument-hint: "[PR number or url, several, one PR of a stack, or nothing for the current diff] [--coach]"
---

Review for Farouk, the only human on OtakuLeague. Most PRs are written by Claude (the autopilot or a
session), so the job is to tell him quickly what he must read, what is wrong, and what he can trust.
Arguments: $ARGUMENTS

Repo: `otakuLeague/otakuleague-core`. Read CLAUDE.md, `docs/PROGRESS.md` and the newer notes in
`docs/progress/` first. Never re-explore the repo to find out where we are.

## 1. Build the queue

- **No PR given**: review `git diff origin/main...HEAD` (the staged diff if on `main`). Skip step 6:
  findings go to the chat, not GitHub.
- **PR numbers or urls**: one entry each. **One PR of a stack**: walk `baseRefName` down to `main` and
  up through PRs whose base is a head in the chain; order closest to `main` first.
- **"the open PRs"**: every open PR, Dependabot last.
- Skip and say why: `state` is not OPEN. Drafts are reviewed only if he named them.
- **Re-review round**: a review by this skill already exists (a review body starting with 🤖). Review
  only what changed since its `commit_id`:
  `gh api repos/<repo>/compare/<sha>...<head> --jq .status` is `ahead` -> diff `<sha>..<head>`.
  Anything else (history rewritten, rebased, 404) -> review the whole PR again and say so.
  List what the last round asked and, for each, whether the new diff does it.

Fetch per PR with the REST API (GraphQL `gh pr view` fails in cloud sessions):
`gh api repos/<repo>/pulls/<n>`, `.../pulls/<n>/files`, `.../pulls/<n>/reviews`, the check runs of
the head sha, and the diff (`gh api -H "Accept: application/vnd.github.diff" repos/<repo>/pulls/<n>`).
For a stack, read every diff before drafting: a question on PR 1 is often answered in PR 3.

## 2. Context

He usually will not open the PR. Write 3 to 5 lines a cold reader can act on:
- **Today**: what the touched thing does for a visitor or member, in product words (the Cast tab, the
  sign-up form, the season grid, the merge workflow). Read its docstring, ADR or callers; never guess.
- **Problem**: what goes wrong without this PR, with one concrete case ("One Piece has 1,500
  characters -> ...").
- **Change**: what the PR does about it.
Name the owner of every domain noun: "the favourites count AniList returns", never "the favourites".
Link the Linear ticket, the ADR and any PR it depends on, with a human label.

## 3. Focus map

Sort each changed hunk. Show the map first, as a table: it tells him where to spend his eyes.

| Tag | What | He does |
|---|---|---|
| RULE | Product rules: who sees what, limits, XP, rate limits, purge and refresh, privacy, auth decisions | read |
| FIX | Bug fix: the bug, the fix, the regression test | read |
| LOGIC | Other new behaviour, data model, migration, API contract (shared-types), workflow, deploy | read |
| TEST | Tests | read scenario names only |
| SKIP | Imports, module wiring, renames, lint/type fixes, formatting, generated files, fixtures, snapshot and screenshot updates | ignore |

Never tag SKIP a hunk you did not read. A "rename" that changes behaviour is LOGIC. A synthetic
fixture is SKIP, but a merge gate that depends on it (a live run) is RULE.

## 4. Checks

**Never assume.** Every claim rests on code or data read in this run, cited as `file:line`, a diff
hunk or a command result: whether a field can be null, who calls a function, what the ADR decided, what
CI ran. A suggestion is a claim: before proposing "use X", check that X exists and what it does when
empty. Could not check it -> ask it as a question and mark it UNVERIFIED in the draft. Never state it
as fact.

Before drafting a suggestion, write the code as it would be after it. Drop it when that code splits one
concept across two owners (a rule half in the API, half in the web) or is worse than what it fixes.

Subagents (one pass each, in parallel, each given the PR, the context and the focus map, and the
**Never assume** rule; findings without `file:line` and evidence are dropped):
- `code-reviewer` on every diff.
- `security-reviewer` if it touches auth, sessions, user input, secrets, headers, third-party data,
  workflows, dependencies, `.claude/`, CLAUDE.md, `scripts/`, configs or deploy files.
- `db-migration-checker` if it touches `schema.prisma` or a migration.
- `design-critic` if it changes UI in `apps/web/app` or styles.
Under ~150 changed lines, run checks 1 to 7 yourself; larger, add one subagent per check.

Print one line per check with its evidence before drafting: `3 Reuse: grep parseIso -> none`.
A check with no evidence line is not done: do it, or write "skipped: <why>".

1. **Rules.** List each product rule the PR applies. Sources, in order: the Linear ticket (team OTA),
   the ADR in `docs/decisions/`, `docs/PARITY.md`, `docs/ROADMAP.md`, then the code. For each: is it
   written somewhere he can read? Does the code apply it on every path (early returns, null branches,
   stale cache, the other source, the background job)? A rule found only in code -> ask where it was
   decided. A finding that contradicts a recorded decision is dropped; quote the decision under Left out.
2. **Tests.** Map each RULE and FIX to the test that fails if it breaks. A missing test is never 🔧:
   list candidate scenarios under one ❓ for him to pick. Check the Definition of done's edge cases
   (empty, one item, boundaries, nothing found, dependency failure). Flag tests that call a live API,
   read the real clock or randomness (CLAUDE.md: inject `Clock` and `Random`), or assert a trivial getter.
3. **Reuse.** For each new constant, helper, type or query, grep the repo for an existing one and name
   it only if found. Look first in `packages/shared-types`, `apps/api/src/anime/sources/parse.ts`,
   `apps/web/src/api/`, and the modules the changed file already imports. Flag copy-paste within the PR
   or the stack.
4. **Layers and size.** CLAUDE.md's code rules on this diff only: business logic in services, never
   controllers; a source's API only from its adapter; web network calls only through `apiClient()`;
   expected failures as `ApiResult`, not thrown; validation at the boundary; the user from the session,
   never the body; the error envelope; every list endpoint paginated with a max. Flag a PR over ~400
   lines, a file pushed past ~400 lines or a function past ~50.
5. **Slop.** On added lines: `any`, ambiguous booleans instead of unions, vague names
   (data/info/item), mutated inputs, dead or commented-out code, a TODO without a ticket, comments that
   restate the code, defensive checks for states that cannot happen, and comments that defend the code
   ("not dead code", "X, not Y"): run Reuse on that line before a ⛏️. Any `Co-Authored-By` or AI
   attribution line is 🔧.
6. **Forgotten places.** Assume no single source of truth. For each changed field, enum value, status,
   error code, env var or wording, grep for its siblings and report each one the PR did not touch with
   `file:line`:
   - API <-> `packages/shared-types` <-> web loader and component, and the OpenAPI spec (`anime.openapi.ts`).
   - An env var -> `.env.example`, `apps/api/src/config/environment.ts`, `docs/deploy.md`, Railway or
     Vercel (say what Farouk must set, never a value).
   - New personal data or a cookie -> the privacy page and the matching ADR.
   - Changed behaviour -> the matching `.claude/rules/*.md`, ADR or `docs/architecture.md`.
   - A migration -> the purge, cascade and retention rules of its table.
   - A new route -> rate limits, `clientIp` forwarding, cache headers, the deploy order (`node scripts/deploy-order.mjs`).
   Not touched on purpose -> ask, don't claim.
7. **Opportunities for later.** At most 2 per PR, never the reason for a verdict: 🌱 when the diff
   shows something that will matter later (a second source of truth growing, a table that needs
   retention, an AniList request count that grows with traffic); 🏕 when nearby code could be left
   cleaner at low cost.

## 5. Draft

Each READ row of the focus map and each comment carries its diff hunk, trimmed to 15 lines, in a
```diff block. SKIP hunks get no snippet.

References are markdown links with a human label, never a bare id: "[the watchlist ADR](docs/decisions/0022-watchlist.md)",
"[the email budget fix](https://github.com/otakuLeague/otakuleague-core/pull/186)", "[OTA-142](https://linear.app/otakuleague/issue/OTA-142)".

One reading per comment: one idea per sentence; a proposal, its fallback and its source are three
sentences; a comparison sits right after what it compares; a reference gets its own sentence.

Never comment on CI status: report it once in the header line, nothing more.

Max 8 inline comments per PR (🌱 and 🏕 apart, max 2); the rest in one summary line. Every comment and
review body starts with 🤖, then one emoji
([code review emoji guide](https://github.com/erikthedeveloper/code-review-emoji-guide)):

| Emoji | Use | Blocking |
|---|---|---|
| 🔧 | Must change before merge | yes |
| ❓ | Question that needs an answer | no |
| 🤔 | Thinking out loud, alternative | no |
| ♻️ | Refactor suggestion, actionable | no |
| ⛏️ | Nitpick | no |
| 🌱 | Not now, matters later | no |
| 🏕 | Leave nearby code cleaner, optional | no |
| 📌 | Out of scope, follow-up ticket | no |
| 📝 | Note, no action | no |
| 😃 | Praise of a specific decision | no |

Verdict: any 🔧 -> **Fix first**; else **Mergeable**. GitHub does not let Farouk approve his own PRs
(Claude's PRs are opened from his account), so the review is always posted as `COMMENT` and the
verdict goes in its body.

Print per PR, as plain markdown (never in a code block: it breaks `suggestion` blocks):

PR #n: <title> (<author>) | +a -d, f files | CI: green|red|running | risk: low|needs-review
<url>
Context: <Today / Problem / Change>
Focus: <table, SKIP rows collapsed to one line, each READ row followed by its diff snippet>
Rules: <rule> -> <applied where> | <tested by>   (one line each)
Verdict: <Fix first | Mergeable>
1. path:line  🤖 <emoji> <comment as posted>
   <diff snippet>
Body: 🤖 <review body>
Left out: <what was seen and dropped, and why>

## 6. Post

Print the draft, then **end the turn** with one plain line: "Post as is, edit, verdict only, or skip?".
Never a picker here: while it is open he cannot see the draft. His answer comes next turn. Low-risk PRs
with no finding: list them together and ask once for the batch.

On yes: re-read `state` and the head sha; head moved -> say so and redraft. Then

```bash
gh api repos/otakuLeague/otakuleague-core/pulls/<n>/reviews --input review.json
# {"commit_id": "<head sha>", "event": "COMMENT", "body": "🤖 ...",
#  "comments": [{"path": "...", "line": 12, "side": "RIGHT", "body": "🤖 ..."}]}
```

Check the response `state` is not `PENDING`; print the review URL. Never merge, close, push, edit a PR
body or reply in threads unless he asks in this turn.

**Autopilot PRs** (label `autopilot`, a `## Checklist` with unticked review lines): when the verdict is
Mergeable, offer, as a separate question, to tick the unticked review lines with "Reviewed with
/review, no unresolved 🔧" and mark the PR ready, which lets the `Autopilot merge` workflow merge it.
Do it only on his yes, one PR at a time, checking each merged before the next.

## 7. Fix

When he says "fix the 🔧": fix them on the PR's branch (merge `origin/main` into it, never force-push),
run the affected tests, push, and re-review only the new commits. Never fix a 🔧 that changes a
recorded decision without asking.

## 8. Learn

After the queue, append one line per PR to `docs/review-log.md`: date, PR, proposed -> posted, his
reason when he edited or dropped a comment. When 3+ lines share a pattern, propose the matching edit
to this skill.

## Coach

Only with `--coach`: after the review, run the `interviewer` subagent on the same diff.
