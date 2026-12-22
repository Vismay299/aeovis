#!/usr/bin/env node
/**
 * F30 database harness — plans, credits and billing (185–188).
 *
 * Covers: grant idempotency, hold allocation order, insufficient credits, hold
 * idempotency, settle partial debit/release, expired-bucket returns, adjust,
 * expire_credits, included scans, settle_subject_holds, owner-membership trigger
 * and lazy attachment, slot states, subscription charges, order fulfilment,
 * monthly grants, account spend, RLS and function grants.
 *
 * Requires a disposable loopback PostgreSQL database. Never production:
 * loopback host, _qa/_uat database name, no DATABASE_URL.
 *
 * Usage:
 *   PGHOST=127.0.0.1 PGPORT=55432 PGDATABASE=f30_qa node scripts/qa/check-f30-db.mjs --fresh
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

if (
  !["127.0.0.1", "localhost", "::1"].includes(process.env.PGHOST) ||
  !/(?:_qa|_uat)$/.test(process.env.PGDATABASE || "") ||
  process.env.DATABASE_URL
) {
  throw Error("Explicit loopback QA database required; DATABASE_URL refused");
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const MIGRATIONS = path.join(ROOT, "supabase/migrations");
const F30_MIGRATIONS = [
  "185_f30_billing_core.sql",
  "186_f30_credits.sql",
  "187_f30_lifecycle.sql",
  "188_f30_float_and_email.sql",
];
const FRESH = process.argv.includes("--fresh");
const pool = new pg.Pool({ max: 8 });
const id = () => crypto.randomUUID();
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), "utf8");

const F30_TABLES = [
  "billing_accounts",
  "billing_account_workspaces",
  "billing_provider_plans",
  "billing_subscriptions",
  "billing_orders",
  "billing_payments",
  "billing_webhook_events",
  "billing_controls",
  "credit_buckets",
  "credit_holds",
  "credit_ledger",
  "billing_included_scans",
  "provider_balance_snapshots",
  "billing_alerts",
];

const F30_FUNCTIONS = [
  "billing_grant_credits(uuid, text, integer, text, timestamptz, timestamptz, text)",
  "billing_adjust_credits(uuid, integer, text, text)",
  "billing_hold_credits(uuid, text, text, integer, text, text, text, integer)",
  "billing_attach_hold(uuid, text, text)",
  "billing_settle_hold(uuid, integer, text)",
  "billing_claim_included_scan(text, uuid, date, boolean)",
  "billing_unclaim_included_scan(uuid)",
  "billing_settle_subject_holds(integer)",
  "billing_expire_credits(timestamptz)",
  "billing_account_balance(uuid)",
  "billing_set_slot_states(uuid)",
  "billing_attach_workspace(text, uuid)",
  "billing_on_owner_membership()",
  "billing_account_for_brand(text)",
  "billing_choose_active_brands(uuid, text[])",
  "billing_apply_subscription_charge(text, text, bigint, bigint, text, text, timestamptz, timestamptz)",
  "billing_apply_order_paid(uuid, text, text)",
  "billing_apply_renewal_locked(uuid, timestamptz)",
  "billing_apply_due_renewals(timestamptz)",
  "billing_monthly_grants(timestamptz)",
  "billing_account_spend(timestamptz)",
];

async function freshDatabase() {
  const bootstrap = read("tests/supabase-bootstrap.sql");
  const roleStatements = [...bootstrap.matchAll(/^CREATE ROLE [^;]+;$/gm)].map((m) => m[0]);
  const rest = bootstrap.replace(/^CREATE ROLE [^;]+;$/gm, "");
  for (const statement of roleStatements) {
    try {
      await pool.query(statement);
    } catch (error) {
      if (error.code !== "42710") throw error;
    }
  }
  await pool.query("drop schema if exists auth cascade");
  await pool.query("drop schema if exists storage cascade");
  await pool.query("drop schema if exists public cascade");
  await pool.query("create schema public");
  await pool.query(rest);
  const files = fs.readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
  for (const file of F30_MIGRATIONS) assert.ok(files.includes(file), `${file} must be on disk`);
  for (const file of files) {
    try {
      await pool.query(read("supabase/migrations", file));
    } catch (error) {
      throw new Error(`migration ${file} failed: ${error.message}`);
    }
  }
  console.log(`fresh: applied ${files.length} migrations in lexical order`);
}

async function applyF30() {
  for (const file of F30_MIGRATIONS) {
    await pool.query(read("supabase/migrations", file));
  }
}

async function test(name, fn) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await fn(client);
    await client.query("ROLLBACK");
    console.log("PASS " + name);
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      /* the test failure is the one to report */
    }
    throw error;
  } finally {
    client.release();
  }
}

const q = (client, text, values = []) => client.query(text, values);

async function rpc(client, name, args = {}) {
  const keys = Object.keys(args);
  const placeholders = keys.map((key, i) => `${key} => $${i + 1}`).join(", ");
  const { rows } = await client.query(
    `SELECT public.${name}(${placeholders}) AS result`,
    keys.map((key) => args[key] ?? null),
  );
  return rows[0].result;
}

async function rpcRows(client, name, args = {}) {
  const keys = Object.keys(args);
  const placeholders = keys.map((key, i) => `${key} => $${i + 1}`).join(", ");
  const { rows } = await client.query(
    `SELECT * FROM public.${name}(${placeholders})`,
    keys.map((key) => args[key] ?? null),
  );
  return rows;
}

const atHours = (hours) => new Date(Date.now() + hours * 3600 * 1000).toISOString();

async function createUser(client, label = "user") {
  const userId = id();
  await q(
    client,
    "INSERT INTO auth.users(id, email, email_confirmed_at) VALUES($1, $2, now())",
    [userId, `qa-f30-${label}-${userId}@example.test`],
  );
  return userId;
}

async function createBrand(client, ownerUserId = null) {
  const brandKey = `qa-f30-${id()}.example`;
  await q(
    client,
    "INSERT INTO public.customer_brands(brand_key, display_name, website, website_host) VALUES($1,$2,$3,$4)",
    [brandKey, `F30 QA ${brandKey.slice(-8)}`, `https://${brandKey}`, brandKey],
  );
  if (ownerUserId) {
    await q(
      client,
      "INSERT INTO public.customer_brand_memberships(user_id, brand_key, role) VALUES($1,$2,'owner')",
      [ownerUserId, brandKey],
    );
  }
  return brandKey;
}

async function createAccount(client, label = "account") {
  const userId = await createUser(client, label);
  const brandKey = await createBrand(client, userId);
  const { rows } = await q(
    client,
    "SELECT id FROM public.billing_accounts WHERE owner_user_id = $1",
    [userId],
  );
  assert.equal(rows.length, 1, "owner membership trigger must create exactly one billing account");
  return { userId, brandKey, accountId: rows[0].id };
}

async function grant(client, accountId, source, credits, ref, expiresAt, periodStart = null, note = null) {
  return rpc(client, "billing_grant_credits", {
    p_account: accountId,
    p_source: source,
    p_credits: credits,
    p_ref: ref,
    p_expires_at: expiresAt,
    p_period_start: periodStart,
    p_note: note,
  });
}

async function hold(client, accountId, brandKey, credits, key, opts = {}) {
  return rpc(client, "billing_hold_credits", {
    p_account: accountId,
    p_brand: brandKey,
    p_action: opts.action ?? "test.action",
    p_credits: credits,
    p_idempotency: key,
    p_subject_kind: opts.subjectKind ?? null,
    p_subject_id: opts.subjectId ?? null,
    p_orphan_seconds: opts.orphanSeconds ?? 1800,
  });
}

async function settle(client, holdId, used, reason = null) {
  return rpc(client, "billing_settle_hold", {
    p_hold: holdId,
    p_credits_used: used,
    p_reason: reason,
  });
}

async function balance(client, accountId) {
  return rpc(client, "billing_account_balance", { p_account: accountId });
}

async function ledger(client, accountId, kind = null) {
  const { rows } = await q(
    client,
    `SELECT * FROM public.credit_ledger
      WHERE account_id = $1 ${kind ? "AND kind = $2" : ""}
      ORDER BY id`,
    kind ? [accountId, kind] : [accountId],
  );
  return rows;
}

async function makeScanJob(client, brandKey, status = "complete") {
  const jobId = id();
  await q(
    client,
    "INSERT INTO public.scan_jobs(id, brand, brand_key, status) VALUES($1,$2,$2,$3)",
    [jobId, brandKey, status],
  );
  return jobId;
}

async function makeObservation(client, jobId, state, suffix) {
  const obsId = `f30-${id()}-${suffix}`;
  await q(
    client,
    `INSERT INTO public.probe_observations
       (id, job_id, purpose, engine, query, context, config_version, circuit_key, state, deadline_at)
     VALUES($1,$2,'scan','chatgpt',$3,'{}'::jsonb,'f30-qa','f30-ck-' || $4,$5,now() + interval '1 hour')`,
    [obsId, jobId, `q-${suffix}-${id()}`, suffix, state],
  );
  return obsId;
}

async function expectRejects(client, fn, regex) {
  await q(client, "SAVEPOINT reject_sp");
  try {
    await assert.rejects(fn, regex);
  } finally {
    await q(client, "ROLLBACK TO SAVEPOINT reject_sp");
  }
}

async function expectDenied(client, role, sqlText) {
  await q(client, "SAVEPOINT deny_sp");
  try {
    await q(client, `SET LOCAL ROLE ${role}`);
    try {
      const res = await q(client, sqlText);
      return { denied: false, rowCount: res.rowCount };
    } catch (error) {
      assert.equal(
        error.code,
        "42501",
        `expected insufficient_privilege for ${role}, got ${error.code}: ${error.message}`,
      );
      return { denied: true };
    }
  } finally {
    await q(client, "ROLLBACK TO SAVEPOINT deny_sp");
  }
}

if (FRESH) await freshDatabase();
await applyF30();

await test("grant idempotency", async (client) => {
  const { accountId } = await createAccount(client);
  const expires = atHours(24 * 30);
  const first = await grant(client, accountId, "plan", 500, "ref-1", expires, null, "first grant");
  assert.equal(first.created, true);
  assert.match(first.bucket_id, /^[0-9a-f-]{36}$/);
  const second = await grant(client, accountId, "plan", 999, "ref-1", expires, null, "ignored");
  assert.equal(second.created, false);
  assert.equal(second.bucket_id, first.bucket_id);
  const { rows } = await q(
    client,
    "SELECT granted, remaining FROM public.credit_buckets WHERE id = $1",
    [first.bucket_id],
  );
  assert.equal(rows[0].granted, 500);
  assert.equal(rows[0].remaining, 500);
  const grants = await ledger(client, accountId, "grant");
  assert.equal(grants.length, 1);
  assert.equal(grants[0].credits, 500);
  assert.equal(grants[0].available_delta, 500);
  assert.equal((await balance(client, accountId)).available, 500);
  await expectRejects(
    client,
    () => grant(client, accountId, "plan", 0, "ref-zero", expires),
    /credits must be positive/,
  );
});

await test("hold allocation order and balance", async (client) => {
  const { accountId, brandKey } = await createAccount(client);
  const topup = await grant(client, accountId, "topup", 100, "t", atHours(24));
  const planA = await grant(client, accountId, "plan", 100, "a", atHours(24 * 10));
  const planB = await grant(client, accountId, "plan", 100, "b", atHours(24 * 5));
  const adjust = await grant(client, accountId, "adjustment", 100, "c", atHours(24 * 3));
  const result = await hold(client, accountId, brandKey, 250, "alloc-1");
  assert.equal(result.granted, true);
  assert.equal(result.existing, false);
  assert.equal(result.available, 150);
  const { rows: holds } = await q(
    client,
    "SELECT allocations FROM public.credit_holds WHERE id = $1",
    [result.hold_id],
  );
  assert.deepEqual(holds[0].allocations, [
    { bucket_id: adjust.bucket_id, credits: 100 },
    { bucket_id: planB.bucket_id, credits: 100 },
    { bucket_id: planA.bucket_id, credits: 50 },
  ]);
  const { rows: buckets } = await q(
    client,
    "SELECT id, remaining FROM public.credit_buckets WHERE account_id = $1",
    [accountId],
  );
  const remaining = Object.fromEntries(buckets.map((row) => [row.id, row.remaining]));
  assert.equal(remaining[adjust.bucket_id], 0);
  assert.equal(remaining[planB.bucket_id], 0);
  assert.equal(remaining[planA.bucket_id], 50);
  assert.equal(remaining[topup.bucket_id], 100);
  const bal = await balance(client, accountId);
  assert.equal(bal.available, 150);
  assert.equal(bal.held, 250);
  assert.equal(bal.plan_remaining, 50);
  assert.equal(bal.topup_remaining, 100);
  assert.ok(bal.next_expiry, "next expiry must be reported");
  const holdRows = await ledger(client, accountId, "hold");
  assert.equal(holdRows.length, 1);
  assert.equal(holdRows[0].credits, 250);
  assert.equal(holdRows[0].available_delta, -250);
});

