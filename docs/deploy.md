# Deploy

How the API and its database run in production. The web app (Vercel, OTA-134) is documented separately once it ships. Hosting decision: [ADR 0009](decisions/0009-hosting.md).

## Overview

- **Railway project**: `OtakuLeague`, environment `production`, region EU West (Amsterdam, `europe-west4`).
- **Services**: the API (`otakuleague-core`) and `Postgres`.
- **Web**: Vercel, not Railway (OTA-134).

## Why no railway.json

Railway's config-as-code is deprecated and stops on 2026-12-01 (per Farouk, OTA-133 comment, 2026-11-11, not re-checked by the autopilot). So the service settings live in the Railway dashboard, and this file is the source of truth for them. Change the dashboard and update this file the same day.

## API service settings

| Setting            | Value                                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| Source repo        | `otakuLeague/otakuleague-core`                                                                                                       |
| Branch             | `main`                                                                                                                               |
| Wait for CI        | On: deploys only after GitHub checks pass                                                                                            |
| Root directory     | Repo root                                                                                                                            |
| Builder            | Railpack                                                                                                                             |
| Build command      | `pnpm --filter @otakuleague/api build`                                                                                               |
| Pre-deploy command | `pnpm --filter @otakuleague/api exec prisma migrate deploy`                                                                          |
| Start command      | `pnpm --filter @otakuleague/api start`                                                                                               |
| Health check path  | `/health`                                                                                                                            |
| Watch paths        | `/apps/api/**`, `/packages/shared-types/**`. A change only to the root `package.json` or `pnpm-lock.yaml` does not trigger a deploy. |
| Replicas           | 1, in europe-west4                                                                                                                   |
| Public domain      | https://api-production-9cacf2d8.up.railway.app (until `api.otakuleague.com` at the launch cutover, OTA-149)                          |
| Private endpoint   | Service named `API`; private DNS `otakuleague-core.railway.internal`                                                                 |

## Variables

API service:

| Name                        | Value                                                                                                                                                                                                                                                                                                         |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                  | `production`                                                                                                                                                                                                                                                                                                  |
| `DATABASE_URL`              | `${{Postgres.DATABASE_URL}}` (reference variable)                                                                                                                                                                                                                                                             |
| `SENTRY_DSN`                | Set. The value lives only in Railway.                                                                                                                                                                                                                                                                         |
| `INTERNAL_API_KEY`          | Not set yet (ADR 0019). Set: every route except `/health` needs it in `X-Internal-Api-Key`. Same value on Vercel (Production).                                                                                                                                                                                |
| `INTERNAL_API_KEY_PREVIOUS` | Unset, except during a rotation (below). Refused without `INTERNAL_API_KEY`.                                                                                                                                                                                                                                  |
| `INTERNAL_API_KEY_PREVIEW`  | Not set yet. Vercel previews' own key, never equal to the two above (boot refused). Passes as a `preview` caller on GET and HEAD only: `X-Client-Ip` ignored, one import bucket for every preview. Inert while `INTERNAL_API_KEY` is unset. Same value on Vercel (Preview) under the name `INTERNAL_API_KEY`. |
| `INTERNAL_API_KEY_REQUIRED` | Not set yet. `true` once the key is on (below): the API then refuses to boot without `INTERNAL_API_KEY`, so a deleted variable fails the deploy instead of reopening the API.                                                                                                                                 |
| `AUTH_HMAC_KEY`             | Required (ADR 0015, OTA-139): the API refuses to boot in production without it. Key of the HMAC behind the sign-in rate-limit counters. Same shape as `INTERNAL_API_KEY` (`openssl rand -hex 32`), never equal to any `INTERNAL_API_KEY*` value (boot refused). Railway only, never on Vercel. Changing it starts every counter afresh (rows under the old key are orphaned until the auth cleanup deletes them). |
| `EMAIL_PROVIDER` | Never set, not even to `console` (OTA-186): any value refuses the boot in production, where sign-up stays closed until a real provider exists (ADR 0020 N5). `MAILPIT_SMTP_PORT` is local only too. |

