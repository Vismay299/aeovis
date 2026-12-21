#!/usr/bin/env node
/**
 * F30 browser checks — plans, credits and billing (AC-27–AC-29).
 *
 * Every API response is a checked-in fixture under `tests/fixtures/f30/browser/`
 * or a deterministic transformation of one. External requests, including
 * `checkout.razorpay.com`, are blocked and counted; `window.Razorpay` is stubbed
 * in-page so Checkout never loads a script from the network.
 */
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.resolve(HERE, "../../tests/fixtures/f30/browser");
const origin = new URL(process.argv[2] || "http://127.0.0.1:3328");
assert.ok(
  ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname),
  "browser checks require a loopback app",
);
const output = path.resolve(process.argv[3] || "test_reports/f30-browser");
await mkdir(output, { recursive: true });

async function fixture(name) {
  return JSON.parse(await readFile(path.join(FIXTURES, name), "utf8"));
}
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}
function bodyOf(request) {
  try {
    return JSON.parse(request.postData() || "{}");
  } catch {
    return {};
  }
}
function response(route, status, body) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

const [
  user,
  membershipsOwner,
  membershipsMember,
  features,
  portalOverview,
  portalGsc,
  trial,
  active,
  halted,
  member,
  usagePeriod,
  usage30d,
  usageUsd,
  scanQuoteBlocked,
  scanQuoteWeeklyExtra,
  trialInr90000,
  unmanaged,
] = await Promise.all([
  fixture("user.json"),
  fixture("memberships-owner.json"),
  fixture("memberships-member.json"),
  fixture("features.json"),
  fixture("portal-overview.json"),
  fixture("portal-gsc.json"),
  fixture("overview-trial.json"),
  fixture("overview-active.json"),
  fixture("overview-halted.json"),
  fixture("overview-member.json"),
  fixture("usage-period.json"),
  fixture("usage-30d.json"),
  fixture("usage-usd.json"),
  fixture("quote-scan-insufficient.json"),
  fixture("quote-scan-weekly-extra.json"),
  fixture("overview-trial-inr90000.json"),
  fixture("overview-unmanaged.json"),
]);

const browser = await chromium.launch({ headless: true });
const results = [];
let totalExternal = 0;

function checkoutKindFor(body, inrUnitPaise = 88000) {
  const units = Math.round(
    (50 + 30 * (body.brands - 1) + 10 * ((body.credits - 1000) / 1000)) / 10,
  );
  const periodUnits = body.interval === "year" ? units * 10 : units;
  const inrTotal = periodUnits * Math.round(inrUnitPaise * 1.18);
  if (body.interval === "year") return { kind: "order", amountMinor: body.currency === "INR" ? inrTotal : periodUnits * 1000 };
  if (body.currency === "INR" && inrTotal > 1500000) {
    return { kind: "order", amountMinor: inrTotal };
  }
  return { kind: "subscription", amountMinor: body.currency === "INR" ? inrTotal : periodUnits * 1000 };
}