await test("hold idempotency", async (client) => {
  const { accountId, brandKey } = await createAccount(client);
  await grant(client, accountId, "plan", 100, "idem-grant", atHours(48));
  const first = await hold(client, accountId, brandKey, 40, "idem-key");
  assert.equal(first.granted, true);
  assert.equal(first.existing, false);
  const again = await hold(client, accountId, brandKey, 40, "idem-key");
  assert.equal(again.granted, true);
  assert.equal(again.existing, true);
  assert.equal(again.hold_id, first.hold_id);
  assert.equal(again.available, 60);
  const { rows: holdCount } = await q(
    client,
    "SELECT count(*)::int AS n FROM public.credit_holds WHERE account_id = $1",
    [accountId],
  );
  assert.equal(holdCount[0].n, 1);
  assert.equal((await ledger(client, accountId, "hold")).length, 1);
  assert.equal((await balance(client, accountId)).available, 60);
  await settle(client, first.hold_id, 10);
  const closed = await hold(client, accountId, brandKey, 40, "idem-key");
  assert.equal(closed.granted, false);
  assert.equal(closed.existing, true);
  assert.equal(closed.hold_id, first.hold_id);
  assert.equal(closed.available, 90);
});

await test("hold idempotency mismatch refuses different credits", async (client) => {
  const { accountId, brandKey } = await createAccount(client);
  await grant(client, accountId, "plan", 500, "idem-mismatch-grant", atHours(48));
  const first = await hold(client, accountId, brandKey, 30, "idem-mismatch");
  assert.equal(first.granted, true);
  assert.equal(first.existing, false);
  assert.equal(first.available, 470);
  const mismatch = await hold(client, accountId, brandKey, 200, "idem-mismatch");
  assert.equal(mismatch.granted, false);
  assert.equal(mismatch.existing, true);
  assert.equal(mismatch.hold_id, first.hold_id);
  assert.equal(mismatch.reason, "idempotency_mismatch");
  assert.equal(mismatch.available, 470);
  const { rows } = await q(
    client,
    "SELECT credits, status FROM public.credit_holds WHERE id = $1",
    [first.hold_id],
  );
  assert.equal(rows[0].credits, 30);
  assert.equal(rows[0].status, "held");
  const { rows: buckets } = await q(
    client,
    "SELECT remaining FROM public.credit_buckets WHERE account_id = $1",
    [accountId],
  );
  assert.equal(buckets[0].remaining, 470, "a mismatched retry must not touch buckets");
  assert.equal((await ledger(client, accountId, "hold")).length, 1);
  const same = await hold(client, accountId, brandKey, 30, "idem-mismatch");
  assert.equal(same.granted, true);
  assert.equal(same.existing, true);
  assert.equal(same.hold_id, first.hold_id);
});

await test("insufficient credits", async (client) => {
  const { accountId, brandKey } = await createAccount(client);
  await grant(client, accountId, "plan", 50, "small", atHours(48));
  const refused = await hold(client, accountId, brandKey, 51, "too-much");
  assert.equal(refused.granted, false);
  assert.equal(refused.existing, false);
  assert.equal(refused.hold_id, null);
  assert.equal(refused.reason, "insufficient_credits");
  assert.equal(refused.available, 50);
  const { rows } = await q(
    client,
    "SELECT count(*)::int AS n FROM public.credit_holds WHERE account_id = $1",
    [accountId],
  );
  assert.equal(rows[0].n, 0);
  assert.equal((await ledger(client, accountId, "hold")).length, 0);
  assert.equal((await balance(client, accountId)).available, 50);
  const empty = await createAccount(client, "empty");
  const zero = await hold(client, empty.accountId, empty.brandKey, 1, "zero");
  assert.equal(zero.granted, false);
  assert.equal(zero.available, 0);
});

await test("settle partial debit and release", async (client) => {
  const { accountId, brandKey } = await createAccount(client);
  const plan = await grant(client, accountId, "plan", 100, "plan", atHours(24 * 10));
  const topup = await grant(client, accountId, "topup", 100, "topup", atHours(24));
  const held = await hold(client, accountId, brandKey, 150, "partial");
  assert.equal(held.granted, true);
  const settled = await settle(client, held.hold_id, 60, "partial use");
  assert.equal(settled.status, "debited");
  assert.equal(settled.debited, 60);
  assert.equal(settled.released, 90);
  const { rows: buckets } = await q(
    client,
    "SELECT id, remaining FROM public.credit_buckets WHERE account_id = $1",
    [accountId],
  );
  const remaining = Object.fromEntries(buckets.map((row) => [row.id, row.remaining]));
  assert.equal(remaining[plan.bucket_id], 40);
  assert.equal(remaining[topup.bucket_id], 100);
  const debits = await ledger(client, accountId, "debit");
  assert.equal(debits.length, 1);
  assert.equal(debits[0].credits, 60);
  assert.equal(debits[0].available_delta, 0);
  assert.equal(debits[0].action, "test.action");
  const releases = await ledger(client, accountId, "release");
  assert.equal(releases.length, 2);
  assert.deepEqual(
    releases.map((row) => [row.bucket_id, row.credits, row.available_delta]),
    [
      [topup.bucket_id, 50, 50],
      [plan.bucket_id, 40, 40],
    ],
  );
  assert.equal((await balance(client, accountId)).available, 140);
  assert.equal((await balance(client, accountId)).held, 0);
  const again = await settle(client, held.hold_id, 60, "partial use");
  assert.equal(again.status, "debited");
  assert.equal(again.debited, 60);
  assert.equal(again.released, 90);
  assert.equal((await ledger(client, accountId, "debit")).length, 1);
  const { rows: holdRow } = await q(
    client,
    "SELECT status, debited_credits, reason, closed_at FROM public.credit_holds WHERE id = $1",
    [held.hold_id],
  );
  assert.equal(holdRow[0].status, "debited");
  assert.equal(holdRow[0].debited_credits, 60);
  assert.equal(holdRow[0].reason, "partial use");
  assert.ok(holdRow[0].closed_at);
});

await test("settle clamps overuse and releases at zero", async (client) => {
  const { accountId, brandKey } = await createAccount(client);
  await grant(client, accountId, "plan", 100, "plan", atHours(48));
  const h1 = await hold(client, accountId, brandKey, 30, "clamp");
  const s1 = await settle(client, h1.hold_id, 999);
  assert.equal(s1.status, "debited");
  assert.equal(s1.debited, 30);
  assert.equal(s1.released, 0);
  const h2 = await hold(client, accountId, brandKey, 20, "release");
  const s2 = await settle(client, h2.hold_id, 0, "not needed");
  assert.equal(s2.status, "released");
  assert.equal(s2.debited, 0);
  assert.equal(s2.released, 20);
  assert.equal((await balance(client, accountId)).available, 70);
});

await test("release into an expired bucket expires", async (client) => {
  const { accountId, brandKey } = await createAccount(client);
  const plan = await grant(client, accountId, "plan", 100, "plan", atHours(24 * 10));
  const topup = await grant(client, accountId, "topup", 100, "topup", atHours(24));
  const held = await hold(client, accountId, brandKey, 150, "expired-return");
  await q(
    client,
    "UPDATE public.credit_buckets SET expires_at = now() - interval '1 hour' WHERE id = $1",
    [topup.bucket_id],
  );
  const settled = await settle(client, held.hold_id, 100);
  assert.equal(settled.status, "debited");
  assert.equal(settled.debited, 100);
  assert.equal(settled.released, 50);
  const releases = await ledger(client, accountId, "release");
  const expiries = await ledger(client, accountId, "expire");
  assert.equal(releases.length, 1);
  assert.equal(releases[0].bucket_id, topup.bucket_id);
  assert.equal(releases[0].credits, 50);
  assert.equal(releases[0].available_delta, 50);
  assert.equal(expiries.length, 1);
  assert.equal(expiries[0].bucket_id, topup.bucket_id);
  assert.equal(expiries[0].credits, 50);
  assert.equal(expiries[0].available_delta, -50);
  const { rows } = await q(
    client,
    "SELECT remaining FROM public.credit_buckets WHERE id = $1",
    [topup.bucket_id],
  );
  assert.equal(rows[0].remaining, 50);
  assert.equal((await balance(client, accountId)).available, 0);
  const { rows: planRow } = await q(
    client,
    "SELECT remaining FROM public.credit_buckets WHERE id = $1",
    [plan.bucket_id],
  );
  assert.equal(planRow[0].remaining, 0);
});

await test("adjust credits", async (client) => {
  const { accountId } = await createAccount(client);
  const added = await rpc(client, "billing_adjust_credits", {
    p_account: accountId,
    p_delta: 250,
    p_note: "operator goodwill grant",
    p_ref: "adj-1",
  });
  assert.equal(added.available, 250);
  const { rows: bucketRows } = await q(
    client,
    `SELECT granted, remaining, source,
            (expires_at > now() + interval '11 months') AS long_lived
       FROM public.credit_buckets WHERE account_id = $1`,
    [accountId],
  );
  assert.equal(bucketRows.length, 1);
  assert.equal(bucketRows[0].source, "adjustment");
  assert.equal(bucketRows[0].granted, 250);
  assert.equal(bucketRows[0].remaining, 250);
  assert.equal(bucketRows[0].long_lived, true);
  const repeat = await rpc(client, "billing_adjust_credits", {
    p_account: accountId,
    p_delta: 250,
    p_note: "operator goodwill grant",
    p_ref: "adj-1",
  });
  assert.equal(repeat.available, 250);
  assert.equal((await ledger(client, accountId, "adjust")).length, 1);
  const adjustRows = await ledger(client, accountId, "adjust");
  assert.equal(adjustRows[0].credits, 250);
  assert.equal(adjustRows[0].available_delta, 250);
  await expectRejects(
    client,
    () =>
      rpc(client, "billing_adjust_credits", {
        p_account: accountId,
        p_delta: 10,
        p_note: "abc",
        p_ref: "adj-short",
      }),
    /note must be at least 5 characters/,
  );
  await expectRejects(
    client,
    () =>
      rpc(client, "billing_adjust_credits", {
        p_account: accountId,
        p_delta: 0,
        p_note: "zero change",
        p_ref: "adj-zero",
      }),
    /delta must be non-zero/,
  );

  const second = await createAccount(client, "negative");
  const plan = await grant(client, second.accountId, "plan", 100, "plan", atHours(24 * 10));
  const topup = await grant(client, second.accountId, "topup", 100, "topup", atHours(24));
  const removed = await rpc(client, "billing_adjust_credits", {
    p_account: second.accountId,
    p_delta: -120,
    p_note: "operator correction",
    p_ref: "adj-2",
  });
  assert.equal(removed.available, 80);
  const { rows: after } = await q(
    client,
    "SELECT id, remaining FROM public.credit_buckets WHERE account_id = $1",
    [second.accountId],
  );
  const remaining = Object.fromEntries(after.map((row) => [row.id, row.remaining]));
  assert.equal(remaining[plan.bucket_id], 0);
  assert.equal(remaining[topup.bucket_id], 80);
  const floor = await rpc(client, "billing_adjust_credits", {
    p_account: second.accountId,
    p_delta: -1000,
    p_note: "remove everything",
    p_ref: "adj-3",
  });
  assert.equal(floor.available, 0);
  const { rows: zeroed } = await q(
    client,
    "SELECT remaining FROM public.credit_buckets WHERE id = $1",
    [topup.bucket_id],
  );
  assert.equal(zeroed[0].remaining, 0);
  const adjustRows2 = await ledger(client, second.accountId, "adjust");
  assert.deepEqual(
    adjustRows2.map((row) => [row.credits, row.available_delta]),
    [
      [120, -120],
      [80, -80],
    ],
  );
});

await test("expire credits", async (client) => {
  const { accountId } = await createAccount(client);
  await grant(client, accountId, "plan", 100, "plan-live", atHours(24 * 10));
  await grant(client, accountId, "topup", 50, "topup-past", atHours(-1));
  const bal = await balance(client, accountId);
  assert.equal(bal.available, 100);
  assert.equal(bal.topup_remaining, 0);
  const expired = await rpc(client, "billing_expire_credits", { p_now: new Date().toISOString() });
  assert.equal(expired, 1);
  const expiries = await ledger(client, accountId, "expire");
  assert.equal(expiries.length, 1);
  assert.equal(expiries[0].credits, 50);
  assert.equal(expiries[0].available_delta, -50);
  assert.equal(
    await rpc(client, "billing_expire_credits", { p_now: new Date().toISOString() }),
    0,
  );
  const later = await rpc(client, "billing_expire_credits", { p_now: atHours(24 * 11) });
  assert.equal(later, 1);
  assert.equal((await balance(client, accountId)).available, 0);
  assert.equal((await ledger(client, accountId, "expire")).length, 2);
});

