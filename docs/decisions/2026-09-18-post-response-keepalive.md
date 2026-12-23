# ADR — post-response scan work is kept alive by the platform, through one helper

> <!-- doc-status -->
> **Status: LIVE** for its rule: every task that outlives its HTTP response
> goes through the one helper `src/server/keepAlive.js`. The platform details
> below were written for Vercel, which hosted production until 13 December
> 2026; the update note says what changed on Cloudflare.

**Date:** 2026-09-18
**Task:** R3.1.5 (`needs-vercel`), filed by the R1.1.3 scribe while writing the
worker-host ADR. Root cause of R3.1.1 and R3.3.2, which each treat a symptom.
**Status:** accepted; the code shipped in `53995fa`, this record in the commit
that closes R3.1.5.
**Scope:** the API pipeline — `src/app/api/**` and
`src/server/workers/scanWorker.js`.

**Update, 13 December 2026 (move to Cloudflare Workers).** `keepAlive` now
reads the OpenNext request context and calls Cloudflare's `ctx.waitUntil`.
Cloudflare bounds that to about 30 seconds after the response, so scan chunks,
content jobs and job ticks go through the `perceev-background` queue
(`src/server/background.js`) instead. The cron sweep runs every 10 minutes
(`wrangler.jsonc`, `CRON_ROUTES` in `cloudflare/worker.ts`), not daily. See
`docs/runbooks/cloudflare.md`.
**Citation baseline:** every `file:line` below was read in the working tree at
`f733716`. Two files were dirty in the tree at the time of writing
(`src/server/workers/scanWorker.js`, `src/server/db.js`, under another task's
sabotage) and were therefore read with `git show HEAD:<path>`; their line
numbers are the committed ones. To find out whether the numbers have gone stale:

```bash
git log --oneline f733716..HEAD -- src/server/keepAlive.js src/app/api/scan src/app/api/content src/server/workers/scanWorker.js src/server/db.js package.json
```

---

## Context

`POST /api/scan` created a job, answered **201**, and then fired the first chunk
as a bare fire-and-forget promise. Eight other sites did the same thing. On
Vercel the instance may be frozen or recycled the moment the response is
flushed, so every one of those promises was a scan that could stop mid-run with
no error, no status change and no log line.

Nothing in the repository asked the platform to wait. At `95b190d`,
`git grep -n waitUntil -- src/ package.json` returned nothing and
`@vercel/functions` was not a dependency.

What kept the system upright instead was three independent compensations — the
heartbeat staleness inference, a rescue driven by the browser's status poll, and
a **daily** cron. That combination makes an open browser tab part of the
execution guarantee and puts the worst case at up to 24 hours. It is not a
failure mode an operator can see: a scan that silently stopped and a scan that
is merely slow look identical from the outside.

## Decision

**Take the platform mechanism.** Register post-response work with the request
context so Vercel keeps the function alive until the work settles, instead of
moving this pipeline to a process that owns its own lifetime.

Concretely:

1. **The platform's `waitUntil`.** When this was decided that meant
   `@vercel/functions` on Next 14.2. On Cloudflare Workers it is the request
   context's `ctx.waitUntil`, read inside `src/server/keepAlive.js`.

2. **Exactly one helper: `src/server/keepAlive.js`.** No route imports `waitUntil`
   directly. `keepAlive(work, { label, maxMs })` (`src/server/keepAlive.js:36`):
   - resolves `work` (promise or thunk) inside a `try`, so a synchronous throw
     in the thunk becomes a handled rejection rather than a 500 on the response
     path (`:41-45`);
   - **attaches the rejection handler first, under `label`, before the cap**
     (`:47-52`). Order matters: if the cap wrapped an unhandled promise, a
     rejection arriving after the cap released would be an unhandled rejection
     with no name on it;
   - implements `maxMs` as a real `Promise.race` against a timer, with
     `clearTimeout` in a `.finally` so the cap never leaks a handle
     (`:55-63`). The cap releases the *platform hold*; it does not cancel the
     work, and the helper's docstring says so (`:28-31`);
   - `try/catch`es the registration itself (`:65-71`), so a platform helper that
     throws cannot take the response down with it.

3. **Applied at all post-response sites**, and only those (nine when this was
   written; ten as recounted under R3.1.14, which added the tenth caller and
   found `src/server/selfContinue.js` — R3.1.10's helper, landed the same day as
   this record — missing from the list):
   `src/app/api/scan/route.js:142` · `src/app/api/scan/[job_id]/status/route.js:640`
   · `src/app/api/scan/worker/_lib/sweepExecution.js:69` ·
   `src/app/api/content/worker/route.js:161` (was `:71`; the call still wraps
   `startContentJob`, but since **R3.1.14** its only caller is the `?job_id=`
   direct-resume branch — the cron sweep and the daily batch no longer run a job in
   their own invocation, they fire one request per job through
   `src/server/selfContinue.js:169`, which registers that fetch with `keepAlive`
   under the same 5 s cap as §4 — the same helper contentWorker's hand-off has
   used since R3.1.10) · `src/app/api/content/route.js:110` ·
   `src/app/api/content-items/[id]/decision/route.js:119` (learn) and `:138`
   (revise) · `src/server/workers/scanWorker.js:3203` (scheduler `kickChunk`) and
   `:1227` (self-continue). The one remaining bare `.catch` in
   that scope — the in-chunk heartbeat at `src/server/workers/scanWorker.js:574`,
   inside `startChunkHeartbeat` (`:568`) — is deliberately **not** wrapped: it
   runs inside a chunk the platform is already holding and its interval handle is
   `unref`'d on purpose (`:582`, *"Never hold a serverless invocation open for a
   heartbeat"*), so it is not post-response work.