async function startCase({
  overview = trial,
  memberships = membershipsOwner,
  featureOverrides = {},
  quoteScan = scanQuoteBlocked,
} = {}) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    reducedMotion: "reduce",
  });
  await context.addInitScript(() => {
    window.__f30Razorpay = { opens: [], last: null };
    function QaRazorpay(options) {
      this.options = options;
      this.open = () => {
        window.__f30Razorpay.opens.push(options);
        window.__f30Razorpay.last = options;
      };
      this.on = () => {};
    }
    window.Razorpay = QaRazorpay;
  });
  const page = await context.newPage();
  const scenario = {
    overview: clone(overview),
    memberships: clone(memberships),
    quoteScan: clone(quoteScan),
    features: { ...clone(features).features, ...featureOverrides },
    writes: [],
    external: [],
  };

  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const appOrigin = origin.origin;

    if (url.hostname.endsWith(".supabase.co")) {
      if (method !== "GET" && method !== "HEAD") {
        scenario.writes.push({ method, path: url.pathname, fixture: "auth-only" });
      }
      if (url.pathname === "/auth/v1/token") {
        const token = `${Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url")}.${Buffer.from(
          JSON.stringify({ sub: user.id, exp: Math.floor(Date.now() / 1000) + 3600 }),
        ).toString("base64url")}.`;
        return response(route, 200, {
          access_token: token,
          token_type: "bearer",
          expires_in: 3600,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          refresh_token: token,
          user,
        });
      }
      if (url.pathname === "/auth/v1/user") return response(route, 200, user);
      if (url.pathname === "/rest/v1/rpc/accept_customer_team_invites") {
        return response(route, 200, null);
      }
      if (url.pathname.startsWith("/rest/v1/customer_brand_memberships")) {
        return response(route, 200, scenario.memberships);
      }
      return response(route, 200, null);
    }

    if (url.origin !== appOrigin) {
      scenario.external.push(`${method} ${url.origin}${url.pathname}`);
      totalExternal += 1;
      return route.abort("blockedbyclient");
    }

    if (
      url.pathname.startsWith("/api/customer/") &&
      method !== "GET" &&
      method !== "HEAD"
    ) {
      scenario.writes.push({ method, path: url.pathname, body: bodyOf(request) });
    }

    if (url.pathname === "/api/customer/features" && method === "GET") {
      return response(route, 200, { brandKey: "acme", features: scenario.features });
    }
    if (url.pathname === "/api/customer/overview" && method === "GET") {
      return response(route, 200, portalOverview);
    }
    if (url.pathname === "/api/customer/gsc" && method === "GET") {
      return response(route, 200, portalGsc);
    }
    if (url.pathname === "/api/customer/price/estimate" && method === "POST") {
      const body = bodyOf(request);
      if (body.action === "ai_visibility.scan.run") {
        return response(route, 200, scenario.quoteScan);
      }
      return response(route, 500, {
        code: "fixture_missing",
        error: "No fixture quote for this action.",
      });
    }
    if (url.pathname === "/api/customer/billing" && method === "GET") {
      return response(route, 200, scenario.overview);
    }
    if (url.pathname === "/api/customer/billing/usage" && method === "GET") {
      const range = url.searchParams.get("range") || "period";
      return response(route, 200, range === "period" ? usagePeriod : usage30d);
    }
    if (url.pathname === "/api/customer/billing/checkout" && method === "POST") {
      const body = bodyOf(request);
      const kind = checkoutKindFor(body, scenario.overview?.checkout?.inrUnitPaise ?? 88000);
      const base = {
        keyId: "rzp_test_EXAMPLE",
        amountMinor: kind.amountMinor,
        currency: body.currency,
        name: "Perceev",
        description: "Acme plan",
        prefill: { email: user.email, name: body.billingName || null },
      };
      return response(route, 200, {
        checkout:
          kind.kind === "subscription"
            ? { kind: "subscription", subscriptionId: "sub_f30", ...base }
            : { kind: "order", orderId: "order_f30", ...base },
      });
    }
    if (url.pathname === "/api/customer/billing/confirm" && method === "POST") {
      scenario.overview = clone(active);
      return response(route, 200, { overview: scenario.overview });
    }
    if (url.pathname === "/api/customer/billing/change" && method === "POST") {
      const body = bodyOf(request);
      return response(route, 200, {
        checkout: null,
        scheduled: {
          brands: body.brands,
          credits: body.credits,
          effectiveAt: "2027-01-21T00:00:00.000Z",
        },
      });
    }
    if (url.pathname === "/api/customer/billing/cancel" && method === "POST") {
      scenario.overview = { ...scenario.overview, cancelAtPeriodEnd: true };
      return response(route, 200, { overview: scenario.overview });
    }
    if (url.pathname === "/api/customer/billing/topup" && method === "POST") {
      return response(route, 200, {
        checkout: {
          kind: "order",
          keyId: "rzp_test_EXAMPLE",
          orderId: "order_topup_f30",
          amountMinor: 103840,
          currency: "INR",
          name: "Perceev",
          description: "Top-up",
          prefill: { email: user.email, name: null },
        },
      });
    }
    if (url.pathname === "/api/customer/billing/brands" && method === "PUT") {
      const activeKeys = new Set(bodyOf(request).activeBrandKeys || []);
      scenario.overview.workspaces = (scenario.overview.workspaces || []).map(
        (workspace) => ({
          ...workspace,
          slotState: activeKeys.has(workspace.brandKey) ? "active" : "over_limit",
        }),
      );
      return response(route, 200, { overview: scenario.overview });
    }
    if (url.pathname === "/api/customer/scan" && method === "POST") {
      return response(route, 201, { job_id: "job-scan-f30", status: "pending" });
    }
    if (url.pathname === "/api/customer/usage" && method === "GET") {
      return response(route, 200, usageUsd);
    }
    if (url.pathname.startsWith("/api/customer/") && method === "GET") {
      return response(route, 200, {});
    }

    return route.continue();
  });

  await page.goto(new URL("/login", origin).href, { waitUntil: "domcontentloaded" });
  const emailButton = page.getByRole("button", { name: "Continue with email" });
  await emailButton
    .or(page.locator("#email"))
    .first()
    .waitFor({ state: "visible", timeout: 30000 });
  if (await emailButton.isVisible()) await emailButton.click();
  await page.fill("#email", user.email);
  await page.fill("#password", "qa-password-not-a-secret");
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((url) => url.pathname === "/portal", { timeout: 30000 });
  return { context, page, scenario };
}