await test("included scan claim weekly and trial", async (client) => {
  const weekly = await createAccount(client, "weekly");
  const week1 = "2026-01-05";
  const week2 = "2026-01-12";
  const job1 = id();
  const job2 = id();
  const job3 = id();
  const claimed = await rpc(client, "billing_claim_included_scan", {
    p_brand: weekly.brandKey,
    p_scan_job: job1,
    p_week_start: week1,
    p_trial: false,
  });
  assert.equal(claimed, true);
  const { rows: incRows } = await q(
    client,
    "SELECT account_id, kind FROM public.billing_included_scans WHERE scan_job_id = $1",
    [job1],
  );
  assert.equal(incRows[0].account_id, weekly.accountId);
  assert.equal(incRows[0].kind, "weekly");
  assert.equal(
    await rpc(client, "billing_claim_included_scan", {
      p_brand: weekly.brandKey,
      p_scan_job: job2,
      p_week_start: week1,
      p_trial: false,
    }),
    false,
    "second weekly claim in the same week must be refused",
  );
  assert.equal(
    await rpc(client, "billing_claim_included_scan", {
      p_brand: weekly.brandKey,
      p_scan_job: job3,
      p_week_start: week2,
      p_trial: false,
    }),
    true,
    "a new week must be claimable",
  );
  assert.equal(
    await rpc(client, "billing_claim_included_scan", {
      p_brand: weekly.brandKey,
      p_scan_job: job1,
      p_week_start: "2026-01-19",
      p_trial: false,
    }),
    false,
    "the same scan job cannot be claimed twice",
  );

  const trial = await createAccount(client, "trial");
  const job4 = id();
  const job5 = id();
  assert.equal(
    await rpc(client, "billing_claim_included_scan", {
      p_brand: trial.brandKey,
      p_scan_job: job4,
      p_week_start: "2026-02-02",
      p_trial: true,
    }),
    true,
  );
  const { rows: trialAccount } = await q(
    client,
    "SELECT trial_scan_used FROM public.billing_accounts WHERE id = $1",
    [trial.accountId],
  );
  assert.equal(trialAccount[0].trial_scan_used, true);
  const { rows: trialRow } = await q(
    client,
    "SELECT kind FROM public.billing_included_scans WHERE scan_job_id = $1",
    [job4],
  );
  assert.equal(trialRow[0].kind, "trial");
  const brand2 = await createBrand(client, trial.userId);
  assert.equal(
    await rpc(client, "billing_claim_included_scan", {
      p_brand: brand2,
      p_scan_job: job5,
      p_week_start: "2026-02-09",
      p_trial: true,
    }),
    false,
    "a trial account gets only one included scan",
  );
  const { rows: trialCount } = await q(
    client,
    "SELECT count(*)::int AS n FROM public.billing_included_scans WHERE account_id = $1 AND kind = 'trial'",
    [trial.accountId],
  );
  assert.equal(trialCount[0].n, 1);
});

await test("unclaim included scan gives the weekly and trial allowance back", async (client) => {
  const weekly = await createAccount(client, "unclaim-weekly");
  const jobA = id();
  const jobB = id();
  const week = "2026-03-02";
  assert.equal(
    await rpc(client, "billing_claim_included_scan", { p_brand: weekly.brandKey, p_scan_job: jobA, p_week_start: week, p_trial: false }),
    true,
  );
  assert.equal(await rpc(client, "billing_unclaim_included_scan", { p_scan_job: jobA }), true);
  assert.equal(await rpc(client, "billing_unclaim_included_scan", { p_scan_job: jobA }), false, "second unclaim is a no-op");
  assert.equal(
    await rpc(client, "billing_claim_included_scan", { p_brand: weekly.brandKey, p_scan_job: jobB, p_week_start: week, p_trial: false }),
    true,
    "the week's included scan can be claimed again after an unclaim",
  );

  const trial = await createAccount(client, "unclaim-trial");
  const jobC = id();
  assert.equal(
    await rpc(client, "billing_claim_included_scan", { p_brand: trial.brandKey, p_scan_job: jobC, p_week_start: week, p_trial: true }),
    true,
  );
  assert.equal(await rpc(client, "billing_unclaim_included_scan", { p_scan_job: jobC }), true);
  const { rows } = await q(client, "SELECT trial_scan_used FROM public.billing_accounts WHERE id = $1", [trial.accountId]);
  assert.equal(rows[0].trial_scan_used, false, "unclaiming the trial scan resets trial_scan_used");
});

await test("settle subject holds for job", async (client) => {
  const { accountId, brandKey } = await createAccount(client);
  await grant(client, accountId, "plan", 500, "plan", atHours(48));
  const insertJob = async (status) => {
    const { rows } = await q(
      client,
      `INSERT INTO public.jobs(brand_key, kind, status, finished_at)
       VALUES($1, 'billing.qa', $2, CASE WHEN $2 IN ('completed','partial','failed','cancelled') THEN now() END)
       RETURNING id`,
      [brandKey, status],
    );
    return rows[0].id;
  };
  const completedJob = await insertJob("completed");
  const failedJob = await insertJob("failed");
  const runningJob = await insertJob("running");
  const hCompleted = await hold(client, accountId, brandKey, 100, "job-completed", {
    subjectKind: "job",
    subjectId: completedJob,
  });
  const hFailed = await hold(client, accountId, brandKey, 40, "job-failed", {
    subjectKind: "job",
    subjectId: failedJob,
  });
  const hRunning = await hold(client, accountId, brandKey, 25, "job-running", {
    subjectKind: "job",
    subjectId: runningJob,
  });
  const first = await rpc(client, "billing_settle_subject_holds", { p_limit: 200 });
  assert.equal(first.debited, 1);
  assert.equal(first.released, 1);
  assert.equal(first.unclaimed, 0);
  const statusOf = async (holdId) => {
    const { rows } = await q(
      client,
      "SELECT status, debited_credits, reason FROM public.credit_holds WHERE id = $1",
      [holdId],
    );
    return rows[0];
  };
  assert.equal((await statusOf(hCompleted.hold_id)).status, "debited");
  assert.equal((await statusOf(hCompleted.hold_id)).debited_credits, 100);
  assert.equal((await statusOf(hFailed.hold_id)).status, "released");
  assert.equal((await statusOf(hFailed.hold_id)).reason, "failed");
  assert.equal((await statusOf(hRunning.hold_id)).status, "held");
  await q(client, "UPDATE public.jobs SET status = 'cancelled', finished_at = now() WHERE id = $1", [
    runningJob,
  ]);
  const second = await rpc(client, "billing_settle_subject_holds", { p_limit: 200 });
  assert.equal(second.debited, 0);
  assert.equal(second.released, 1);
  assert.equal((await statusOf(hRunning.hold_id)).status, "released");
  assert.equal((await statusOf(hRunning.hold_id)).reason, "cancelled");
  const third = await rpc(client, "billing_settle_subject_holds", { p_limit: 200 });
  assert.deepEqual(third, { debited: 0, released: 0, unclaimed: 0 });
});

await test("settle subject holds for scan_job proportional", async (client) => {
  const { accountId, brandKey } = await createAccount(client);
  await grant(client, accountId, "plan", 500, "plan", atHours(48));
  const completeJob = await makeScanJob(client, brandKey, "complete");
  const partialJob = await makeScanJob(client, brandKey, "failed");
  await makeObservation(client, partialJob, "answered", "1");
  await makeObservation(client, partialJob, "valid_no_aio", "2");
  await makeObservation(client, partialJob, "failed", "3");
  await makeObservation(client, partialJob, "pending", "4");
  const emptyJob = await makeScanJob(client, brandKey, "failed");
  const cancelledJob = await makeScanJob(client, brandKey, "cancelled");
  await makeObservation(client, cancelledJob, "answered", "5");
  await makeObservation(client, cancelledJob, "failed", "6");
  const hComplete = await hold(client, accountId, brandKey, 30, "scan-complete", {
    subjectKind: "scan_job",
    subjectId: completeJob,
  });
  const hPartial = await hold(client, accountId, brandKey, 101, "scan-partial", {
    subjectKind: "scan_job",
    subjectId: partialJob,
  });
  const hEmpty = await hold(client, accountId, brandKey, 20, "scan-empty", {
    subjectKind: "scan_job",
    subjectId: emptyJob,
  });
  const hCancelled = await hold(client, accountId, brandKey, 10, "scan-cancelled", {
    subjectKind: "scan_job",
    subjectId: cancelledJob,
  });
  const result = await rpc(client, "billing_settle_subject_holds", { p_limit: 200 });
  assert.equal(result.debited, 3);
  assert.equal(result.released, 1);
  const { rows } = await q(
    client,
    "SELECT id, status, debited_credits FROM public.credit_holds WHERE account_id = $1",
    [accountId],
  );
  const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
  assert.equal(byId[hComplete.hold_id].status, "debited");
  assert.equal(byId[hComplete.hold_id].debited_credits, 30);
  assert.equal(byId[hPartial.hold_id].status, "debited");
  assert.equal(byId[hPartial.hold_id].debited_credits, 50);
  assert.equal(byId[hEmpty.hold_id].status, "released");
  assert.equal(byId[hEmpty.hold_id].debited_credits, 0);
  assert.equal(byId[hCancelled.hold_id].status, "debited");
  assert.equal(byId[hCancelled.hold_id].debited_credits, 5);
  assert.equal((await balance(client, accountId)).available, 415);
});

await test("settle subject holds for explore, site_audit, rank_check_run and content_job", async (client) => {
  const { accountId, brandKey } = await createAccount(client);
  await grant(client, accountId, "plan", 500, "plan", atHours(48));
  const { rows: exploreRows } = await q(
    client,
    `INSERT INTO public.explore_runs(brand_key, prompt, prompt_hash, models, plan, quote, approved_max_usd, status)
     VALUES($1, 'prompt', repeat('a', 64), ARRAY['chatgpt'], '{}'::jsonb, '{}'::jsonb, 1, 'completed')
     RETURNING id`,
    [brandKey],
  );
  const { rows: exploreFailed } = await q(
    client,
    `INSERT INTO public.explore_runs(brand_key, prompt, prompt_hash, models, plan, quote, approved_max_usd, status)
     VALUES($1, 'prompt', repeat('b', 64), ARRAY['chatgpt'], '{}'::jsonb, '{}'::jsonb, 1, 'failed')
     RETURNING id`,
    [brandKey],
  );
  const { rows: auditRows } = await q(
    client,
    `INSERT INTO public.site_audits(brand_key, requested_url, start_url, start_host, max_pages, status)
     VALUES($1, 'https://qa.example', 'https://qa.example', 'qa.example', 10, 'partial')
     RETURNING id`,
    [brandKey],
  );
  const { rows: auditFailed } = await q(
    client,
    `INSERT INTO public.site_audits(brand_key, requested_url, start_url, start_host, max_pages, status)
     VALUES($1, 'https://qa.example', 'https://qa.example', 'qa.example', 10, 'cancelled')
     RETURNING id`,
    [brandKey],
  );
  const { rows: configRows } = await q(
    client,
    "INSERT INTO public.rank_tracking_configs(brand_key, domain) VALUES($1, 'qa.example') RETURNING id",
    [brandKey],
  );
  const configId = configRows[0].id;
  const insertRankRun = async (status) => {
    const { rows } = await q(
      client,
      `INSERT INTO public.rank_check_runs(brand_key, config_id, trigger, method, status, domain,
         location_code, language_code, devices, serp_depth, approved_max_usd)
       VALUES($1,$2,'manual','live',$3,'qa.example',2840,'en','desktop',10,1)
       RETURNING id`,
      [brandKey, configId, status],
    );
    return rows[0].id;
  };
  const rankCompleted = await insertRankRun("completed");
  const rankFailed = await insertRankRun("failed");
  const insertContent = async (status) => {
    const { rows } = await q(
      client,
      "INSERT INTO public.content_jobs(brand, playbook, status) VALUES($1, 'geo_article', $2) RETURNING id",
      [brandKey, status],
    );
    return rows[0].id;
  };
  const contentDelivered = await insertContent("awaiting_approval");
  const contentFailed = await insertContent("failed");
  const holds = {
    exploreOk: await hold(client, accountId, brandKey, 10, "explore-ok", {
      subjectKind: "explore_run",
      subjectId: exploreRows[0].id,
    }),
    exploreFail: await hold(client, accountId, brandKey, 11, "explore-fail", {
      subjectKind: "explore_run",
      subjectId: exploreFailed[0].id,
    }),
    auditOk: await hold(client, accountId, brandKey, 12, "audit-ok", {
      subjectKind: "site_audit",
      subjectId: auditRows[0].id,
    }),
    auditFail: await hold(client, accountId, brandKey, 13, "audit-fail", {
      subjectKind: "site_audit",
      subjectId: auditFailed[0].id,
    }),
    rankOk: await hold(client, accountId, brandKey, 14, "rank-ok", {
      subjectKind: "rank_check_run",
      subjectId: rankCompleted,
    }),
    rankFail: await hold(client, accountId, brandKey, 15, "rank-fail", {
      subjectKind: "rank_check_run",
      subjectId: rankFailed,
    }),
    contentOk: await hold(client, accountId, brandKey, 16, "content-ok", {
      subjectKind: "content_job",
      subjectId: contentDelivered,
    }),
    contentFail: await hold(client, accountId, brandKey, 17, "content-fail", {
      subjectKind: "content_job",
      subjectId: contentFailed,
    }),
  };
  const result = await rpc(client, "billing_settle_subject_holds", { p_limit: 200 });
  assert.equal(result.debited, 4);
  assert.equal(result.released, 4);
  const { rows } = await q(
    client,
    "SELECT id, status, debited_credits FROM public.credit_holds WHERE account_id = $1",
    [accountId],
  );
  const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
  assert.equal(byId[holds.exploreOk.hold_id].status, "debited");
  assert.equal(byId[holds.exploreFail.hold_id].status, "released");
  assert.equal(byId[holds.auditOk.hold_id].status, "debited");
  assert.equal(byId[holds.auditFail.hold_id].status, "released");
  assert.equal(byId[holds.rankOk.hold_id].status, "debited");
  assert.equal(byId[holds.rankFail.hold_id].status, "released");
  assert.equal(byId[holds.contentOk.hold_id].status, "debited");
  assert.equal(byId[holds.contentFail.hold_id].status, "released");
});

