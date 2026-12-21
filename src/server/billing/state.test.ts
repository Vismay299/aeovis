import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getBillingState, weekStartUtc } from "./state.ts";
import type { AccountStore, BillingAccount, CreditBalance } from "./accounts.ts";

function makeAccount(over: Partial<BillingAccount> = {}): BillingAccount {
  return {
    id: "acc-1",
    ownerUserId: "user-1",
    status: "active",
    billingMode: "subscription",
    currency: "INR",
    interval: "month",
    brands: 1,
    creditsPerMonth: 1000,
    priceMinor: 519200,
    taxMinor: 79200,
    currentPeriodStart: "2026-12-01T00:00:00.000Z",
    currentPeriodEnd: "2027-01-01T00:00:00.000Z",
    nextGrantAt: null,
    pendingBrands: null,
    pendingCredits: null,
    pendingEffectiveAt: null,
    reauthSubscriptionId: null,
    cancelAtPeriodEnd: false,
    trialScanUsed: false,
    billingEmail: null,
    billingName: null,
    billingCountry: null,
    gstin: null,
    compNote: null,
    creditsLowNotifiedAt: null,
    createdAt: "2026-11-20T10:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...over,
  };
}

const BALANCE: CreditBalance = {
  available: 940,
  held: 60,
  planRemaining: 940,
  topupRemaining: 0,
  nextExpiry: "2027-01-01T00:00:00.000Z",
};

type Spy = {
  store: AccountStore;
  calls: string[];
};

function spyStore(over: {
  accountId?: string | null;
  account?: BillingAccount | null;
  slot?: "active" | "over_limit" | null;
  balance?: CreditBalance;
} = {}): Spy {
  const calls: string[] = [];
  const unused = () => {
    throw new Error("unexpected store call");
  };
  const store = {
    async accountIdForBrand() {
      calls.push("accountIdForBrand");
      return over.accountId === undefined ? "acc-1" : over.accountId;
    },
    async get() {
      calls.push("get");
      return over.account === undefined ? makeAccount() : over.account;
    },
    async getByOwner() {
      calls.push("getByOwner");
      return null;
    },
    async update() {
      calls.push("update");
    },
    async workspaces() {
      calls.push("workspaces");
      return [];
    },
    async slotFor() {
      calls.push("slotFor");
      return over.slot === undefined ? "active" : over.slot;
    },
    async chooseActiveBrands() {
      calls.push("chooseActiveBrands");
    },
    async setSlotStates() {
      calls.push("setSlotStates");
    },
    async balance() {
      calls.push("balance");
      return over.balance ?? BALANCE;
    },
    grant: unused,
    adjust: unused,
    hold: unused,
    attach: unused,
    settle: unused,
    claimIncludedScan: unused,
    settleSubjectHolds: unused,
    expireCredits: unused,
    monthlyGrants: unused,
    usage: unused,
    recentLedger: unused,
    listForOps: unused,
    accountSpend: unused,
  } as unknown as AccountStore;
  return { store, calls };
}

const strictAdmin = new Proxy(
  {},
  {
    get() {
      throw new Error("billing DB must not be touched");
    },
  },
) as unknown as SupabaseClient;

test("weekStartUtc returns the ISO Monday in UTC", () => {
  assert.equal(weekStartUtc(new Date("2026-12-21T00:00:00.000Z")), "2026-12-21"); // Monday
  assert.equal(weekStartUtc(new Date("2026-12-23T15:30:00.000Z")), "2026-12-21"); // Wednesday
  assert.equal(weekStartUtc(new Date("2026-12-27T23:59:59.999Z")), "2026-12-21"); // Sunday
  assert.equal(weekStartUtc(new Date("2026-12-28T00:00:00.000Z")), "2026-12-28"); // next Monday
  assert.equal(weekStartUtc(new Date("2027-01-01T10:00:00.000Z")), "2026-12-28"); // across year
  assert.equal(weekStartUtc(new Date("2026-03-01T23:00:00.000Z")), "2026-02-23"); // across month
});