4. **The self-continue hold is capped** at `SELF_CONTINUE_HOLD_MS = 5000`
   (`src/server/workers/scanWorker.js:1173`, passed at `:1230`). The self-continue
   is a `fetch` to the next chunk; waiting for its *response* would hold the
   current invocation open for the whole of the next chunk and bill it twice.
   Five seconds is enough to get the request out on the wire, which is the only
   part that needs the instance alive.

5. **Off the platform it is a genuine no-op.** With no request context nothing
   is registered and the promise simply runs, exactly as before. Local dev and
   the test suite are unchanged by design.

### Why NOT the worker option

The worker-host ADR (deleted with the fleet on 20 December 2026) decided that
the **probe fleet** ran on a long-lived container (Zeabur), and used this very
gap as an argument for moving work off functions. That conclusion is correct for
its own workload and is not adopted here: the fleet exists because a real-surface
probe needs a persistent browser and minutes of wall clock, while a scan chunk is
API calls that already fit inside `maxDuration = 300` and already checkpoint
between chunks (`CHUNK_TIME_BUDGET_MS`, `reason: "checkpointed"`). Moving the
API pipeline to the fleet would mean duplicating the whole chunk/checkpoint/lease
stack across the `src/` ↔ `worker/` isolation boundary, to solve a problem one
import and nine call sites solve. This ADR is scoped to the pipeline. (The
fleet itself was never built out and was removed on 20 December 2026.)

## What this decision does NOT do

**It does not remove the three compensations, and they must not be removed.**
They are now the backstop rather than the only guarantee, which is the whole
point:

- **Heartbeat staleness** — `HEARTBEAT_STALE_MS = 3 * 60 * 1000`
  (`src/server/db.js:804`), consumed as `decideRescue`'s `staleAfterMs` default
  (`src/app/api/scan/[job_id]/status/route.js:457`).
- **The poll-driven rescue** — `src/app/api/scan/[job_id]/status/route.js:638-640`:
  `decideRescue(...)` and, when it says rescue, `keepAlive(() => runScanChunk(job.id), …)`.
  Note the rescue itself now goes through the helper.
- **The cron sweep** — `/api/scan/worker` and `/api/content/worker`, every 10
  minutes on Cloudflare (`CRON_ROUTES` in `cloudflare/worker.ts`). It was daily
  on Vercel when this was written.

None of these was touched by R3.1.5. This ADR only demotes the sweep from "the
thing that saves the scan" to "the thing that catches what the platform
dropped".

## What is NOT verified

- **That the platform actually holds the instance is not proven here.** Every
  claim above about the *code* is tested. The claim about the *platform* cannot
  be tested from inside this repository: a unit test can prove `keepAlive`
  called its injected `waitUntil`, never that a real deployment deferred a
  freeze. On Cloudflare the hold lasts about 30 seconds at most, which is why
  long work moved to the queue.
- **The guard has a known blind spot.** `src/server/keepAlive.test.mjs:69` git-greps
  a fixed allowlist of function names
  (`runScanChunk|scanChunk|startContentJob|reviseContentItem|runLearn|kickChunk|start`)
  scoped to `src/app` plus `src/server/workers/scanWorker.js`. A new fire-and-forget
  under a new name, or anywhere in `src/shared/content/`, passes it. It catches
  regressions of the exact shapes this task replaced; it does not catch the next
  shape. Worth widening in a later task.

## Reversal conditions

1. **The app moves to Next 15+.** `after()` becomes available in-framework and
   the `@vercel/functions` dependency can be dropped. Because there is exactly
   one helper, that is a one-file change — which is most of why the helper
   exists.
2. **The deploy leaves Vercel.** This happened on 13 December 2026. `keepAlive`
   was pointed at Cloudflare's `ctx.waitUntil` and long work moved to the
   `perceev-background` queue, as the update note at the top records.
3. **The hold is observed failing** — a deployed scan is observed freezing after the
   response with `keepAlive` in place. Then the premise is wrong, and the
   compensations were load-bearing all along.
4. **A chunk stops fitting in `maxDuration`.** If chunk work grows past the
   invocation limit, no keepalive helps and the workload has to move.

## Evidence

- `src/server/keepAlive.js` — the helper: `:22` (the import), `:36` (signature),
  `:41-45` (thunk throw), `:47-52` (rejection handled before the cap),
  `:55-63` (`Promise.race` + `clearTimeout`), `:65-71` (registration guarded).
- `src/server/keepAlive.test.mjs` — 7 tests including `:69`, the GUARD that fails if
  any route or the scan worker kicks background work with a bare `.catch`. Its
  teeth were checked by reverting `src/app/api/content/route.js:110` to
  `startContentJob(job.id).catch(...)` (guard failed) and by disabling the
  `maxMs` branch (`not ok 4`), both restored green.
- Call sites as enumerated in *Decision* §3, each verified at `f733716`.
- Compensations as enumerated in *What this decision does NOT do*.