await test("settle subject holds orphan and attached deadline", async (client) => {
  const { accountId, brandKey } = await createAccount(client);
  await grant(client, accountId, "plan", 200, "plan", atHours(48));
  const orphan = await hold(client, accountId, brandKey, 30, "orphan", { orphanSeconds: 60 });
  const fresh = await hold(client, accountId, brandKey, 20, "fresh", { orphanSeconds: 3600 });
  const { rows: jobRows } = await q(
    client,
    `INSERT INTO public.jobs(brand_key, kind, status) VALUES($1, 'billing.qa', 'running') RETURNING id`,
    [brandKey],
  );
  const attached = await hold(client, accountId, brandKey, 25, "attached-running", {
    subjectKind: "job",
    subjectId: jobRows[0].id,
    orphanSeconds: 60,
  });
  await q(
    client,
    "UPDATE public.credit_holds SET expires_at = now() - interval '1 minute' WHERE id = ANY($1::uuid[])",
    [[orphan.hold_id, attached.hold_id]],
  );
  const result = await rpc(client, "billing_settle_subject_holds", { p_limit: 200 });
  assert.equal(result.released, 1);
  assert.equal(result.debited, 0);
  const { rows } = await q(
    client,
    "SELECT id, status, reason FROM public.credit_holds WHERE account_id = $1",
    [accountId],
  );
  const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
  assert.equal(byId[orphan.hold_id].status, "released");
  assert.equal(byId[orphan.hold_id].reason, "orphaned");
  assert.equal(byId[fresh.hold_id].status, "held");
  assert.equal(byId[attached.hold_id].status, "held");
});

await test("settle subject holds filters non-terminal holds out of the limit", async (client) => {
  const { accountId, brandKey } = await createAccount(client);
  await grant(client, accountId, "plan", 1000, "filter-grant", atHours(48));
  const { rows: jobRows } = await q(
    client,
    `INSERT INTO public.jobs(brand_key, kind, status) VALUES($1, 'billing.qa', 'running') RETURNING id`,
    [brandKey],
  );
  const runningJob = jobRows[0].id;
  const blockers = [];
  for (let i = 0; i < 3; i += 1) {
    blockers.push(
      await hold(client, accountId, brandKey, 10, `blocker-${i}`, {
        subjectKind: "job",
        subjectId: runningJob,
      }),
    );
  }
  await q(
    client,
    `UPDATE public.credit_holds SET created_at = now() - interval '10 minutes' WHERE id = ANY($1::uuid[])`,
    [blockers.map((h) => h.hold_id)],
  );
  const { rows: doneRows } = await q(
    client,
    `INSERT INTO public.jobs(brand_key, kind, status, finished_at) VALUES($1, 'billing.qa', 'completed', now()) RETURNING id`,
    [brandKey],
  );
  const terminal = await hold(client, accountId, brandKey, 25, "terminal-job", {
    subjectKind: "job",
    subjectId: doneRows[0].id,
  });
  const expiredOrphan = await hold(client, accountId, brandKey, 15, "expired-orphan", {
    orphanSeconds: 60,
  });
  await q(
    client,
    "UPDATE public.credit_holds SET expires_at = now() - interval '1 minute' WHERE id = $1",
    [expiredOrphan.hold_id],
  );
  const result = await rpc(client, "billing_settle_subject_holds", { p_limit: 3 });
  assert.equal(result.debited, 1);
  assert.equal(result.released, 1);
  const { rows } = await q(
    client,
    "SELECT id, status, reason, debited_credits FROM public.credit_holds WHERE account_id = $1",
    [accountId],
  );
  const byId = Object.fromEntries(rows.map((row) => [row.id, row]));
  assert.equal(byId[terminal.hold_id].status, "debited");
  assert.equal(byId[terminal.hold_id].debited_credits, 25);
  assert.equal(byId[expiredOrphan.hold_id].status, "released");
  assert.equal(byId[expiredOrphan.hold_id].reason, "orphaned");
  for (const blocker of blockers) assert.equal(byId[blocker.hold_id].status, "held");
});

await test("settle subject holds unclaims failed included scans", async (client) => {
  const { accountId, brandKey, userId } = await createAccount(client);
  const failedEmpty = await makeScanJob(client, brandKey, "failed");
  const failedWithAnswer = await makeScanJob(client, brandKey, "failed");
  await makeObservation(client, failedWithAnswer, "answered", "answer");
  const cancelledEmpty = await makeScanJob(client, brandKey, "cancelled");
  assert.equal(
    await rpc(client, "billing_claim_included_scan", {
      p_brand: brandKey,
      p_scan_job: failedEmpty,
      p_week_start: "2026-03-02",
      p_trial: false,
    }),
    true,
  );
  assert.equal(
    await rpc(client, "billing_claim_included_scan", {
      p_brand: brandKey,
      p_scan_job: failedWithAnswer,
      p_week_start: "2026-03-09",
      p_trial: false,
    }),
    true,
  );
  assert.equal(
    await rpc(client, "billing_claim_included_scan", {
      p_brand: brandKey,
      p_scan_job: cancelledEmpty,
      p_week_start: "2026-03-16",
      p_trial: false,
    }),
    true,
  );
  const result = await rpc(client, "billing_settle_subject_holds", { p_limit: 200 });
  assert.equal(result.unclaimed, 2);
  const { rows: remaining } = await q(
    client,
    "SELECT scan_job_id FROM public.billing_included_scans WHERE account_id = $1",
    [accountId],
  );
  assert.deepEqual(remaining.map((row) => row.scan_job_id), [failedWithAnswer]);
  const reclaim = await rpc(client, "billing_claim_included_scan", {
    p_brand: brandKey,
    p_scan_job: id(),
    p_week_start: "2026-03-02",
    p_trial: false,
  });
  assert.equal(reclaim, true, "an unclaimed week must be claimable again");

  const trial = await createAccount(client, "trial-unclaim");
  const trialJob = await makeScanJob(client, trial.brandKey, "failed");
  assert.equal(
    await rpc(client, "billing_claim_included_scan", {
      p_brand: trial.brandKey,
      p_scan_job: trialJob,
      p_week_start: "2026-04-06",
      p_trial: true,
    }),
    true,
  );
  const { rows: used } = await q(
    client,
    "SELECT trial_scan_used FROM public.billing_accounts WHERE id = $1",
    [trial.accountId],
  );
  assert.equal(used[0].trial_scan_used, true);
  const trialResult = await rpc(client, "billing_settle_subject_holds", { p_limit: 200 });
  assert.equal(trialResult.unclaimed, 1);
  const { rows: reset } = await q(
    client,
    "SELECT trial_scan_used FROM public.billing_accounts WHERE id = $1",
    [trial.accountId],
  );
  assert.equal(reset[0].trial_scan_used, false);
  assert.equal(
    await rpc(client, "billing_claim_included_scan", {
      p_brand: trial.brandKey,
      p_scan_job: id(),
      p_week_start: "2026-04-13",
      p_trial: true,
    }),
    true,
    "the trial allowance returns after a failed scan with nothing delivered",
  );
  assert.ok(userId);
});

await test("attach trigger and lazy billing_account_for_brand", async (client) => {
  const user = await createUser(client, "attach");
  const brand1 = await createBrand(client, user);
  const { rows: accounts1 } = await q(
    client,
    "SELECT id, status, brands, credits_per_month, trial_scan_used FROM public.billing_accounts WHERE owner_user_id = $1",
    [user],
  );
  assert.equal(accounts1.length, 1);
  assert.equal(accounts1[0].status, "trial");
  assert.equal(accounts1[0].brands, 1);
  assert.equal(accounts1[0].trial_scan_used, false);
  const accountId = accounts1[0].id;
  const { rows: ws1 } = await q(
    client,
    "SELECT account_id, slot_state FROM public.billing_account_workspaces WHERE brand_key = $1",
    [brand1],
  );
  assert.equal(ws1[0].account_id, accountId);
  assert.equal(ws1[0].slot_state, "active");
  assert.equal(
    await rpc(client, "billing_account_for_brand", { p_brand: brand1 }),
    accountId,
  );
  await q(
    client,
    "UPDATE public.billing_account_workspaces SET attached_at = now() - interval '1 hour' WHERE brand_key = $1",
    [brand1],
  );

  const brand2 = await createBrand(client, user);
  const { rows: accounts2 } = await q(
    client,
    "SELECT count(*)::int AS n FROM public.billing_accounts WHERE owner_user_id = $1",
    [user],
  );
  assert.equal(accounts2[0].n, 1, "a second workspace must attach to the same account");
  const { rows: ws2 } = await q(
    client,
    "SELECT account_id, slot_state FROM public.billing_account_workspaces WHERE brand_key = $1",
    [brand2],
  );
  assert.equal(ws2[0].account_id, accountId);
  assert.equal(ws2[0].slot_state, "over_limit");

  const secondOwner = await createUser(client, "second-owner");
  await q(
    client,
    "INSERT INTO public.customer_brand_memberships(user_id, brand_key, role) VALUES($1,$2,'owner')",
    [secondOwner, brand1],
  );
  const { rows: extraAccount } = await q(
    client,
    "SELECT count(*)::int AS n FROM public.billing_accounts WHERE owner_user_id = $1",
    [secondOwner],
  );
  assert.equal(extraAccount[0].n, 0, "brand already has an account row; trigger must skip");
  const { rows: ws1Again } = await q(
    client,
    "SELECT account_id FROM public.billing_account_workspaces WHERE brand_key = $1",
    [brand1],
  );
  assert.equal(ws1Again[0].account_id, accountId);

  const lazyUser = await createUser(client, "lazy");
  const lazyBrand = await createBrand(client, null);
  await q(client, "ALTER TABLE public.customer_brand_memberships DISABLE TRIGGER billing_on_owner_membership");
  await q(
    client,
    "INSERT INTO public.customer_brand_memberships(user_id, brand_key, role) VALUES($1,$2,'owner')",
    [lazyUser, lazyBrand],
  );
  await q(client, "ALTER TABLE public.customer_brand_memberships ENABLE TRIGGER billing_on_owner_membership");
  const { rows: lazyBefore } = await q(
    client,
    "SELECT count(*)::int AS n FROM public.billing_account_workspaces WHERE brand_key = $1",
    [lazyBrand],
  );
  assert.equal(lazyBefore[0].n, 0);
  const lazyAccount = await rpc(client, "billing_account_for_brand", { p_brand: lazyBrand });
  assert.match(lazyAccount, /^[0-9a-f-]{36}$/);
  const { rows: lazyAfter } = await q(
    client,
    "SELECT account_id, slot_state FROM public.billing_account_workspaces WHERE brand_key = $1",
    [lazyBrand],
  );
  assert.equal(lazyAfter[0].account_id, lazyAccount);
  assert.equal(lazyAfter[0].slot_state, "active");
  const { rows: lazyOwnerAccount } = await q(
    client,
    "SELECT id FROM public.billing_accounts WHERE owner_user_id = $1",
    [lazyUser],
  );
  assert.equal(lazyOwnerAccount[0].id, lazyAccount);

  const noOwnerUser = await createUser(client, "member-only");
  const noOwnerBrand = await createBrand(client, null);
  await q(
    client,
    "INSERT INTO public.customer_brand_memberships(user_id, brand_key, role) VALUES($1,$2,'member')",
    [noOwnerUser, noOwnerBrand],
  );
  assert.equal(
    await rpc(client, "billing_account_for_brand", { p_brand: noOwnerBrand }),
    null,
    "a brand without an owner has no account",
  );

  const workspaceUser = await createUser(client, "workspace-rpc");
  const workspaceBrand = `qa-f30-${id()}.example`;
  const created = await rpc(client, "create_customer_workspace", {
    p_brand_key: workspaceBrand,
    p_display_name: "F30 RPC workspace",
    p_website: `https://${workspaceBrand}`,
    p_website_host: workspaceBrand,
    p_user_id: workspaceUser,
    p_idempotency_key: null,
    p_aliases: [],
  });
  assert.equal(created.brand_key, workspaceBrand);
  const { rows: rpcAccount } = await q(
    client,
    `SELECT a.id FROM public.billing_accounts a
       JOIN public.billing_account_workspaces w ON w.account_id = a.id
      WHERE a.owner_user_id = $1 AND w.brand_key = $2`,
    [workspaceUser, workspaceBrand],
  );
  assert.equal(rpcAccount.length, 1, "create_customer_workspace must trigger attachment");
});

await test("a co-owner added to a pre-billing workspace never becomes its billing owner", async (client) => {
  const original = await createUser(client, "original-owner");
  const coOwner = await createUser(client, "co-owner");
  const brandKey = await createBrand(client);
  // A workspace that predates billing: owner membership exists, no account row.
  await q(client, "ALTER TABLE public.customer_brand_memberships DISABLE TRIGGER billing_on_owner_membership");
  await q(
    client,
    "INSERT INTO public.customer_brand_memberships(user_id, brand_key, role, created_at) VALUES($1,$2,'owner', now() - interval '30 days')",
    [original, brandKey],
  );
  await q(client, "ALTER TABLE public.customer_brand_memberships ENABLE TRIGGER billing_on_owner_membership");
  await q(
    client,
    "INSERT INTO public.customer_brand_memberships(user_id, brand_key, role) VALUES($1,$2,'owner')",
    [coOwner, brandKey],
  );
  const { rows } = await q(
    client,
    `SELECT a.owner_user_id FROM public.billing_account_workspaces w
       JOIN public.billing_accounts a ON a.id = w.account_id WHERE w.brand_key = $1`,
    [brandKey],
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].owner_user_id, original, "the earliest owner keeps the billing account");
});

