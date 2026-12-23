import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  RUN_OUTCOMES,
  RUN_OUTCOME_LIST,
  RUNNERS,
  closeScanRun,
  describeRun,
  heartbeatScanRun,
  normalizeRun,
  openScanRun,
} from "./scanRuns.js";

/**
 * R1.2.3 — the parts of the scan_runs ledger that can be proven WITHOUT a
 * database.
 *
 * WHAT THIS FILE DOES NOT PROVE, SAID PLAINLY: it does not prove the migration.
 * "The table, its indexes and its three functions exist in Postgres, the
 * open/close constraint holds, and a second close is refused" are facts about a
 * database, and a fake client has no constraints — it would agree with a
 * correct migration and with no migration at all. Those live in
 * `src/server/scanRunsLive.test.mjs`, run against a real Postgres, and announce
 * themselves loudly when they are skipped.
 *
 * What IS proven here: the not-measured-vs-zero distinction that standing rule
 * 5 turns on, the refusals, the preserved error envelope, and that the outcome
 * vocabulary matches the table's CHECK. (The probe fleet that also wrote this
 * ledger was removed on 20 December 2026; its tests went with it.)
 *
 * Everything is BEHAVIOURAL: every assertion below calls the function.
 */

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** A scan_runs row exactly as migration 011's functions return one. */
function row(over = {}) {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    runner: "probe-fleet",
    phase: "probe_batch",
    worker_id: "fleet-1",
    scan_job_id: null,
    batch_id: null,
    brand: null,
    outcome: null,
    reason: null,
    probes_attempted: null,
    probes_succeeded: null,
    errors_recovered: null,
    error: null,
    detail: null,
    started_at: "2026-09-03T06:00:00.000Z",
    heartbeat_at: "2026-09-03T06:00:00.000Z",
    ended_at: null,
    created_at: "2026-09-03T06:00:00.000Z",
    ...over,
  };
}

/** A minimal Supabase-shaped double. Records every call; never touches a network. */
function fakeClient(rpc = {}) {
  const calls = [];
  return {
    calls,
    async rpc(name, args) {
      calls.push({ name, args });
      const handler = rpc[name];
      if (!handler) throw new Error(`fakeClient: no stub for rpc ${name}`);
      return handler(args);
    },
  };
}

// ---------------------------------------------------------------------------
// Refusals — an unrecorded run must never look like a run that went fine
// ---------------------------------------------------------------------------

test("openScanRun — no client is a refusal, not a silently skipped ledger write", async () => {
  await assert.rejects(
    () => openScanRun({ runner: RUNNERS.FLEET, phase: "probe_batch" }, { client: null }),
    /unrecorded run and a run that\s+never happened look identical/
  );
});

test("openScanRun — a run with no runner or no phase is refused before it is written", async () => {
  const client = fakeClient({ open_scan_run: () => ({ data: row(), error: null }) });
  await assert.rejects(() => openScanRun({ phase: "probing" }, { client }), /runner is required/);
  await assert.rejects(() => openScanRun({ runner: "scan-chunk" }, { client }), /phase is required/);
  assert.equal(client.calls.length, 0, "neither may reach the database");
});

test("openScanRun — a database error keeps its envelope; it never returns { error } (rule 2)", async () => {
  const client = fakeClient({
    open_scan_run: () => ({
      data: null,
      error: { message: "boom", code: "42883", details: "function open_scan_run does not exist", hint: "apply 011" },
    }),
  });
  await assert.rejects(
    () => openScanRun({ runner: RUNNERS.FLEET, phase: "idle" }, { client }),
    (err) => {
      assert.equal(err.code, "42883");
      assert.match(err.message, /function open_scan_run does not exist/);
      assert.match(err.message, /hint: apply 011/);
      assert.ok(err.cause, "the original error survives as `cause`");
      return true;
    }
  );
});

test("closeScanRun — an outcome outside the closed vocabulary never reaches the database", async () => {
  const client = fakeClient({ close_scan_run: () => ({ data: row(), error: null }) });
  await assert.rejects(
    () => closeScanRun({ runId: "r1", outcome: "done" }, { client }),
    /"done" is not a run outcome/
  );
  assert.equal(client.calls.length, 0);
});