- The `DATABASE_URL` reference resolves to the private network host. Database traffic never leaves Railway and costs no egress.
- Without `INTERNAL_API_KEY` (and without `INTERNAL_API_KEY_REQUIRED=true`) the API answers any caller and logs `INTERNAL_API_KEY is not set: the API answers any caller` once at start. It also sends that line to Sentry as an error-level message, so it opens an issue (an open production API is an error, not a warning). Production still boots, so a missing key never blocks a deploy until `INTERNAL_API_KEY_REQUIRED` is `true`.
- `AUTH_HMAC_KEY` must be set on Railway **before** the PR that introduces it (OTA-139, accounts slice 1c-i) merges: without it the new deployment fails its boot and Railway keeps the old one serving. It must match `[A-Za-z0-9_-]{43,128}` (`openssl rand -hex 32` gives 64 hex characters; standard base64 with `+`, `/` or `=` is refused). Its value never leaves Railway.
- All names are also in `.env.example`. Never write a secret value in the repo.
- Swagger UI (`/docs`) is off in production.

## Postgres service

- Image: Railway template `ghcr.io/railwayapp-templates/postgres-ssl:18`.
- Production (Railway template default), dev (`docker-compose.yml`) and CI all run Postgres 18.
- Volume: `postgres-volume`, 500 MB, mounted at `/var/lib/postgresql/data`.
- Public TCP proxy (`*.proxy.rlwy.net`) on, for the nightly backup only (OTA-170, see Backups); the API uses the private network. Anyone who finds the host and port can try passwords, so the password stays Railway's long random one.

## Plan and limits

- Plan: Railway Hobby (upgraded 2026-11-11).
- Usage limit: $10, hard. When it is reached, Railway stops the services, Postgres included.

## How a deploy works

1. Merge to `main`. CI runs, and the deploy waits for green checks.
2. If a watched path changed, Railway builds the API.
3. The pre-deploy command runs `prisma migrate deploy`.
4. The new container must answer `/health` with 200 before traffic switches.