await test("deleting an owner keeps their billing history and re-homes an unpaid workspace", async (client) => {
  const owner = await createUser(client, "deleted-owner");
  const coOwner = await createUser(client, "remaining-owner");
  const brandKey = await createBrand(client);
  await q(
    client,
    "INSERT INTO public.customer_brand_memberships(user_id, brand_key, role, created_at) VALUES($1,$2,'owner', now() - interval '10 days')",
    [owner, brandKey],
  );
  await q(client, "INSERT INTO public.customer_brand_memberships(user_id, brand_key, role) VALUES($1,$2,'owner')", [coOwner, brandKey]);
  const { rows: before } = await q(
    client,
    "SELECT a.id, a.owner_user_id FROM public.billing_account_workspaces w JOIN public.billing_accounts a ON a.id = w.account_id WHERE w.brand_key = $1",
    [brandKey],
  );
  assert.equal(before[0].owner_user_id, owner);
  // Deleting the owner must succeed (FK is ON DELETE SET NULL) and keep the account row.
  await q(client, "DELETE FROM public.customer_brand_memberships WHERE user_id = $1", [owner]);
  await q(client, "DELETE FROM auth.users WHERE id = $1", [owner]);
  const { rows: orphan } = await q(client, "SELECT owner_user_id FROM public.billing_accounts WHERE id = $1", [before[0].id]);
  assert.equal(orphan.length, 1, "the account row and its history survive");
  assert.equal(orphan[0].owner_user_id, null);
  // The unpaid (trial) workspace is re-homed with its remaining owner.
  const rehomed = await rpc(client, "billing_account_for_brand", { p_brand: brandKey });
  const { rows: after } = await q(client, "SELECT owner_user_id FROM public.billing_accounts WHERE id = $1", [rehomed]);
  assert.equal(after[0].owner_user_id, coOwner);
});

await test("slot states and choose_active_brands", async (client) => {
  const user = await createUser(client, "slots");
  // now() is fixed inside this transaction, so date each workspace before the
  // next one attaches. Otherwise all three tie and the random key picks the
  // active one.
  const attachedMinutesAgo = (brandKey, minutes) =>
    q(
      client,
      `UPDATE public.billing_account_workspaces
          SET attached_at = now() - make_interval(mins => $2)
        WHERE brand_key = $1`,
      [brandKey, minutes],
    );
  const brand1 = await createBrand(client, user);
  await attachedMinutesAgo(brand1, 3);
  const brand2 = await createBrand(client, user);
  await attachedMinutesAgo(brand2, 2);
  const brand3 = await createBrand(client, user);
  const { rows: accountRows } = await q(
    client,
    "SELECT id FROM public.billing_accounts WHERE owner_user_id = $1",
    [user],
  );
  const accountId = accountRows[0].id;
  await q(client, "UPDATE public.billing_accounts SET brands = 2 WHERE id = $1", [accountId]);
  await rpc(client, "billing_set_slot_states", { p_account: accountId });
  const states = async () => {
    const { rows } = await q(
      client,
      "SELECT brand_key, slot_state FROM public.billing_account_workspaces WHERE account_id = $1",
      [accountId],
    );
    return Object.fromEntries(rows.map((row) => [row.brand_key, row.slot_state]));
  };
  assert.deepEqual(await states(), {
    [brand1]: "active",
    [brand2]: "active",
    [brand3]: "over_limit",
  });
  await rpc(client, "billing_choose_active_brands", {
    p_account: accountId,
    p_brands: [brand3, brand1],
  });
  assert.deepEqual(await states(), {
    [brand1]: "active",
    [brand2]: "over_limit",
    [brand3]: "active",
  });
  await expectRejects(
    client,
    () =>
      rpc(client, "billing_choose_active_brands", {
        p_account: accountId,
        p_brands: [brand1, brand2, brand3],
      }),
    /too_many_brands/,
  );
  await expectRejects(
    client,
    () =>
      rpc(client, "billing_choose_active_brands", {
        p_account: accountId,
        p_brands: ["not-a-brand"],
      }),
    /brand_not_in_account/,
  );
  await q(client, "UPDATE public.billing_accounts SET brands = 1 WHERE id = $1", [accountId]);
  await rpc(client, "billing_set_slot_states", { p_account: accountId });
  assert.deepEqual(await states(), {
    [brand1]: "active",
    [brand2]: "over_limit",
    [brand3]: "over_limit",
  });
  await q(client, "UPDATE public.billing_accounts SET brands = 3 WHERE id = $1", [accountId]);
  await rpc(client, "billing_set_slot_states", { p_account: accountId });
  assert.deepEqual(await states(), {
    [brand1]: "active",
    [brand2]: "active",
    [brand3]: "active",
  });
  await rpc(client, "billing_choose_active_brands", {
    p_account: accountId,
    p_brands: [],
  });
  assert.deepEqual(await states(), {
    [brand1]: "over_limit",
    [brand2]: "over_limit",
    [brand3]: "over_limit",
  });
});

await test("apply subscription charge", async (client) => {
  const { accountId } = await createAccount(client, "sub");
  await q(
    client,
    `UPDATE public.billing_accounts
        SET status = 'trial', brands = 1, credits_per_month = 0,
            current_period_start = now() - interval '30 days',
            current_period_end = now() - interval '1 day'
      WHERE id = $1`,
    [accountId],
  );
  const providerSub = `sub_${id()}`;
  const { rows: subRows } = await q(
    client,
    `INSERT INTO public.billing_subscriptions(account_id, provider_subscription_id, provider_plan_id,
       quantity, brands, credits, currency, status, cancel_at_cycle_end)
     VALUES($1,$2,'plan_test',2,2,1000,'INR','created',false)
     RETURNING id`,
    [accountId, providerSub],
  );
  const subscriptionId = subRows[0].id;
  const oldStart = new Date(Date.now() - 30 * 86400 * 1000).toISOString();
  const oldEnd = new Date(Date.now() - 86400 * 1000).toISOString();
  const oldPlan = await grant(client, accountId, "plan", 100, "old-plan", oldEnd, oldStart);
  const oldUpgrade = await grant(client, accountId, "upgrade", 50, "old-upgrade", oldEnd, oldStart);
  const periodStart = new Date().toISOString();
  const periodEnd = new Date(Date.now() + 30 * 86400 * 1000).toISOString();
  const first = await rpc(client, "billing_apply_subscription_charge", {
    p_provider_subscription_id: providerSub,
    p_payment_id: "pay_sub_1",
    p_amount_minor: 519200,
    p_tax_minor: 79200,
    p_currency: "INR",
    p_method: "card",
    p_period_start: periodStart,
    p_period_end: periodEnd,
  });
  assert.equal(first.duplicate, false);
  assert.equal(first.account_id, accountId);
  assert.equal(first.granted, 1000);
  const { rows: accountRows } = await q(
    client,
    "SELECT * FROM public.billing_accounts WHERE id = $1",
    [accountId],
  );
  const account = accountRows[0];
  assert.equal(account.status, "active");
  assert.equal(account.billing_mode, "subscription");
  assert.equal(account.billing_interval, "month");
  assert.equal(account.currency, "INR");
  assert.equal(Number(account.price_minor), 519200);
  assert.equal(Number(account.tax_minor), 79200);
  assert.equal(account.brands, 2);
  assert.equal(account.credits_per_month, 1000);
  assert.equal(new Date(account.current_period_start).toISOString(), periodStart);
  assert.equal(new Date(account.current_period_end).toISOString(), periodEnd);
  assert.equal(account.cancel_at_period_end, false);
  const { rows: payRows } = await q(
    client,
    "SELECT * FROM public.billing_payments WHERE provider_payment_id = 'pay_sub_1'",
  );
  assert.equal(payRows.length, 1);
  assert.equal(payRows[0].kind, "subscription_charge");
  assert.equal(payRows[0].subscription_id, subscriptionId);
  assert.equal(Number(payRows[0].amount_minor), 519200);
  assert.equal(Number(payRows[0].tax_minor), 79200);
  assert.equal(payRows[0].status, "captured");
  assert.equal(payRows[0].method, "card");
  const { rows: oldRows } = await q(
    client,
    "SELECT id, remaining FROM public.credit_buckets WHERE id = ANY($1::uuid[])",
    [[oldPlan.bucket_id, oldUpgrade.bucket_id]],
  );
  for (const row of oldRows) assert.equal(row.remaining, 0);
  const { rows: newBuckets } = await q(
    client,
    "SELECT * FROM public.credit_buckets WHERE account_id = $1 AND ref = 'sub:pay_sub_1'",
    [accountId],
  );
  assert.equal(newBuckets.length, 1);
  assert.equal(newBuckets[0].source, "plan");
  assert.equal(newBuckets[0].granted, 1000);
  assert.equal(newBuckets[0].remaining, 1000);
  assert.equal(new Date(newBuckets[0].expires_at).toISOString(), periodEnd);
  assert.equal(new Date(newBuckets[0].period_start).toISOString(), periodStart);
  assert.equal((await ledger(client, accountId, "expire")).length, 2);

  const duplicate = await rpc(client, "billing_apply_subscription_charge", {
    p_provider_subscription_id: providerSub,
    p_payment_id: "pay_sub_1",
    p_amount_minor: 519200,
    p_tax_minor: 79200,
    p_currency: "INR",
    p_method: "card",
    p_period_start: periodStart,
    p_period_end: periodEnd,
  });
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.account_id, accountId);
  const { rows: payCount } = await q(
    client,
    "SELECT count(*)::int AS n FROM public.billing_payments WHERE provider_payment_id = 'pay_sub_1'",
  );
  assert.equal(payCount[0].n, 1);
  const { rows: bucketCount } = await q(
    client,
    "SELECT count(*)::int AS n FROM public.credit_buckets WHERE account_id = $1 AND source = 'plan'",
    [accountId],
  );
  assert.equal(bucketCount[0].n, 2, "duplicate charge must not grant another plan bucket");

  await q(
    client,
    `UPDATE public.billing_accounts
        SET pending_brands = 3, pending_credits = 2000, pending_effective_at = $2
      WHERE id = $1`,
    [accountId, periodEnd],
  );
  const nextStart = periodEnd;
  const nextEnd = new Date(new Date(periodEnd).getTime() + 30 * 86400 * 1000).toISOString();
  const second = await rpc(client, "billing_apply_subscription_charge", {
    p_provider_subscription_id: providerSub,
    p_payment_id: "pay_sub_2",
    p_amount_minor: 900000,
    p_tax_minor: 0,
    p_currency: "INR",
    p_method: "card",
    p_period_start: nextStart,
    p_period_end: nextEnd,
  });
  assert.equal(second.duplicate, false);
  assert.equal(second.granted, 2000);
  const { rows: pendingRows } = await q(
    client,
    "SELECT brands, credits_per_month, pending_brands, pending_credits, pending_effective_at FROM public.billing_accounts WHERE id = $1",
    [accountId],
  );
  assert.equal(pendingRows[0].brands, 3);
  assert.equal(pendingRows[0].credits_per_month, 2000);
  assert.equal(pendingRows[0].pending_brands, null);
  assert.equal(pendingRows[0].pending_credits, null);
  assert.equal(pendingRows[0].pending_effective_at, null);
  const { rows: subscriptionAfterPending } = await q(
    client,
    "SELECT brands, credits FROM public.billing_subscriptions WHERE id = $1",
    [subscriptionId],
  );
  assert.equal(subscriptionAfterPending[0].brands, 3, "pending brands must be written back to the subscription row");
  assert.equal(subscriptionAfterPending[0].credits, 2000, "pending credits must be written back to the subscription row");
  const { rows: priorBucket } = await q(
    client,
    "SELECT remaining FROM public.credit_buckets WHERE id = $1",
    [newBuckets[0].id],
  );
  assert.equal(priorBucket[0].remaining, 0, "previous plan bucket must expire on rollover");
  const { rows: secondBucket } = await q(
    client,
    "SELECT granted, expires_at, period_start FROM public.credit_buckets WHERE account_id = $1 AND ref = 'sub:pay_sub_2'",
    [accountId],
  );
  assert.equal(secondBucket[0].granted, 2000);
  assert.equal(new Date(secondBucket[0].expires_at).toISOString(), nextEnd);
  assert.equal(new Date(secondBucket[0].period_start).toISOString(), nextStart);

  await q(
    client,
    "UPDATE public.billing_subscriptions SET brands = 4, credits = 4000, cancel_at_cycle_end = true WHERE id = $1",
    [subscriptionId],
  );
  const thirdStart = nextEnd;
  const thirdEnd = new Date(new Date(nextEnd).getTime() + 30 * 86400 * 1000).toISOString();
  const third = await rpc(client, "billing_apply_subscription_charge", {
    p_provider_subscription_id: providerSub,
    p_payment_id: "pay_sub_3",
    p_amount_minor: 1000000,
    p_tax_minor: 0,
    p_currency: "INR",
    p_method: "card",
    p_period_start: thirdStart,
    p_period_end: thirdEnd,
  });
  assert.equal(third.granted, 4000);
  const { rows: thirdRows } = await q(
    client,
    "SELECT brands, credits_per_month, cancel_at_period_end FROM public.billing_accounts WHERE id = $1",
    [accountId],
  );
  assert.equal(thirdRows[0].brands, 4);
  assert.equal(thirdRows[0].credits_per_month, 4000);
  assert.equal(thirdRows[0].cancel_at_period_end, true);
});