test("closeScanRun — a non-success with no reason is refused: the discarded reason is the point", async () => {
  const client = fakeClient({ close_scan_run: () => ({ data: row(), error: null }) });
  for (const outcome of [RUN_OUTCOMES.FAILED, RUN_OUTCOMES.SKIPPED, RUN_OUTCOMES.NOOP, RUN_OUTCOMES.REAPED]) {
    await assert.rejects(
      () => closeScanRun({ runId: "r1", outcome }, { client }),
      /requires a reason/,
      `${outcome} must not be storable without a reason`
    );
  }
  assert.equal(client.calls.length, 0);
  // 'succeeded' is the one outcome that explains itself.
  await closeScanRun({ runId: "r1", outcome: RUN_OUTCOMES.SUCCEEDED }, { client });
  assert.equal(client.calls.length, 1);
});

test("heartbeatScanRun — a heartbeat that cannot confirm the run is open is refused", async () => {
  const client = fakeClient({ heartbeat_scan_run: () => ({ data: { run_id: "r1" }, error: null }) });
  await assert.rejects(
    () => heartbeatScanRun({ runId: "r1" }, { client }),
    /did not report itself open/
  );
});

// ---------------------------------------------------------------------------
// Not measured is not zero (standing rule 5), in both directions
// ---------------------------------------------------------------------------

test("closeScanRun — an omitted counter is written as NULL, and a measured zero as 0", async () => {
  const client = fakeClient({ close_scan_run: (args) => ({ data: row({ outcome: "succeeded", ended_at: "x" }), error: null, args }) });

  await closeScanRun({ runId: "r1", outcome: RUN_OUTCOMES.SUCCEEDED }, { client });
  assert.equal(client.calls[0].args.p_probes_attempted, null, "omitted means NOT MEASURED");
  assert.equal(client.calls[0].args.p_probes_succeeded, null);
  assert.equal(client.calls[0].args.p_errors_recovered, null);

  await closeScanRun(
    { runId: "r1", outcome: RUN_OUTCOMES.NOOP, reason: "queue_empty", probesAttempted: 0, probesSucceeded: 0, errorsRecovered: 0 },
    { client }
  );
  assert.equal(client.calls[1].args.p_probes_attempted, 0, "a measured zero is a 0, and must stay one");
  assert.equal(client.calls[1].args.p_probes_succeeded, 0);
  assert.equal(client.calls[1].args.p_errors_recovered, 0);
});

test("closeScanRun — a broken counter is refused, never degraded into 'not measured'", async () => {
  const client = fakeClient({ close_scan_run: () => ({ data: row({ outcome: "succeeded", ended_at: "x" }), error: null }) });
  for (const bad of [Number.NaN, "3", 1.5, -1]) {
    await assert.rejects(
      () => closeScanRun({ runId: "r1", outcome: RUN_OUTCOMES.SUCCEEDED, probesAttempted: bad }, { client }),
      /probesAttempted must be a non-negative integer or null/,
      `${JSON.stringify(bad)} must not be silently stored as NULL`
    );
  }
  assert.equal(client.calls.length, 0);
});

test("normalizeRun — absent counters come back null, never 0", () => {
  const run = normalizeRun(row({ outcome: "succeeded", ended_at: "2026-09-03T06:05:00.000Z", reason: null }));
  assert.equal(run.probesAttempted, null);
  assert.equal(run.probesSucceeded, null);
  assert.equal(run.errorsRecovered, null);
  assert.equal(run.open, false);

  const measured = normalizeRun(
    row({ outcome: "noop", reason: "queue_empty", ended_at: "z", probes_attempted: 0, probes_succeeded: 0, errors_recovered: 0 })
  );
  assert.equal(measured.probesAttempted, 0, "a measured zero survives the read as 0");
});

test("describeRun — a measured zero and an unmeasured count print different sentences", () => {
  const notMeasured = describeRun(normalizeRun(row({ outcome: "succeeded", ended_at: "z" })));
  const measuredZero = describeRun(
    normalizeRun(row({ outcome: "noop", reason: "queue_empty", ended_at: "z", probes_attempted: 0, probes_succeeded: 0, errors_recovered: 0 }))
  );
  assert.notEqual(notMeasured, measuredZero);
  assert.match(notMeasured, /probes not measured/);
  assert.match(notMeasured, /errors recovered not measured/);
  assert.match(measuredZero, /probes 0\/0/);
  assert.doesNotMatch(notMeasured, /probes 0/, "an unmeasured run must never print a zero");
});

test("normalizeRun — a half-closed row is refused, not read as a finished one", () => {
  assert.throws(
    () => normalizeRun(row({ ended_at: "2026-09-03T06:05:00.000Z" })),
    /half-closed/,
    "ended with no outcome looks finished and says nothing about how"
  );
  assert.throws(() => normalizeRun(row({ outcome: "succeeded" })), /half-closed/);
  assert.throws(() => normalizeRun(null), /the ledger returned no row/);
  assert.throws(() => normalizeRun({ runner: "x" }), /the ledger returned no row/);
});