- `/health` returns 503 while Postgres is down, or when its session time zone is not UTC (OTA-201).
- If the build, the migration or the health check fails, the deployment is marked failed. The previous deployment keeps serving (expected behaviour, to be confirmed by the drills).
- Each migration file runs in its own implicit transaction, so a failed file is rolled back. Earlier files in the same run stay applied, and statements such as `CREATE INDEX CONCURRENTLY` are not transactional.
- A failed migration stays recorded in `_prisma_migrations`. Every later `migrate deploy` then fails with P3009 until someone runs `prisma migrate resolve --rolled-back <name>` against production (from Farouk's machine through the TCP proxy, permanent since OTA-170, see Backups; or a one-off pre-deploy command). Then fix forward with a new migration.
- The dangerous case is a migration that applies and breaks the old code still running. So migrations are additive: expand first, then contract in a later PR.
- Deliberate exception: `20261120120000_auth_token_one_per_purpose` (OTA-139, ADR 0020 Addendum 1e-ii-b) breaks an API build from before the token upsert, whose delete-then-insert answers 500 to a re-submit of a pending email. Safe only while sign-up is closed in production; once it is open, never roll the API back below that build.

## Rollback

1. Railway dashboard → API → Deployments.
2. Pick the last good deployment.
3. Redeploy (or Rollback).

Railway keeps old images for a limited time. If Redeploy is not offered, revert the commit on `main` instead, via a PR.

A rollback does not undo migrations. Fix forward with a new migration. Never edit an applied one.

## Internal API key (ADR 0019)

Generate a key with `openssl rand -hex 32` on your own machine. Paste it only into the Railway and Vercel dashboards: never in the repo, a ticket, a chat or a URL. A wrong key on either side makes the whole site answer "service unavailable", so follow the order.

One-time check before turning it on: Sentry → Alerts. An alert rule must email on a new issue **and** on an issue that changes from resolved to unresolved (a regression). Without the second trigger, the "INTERNAL_API_KEY is not set" issue resolved at step 5 would come back silently the day the API reopens.

Turn it on once the web sends the key (OTA-182 slice 2) and both import routes send `X-Client-Ip`, `GET /anime/slugs/:slug` and `GET /anime/:idSource/:externalId` (the slice 2 test covers it), and the list loader sends `X-Client-Ip` too (done in OTA-195, OTA-189 slice B: `loadAnimeListPage`, used by `/season` and the home rows). A route without it puts every visitor in one shared bucket (5 imports, 3 cold lists). Also required: OTA-197 done. Before step 1, both the API build with the idle-IP sweep (`VisitorSweepScheduler`) and the web build with the new privacy text (rate-limit IP use, 5-minute retention) must be live in production, and Farouk has approved the wording. Search is covered by the sweep too: when the web search loader ships, it must send `X-Client-Ip` as well.

1. Preview key, a second `openssl rand -hex 32` (never the production key): Railway → API → Variables: `INTERNAL_API_KEY_PREVIEW`. Nothing changes yet (inert without `INTERNAL_API_KEY`). Then Vercel → Settings → Environment Variables: `INTERNAL_API_KEY` for **Preview only**, that preview value, marked Sensitive.
2. Vercel: `INTERNAL_API_KEY` for **Production only**, the production key, marked Sensitive. Then run `vercel env ls`: exactly two `INTERNAL_API_KEY` entries, one scoped to Production only and one to Preview only, both Sensitive (no entry covers both, no Development entry). Redeploy the web.
3. Railway → API → Variables: the same production `INTERNAL_API_KEY`. Railway restarts the API; from then on the check is on.
4. Check: `curl -i '<api>/anime/search?q=a'` answers 403 `INTERNAL_KEY_REQUIRED`, `curl -i '<api>/health'` answers 200, the site loads an anime page, and so does a preview built or redeployed after step 1. The start-up warning is gone from the API logs. Over the next day, the API logs show none of: "Visitor import cap reached on the shared unknown visitor" or "List visitor cap reached on the shared unknown bucket" (a route forgets `X-Client-Ip`), nor "Preview import cap reached" (previews rarely open 5 new anime at once; seen often, it means the two Vercel entries hold swapped keys and production runs as a preview).
5. Railway: `INTERNAL_API_KEY_REQUIRED=true`. From now on a deploy without the key fails its boot (the old deployment keeps serving) instead of reopening the API. Then resolve the "INTERNAL_API_KEY is not set" issue in Sentry, so a new one means it happened again.

Rotate (no refused request):

1. Railway: set `INTERNAL_API_KEY_PREVIOUS` to the current key first, or both variables in one staged change (one deploy). Then `INTERNAL_API_KEY` to the new one. The API now accepts both. Never change `INTERNAL_API_KEY` alone: until Vercel has the new key, every web request would be refused.
2. Vercel: set the **Production entry only** of `INTERNAL_API_KEY` to the new key. Then run `vercel env ls`: exactly two `INTERNAL_API_KEY` entries, one scoped to Production only and one to Preview only, both Sensitive (no entry covers both, no Development entry). Redeploy the web.
3. Once that deploy is live, delete `INTERNAL_API_KEY_PREVIOUS` on Railway.

On a suspected leak, run the three steps back to back: the leaked key works until step 3.

A Vercel rollback (Instant Rollback, or redeploying an old deployment) keeps that deployment's variables, so it sends the key it was built with. Rolling the web back past a rotation sends the old key, refused once step 3 is done: set `INTERNAL_API_KEY_PREVIOUS` back to it on Railway first.

Rotate the preview key (no overlap: there is no previous preview key): set the new `INTERNAL_API_KEY_PREVIEW` on Railway, then the new value in the Preview entry only on Vercel, and redeploy the previews you still need. A preview built with the old value gets 403 until it is redeployed; production is never affected.

After any later change to Vercel's environment variables, run the same `vercel env ls` check.

Turn it off: first delete `INTERNAL_API_KEY_REQUIRED` on Railway (or set it to `false`), or the next step refuses to boot. Then delete `INTERNAL_API_KEY` (and `INTERNAL_API_KEY_PREVIOUS`) on Railway, then on Vercel. Before rolling the web back to a build older than slice 2, turn it off the same way.

## Backups

The copy we rely on is the nightly encrypted dump below (OTA-170): Railway Hobby gives us no backup we control. Railway volume backups are a second layer, **not confirmed as of 2026-11-11** (the Railway tools don't show backup schedules):

- [ ] Daily and weekly volume backups enabled (Farouk). Steps: Postgres service → `postgres-volume` → Backups tab → enable the Daily schedule and the Weekly schedule. Then tick this line.
- Before relying on an on-demand backup as a safety net, check in the dashboard whether a restore creates a new volume that needs a Deploy, and whether it removes newer backups.
- Point-in-Time Recovery exists (per Railway docs): pgBackRest to a storage bucket, a weekly full backup and daily differentials, about 4 weeks of history. It costs a storage bucket, so it is not enabled. Revisit before launch.

### Nightly encrypted dump

`.github/workflows/db-backup.yml` runs every night at 03:17 UTC (GitHub may start it late) and on demand: Actions → DB backup → Run workflow, or `gh workflow run db-backup.yml`. Neither works until the file is on main.

- It runs `pg_dump --format=custom --no-owner --no-privileges` from the `postgres:18` image (the client must be at least the server's major) through the TCP proxy with `sslmode=require`, piped straight into `age` encrypted to Farouk's public key: the plaintext is never written to a file, Docker's log included (`--log-driver none`). Each run uploads one artifact, `db-backup`, holding `otakuleague-<YYYY-MM-DDTHHMM>Z.dump.age`. GitHub deletes it after 60 days.
- Catalog data is in the dump (ADR 0026): `anime_source_snapshot`, `anime_relation_node` and `anime_list_page` are kept for good, so a restore needs no AniList request to get the catalogue back. Cast tables (ADR 0025) are never excluded either. The cost is a larger dump: the first run after ADR 0026 records its size here (size: not measured yet); above 1 GB (60 days of artifacts), revisit. Keeping AniList data in backups is the "backup" use AniList's terms forbid, part of the risk the owner accepted (ADR 0006, ADR 0026). If AniList refuses us, run the runbook below, then one backup and delete the older artifacts.
- The data of the short-lived auth tables (`auth_rate_limit`, `auth_token`, `auth_username_hold`) is left out too, their schema kept (ADR 0015): the daily cleanup deletes their rows within about a day, and a 60-day backup must not keep them. After a restore, every pending verification and password-reset link is dead (members ask for a new one), rate-limit counters start from zero and username holds are released. Never-verified `app_user` rows and expired `auth_session` rows are not left out: they stay in each dump for its 60 days.
- The repo is public: anyone can read the run logs and download the artifact. A dump is only as private as the age private key, which Farouk alone holds, outside GitHub and Railway; losing it makes every dump unreadable. The job logs only the encrypted size and masks the proxy host, port and password; it passes them to pg_dump as `PG*` variables, never on a command line.
- Secrets (Settings → Environments → `db-backup`): `BACKUP_DATABASE_URL`, Railway's Postgres `DATABASE_PUBLIC_URL` with the `backup_reader` user and password in place of `postgres`; `BACKUP_AGE_PUBLIC_KEY`, the `age1…` line printed by `age-keygen -y <private key file>`. Plain `age-keygen` keys only: the runner's apt `age` cannot encrypt to post-quantum (`age1pq…`) or plugin keys, and the job refuses them. The URL must have no query string and no `%`: the job sets `sslmode` itself, and does not decode percent-encoding.
- When the Postgres password changes or the TCP proxy is recreated (new port), copy the new `DATABASE_PUBLIC_URL` into `BACKUP_DATABASE_URL` the same day, then run the workflow on demand. Removing the proxy stops the backups.
- The run fails if a secret is missing or malformed, or if pg_dump, age or the upload fails, or the dump is empty. GitHub emails a failed scheduled run to whoever last changed the `cron` line. In a public repo GitHub disables scheduled workflows after 60 days without repo activity: re-enable it under Actions → DB backup.
- `scripts/db-backup.test.mjs` runs the job's shell steps against a fake `docker` and `age`, and checks the workflow's triggers, token, secrets and pins.

Hardening for Farouk (not done yet):

- [x] Both secrets live in the GitHub Environment `db-backup`, limited to `main`; the job declares `environment: db-backup` (2026-11-14). The repo-level copies are deleted once a run passes with it. Rotating a secret: edit it in that environment.
- [x] A dedicated read-only role for the dump (`GRANT pg_read_all_data`, a low `CONNECTION LIMIT`) instead of the superuser in `DATABASE_PUBLIC_URL`, so a leaked secret can only read: `backup_reader`, created 2026-11-14. When the TCP proxy host or port changes, update `BACKUP_DATABASE_URL` in the environment with the same user.
- [ ] Protect `main` and add a CODEOWNERS entry for `.github/`, so no workflow change reaches the secrets unreviewed.

Restore a dump into a throwaway local database, never production. **Tested 2026-11-14** (Farouk, run 43649106041: decrypted, restored with no errors, `anime` rows present). Needs `gh`, `age`, Docker and the root `.env`.

1. `gh run list --workflow db-backup.yml --status success --limit 5`, then `gh run download <run-id> -n db-backup -D backup` (or download `db-backup` from the run page and unzip it).
2. `age -d -i <private key file> -o backup/otakuleague.dump backup/otakuleague-<stamp>.dump.age`. Keep the plaintext out of synced folders. The identity file must hold only the `AGE-SECRET-KEY-1…` line: a line with the `age1…` public key makes age fail ("apparent recipient found in identities file").
3. `pnpm db:up` (Postgres 18, as production), then `docker compose exec -T db createdb -U otakuleague restore_drill` and `docker compose exec -T db pg_restore --no-owner --no-privileges -U otakuleague -d restore_drill < backup/otakuleague.dump` (user: `POSTGRES_USER` from `.env`). It should print no `error:` line.
4. `docker compose exec -T db psql -U otakuleague -d restore_drill -tAc 'select count(*) from anime'` returns a non-zero count close to production's, and so does `anime_source_snapshot` (catalog data is backed up since ADR 0026); `auth_rate_limit`, `auth_token` and `auth_username_hold` are empty on purpose.
5. `docker compose exec -T db dropdb -U otakuleague restore_drill`, `rm -r backup`, and replace "Not yet tested" with the date.

## "AniList refuses us" runbook (ADR 0026, decision 5)

Emergency option, in order. Run the SQL in `psql` through the TCP proxy, statement by statement, each block in a transaction that ends with `ROLLBACK` first: check the counts, then run it again with `COMMIT`. Not yet run on the dev database (ADR 0026 asks for one run in the purge-removal PR: tick here with the date once done).

1. Set `ANIME_SOURCE_ANILIST_ENABLED=false` and restart the API: no AniList call, everything it stored is hidden from every response, nothing is deleted.
2. Release never-imported identities with the identity runbook of ADR 0016 (OTA-192 addendum) without a time window, then:
   ```sql
   DELETE FROM "anime_list_page";
   ```
3. AniList-only tables:
   ```sql
   DELETE FROM "anime_relation_node";
   ```
   Skip this block until ADR 0025's cast migration has shipped (the tables do not exist before; a failing statement would abort the whole block). Deleting these rows removes every link by cascade:
   ```sql
   DELETE FROM "person";
   DELETE FROM "character";
   DELETE FROM "anime_cast_fill";
   ```
4. AniList snapshots, and the anime and identities that watchlists hold, are a re-decision (ADR 0006 Status), not part of this list.
5. Lighter variant, if AniList only asks us to limit retention (the old purge as SQL, `<N>` days; cast links go with their anime):
   ```sql
   DELETE FROM "anime" a
   WHERE a."last_viewed_at" < now() - interval '<N> days'
     AND NOT EXISTS (SELECT 1 FROM "watchlist_entry" w WHERE w."anime_id" = a."id");
   DELETE FROM "anime_relation_node" WHERE "last_used_at" < now() - interval '<N> days';
   DELETE FROM "anime_list_page" WHERE "fetched_at" < now() - interval '<N> days';
   ```
6. Run the backup once after the cleanup, then delete the older `db-backup` artifacts: each holds AniList data for up to 60 days.

## Restore

1. Postgres service → `postgres-volume` → Backups → choose a backup → Restore. This overwrites the current data, so first take an on-demand backup of the current state.
2. Railway restarts Postgres. `/health` answers 503 during the restart and recovers on its own (expected, to be confirmed by the drills). `/health` also answers 503 `database: down` while Postgres is up when the session zone is not UTC (a pooler ignoring the startup `options` drops the OTA-200 pin, OTA-201); that fails Railway's deploy gate and does not recover by itself: look for the log line `Database session time zone is ...`.
3. Check that `/health` returns 200, then open one anime by slug.

From the nightly dump instead: Backups → Nightly encrypted dump (local drill only; restoring a dump into production is not written up yet).

## Deploy test plan

- [ ] `curl https://api-production-9cacf2d8.up.railway.app/health` returns 200. Seen in Railway metrics on 2026-11-11: 38 requests to `/health` in 6 hours, all 2xx.
- [ ] `curl` `/anime/anilist/154587` first. It imports Frieren; the slug lookup reads the database only, so a never-imported anime is a 404.
- [ ] Then `curl` `/anime/slugs/frieren-beyond-journeys-end` returns 200 with `kind: "anime"`.
- [ ] Failed-migration drill (not done yet; Farouk; needs a Railway PR environment or a throwaway branch service). Push a migration with invalid SQL to a test environment. Confirm the deployment fails at pre-deploy and the previous deployment keeps answering `/health` with 200. Then delete the test environment.
- [ ] Postgres restart drill. Restart the Postgres service. Confirm `/health` goes 503, then back to 200, without restarting the API.
