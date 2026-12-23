> <!-- doc-status -->
> **Status: LIVE.** Owner procedure for the F02 phase 5 DataForSEO cutover.
> Decision: [`docs/decisions/2026-11-10-dataforseo-answer-provider.md`](../decisions/2026-11-10-dataforseo-answer-provider.md)
> (partial-go; approved engines: aio, chatgpt, gemini; scans use queued mode).

# DataForSEO cutover runbook

This is an owner-run procedure. Agents write the checks but never run them:
every command below makes paid provider calls or changes production routing.
Do not run the live check from a synced folder (Google Drive, OneDrive); use
the worktree or a plain local path. Never print `DATAFORSEO_API_KEY` or paste
it into a prompt, transcript, or this runbook — pipe it from a file.

## Current default (2026-12-19): DataForSEO only, no OpenRouter fallback

Measured answers for AI Overview, ChatGPT and Gemini come only from DataForSEO
(owner decision, 19 December 2026). The default routes in code are
`aio=dataforseo`, `chatgpt=dataforseo` and `gemini=dataforseo`, and
`ALLOWED_ANSWER_ROUTES` in `src/shared/engines/openRouterProbe.js` stops
`ANSWER_ENGINE_ROUTES` from adding OpenRouter back. A route outside that list
is ignored rather than refused, so an old value such as
`chatgpt=dataforseo>openrouter` left in a deployment keeps DataForSEO and drops
the fallback. Prompt Explorer also plans DataForSEO only.

Consequences for the owner:

- `FEATURE_DATAFORSEO_ENGINES=on` and `DATAFORSEO_API_KEY` must be set wherever
  ChatGPT or Gemini scans run. Without them those engines have no route.
- When DataForSEO is down or out of balance, the claim for a ChatGPT, Gemini or
  AI Overview row is refused (`provider_circuit_open`). The row stays pending and
  is never moved to another provider. A scan's dispatch deadline is 24 hours
  after it freezes. Keep auto-recharge on the DataForSEO account and a
  low-balance alert.
- Scans and Explorer runs frozen before the deploy finish on the route they
  froze, OpenRouter included.
- Perplexity is unchanged (`vendor_api>openrouter`) until DataForSEO LLM
  Responses passes a short cost and quality check for it.
- Bright Data stays allowed for AI Overview as an emergency override:
  `ANSWER_ENGINE_ROUTES=aio=brightdata` with a Bright Data key.
- OpenRouter is still used for generated text: content, question setup,
  competitor extraction, citation enrichment, opportunities and the assistant.
The hosting commands below predate the move to Cloudflare Workers: use
`wrangler secret put <NAME>` in place of `vercel env add`.

## Before starting

1. Confirm the decision record above is committed and
   `DATAFORSEO_APPROVED_ENGINES` matches its approved list
   (`node --test src/shared/engines/dataforseoGate.test.mjs`).
2. Confirm no scan has posted rows waiting on an old code version:
   `select count(*) from probe_observations where state='posted';` must be 0
   before deploying a routing change or reverting one.
3. Have a loopback PostgreSQL database named `aeovis_live_qa` with migrations
   applied, reachable at `PGHOST=127.0.0.1`. Set `PGHOST` explicitly; the
   script refuses anything that is not loopback and any `PGDATABASE` that does
   not end in `_live_qa`.
4. Keep the credential in an owner-controlled env file outside the repository
   and outside Drive. The file holds the `DATAFORSEO_API_KEY` value (base64
   of `login:password`); nothing else in this procedure needs it.

## Cutover (production)

1. Add the credential to the production Worker by piping it from the private
   file (never printing it):
   `npx wrangler secret put DATAFORSEO_API_KEY < <private-file>`
2. Run the bounded live canary on the loopback ledger (defaults: at most
   USD 0.10 and 10 requests across the approved engines). The env file used
   here must itself set `FEATURE_DATAFORSEO_ENGINES=on` — the script refuses
   without it by design. (This is the loopback run env only; the production
   setting in step 4 is separate.)
   ```sh
   PGHOST=127.0.0.1 PGDATABASE=aeovis_live_qa node --env-file=<owner-env-file-outside-Drive> \
     scripts/qa/check-dataforseo-live.mjs --mode engines
   ```
   The script refuses to start unless `PGHOST` is loopback, `PGDATABASE` ends
   in `_live_qa`, no shared-secret variables are set,
   `DATAFORSEO_API_KEY` is configured (named only in output), and
   `FEATURE_DATAFORSEO_ENGINES=on` is set in the environment. It prints only
   per-engine state (`answered`, `blocked`, `refused`) with reasons plus the
   request count — no answer text. A non-zero exit means the cutover stops
   here: do not continue.
3. Leave `ANSWER_ENGINE_ROUTES` unset; the code defaults are DataForSEO only.
   (Historical: this step used to set
   `aio=dataforseo>brightdata;chatgpt=dataforseo>openrouter;gemini=dataforseo>openrouter`.
   The OpenRouter parts of that value are now ignored.) Unknown engines or
   routes are refused at parse time.
4. Set `FEATURE_DATAFORSEO_ENGINES=on`.
5. Redeploy.
6. Run the existing owner-authorised Offcult scan flow and compare its report
   with the bake-off summary in the decision record (mention rates, citation
   coverage, cost per answer). Record the canary outcomes (no answer text) in
   the cutover log or PR.
7. Optional: once the record supports it, lower `SCAN_PROBE_RESERVATION_USD`
   toward the DataForSEO price (owner config change, outside any PR).

## Switch back (turn off)

There is no fallback provider for AI Overview, ChatGPT or Gemini any more.
Setting `FEATURE_DATAFORSEO_ENGINES=off` stops those engines: their rows are
blocked, not moved to OpenRouter. Returning ChatGPT or Gemini to OpenRouter
needs a code change to `ALLOWED_ANSWER_ROUTES` and `DEFAULT_ROUTE_ORDER`.

A DataForSEO balance failure opens the shared `dataforseo` circuit
automatically. Claims are then refused with `provider_circuit_open` and rows
stay pending; nothing switches provider. Do not call
`set_probe_rollout` and do not touch `probe_dispatch_control` in any step.

## Rollback (code revert)

1. Confirm `select count(*) from probe_observations where state='posted';`
   returns 0 (posted rows are collected or expired by the sweep first).
2. Revert the code. Migration 045 stays (additive; old code ignores the
   `posted` state because it never creates it).
3. Redeploy and verify the next scan freezes non-DataForSEO routes.

## Retention and cleanup

- Bake-off and canary evidence lives in the owner's private output directory,
  never in the repository. Keep `manifest.json`/`summary.md` for the record;
  delete `answers.jsonl` and `review-sample.md` after the retention period.
- No data cleanup in production: answers stay under the existing 90-day
  evidence policy and 13-month results retention.

## After the run

1. Paste the canary outcomes (per-engine state, request count, spend) into the
   phase 5 PR under Owner actions — answer text stays private.
2. If any engine failed, keep the previous routing for that engine and note
   the failure kind in the cutover log.