await test("stale out-of-order subscription charge only records the payment", async (client) => {
  const { accountId } = await createAccount(client, "sub-stale");
  const providerSub = `sub_${id()}`;
  await q(
    client,
    `INSERT INTO public.billing_subscriptions(account_id, provider_subscription_id, provider_plan_id,
       quantity, brands, credits, currency, status, cancel_at_cycle_end)
     VALUES($1,$2,'plan_test',5,1,1000,'INR','created',false)`,
    [accountId, providerSub],
  );
  const p2Start = new Date(Date.now() - 5 * 86400 * 1000).toISOString();
  const p2End = new Date(Date.now() + 25 * 86400 * 1000).toISOString();
  const first = await rpc(client, "billing_apply_subscription_charge", {
    p_provider_subscription_id: providerSub,
    p_payment_id: "pay_stale_p2",
    p_amount_minor: 519200,
    p_tax_minor: 79200,
    p_currency: "INR",
    p_method: "card",
    p_period_start: p2Start,
    p_period_end: p2End,
  });
  assert.equal(first.duplicate, false);
  assert.equal(first.granted, 1000);

  const p1Start = new Date(Date.now() - 35 * 86400 * 1000).toISOString();
  const p1End = new Date(Date.now() - 5 * 86400 * 1000).toISOString();
  const stale = await rpc(client, "billing_apply_subscription_charge", {
    p_provider_subscription_id: providerSub,
    p_payment_id: "pay_stale_p1",
    p_amount_minor: 100000,
    p_tax_minor: 0,
    p_currency: "INR",
    p_method: "card",
    p_period_start: p1Start,
    p_period_end: p1End,
  });
  assert.equal(stale.duplicate, false);
  assert.equal(stale.stale, true);
  assert.equal(stale.account_id, accountId);
  assert.equal(stale.granted, 0);
  const { rows: stalePays } = await q(
    client,
    "SELECT amount_minor, status, period_end FROM public.billing_payments WHERE provider_payment_id = 'pay_stale_p1'",
  );
  assert.equal(stalePays.length, 1, "a stale charge still records its payment");
  assert.equal(Number(stalePays[0].amount_minor), 100000);
  assert.equal(stalePays[0].status, "captured");
  assert.equal(new Date(stalePays[0].period_end).toISOString(), p1End);
  const { rows: accountRows } = await q(
    client,
    "SELECT current_period_start, current_period_end, price_minor, brands, credits_per_month FROM public.billing_accounts WHERE id = $1",
    [accountId],
  );
  assert.equal(new Date(accountRows[0].current_period_start).toISOString(), p2Start);
  assert.equal(new Date(accountRows[0].current_period_end).toISOString(), p2End);
  assert.equal(Number(accountRows[0].price_minor), 519200);
  assert.equal(accountRows[0].brands, 1);
  assert.equal(accountRows[0].credits_per_month, 1000);
  const { rows: subRows } = await q(
    client,
    "SELECT current_start, current_end FROM public.billing_subscriptions WHERE provider_subscription_id = $1",
    [providerSub],
  );
  assert.equal(new Date(subRows[0].current_start).toISOString(), p2Start);
  assert.equal(new Date(subRows[0].current_end).toISOString(), p2End);
  const { rows: buckets } = await q(
    client,
    "SELECT ref FROM public.credit_buckets WHERE account_id = $1 AND source = 'plan'",
    [accountId],
  );
  assert.deepEqual(buckets.map((row) => row.ref), ["sub:pay_stale_p2"]);
});

await test("subscription charge never grants an already-expired plan bucket", async (client) => {
  const { accountId } = await createAccount(client, "sub-expired");
  const providerSub = `sub_${id()}`;
  await q(
    client,
    `INSERT INTO public.billing_subscriptions(account_id, provider_subscription_id, provider_plan_id,
       quantity, brands, credits, currency, status, cancel_at_cycle_end)
     VALUES($1,$2,'plan_test',5,1,1000,'INR','created',false)`,
    [accountId, providerSub],
  );
  const oldEnd = new Date(Date.now() - 15 * 86400 * 1000).toISOString();
  await q(
    client,
    `UPDATE public.billing_accounts
        SET status = 'active', billing_mode = 'subscription', billing_interval = 'month',
            currency = 'INR', brands = 1, credits_per_month = 1000,
            current_period_start = $2, current_period_end = $3
      WHERE id = $1`,
    [accountId, new Date(Date.now() - 45 * 86400 * 1000).toISOString(), oldEnd],
  );
  const pastStart = new Date(Date.now() - 30 * 86400 * 1000).toISOString();
  const pastEnd = new Date(Date.now() - 86400 * 1000).toISOString();
  const charge = await rpc(client, "billing_apply_subscription_charge", {
    p_provider_subscription_id: providerSub,
    p_payment_id: "pay_expired_period",
    p_amount_minor: 519200,
    p_tax_minor: 79200,
    p_currency: "INR",
    p_method: "card",
    p_period_start: pastStart,
    p_period_end: pastEnd,
  });
  assert.equal(charge.duplicate, false);
  assert.equal(charge.granted, 0);
  const { rows: buckets } = await q(
    client,
    "SELECT count(*)::int AS n FROM public.credit_buckets WHERE account_id = $1 AND source = 'plan'",
    [accountId],
  );
  assert.equal(buckets[0].n, 0, "an expired period must not create a plan bucket");
});

await test("apply order paid first_period and renewal", async (client) => {
  const annual = await createAccount(client, "annual");
  const { rows: annualOrders } = await q(
    client,
    `INSERT INTO public.billing_orders(account_id, kind, amount_minor, tax_minor, currency, apply, idempotency_key)
     VALUES($1, 'first_period', 50000, 0, 'USD',
             '{"brands":2,"credits":1000,"interval":"year","currency":"USD"}'::jsonb, 'first-annual')
     RETURNING id`,
    [annual.accountId],
  );
  const orderId = annualOrders[0].id;
  const paid = await rpc(client, "billing_apply_order_paid", {
    p_order: orderId,
    p_payment_id: "pay_order_annual",
    p_method: "card",
  });
  assert.equal(paid.duplicate, false);
  assert.equal(paid.account_id, annual.accountId);
  assert.equal(paid.kind, "first_period");
  const { rows: orderRows } = await q(
    client,
    "SELECT status, applied_at FROM public.billing_orders WHERE id = $1",
    [orderId],
  );
  assert.equal(orderRows[0].status, "paid");
  assert.ok(orderRows[0].applied_at);
  const { rows: payRows } = await q(
    client,
    "SELECT kind, order_id, amount_minor, status FROM public.billing_payments WHERE provider_payment_id = 'pay_order_annual'",
  );
  assert.equal(payRows.length, 1);
  assert.equal(payRows[0].kind, "order");
  assert.equal(payRows[0].order_id, orderId);
  assert.equal(Number(payRows[0].amount_minor), 50000);
  const { rows: accountRows } = await q(
    client,
    "SELECT * FROM public.billing_accounts WHERE id = $1",
    [annual.accountId],
  );
  const account = accountRows[0];
  assert.equal(account.status, "active");
  assert.equal(account.billing_mode, "invoice");
  assert.equal(account.billing_interval, "year");
  assert.equal(account.currency, "USD");
  assert.equal(account.brands, 2);
  assert.equal(account.credits_per_month, 1000);
  assert.equal(Number(account.price_minor), 50000);
  assert.equal(account.cancel_at_period_end, false);
  const start = new Date(account.current_period_start).getTime();
  const end = new Date(account.current_period_end).getTime();
  assert.ok(Math.abs(start - Date.now()) < 60_000);
  assert.ok(Math.abs(end - start - 365 * 86400 * 1000) < 2 * 86400 * 1000);
  const nextGrant = new Date(account.next_grant_at).getTime();
  assert.ok(Math.abs(nextGrant - start - 30 * 86400 * 1000) < 2 * 86400 * 1000);
  const { rows: planRows } = await q(
    client,
    "SELECT * FROM public.credit_buckets WHERE account_id = $1 AND ref = $2",
    [annual.accountId, `order:${orderId}:m0`],
  );
  assert.equal(planRows.length, 1);
  assert.equal(planRows[0].source, "plan");
  assert.equal(planRows[0].granted, 1000);
  assert.equal(planRows[0].remaining, 1000);
  assert.equal(new Date(planRows[0].period_start).getTime(), start);
  assert.equal(new Date(planRows[0].expires_at).getTime(), nextGrant);
  const dup = await rpc(client, "billing_apply_order_paid", {
    p_order: orderId,
    p_payment_id: "pay_order_annual",
    p_method: "card",
  });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.account_id, annual.accountId);
  assert.equal(dup.kind, "first_period");
  const { rows: payCount } = await q(
    client,
    "SELECT count(*)::int AS n FROM public.billing_payments WHERE order_id = $1",
    [orderId],
  );
  assert.equal(payCount[0].n, 1);

  const monthly = await createAccount(client, "monthly");
  const { rows: monthlyOrders } = await q(
    client,
    `INSERT INTO public.billing_orders(account_id, kind, amount_minor, tax_minor, currency, apply, idempotency_key)
     VALUES($1, 'first_period', 519200, 79200, 'INR',
             '{"brands":1,"credits":1000,"interval":"month","currency":"INR"}'::jsonb, 'first-monthly')
     RETURNING id`,
    [monthly.accountId],
  );
  await rpc(client, "billing_apply_order_paid", {
    p_order: monthlyOrders[0].id,
    p_payment_id: "pay_order_monthly",
    p_method: "upi",
  });
  const { rows: monthlyAccount } = await q(
    client,
    "SELECT billing_interval, next_grant_at, current_period_start, current_period_end FROM public.billing_accounts WHERE id = $1",
    [monthly.accountId],
  );
  assert.equal(monthlyAccount[0].billing_interval, "month");
  assert.equal(monthlyAccount[0].next_grant_at, null);
  const mStart = new Date(monthlyAccount[0].current_period_start).getTime();
  const mEnd = new Date(monthlyAccount[0].current_period_end).getTime();
  assert.ok(Math.abs(mEnd - mStart - 30 * 86400 * 1000) < 2 * 86400 * 1000);

  const renewal = await createAccount(client, "renewal");
  const oldStart = new Date(Date.now() - 20 * 86400 * 1000).toISOString();
  const oldEnd = new Date(Date.now() + 10 * 86400 * 1000).toISOString();
  await q(
    client,
    `UPDATE public.billing_accounts
        SET status = 'active', billing_mode = 'invoice', billing_interval = 'month',
            currency = 'INR', brands = 1, credits_per_month = 1000,
            current_period_start = $2, current_period_end = $3,
            pending_brands = 2, pending_credits = 2000, pending_effective_at = $3
      WHERE id = $1`,
    [renewal.accountId, oldStart, oldEnd],
  );
  const oldBucket = await grant(client, renewal.accountId, "plan", 100, "old-plan", oldEnd, oldStart);
  const { rows: renewalOrders } = await q(
    client,
    `INSERT INTO public.billing_orders(account_id, kind, amount_minor, tax_minor, currency, apply, idempotency_key)
     VALUES($1, 'renewal', 519200, 79200, 'INR',
             '{"brands":1,"credits":1000,"interval":"month","currency":"INR"}'::jsonb, 'renewal-1')
     RETURNING id`,
    [renewal.accountId],
  );
  const renewalId = renewalOrders[0].id;
  const renewalResult = await rpc(client, "billing_apply_order_paid", {
    p_order: renewalId,
    p_payment_id: "pay_order_renewal",
    p_method: "card",
  });
  assert.equal(renewalResult.duplicate, false);
  assert.equal(renewalResult.deferred, true);
  assert.equal(renewalResult.kind, "renewal");
  assert.equal(renewalResult.account_id, renewal.accountId);
  const { rows: deferredOrder } = await q(
    client,
    "SELECT status, applied_at FROM public.billing_orders WHERE id = $1",
    [renewalId],
  );
  assert.equal(deferredOrder[0].status, "paid");
  assert.equal(deferredOrder[0].applied_at, null, "an early renewal stays unapplied until period end");
  const { rows: deferredPayCount } = await q(
    client,
    "SELECT count(*)::int AS n FROM public.billing_payments WHERE provider_payment_id = 'pay_order_renewal'",
  );
  assert.equal(deferredPayCount[0].n, 1, "the early renewal payment is recorded once");
  const { rows: deferredAccount } = await q(
    client,
    "SELECT brands, credits_per_month, pending_brands, pending_credits, current_period_start, current_period_end FROM public.billing_accounts WHERE id = $1",
    [renewal.accountId],
  );
  assert.equal(deferredAccount[0].brands, 1, "an early renewal changes nothing on the account");
  assert.equal(deferredAccount[0].credits_per_month, 1000);
  assert.equal(deferredAccount[0].pending_brands, 2);
  assert.equal(deferredAccount[0].pending_credits, 2000);
  assert.equal(new Date(deferredAccount[0].current_period_start).toISOString(), oldStart);
  assert.equal(new Date(deferredAccount[0].current_period_end).toISOString(), oldEnd);
  const { rows: oldBucketBeforeDue } = await q(
    client,
    "SELECT remaining FROM public.credit_buckets WHERE id = $1",
    [oldBucket.bucket_id],
  );
  assert.equal(oldBucketBeforeDue[0].remaining, 100, "early renewal keeps the current plan credits");
  const { rows: dueNone } = await q(
    client,
    "SELECT count(*)::int AS n FROM public.credit_buckets WHERE account_id = $1 AND ref = $2",
    [renewal.accountId, `order:${renewalId}:m0`],
  );
  assert.equal(dueNone[0].n, 0, "early renewal grants no new plan bucket yet");

  const appliedDue = await rpc(client, "billing_apply_due_renewals", { p_now: oldEnd });
  assert.equal(appliedDue, 1);
  const { rows: renewalAccount } = await q(
    client,
    "SELECT brands, credits_per_month, pending_brands, pending_credits, pending_effective_at, current_period_start, current_period_end FROM public.billing_accounts WHERE id = $1",
    [renewal.accountId],
  );
  assert.equal(renewalAccount[0].brands, 2);
  assert.equal(renewalAccount[0].credits_per_month, 2000);
  assert.equal(renewalAccount[0].pending_brands, null);
  assert.equal(renewalAccount[0].pending_credits, null);
  assert.equal(renewalAccount[0].pending_effective_at, null);
  assert.equal(new Date(renewalAccount[0].current_period_start).toISOString(), oldEnd);
  const rStart = new Date(renewalAccount[0].current_period_start).getTime();
  const rEnd = new Date(renewalAccount[0].current_period_end).getTime();
  assert.ok(Math.abs(rEnd - rStart - 30 * 86400 * 1000) < 2 * 86400 * 1000);
  const { rows: appliedOrder } = await q(
    client,
    "SELECT status, applied_at FROM public.billing_orders WHERE id = $1",
    [renewalId],
  );
  assert.equal(appliedOrder[0].status, "paid");
  assert.ok(appliedOrder[0].applied_at, "due renewal sets applied_at");
  const { rows: oldBucketRow } = await q(
    client,
    "SELECT remaining FROM public.credit_buckets WHERE id = $1",
    [oldBucket.bucket_id],
  );
  assert.equal(oldBucketRow[0].remaining, 0);
  const { rows: renewalBucket } = await q(
    client,
    "SELECT granted, remaining, expires_at, period_start FROM public.credit_buckets WHERE account_id = $1 AND ref = $2",
    [renewal.accountId, `order:${renewalId}:m0`],
  );
  assert.equal(renewalBucket[0].granted, 2000);
  assert.equal(renewalBucket[0].remaining, 2000);
  assert.equal(new Date(renewalBucket[0].period_start).toISOString(), oldEnd);
  assert.equal(new Date(renewalBucket[0].expires_at).getTime(), rEnd);
  assert.equal(await rpc(client, "billing_apply_due_renewals", { p_now: oldEnd }), 0);

  const late = await createAccount(client, "late-renewal");
  const pastEnd = new Date(Date.now() - 3 * 86400 * 1000).toISOString();
  await q(
    client,
    `UPDATE public.billing_accounts
        SET status = 'active', billing_mode = 'invoice', billing_interval = 'month',
            currency = 'INR', brands = 1, credits_per_month = 500,
            current_period_start = $2, current_period_end = $3
      WHERE id = $1`,
    [late.accountId, new Date(Date.now() - 33 * 86400 * 1000).toISOString(), pastEnd],
  );
  const { rows: lateOrders } = await q(
    client,
    `INSERT INTO public.billing_orders(account_id, kind, amount_minor, tax_minor, currency, apply, idempotency_key)
     VALUES($1, 'renewal', 519200, 79200, 'INR',
             '{"brands":1,"credits":500,"interval":"month","currency":"INR"}'::jsonb, 'renewal-late')
     RETURNING id`,
    [late.accountId],
  );
  const beforeLate = Date.now();
  await rpc(client, "billing_apply_order_paid", {
    p_order: lateOrders[0].id,
    p_payment_id: "pay_order_late",
    p_method: "card",
  });
  const { rows: lateAccount } = await q(
    client,
    "SELECT current_period_start, current_period_end FROM public.billing_accounts WHERE id = $1",
    [late.accountId],
  );
  const lateStart = new Date(lateAccount[0].current_period_start).getTime();
  assert.ok(lateStart >= beforeLate - 2000, "a late renewal starts from now");
});