async function setRange(page, label, value) {
  const input = page.getByLabel(label);
  await input.evaluate((el, next) => {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    ).set;
    setter.call(el, String(next));
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }, value);
}

async function record(id, run) {
  const startedAt = new Date().toISOString();
  try {
    const { details, ...rest } = await run();
    const result = {
      case: id,
      outcome: "ok",
      startedAt,
      endedAt: new Date().toISOString(),
      details: details || null,
      ...rest,
    };
    results.push(result);
    await writeFile(path.join(output, `${id}.json`), JSON.stringify(result, null, 2));
    return result;
  } catch (error) {
    const result = {
      case: id,
      outcome: "fail",
      startedAt,
      endedAt: new Date().toISOString(),
      error: error.stack || error.message,
    };
    results.push(result);
    await writeFile(path.join(output, `${id}.json`), JSON.stringify(result, null, 2));
    process.exitCode = 1;
    console.error(`${id}: FAIL — ${error.message}`);
    return result;
  }
}

try {
  // Opt-in visual evidence: F30_SCREENSHOT_DIR=<dir> saves a full-page PNG per scenario.
  async function snap(page, id) {
    const dir = process.env.F30_SCREENSHOT_DIR;
    if (!dir) return;
    await mkdir(dir, { recursive: true });
    await page.screenshot({ path: path.join(dir, `${id}.png`), fullPage: true });
  }

  await record("B1", async () => {
    const { context, page, scenario } = await startCase();
    try {
      await page.goto(new URL("/portal/settings/billing", origin).href, {
        waitUntil: "networkidle",
      });
      await page.getByText("Free trial").first().waitFor();
      const main = await page.locator("main").innerText();
      assert.match(main, /Your free scan: available/);
      const price = page.locator('[data-slot="billing-price"]');
      await price.waitFor();
      assert.equal((await price.innerText()).trim(), "₹5,192 a month incl. 18% GST");

      await page.getByRole("button", { name: "$ USD" }).click();
      await page.getByRole("button", { name: "Team", exact: true }).click();
      await page.getByText("$130 a month").waitFor();
      assert.equal((await price.innerText()).trim(), "$130 a month");
      assert.match(
        await page.locator("main").innerText(),
        /USD plans are charged to an international card\./,
      );

      await page.getByRole("button", { name: "₹ INR" }).click();
      await page
        .getByText("₹13,499.20 a month incl. 18% GST")
        .waitFor();

      await setRange(page, "Brands", 2);
      await page.getByText("₹10,384 a month incl. 18% GST").waitFor();

      await page.getByRole("button", { name: "Agency", exact: true }).click();
      await page
        .getByText(
          "Above ₹15,000 a month, RBI rules need your approval for every auto-debit, so this plan is billed by a monthly payment link instead.",
        )
        .waitFor();

      assert.deepEqual(scenario.external, []);
      await snap(page, "B1");
      return {
        details:
          "Trial page renders; sliders and presets update the live price; Team is $130 a month in USD and ₹13,499.20 incl. 18% GST in INR; the RBI notice appears above ₹15,000 a month.",
        writes: scenario.writes,
        external: scenario.external,
      };
    } finally {
      await context.close();
    }
  });

  await record("B2", async () => {
    const { context, page, scenario } = await startCase();
    try {
      await page.goto(new URL("/portal/settings/billing", origin).href, {
        waitUntil: "networkidle",
      });
      await page.getByRole("button", { name: "Team", exact: true }).click();
      await page.getByRole("button", { name: "Subscribe" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("heading", { name: "Billing details" }).waitFor();
      await page.locator("#billing-name").fill("Acme Billing");
      await page.locator("#billing-gstin").fill("27ABCDE1234F1Z5");
      await dialog.getByRole("button", { name: "Continue to payment" }).click();

      await page.waitForFunction(() => window.__f30Razorpay?.opens?.length === 1);
      const opened = await page.evaluate(() => window.__f30Razorpay.last);
      assert.equal(opened.key, "rzp_test_EXAMPLE");
      assert.equal(opened.subscription_id, "sub_f30");
      assert.equal(opened.name, "Perceev");
      assert.ok(opened.description);
      assert.equal(opened.prefill.email, user.email);
      assert.match(opened.theme.color, /^#[0-9a-fA-F]{3,6}$/);

      const checkoutWrite = scenario.writes.find(
        (write) => write.path === "/api/customer/billing/checkout",
      );
      assert.equal(checkoutWrite.body.billingCountry, "IN");
      assert.equal(checkoutWrite.body.currency, "INR");
      assert.equal(checkoutWrite.body.brands, 3);
      assert.equal(checkoutWrite.body.credits, 3000);
      assert.equal(checkoutWrite.body.interval, "month");
      assert.equal(checkoutWrite.body.billingName, "Acme Billing");
      assert.equal(checkoutWrite.body.gstin, "27ABCDE1234F1Z5");
      assert.ok(checkoutWrite.body.idempotencyKey);
      assert.equal("brandKey" in checkoutWrite.body, false);

      await page.evaluate(() => {
        window.__f30Razorpay.last.handler({
          razorpay_payment_id: "pay_f30",
          razorpay_signature: "sig_f30",
        });
      });
      await page.getByText("Payment received. Your plan is active.").waitFor();
      const confirmWrite = scenario.writes.find(
        (write) => write.path === "/api/customer/billing/confirm",
      );
      assert.deepEqual(confirmWrite.body, {
        brand_key: "acme",
        kind: "subscription",
        subscriptionId: "sub_f30",
        paymentId: "pay_f30",
        signature: "sig_f30",
      });
      await page.getByText("Your plan", { exact: true }).waitFor();
      assert.match(await page.locator("main").innerText(), /₹13,499\.20 a month/);
      assert.deepEqual(scenario.external, []);
      await snap(page, "B2");
      return {
        details:
          "Billing details are collected before the first checkout; stubbed Razorpay Checkout opens with the subscription; the handler posts /confirm and the page shows the active plan.",
        writes: scenario.writes,
        external: scenario.external,
      };
    } finally {
      await context.close();
    }
  });

  await record("B3", async () => {
    const { context, page, scenario } = await startCase({ overview: halted });
    try {
      await page.goto(new URL("/portal/settings/billing", origin).href, {
        waitUntil: "networkidle",
      });
      await page
        .getByText("Your plan is paused because payments failed.")
        .waitFor();
      const link = page.getByRole("link", { name: "Update payment" });
      await link.waitFor();
      assert.equal(
        await link.getAttribute("href"),
        "https://rzp.io/i/f30-reauth-example",
      );
      assert.deepEqual(scenario.external, []);
      await snap(page, "B3");
      return {
        details: "A halted account shows the destructive alert and the re-authorise action.",
        writes: scenario.writes,
        external: scenario.external,
      };
    } finally {
      await context.close();
    }
  });

  await record("B4", async () => {
    const { context, page, scenario } = await startCase({
      overview: member,
      memberships: membershipsMember,
    });
    try {
      await page.goto(new URL("/portal/settings/billing", origin).href, {
        waitUntil: "networkidle",
      });
      await page.getByText("Billing is managed by o***@acme.example.").waitFor();
      const main = await page.locator("main").innerText();
      assert.match(main, /Your plan/);
      assert.match(main, /credits/);
      assert.doesNotMatch(
        main,
        /Choose your plan|Subscribe|Cancel plan|Buy top-up|Save active brands/,
      );
      // Sign-in (/auth/v1/token) and the portal shell's invite RPC are not billing writes.
      const billingWrites = scenario.writes.filter((write) =>
        String(write.path).startsWith("/api/customer/billing"),
      );
      assert.deepEqual(billingWrites, [], "a member performs no billing writes");
      assert.deepEqual(scenario.external, []);
      await snap(page, "B4");
      return {
        details:
          "A member sees the read-only plan, credits and the owner's masked email, with no purchase or change controls and no writes.",
        writes: scenario.writes,
        external: scenario.external,
      };
    } finally {
      await context.close();
    }
  });

  await record("B5", async () => {
    const { context, page, scenario } = await startCase({ overview: active });
    try {
      await page.goto(new URL("/portal", origin).href, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Run scan" }).first().click();
      const dialog = page.getByRole("dialog");
      await dialog
        .getByText("You need 40 credits for this. You have 10.")
        .waitFor();
      await dialog
        .getByText(
          "Buy more credits or raise your monthly credits in Settings → Billing.",
        )
        .waitFor();
      const cta = dialog.getByRole("link", { name: "Go to billing" });
      await cta.waitFor();
      assert.equal(await cta.getAttribute("href"), "/portal/settings/billing");
      assert.equal(
        await dialog.getByRole("button", { name: "Run scan" }).isDisabled(),
        true,
        "a credits-blocked quote cannot be confirmed",
      );
      assert.equal(
        scenario.writes.some((write) => write.path === "/api/customer/scan"),
        false,
        "a blocked credits quote never posts the scan",
      );
      assert.deepEqual(scenario.external, []);
      await snap(page, "B5");
      return {
        details:
          "An insufficient-credits scan quote shows the blocked message, recovery sentence and the Go to billing link; no scan is started.",
        writes: scenario.writes,
        external: scenario.external,
      };
    } finally {
      await context.close();
    }
  });

  await record("B6", async () => {
    const { context, page, scenario } = await startCase({ overview: active });
    try {
      await page.goto(new URL("/portal/usage", origin).href, {
        waitUntil: "networkidle",
      });
      await page.getByText("Credits used").waitFor();
      const main = await page.locator("main").innerText();
      assert.match(main, /240 credits/);
      assert.match(main, /Scans/);
      assert.match(main, /Keyword research/);
      assert.match(main, /Recent debits/);
      assert.doesNotMatch(main, /Spend by feature|Monthly budget|Spend limits/);
      assert.deepEqual(scenario.external, []);
      await snap(page, "B6");
      return {
        details:
          "A billing-managed workspace sees credits usage (groups and recent debits) on /portal/usage instead of the USD spend view.",
        writes: scenario.writes,
        external: scenario.external,
      };
    } finally {
      await context.close();
    }
  });

  await record("B7", async () => {
    const { context, page, scenario } = await startCase({ overview: active });
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(new URL("/portal/settings/billing", origin).href, {
        waitUntil: "networkidle",
      });
      await page.getByText("Choose your plan").waitFor();
      const widths = await page.evaluate(() => ({
        client: document.documentElement.clientWidth,
        scroll: document.documentElement.scrollWidth,
      }));
      assert.ok(
        widths.scroll <= widths.client,
        `billing 390px overflows: ${JSON.stringify(widths)}`,
      );
      const stacked = await page.evaluate(() => {
        const plan = document.querySelector('[data-slot="billing-plan-card"]');
        const credits = document.querySelector('[data-slot="billing-credits-card"]');
        if (!plan || !credits) return null;
        const a = plan.getBoundingClientRect();
        const b = credits.getBoundingClientRect();
        return b.top >= a.bottom - 1;
      });
      assert.equal(stacked, true, "plan and credits stack in one column at 390px");

      await page.goto(new URL("/portal/usage", origin).href, {
        waitUntil: "networkidle",
      });
      await page.getByText("Credits used").waitFor();
      const usageWidths = await page.evaluate(() => ({
        client: document.documentElement.clientWidth,
        scroll: document.documentElement.scrollWidth,
      }));
      assert.ok(
        usageWidths.scroll <= usageWidths.client,
        `credits usage 390px overflows: ${JSON.stringify(usageWidths)}`,
      );
      assert.deepEqual(scenario.external, []);
      await snap(page, "B7");
      return {
        details:
          "At 390px the billing page stacks in one column and neither the billing page nor the credits usage page scrolls horizontally.",
        viewport: { billing: widths, usage: usageWidths },
        writes: scenario.writes,
        external: scenario.external,
      };
    } finally {
      await context.close();
    }
  });

  await record("B8", async () => {
    const { context, page, scenario } = await startCase({
      overview: active,
      quoteScan: scanQuoteWeeklyExtra,
    });
    try {
      await page.goto(new URL("/portal", origin).href, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Run scan" }).first().click();
      const dialog = page.getByRole("dialog");
      await dialog
        .getByText(
          "Your weekly scan covers 30 questions. The 10 extra questions use 110 credits.",
        )
        .waitFor();
      const dialogText = await dialog.innerText();
      assert.doesNotMatch(dialogText, /Included in your plan\./);
      assert.doesNotMatch(dialogText, /Up to \$/);
      assert.match(dialogText, /200 credits available/);
      assert.equal(
        scenario.writes.some((write) => write.path === "/api/customer/scan"),
        false,
        "opening the review dialog does not start the scan",
      );
      assert.deepEqual(scenario.external, []);
      await snap(page, "B8");
      return {
        details:
          "A weekly included scan with 40 questions on AI Overview + Perplexity shows the 10-extra-question 110-credit sentence and not the Included copy.",
        writes: scenario.writes,
        external: scenario.external,
      };
    } finally {
      await context.close();
    }
  });

  await record("B9", async () => {
    const { context, page, scenario } = await startCase({ overview: trialInr90000 });
    try {
      await page.goto(new URL("/portal/settings/billing", origin).href, {
        waitUntil: "networkidle",
      });
      await page.getByText("Choose your plan").waitFor();
      const price = page.locator('[data-slot="billing-price"]');
      await price.waitFor();
      assert.equal((await price.innerText()).trim(), "₹5,310 a month incl. 18% GST");
      const main = await page.locator("main").innerText();
      assert.match(main, /1 × 1,000 credits · ₹1,062, valid 12 months/);
      assert.doesNotMatch(main, /₹5,192|₹1,038\.40/);
      assert.deepEqual(scenario.external, []);
      await snap(page, "B9");
      return {
        details:
          "With checkout.inrUnitPaise = 90000 the live plan price is ₹5,310 a month incl. 18% GST and the top-up price is ₹1,062, not the 88,000 defaults.",
        writes: scenario.writes,
        external: scenario.external,
      };
    } finally {
      await context.close();
    }
  });

  await record("B10", async () => {
    const { context, page, scenario } = await startCase({
      overview: active,
      featureOverrides: { usage_page: false },
    });
    try {
      await page.goto(new URL("/portal/usage", origin).href, {
        waitUntil: "networkidle",
      });
      await page.getByText("Credits used").waitFor();
      const managedMain = await page.locator("main").innerText();
      assert.match(managedMain, /Recent debits/);
      assert.doesNotMatch(managedMain, /Spend by feature/);

      scenario.overview = clone(unmanaged);
      await page.reload({ waitUntil: "networkidle" });
      await page
        .getByText("Usage is not available for this workspace yet.")
        .waitFor();
      const unmanagedMain = await page.locator("main").innerText();
      assert.doesNotMatch(
        unmanagedMain,
        /Credits used|Spend by feature|Monthly budget/,
      );
      assert.deepEqual(scenario.external, []);
      await snap(page, "B10");
      return {
        details:
          "With usage_page off and billing on, a managed workspace still sees credits usage; an unmanaged workspace sees the original unavailable empty state.",
        writes: scenario.writes,
        external: scenario.external,
      };
    } finally {
      await context.close();
    }
  });
} finally {
  await browser.close();
  const summary = {
    suite: "f30-browser",
    scenarios: results.length,
    passed: results.filter((result) => result.outcome === "ok").length,
    failed: results.filter((result) => result.outcome === "fail").length,
    externalRequests: totalExternal,
    writesRecorded: results.reduce(
      (sum, result) => sum + (result.writes?.length || 0),
      0,
    ),
    results,
  };
  await writeFile(path.join(output, "report.json"), JSON.stringify(summary, null, 2));
  if (
    summary.failed === 0 &&
    summary.scenarios === 10 &&
    summary.externalRequests === 0
  ) {
    console.log("ok 10 scenarios");
    console.log("0 external requests");
  } else {
    console.error(
      `failed ${summary.failed} of ${summary.scenarios} scenarios; ${summary.externalRequests} external requests`,
    );
    process.exitCode = 1;
  }
}
