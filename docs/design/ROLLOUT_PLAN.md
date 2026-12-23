# UI rollout plan

> <!-- doc-status -->
> **Status: LIVE** — written 18 November 2026 by the PM role for the `dev`
> rollout of the locked UI in `docs/design/UI_LAB_DECISIONS.md`. The rollout
> finished on 19 November 2026 and its task ledger was removed; the scope rules
> and the data contracts below are what remains in force. The visual spec is
> `UI_LAB_DECISIONS.md`; this document never overrides it.

## Scope

Roll the locked visual and motion system across the Perceev app on branch `dev`
without changing what the app does. Presentation only, except for the read-only
data exposure in the contracts below. No migrations, no new tables or columns,
no writes, no scoring, billing, spend-guard, auth or job-logic changes.

Unknown stays `null` to the screen and renders as an em dash. "Not measured",
"insufficient sample" and "measured zero" stay distinct. Simulated data stays
labelled.

## Data contracts

Fields below are the exact shapes the frontend consumes. Unknown is `null`
everywhere; a missing point is absent, never `0`.

### T2 — visibility spark and delta

Source: `GET /api/customer/overview` (already returned, no backend change).

```
scans: Array<{
  id: string;
  visibility_pct: number | null;
  scanned_at: string | null;
  created_at: string;
}>                                   // newest first
```

Contract handed to `Stat`:

```
series: number[]                    // visibility %, OLDEST first, nulls dropped, ≥ 2 points or omitted
delta: { text: string; direction: "up" | "down" | "flat" }
sub: string                         // "since Oct 2" | "First scan" | "No scan yet"
```

### T5 — scan stage and progress

Source: `useScanTracker` / `GET /api/scan/[job_id]/status` (already returned).

```
stage: "pending" | "generating_prompts" | "probing" | "scoring" | "complete" | "failed"
stageLabel: string                  // from scanTrackerModel.js; reused, never re-typed
progress_pct: number | null         // determinate; null means unknown, not 0
```

StatusIsland shows only work the app already tracks: the running scan from
`usePortal().scan`. Exports are not tracked client-side (`POST
/api/customer/exports` is synchronous), so no export entry is shown.

### T8 — crawler checks and setup checklist

Crawler source: `GET /api/brands/[brand]/crawlability` (already returned).

```
fetched_ok: boolean;
robots_txt_status: "found" | "missing" | "error";
robots_malformed: boolean;
llms_txt_present: boolean | null;
fetch_error: string | null;
summary: { open: number; partial: number; blocked: number; total: number };
bots: Array<{ name, operator, platform, purpose, status, reason }>
```

Retry calls the existing refetch (`useAuditSummary().refetch()` on the audit
surface, `useCrawlerAccess().refetch()` on the dashboard surface). If neither is
mounted, `InlineAlert` renders without a retry.

Setup source: `GET /api/customer/setup`.

```
steps: Array<{ id: "questions"|"scan"|"gsc"|"audit"|"schedule"|"ga4"|"draft"|"team";
               status: "done" | "skipped" | "todo" }>
```

Labels, details and icons come from `src/shared/setup-steps.ts`. Completion
flags are computed server-side; the frontend counts, never recomputes.

### T9 — budget, daily mentions, engine status

Budget source: `GET /api/customer/usage` (already returned).

```
position: {
  monthUsd: number | null;
  monthlyCapUsd: number | null;     // null => no budget stored => LiquidGauge not rendered
  dailyCapUsd: number | null;
  todayUsd: number | null;
}
```

Daily mentions source: `brand_metrics_daily.prompts_mentioned` per
`(brand, date, engine)`, already stored. A read-only `dailyMentions` field on
`GET /api/customer/overview` is allowed:

```
dailyMentions: Array<{ date: string; mentioned: number | null }>  // oldest first, one row per day
```

Engine status source: `brand_metrics_daily.sov_state` per `(brand, date,
engine)` — `measured | measured_zero | not_assessed | failed`. Already stored. A
read-only field on the same route is allowed:

```
engines: Array<{ engine: string; days: Array<{ date: string; state: "measured"|"measured_zero"|"not_assessed"|"failed"|null }> }>
```

If either read field is not added, the corresponding card is **Skipped** and
listed in the report; the frontend does not derive it from a different table.

## Not covered by the locked list — left as is

- Any chart that is a ring, gauge or area trend: not chosen, so untouched.
- Shades, accents and the Edge / Pill shapes: open, switchable, not decided.
- Copy changes: none. Every conversion keeps the existing sentence.