await test("billing_apply_due_renewals applies one oldest due renewal per account", async (client) => {
  const accA = await createAccount(client, "due-a");
  const accB = await createAccount(client, "due-b");
  const oldEndA = new Date(Date.now() + 5 * 86400 * 1000).toISOString();
  const oldEndB = new Date(Date.now() + 15 * 86400 * 1000).toISOString();
  const seedAccount = async (accountId, periodEnd) => {
    await q(
      client,
      `UPDATE public.billing_accounts
          SET status = 'active', billing_mode = 'invoice', billing_interval = 'month',
              currency = 'INR', brands = 1, credits_per_month = 1000,
              current_period_start = $2, current_period_end = $3
        WHERE id = $1`,
      [accountId, new Date(Date.now() - 25 * 86400 * 1000).toISOString(), periodEnd],
    );
  };
  await seedAccount(accA.accountId, oldEndA);
  await seedAccount(accB.accountId, oldEndB);
  const insertOrder = async (accountId, idem, createdAt) => {
    const { rows } = await q(
      client,
      `INSERT INTO public.billing_orders(account_id, kind, amount_minor, tax_minor, currency, apply, idempotency_key, created_at)
       VALUES($1, 'renewal', 519200, 79200, 'INR',
              '{"brands":1,"credits":1000,"interval":"month","currency":"INR"}'::jsonb, $2, $3)
       RETURNING id`,
      [accountId, idem, createdAt],
    );
    return rows[0].id;
  };
  const aFirst = await insertOrder(accA.accountId, "due-a-1", new Date(Date.now() - 120000).toISOString());
  const aSecond = await insertOrder(accA.accountId, "due-a-2", new Date(Date.now() - 60000).toISOString());
  const bOnly = await insertOrder(accB.accountId, "due-b-1", new Date(Date.now() - 180000).toISOString());
  for (const [orderId, paymentId] of [
    [aFirst, "pay_due_a1"],
    [aSecond, "pay_due_a2"],
    [bOnly, "pay_due_b1"],
  ]) {
    const paid = await rpc(client, "billing_apply_order_paid", {
      p_order: orderId,
      p_payment_id: paymentId,
      p_method: "card",
    });
    assert.equal(paid.deferred, true);
  }
  const applied = await rpc(client, "billing_apply_due_renewals", { p_now: oldEndA });
  assert.equal(applied, 1, "only due renewal accounts apply, one order per account");
  const { rows: orders } = await q(
    client,
    "SELECT id, applied_at FROM public.billing_orders WHERE id = ANY($1::uuid[])",
    [[aFirst, aSecond, bOnly]],
  );
  const appliedById = Object.fromEntries(orders.map((row) => [row.id, row.applied_at]));
  assert.ok(appliedById[aFirst], "oldest order for the due account applies");
  assert.equal(appliedById[aSecond], null, "a second order for the same account waits");
  assert.equal(appliedById[bOnly], null, "an account whose period has not ended waits");
  const { rows: accountA } = await q(
    client,
    "SELECT current_period_start, current_period_end FROM public.billing_accounts WHERE id = $1",
    [accA.accountId],
  );
  assert.equal(new Date(accountA[0].current_period_start).toISOString(), oldEndA);
  const nextEnd = new Date(new Date(oldEndA).getTime() + 30 * 86400 * 1000).toISOString();
  assert.ok(Math.abs(new Date(accountA[0].current_period_end).getTime() - new Date(nextEnd).getTime()) < 2 * 86400 * 1000);
});

await test("apply order paid upgrade and topup", async (client) => {
  const user = await createUser(client, "upgrade");
  const brand1 = await createBrand(client, user);
  await createBrand(client, user);
  await createBrand(client, user);
  await createBrand(client, user);
  const { rows: accountRows } = await q(
    client,
    "SELECT id FROM public.billing_accounts WHERE owner_user_id = $1",
    [user],
  );
  const accountId = accountRows[0].id;
  const periodStart = new Date(Date.now() - 5 * 86400 * 1000).toISOString();
  const periodEnd = new Date(Date.now() + 25 * 86400 * 1000).toISOString();
  await q(
    client,
    `UPDATE public.billing_accounts
        SET status = 'active', billing_mode = 'invoice', billing_interval = 'month',
            currency = 'INR', brands = 1, credits_per_month = 1000,
            current_period_start = $2, current_period_end = $3
      WHERE id = $1`,
    [accountId, periodStart, periodEnd],
  );
  const { rows: activeBefore } = await q(
    client,
    "SELECT count(*)::int AS n FROM public.billing_account_workspaces WHERE account_id = $1 AND slot_state = 'active'",
    [accountId],
  );
  assert.equal(activeBefore[0].n, 1);
  const { rows: upgradeOrders } = await q(
    client,
    `INSERT INTO public.billing_orders(account_id, kind, amount_minor, tax_minor, currency, apply, idempotency_key)
     VALUES($1, 'upgrade', 100000, 0, 'INR',
             '{"brands":3,"credits":3000,"extraCredits":250}'::jsonb, 'upgrade-1')
     RETURNING id`,
    [accountId],
  );
  const upgradeId = upgradeOrders[0].id;
  const upgraded = await rpc(client, "billing_apply_order_paid", {
    p_order: upgradeId,
    p_payment_id: "pay_upgrade_1",
    p_method: "card",
  });
  assert.equal(upgraded.kind, "upgrade");
  const { rows: afterUpgrade } = await q(
    client,
    "SELECT brands, credits_per_month FROM public.billing_accounts WHERE id = $1",
    [accountId],
  );
  assert.equal(afterUpgrade[0].brands, 3);
  assert.equal(afterUpgrade[0].credits_per_month, 3000);
  const { rows: upgradeBucket } = await q(
    client,
    "SELECT source, granted, remaining, expires_at, period_start FROM public.credit_buckets WHERE account_id = $1 AND ref = $2",
    [accountId, `order:${upgradeId}`],
  );
  assert.equal(upgradeBucket.length, 1);
  assert.equal(upgradeBucket[0].source, "upgrade");
  assert.equal(upgradeBucket[0].granted, 250);
  assert.equal(upgradeBucket[0].remaining, 250);
  assert.equal(new Date(upgradeBucket[0].expires_at).toISOString(), periodEnd);
  assert.equal(new Date(upgradeBucket[0].period_start).toISOString(), periodStart);
  const { rows: activeAfter } = await q(
    client,
    "SELECT count(*)::int AS n FROM public.billing_account_workspaces WHERE account_id = $1 AND slot_state = 'active'",
    [accountId],
  );
  assert.equal(activeAfter[0].n, 3, "upgrade must recompute slots");

  const { rows: zeroUpgrade } = await q(
    client,
    `INSERT INTO public.billing_orders(account_id, kind, amount_minor, tax_minor, currency, apply, idempotency_key)
     VALUES($1, 'upgrade', 1000, 0, 'INR',
             '{"brands":3,"credits":3000,"extraCredits":0}'::jsonb, 'upgrade-zero')
     RETURNING id`,
    [accountId],
  );
  await rpc(client, "billing_apply_order_paid", {
    p_order: zeroUpgrade[0].id,
    p_payment_id: "pay_upgrade_zero",
    p_method: "card",
  });
  const { rows: zeroBucket } = await q(
    client,
    "SELECT count(*)::int AS n FROM public.credit_buckets WHERE account_id = $1 AND ref = $2",
    [accountId, `order:${zeroUpgrade[0].id}`],
  );
  assert.equal(zeroBucket[0].n, 0, "zero extra credits must not create an upgrade bucket");

  const { rows: topupOrders } = await q(
    client,
    `INSERT INTO public.billing_orders(account_id, kind, amount_minor, tax_minor, currency, apply, idempotency_key)
     VALUES($1, 'topup', 20000, 0, 'INR', '{"credits":2000}'::jsonb, 'topup-1')
     RETURNING id`,
    [accountId],
  );
  const topupId = topupOrders[0].id;
  const topped = await rpc(client, "billing_apply_order_paid", {
    p_order: topupId,
    p_payment_id: "pay_topup_1",
    p_method: "upi",
  });
  assert.equal(topped.kind, "topup");
  const { rows: topupBucket } = await q(
    client,
    `SELECT source, granted, remaining, period_start,
            (expires_at > now() + interval '11 months') AS long_lived
       FROM public.credit_buckets WHERE account_id = $1 AND ref = $2`,
    [accountId, `order:${topupId}`],
  );
  assert.equal(topupBucket.length, 1);
  assert.equal(topupBucket[0].source, "topup");
  assert.equal(topupBucket[0].granted, 2000);
  assert.equal(topupBucket[0].remaining, 2000);
  assert.equal(topupBucket[0].period_start, null);
  assert.equal(topupBucket[0].long_lived, true);
  const { rows: unchanged } = await q(
    client,
    "SELECT brands, credits_per_month FROM public.billing_accounts WHERE id = $1",
    [accountId],
  );
  assert.equal(unchanged[0].brands, 3);
  assert.equal(unchanged[0].credits_per_month, 3000);
  assert.ok(brand1);
});