test("getBillingState makes no store calls when the billing flag is off", async () => {
  const spy = spyStore();
  const state = await getBillingState(strictAdmin, "acme", {
    isFeatureEnabled: async () => false,
    store: spy.store,
  });
  assert.deepEqual(state, { managed: false });
  assert.deepEqual(spy.calls, []);
});

test("getBillingState defaults to isFeatureEnabled and is unmanaged with FEATURE_BILLING off", async () => {
  const spy = spyStore();
  const state = await getBillingState(strictAdmin, "flag-off-brand", {
    env: { FEATURE_BILLING: "off" },
    store: spy.store,
  });
  assert.deepEqual(state, { managed: false });
  assert.deepEqual(spy.calls, []);
});

test("getBillingState reads the account when FEATURE_BILLING is on", async () => {
  const spy = spyStore();
  const state = await getBillingState(strictAdmin, "flag-on-brand", {
    env: { FEATURE_BILLING: "on" },
    store: spy.store,
  });
  assert.equal(state.managed, true);
  assert.deepEqual(spy.calls, ["accountIdForBrand", "get", "slotFor", "balance"]);
});

test("getBillingState is unmanaged when the brand has no account or the account is not found", async () => {
  const noAccount = spyStore({ accountId: null });
  assert.deepEqual(
    await getBillingState(strictAdmin, "brand", {
      isFeatureEnabled: async () => true,
      store: noAccount.store,
    }),
    { managed: false },
  );
  assert.deepEqual(noAccount.calls, ["accountIdForBrand"]);

  const noRow = spyStore({ account: null });
  assert.deepEqual(
    await getBillingState(strictAdmin, "brand", {
      isFeatureEnabled: async () => true,
      store: noRow.store,
    }),
    { managed: false },
  );
  assert.deepEqual(noRow.calls, ["accountIdForBrand", "get"]);
});

test("getBillingState is unmanaged for an exempt account without reading slots or balance", async () => {
  const spy = spyStore({ account: makeAccount({ status: "exempt" }) });
  assert.deepEqual(
    await getBillingState(strictAdmin, "brand", {
      isFeatureEnabled: async () => true,
      store: spy.store,
    }),
    { managed: false },
  );
  assert.deepEqual(spy.calls, ["accountIdForBrand", "get"]);
});

test("getBillingState returns account, slot, balance and canSpend for managed workspaces", async () => {
  const spy = spyStore({
    account: makeAccount({ status: "active" }),
    slot: "active",
    balance: BALANCE,
  });
  const state = await getBillingState(strictAdmin, "brand", {
    isFeatureEnabled: async () => true,
    store: spy.store,
  });
  assert.equal(state.managed, true);
  if (!state.managed) return;
  assert.equal(state.accountId, "acc-1");
  assert.equal(state.account.status, "active");
  assert.equal(state.slot, "active");
  assert.deepEqual(state.balance, BALANCE);
  assert.equal(state.canSpend, true);
  assert.deepEqual(spy.calls, ["accountIdForBrand", "get", "slotFor", "balance"]);
});

test("canSpend requires an active slot and an active, past_due or comped status", async () => {
  const cases: Array<{
    status: BillingAccount["status"];
    slot: "active" | "over_limit" | null;
    expected: boolean;
  }> = [
    { status: "active", slot: "active", expected: true },
    { status: "past_due", slot: "active", expected: true },
    { status: "comped", slot: "active", expected: true },
    { status: "trial", slot: "active", expected: false },
    { status: "halted", slot: "active", expected: false },
    { status: "cancelled", slot: "active", expected: false },
    { status: "active", slot: "over_limit", expected: false },
    { status: "past_due", slot: "over_limit", expected: false },
    { status: "active", slot: null, expected: false },
  ];
  for (const c of cases) {
    const spy = spyStore({ account: makeAccount({ status: c.status }), slot: c.slot });
    const state = await getBillingState(strictAdmin, "brand", {
      isFeatureEnabled: async () => true,
      store: spy.store,
    });
    assert.equal(state.managed, true, `${c.status}/${String(c.slot)} is managed`);
    if (state.managed) {
      assert.equal(state.canSpend, c.expected, `${c.status}/${String(c.slot)} canSpend`);
      assert.equal(state.slot, c.slot === "active" ? "active" : "over_limit");
    }
  }
});