// ---------------------------------------------------------------------------
// The outcome vocabulary and the table CHECK
// ---------------------------------------------------------------------------

test("GUARD — the outcome vocabulary in the app and in the table's CHECK is one list", async () => {
  const sql = await readFile(path.join(REPO, "supabase/migrations/011_scan_runs.sql"), "utf8");
  const check = sql.match(/CONSTRAINT scan_runs_outcome_chk[\s\S]*?\)\),/);
  assert.ok(check, "011 must constrain the outcome column");
  for (const outcome of RUN_OUTCOME_LIST) {
    assert.ok(
      check[0].includes(`'${outcome}'`),
      `the table CHECK must accept ${outcome}; a vocabulary the database does not know is not closed`
    );
  }
  const inCheck = [...check[0].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
  assert.deepEqual(inCheck.sort(), [...RUN_OUTCOME_LIST].sort(), "nothing beyond the vocabulary may be storable");
});

// ---------------------------------------------------------------------------
// The migration
// ---------------------------------------------------------------------------

test("GUARD — 011 is purely additive: it alters and drops nothing that already existed", async () => {
  const sql = await readFile(path.join(REPO, "supabase/migrations/011_scan_runs.sql"), "utf8");
  const statements = sql
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n");

  assert.match(statements, /CREATE TABLE IF NOT EXISTS scan_runs/);
  assert.doesNotMatch(statements, /DROP\s/i, "a migration that drops is not additive");

  // The only ALTER permitted is the one that turns RLS on for the table this
  // migration itself creates. Anything else would be touching live customer data.
  const alters = [...statements.matchAll(/ALTER TABLE\s+(\w+)/gi)].map((m) => m[1]);
  assert.deepEqual([...new Set(alters)], ["scan_runs"]);
});

test("GUARD — the counters have no DEFAULT 0: the schema itself must express 'not measured'", async () => {
  const sql = await readFile(path.join(REPO, "supabase/migrations/011_scan_runs.sql"), "utf8");
  for (const col of ["probes_attempted", "probes_succeeded", "errors_recovered"]) {
    const line = sql.split("\n").find((l) => l.trim().startsWith(col));
    assert.ok(line, `${col} must exist`);
    assert.doesNotMatch(
      line,
      /DEFAULT/i,
      `${col} must have no default: a column that cannot say "unknown" forces every reader above it to report a confident zero`
    );
  }
});

test("GUARD — the open/closed pairing is enforced by the database, not by callers being careful", async () => {
  const sql = await readFile(path.join(REPO, "supabase/migrations/011_scan_runs.sql"), "utf8");
  assert.match(
    sql,
    /CHECK \(\(outcome IS NULL\) = \(ended_at IS NULL\)\)/,
    "without this a run can be ended with no outcome, which every reader rounds up to success"
  );
  assert.match(sql, /scan_runs_reason_chk/, "a non-success must be unable to omit its reason");
  // The three functions, by name: a table whose functions are missing is the
  // exact shape 009 shipped in.
  for (const fn of ["open_scan_run", "heartbeat_scan_run", "close_scan_run"]) {
    assert.match(sql, new RegExp(`CREATE OR REPLACE FUNCTION ${fn}`), `${fn} is part of the migration`);
  }
});

test("GUARD — the live ledger test announces itself when it does NOT run", async () => {
  const src = await readFile(path.join(REPO, "src/server/scanRunsLive.test.mjs"), "utf8");
  assert.match(src, /liveDbGate\.js/, "it must use the shared gate, not a second one");
  assert.match(src, /notRunBanner/, "a silent skip would turn a green suite into a claim nobody checked");
  assert.match(src, /skip: GATE\.reason/, "every gated case must carry its reason");
  // R3.2.4: using the shared gate is not enough — it has to be the ARMED one.
  // This file used to enforce only the first half, and the live files were
  // guarded solely because their authors also remembered to install the write
  // guard by hand. src/server/liveWriteGuard.test.mjs enforces this over the whole
  // tree; the assertion is repeated here because THIS is the file that says
  // what the live ledger test must look like.
  assert.match(
    src,
    /\barmedLiveDbGate\s*\(/,
    "it must open the gate through armedLiveDbGate, which installs the default-deny write guard before " +
      "it reports the gate open — an unguarded live test that forgets one stub writes to production"
  );
  assert.doesNotMatch(
    src,
    /\bliveDbGate\s*\(\s*(?:process\.env\s*)?\)/,
    "the bare gate reads the real environment without arming anything"
  );
});
