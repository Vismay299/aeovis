# Perceev on Cloudflare Workers

> <!-- doc-status -->
> **Status: LIVE.** Hosting runbook for the production and dev Workers.

| | Worker | Domain | Database |
| --- | --- | --- | --- |
| Production | `perceev` | perceev.xyz (www redirects) | production Supabase |
| Dev | `perceev-dev` | dev.perceev.xyz | Perceev Dev Supabase |

Config is in `wrangler.jsonc`; the entry point (crons, queue consumer, www
redirect) is `cloudflare/worker.ts`. Merging does **not** deploy.

## Deploy

Build only from a clean checkout. OpenNext copies any `.env*` file into the
Worker, and `cf:*` scripts refuse to run when one is present.

```sh
git worktree add ../aeovis-release origin/main   # origin/dev for the dev Worker
cd ../aeovis-release && npm ci
# NEXT_PUBLIC_* are baked into the browser bundle: set them in the shell.
npm run cf:deploy          # production
npm run cf:deploy:dev      # dev
```

Runtime settings are Worker secrets (`wrangler secret put NAME`, add
`--env dev` for dev). `NEXT_PUBLIC_*` values must be set there too.

## Long background work

`waitUntil` stops about 30 seconds after a response. Scan chunks, content jobs
and job ticks go through the `perceev-background` queue instead
(`src/server/background.js`); anything new that runs longer than a few seconds
after replying belongs there. Failed tasks are not redelivered: the status poll
and the crons pick them up.

## Scheduled work

- Cron jobs: `triggers.crons` in `wrangler.jsonc`, routed by `CRON_ROUTES` in
  `cloudflare/worker.ts`. Every 10 minutes it sweeps stalled scans and content
  jobs (`/api/scan/worker`, `/api/content/worker`); the rest are daily or weekly
  (content batch, retention, Search Console).
- The minute job tick: Supabase `pg_cron` (migration 043), using the Vault
  secrets `perceev_jobs_tick_url` and `perceev_cron_secret`. The second must
  match the Worker's `CRON_SECRET`.