await test("upgrade order updates plan price and clears pending change", async (client) => {
  const { accountId } = await createAccount(client, "upgrade-price");
  const periodStart = new Date(Date.now() - 5 * 86400 * 1000).toISOString();
  const periodEnd = new Date(Date.now() + 25 * 86400 * 1000).toISOString();
  await q(
    client,
    `UPDATE public.billing_accounts
        SET status = 'active', billing_mode = 'invoice', billing_interval = 'month',
            currency = 'INR', brands = 1, credits_per_month = 1000,
            price_minor = 103840, tax_minor = 15840,
            current_period_start = $2, current_period_end = $3,
            pending_brands = 2, pending_credits = 1500, pending_effective_at = $3
      WHERE id = $1`,
    [accountId, periodStart, periodEnd],
  );
  const { rows: upgradeOrders } = await q(
    client,
    `INSERT INTO public.billing_orders(account_id, kind, amount_minor, tax_minor, currency, apply, idempotency_key)
     VALUES($1, 'upgrade', 103840, 0, 'INR',
             '{"brands":1,"credits":2000,"extraCredits":0,"priceMinor":207680,"taxMinor":31680}'::jsonb,
             'upgrade-price-1')
     RETURNING id`,
    [accountId],
  );
  await rpc(client, "billing_apply_order_paid", {
    p_order: upgradeOrders[0].id,
    p_payment_id: "pay_upgrade_price_1",
    p_method: "card",
  });
  const { rows: afterUpgrade } = await q(
    client,
    `SELECT brands, credits_per_month, price_minor, tax_minor,
            pending_brands, pending_credits, pending_effective_at
       FROM public.billing_accounts WHERE id = $1`,
    [accountId],
  );
  assert.equal(afterUpgrade[0].brands, 1);
  assert.equal(afterUpgrade[0].credits_per_month, 2000);
  assert.equal(Number(afterUpgrade[0].price_minor), 207680);
  assert.equal(Number(afterUpgrade[0].tax_minor), 31680);
  assert.equal(afterUpgrade[0].pending_brands, null);
  assert.equal(afterUpgrade[0].pending_credits, null);
  assert.equal(afterUpgrade[0].pending_effective_at, null);

  const { rows: noPriceOrder } = await q(
    client,
    `INSERT INTO public.billing_orders(account_id, kind, amount_minor, tax_minor, currency, apply, idempotency_key)
     VALUES($1, 'upgrade', 1000, 0, 'INR',
             '{"brands":3,"credits":3000,"extraCredits":0}'::jsonb, 'upgrade-price-2')
     RETURNING id`,
    [accountId],
  );
  await rpc(client, "billing_apply_order_paid", {
    p_order: noPriceOrder[0].id,
    p_payment_id: "pay_upgrade_price_2",
    p_method: "card",
  });
  const { rows: afterNoPrice } = await q(
    client,
    "SELECT brands, credits_per_month, price_minor, tax_minor FROM public.billing_accounts WHERE id = $1",
    [accountId],
  );
  assert.equal(afterNoPrice[0].brands, 3);
  assert.equal(afterNoPrice[0].credits_per_month, 3000);
  assert.equal(Number(afterNoPrice[0].price_minor), 207680, "absent priceMinor keeps the current plan price");
  assert.equal(Number(afterNoPrice[0].tax_minor), 31680, "absent taxMinor keeps the current plan tax");
});

await test("monthly grants", async (client) => {
  const annual = await createAccount(client, "grant-annual");
  const nowIso = new Date().toISOString();
  const nextGrant = new Date(Date.now() - 86400 * 1000).toISOString();
  const periodStart = new Date(Date.now() - 45 * 86400 * 1000).toISOString();
  const periodEnd = new Date(Date.now() + 320 * 86400 * 1000).toISOString();
  await q(
    client,
    `UPDATE public.billing_accounts
        SET status = 'active', billing_interval = 'year', credits_per_month = 1000,
            current_period_start = $2, current_period_end = $3, next_grant_at = $4
      WHERE id = $1`,
    [annual.accountId, periodStart, periodEnd, nextGrant],
  );
  const oldBucket = await grant(
    client,
    annual.accountId,
    "plan",
    100,
    "old-plan",
    new Date(Date.now() - 2 * 86400 * 1000).toISOString(),
    new Date(Date.now() - 62 * 86400 * 1000).toISOString(),
  );
  const comped = await createAccount(client, "grant-comped");
  await q(
    client,
    `UPDATE public.billing_accounts
        SET status = 'comped', billing_interval = NULL, credits_per_month = 500, next_grant_at = $2
      WHERE id = $1`,
    [comped.accountId, nextGrant],
  );
  const compedAnnual = await createAccount(client, "grant-comped-annual");
  await q(
    client,
    `UPDATE public.billing_accounts
        SET status = 'comped', billing_interval = 'year', credits_per_month = 750,
            current_period_start = $2, current_period_end = $3, next_grant_at = $3
      WHERE id = $1`,
    [compedAnnual.accountId, periodStart, nextGrant],
  );
  const halted = await createAccount(client, "grant-halted");
  await q(
    client,
    `UPDATE public.billing_accounts
        SET status = 'halted', credits_per_month = 1000, next_grant_at = $2
      WHERE id = $1`,
    [halted.accountId, nextGrant],
  );
  const boundary = await createAccount(client, "grant-boundary");
  await q(
    client,
    `UPDATE public.billing_accounts
        SET status = 'active', billing_interval = 'year', credits_per_month = 1000,
            current_period_start = $2, current_period_end = $3, next_grant_at = $3
      WHERE id = $1`,
    [boundary.accountId, periodStart, new Date(Date.now() - 3600 * 1000).toISOString()],
  );
  const granted = await rpc(client, "billing_monthly_grants", { p_now: nowIso });
  assert.equal(granted, 3);
  const { rows: annualRows } = await q(
    client,
    "SELECT next_grant_at FROM public.billing_accounts WHERE id = $1",
    [annual.accountId],
  );
  const expectedNext = new Date(new Date(nextGrant).getTime() + 30 * 86400 * 1000).getTime();
  assert.ok(Math.abs(new Date(annualRows[0].next_grant_at).getTime() - expectedNext) < 2 * 86400 * 1000);
  const { rows: oldRow } = await q(
    client,
    "SELECT remaining FROM public.credit_buckets WHERE id = $1",
    [oldBucket.bucket_id],
  );
  assert.equal(oldRow[0].remaining, 0);
  const dateLabel = new Date(nextGrant).toISOString().slice(0, 10);
  const { rows: newBucket } = await q(
    client,
    "SELECT * FROM public.credit_buckets WHERE account_id = $1 AND ref = $2",
    [annual.accountId, `grant:${dateLabel}`],
  );
  assert.equal(newBucket.length, 1);
  assert.equal(newBucket[0].source, "plan");
  assert.equal(newBucket[0].granted, 1000);
  assert.equal(newBucket[0].remaining, 1000);
  assert.equal(new Date(newBucket[0].period_start).toISOString(), nextGrant);
  assert.ok(
    Math.abs(
      new Date(newBucket[0].expires_at).getTime() -
        (new Date(nextGrant).getTime() + 30 * 86400 * 1000),
    ) < 2 * 86400 * 1000,
  );
  const { rows: compedBucket } = await q(
    client,
    "SELECT granted FROM public.credit_buckets WHERE account_id = $1 AND source = 'plan'",
    [comped.accountId],
  );
  assert.equal(compedBucket.length, 1);
  assert.equal(compedBucket[0].granted, 500);
  const { rows: compedAnnualBucket } = await q(
    client,
    "SELECT granted FROM public.credit_buckets WHERE account_id = $1 AND source = 'plan'",
    [compedAnnual.accountId],
  );
  assert.equal(compedAnnualBucket.length, 1, "a comped annual account gets a grant after its period end");
  assert.equal(compedAnnualBucket[0].granted, 750);
  const { rows: compedAnnualRows } = await q(
    client,
    "SELECT next_grant_at FROM public.billing_accounts WHERE id = $1",
    [compedAnnual.accountId],
  );
  assert.ok(
    new Date(compedAnnualRows[0].next_grant_at).getTime() >
      new Date(nextGrant).getTime() + 25 * 86400 * 1000,
    "comped annual next_grant_at advances by a month",
  );
  const { rows: haltedRows } = await q(
    client,
    "SELECT next_grant_at FROM public.billing_accounts WHERE id = $1",
    [halted.accountId],
  );
  assert.equal(new Date(haltedRows[0].next_grant_at).toISOString(), nextGrant);
  const { rows: boundaryBucket } = await q(
    client,
    "SELECT count(*)::int AS n FROM public.credit_buckets WHERE account_id = $1 AND source = 'plan'",
    [boundary.accountId],
  );
  assert.equal(boundaryBucket[0].n, 0);
  const again = await rpc(client, "billing_monthly_grants", { p_now: nowIso });
  assert.equal(again, 0);
});

await test("account spend", async (client) => {
  const user = await createUser(client, "spend");
  const brand1 = await createBrand(client, user);
  const brand2 = await createBrand(client, user);
  const { rows: accountRows } = await q(
    client,
    "SELECT id FROM public.billing_accounts WHERE owner_user_id = $1",
    [user],
  );
  const accountId = accountRows[0].id;
  const periodStart = new Date(Date.now() - 10 * 86400 * 1000).toISOString();
  await q(
    client,
    "UPDATE public.billing_accounts SET current_period_start = $2 WHERE id = $1",
    [accountId, periodStart],
  );
  const insertSpend = async (brandKey, usd, daysAgo) => {
    await q(
      client,
      `INSERT INTO public.spend_ledger(brand_key, feature, source_ref, provider, endpoint,
         actual_usd, accounted_usd, cost_source, occurred_at)
       VALUES($1, 'ai_visibility.scan', $2, 'dataforseo', 'test', $3, $3, 'price_table', now() - make_interval(days => $4))`,
      [brandKey, `f30-spend-${id()}`, usd, daysAgo],
    );
  };
  await insertSpend(brand1, 1.5, 5);
  await insertSpend(brand1, 0.75, 15);
  await insertSpend(brand2, 2.25, 1);

  const otherUser = await createUser(client, "spend-default");
  const otherBrand = await createBrand(client, otherUser);
  const { rows: otherAccountRows } = await q(
    client,
    "SELECT id FROM public.billing_accounts WHERE owner_user_id = $1",
    [otherUser],
  );
  const otherAccount = otherAccountRows[0].id;
  await insertSpend(otherBrand, 0.5, 3);
  await insertSpend(otherBrand, 0.9, 20);

  const defaultSince = new Date(Date.now() - 5 * 86400 * 1000).toISOString();
  const rows = await rpcRows(client, "billing_account_spend", { p_default_since: defaultSince });
  const byAccount = Object.fromEntries(rows.map((row) => [row.account_id, Number(row.spent_usd)]));
  assert.ok(Math.abs((byAccount[accountId] ?? 0) - 3.75) < 1e-6);
  assert.ok(Math.abs((byAccount[otherAccount] ?? 0) - 0.5) < 1e-6);
});

await test("RLS and grants on every F30 table", async (client) => {
  const { accountId, brandKey } = await createAccount(client);
  await grant(client, accountId, "plan", 100, "rls-grant", atHours(48));
  await hold(client, accountId, brandKey, 10, "rls-hold");
  const { rows: classRows } = await q(
    client,
    `SELECT c.relname, c.relrowsecurity
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = ANY($1::text[])`,
    [F30_TABLES],
  );
  assert.equal(classRows.length, F30_TABLES.length, "every F30 table must exist");
  for (const row of classRows) {
    assert.equal(row.relrowsecurity, true, `${row.relname} must have RLS enabled`);
  }
  const { rows: policyRows } = await q(
    client,
    `SELECT tablename FROM pg_policies
      WHERE schemaname = 'public' AND tablename = ANY($1::text[])`,
    [F30_TABLES],
  );
  assert.deepEqual(policyRows, [], "F30 tables must have no RLS policies");
  for (const table of F30_TABLES) {
    assert.equal(
      await q(client, "SELECT has_table_privilege('authenticated', $1, 'SELECT')", [`public.${table}`]).then(
        (r) => r.rows[0].has_table_privilege,
      ),
      false,
      `authenticated must not have SELECT on ${table}`,
    );
    assert.equal(
      await q(client, "SELECT has_table_privilege('anon', $1, 'SELECT')", [`public.${table}`]).then(
        (r) => r.rows[0].has_table_privilege,
      ),
      false,
      `anon must not have SELECT on ${table}`,
    );
    assert.equal(
      await q(client, "SELECT has_table_privilege('service_role', $1, 'SELECT')", [`public.${table}`]).then(
        (r) => r.rows[0].has_table_privilege,
      ),
      true,
      `service_role must have SELECT on ${table}`,
    );
  }
  for (const fn of F30_FUNCTIONS) {
    for (const role of ["authenticated", "anon"]) {
      const { rows } = await q(
        client,
        "SELECT has_function_privilege($1, $2, 'EXECUTE') AS allowed",
        [role, `public.${fn}`],
      );
      assert.equal(rows[0].allowed, false, `${role} must not execute ${fn}`);
    }
    const { rows } = await q(
      client,
      "SELECT has_function_privilege('service_role', $1, 'EXECUTE') AS allowed",
      [`public.${fn}`],
    );
    assert.equal(rows[0].allowed, true, `service_role must execute ${fn}`);
  }
  for (const table of F30_TABLES) {
    const authResult = await expectDenied(client, "authenticated", `SELECT count(*) FROM public.${table}`);
    if (!authResult.denied) {
      assert.equal(authResult.rowCount, 0, `authenticated saw rows in ${table}`);
    }
    const anonResult = await expectDenied(client, "anon", `SELECT count(*) FROM public.${table}`);
    if (!anonResult.denied) {
      assert.equal(anonResult.rowCount, 0, `anon saw rows in ${table}`);
    }
  }
  const rpcDenied = await expectDenied(
    client,
    "authenticated",
    `SELECT public.billing_account_balance('${accountId}'::uuid)`,
  );
  assert.equal(rpcDenied.denied, true);
  const { rows: controls } = await q(client, "SELECT id, purchases_paused FROM public.billing_controls");
  assert.equal(controls.length, 1);
  assert.equal(controls[0].id, true);
  assert.equal(controls[0].purchases_paused, false);
});

await pool.end();
console.log("ALL F30 DATABASE CHECKS PASSED");
