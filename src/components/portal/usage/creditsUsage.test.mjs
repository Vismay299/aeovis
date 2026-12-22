// qa19-6 / qa19-8 / qa04-1 — the credits usage view never shows an internal
// workspace id, names the same time span as the data it fetched, and the usage
// page adds no second page frame inside the portal shell's PageFrame.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import {
  compileJsx,
  nullComponent,
  passThroughExports,
  renderToHtml,
  textOf,
} from "../../../server/renderHarness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
function passthrough(tag) {
  function Passthrough({ children }) {
    return React.createElement(tag, null, children);
  }
  return Passthrough;
}

const WORKSPACE_ID = "13d353a4-10fc-4568-ab90-342a305ef120";
const OTHER_ID = "8f0c2b7e-0000-4000-8000-000000000002";

const usageMock = {
  query: { isPending: false, isError: false, isFetching: false, data: null, refetch() {} },
  calls: [],
};

async function loadCreditsUsage() {
  return compileJsx(path.join(here, "CreditsUsage.tsx"), {
    typescript: true,
    modules: new Map([
      ["react", React],
      ["@/components/app/cost/CostReviewDialog", { formatCredits: (n) => `${Number(n).toLocaleString("en-US")} ${n === 1 ? "credit" : "credits"}` }],
      ["@/components/ui/badge", { Badge: passthrough("span") }],
      ["@/components/ui/button", { Button: passthrough("button") }],
      [
        "@/components/ui/card",
        {
          Card: passthrough("div"),
          CardContent: passthrough("div"),
          CardHeader: passthrough("div"),
          CardTitle: passthrough("h2"),
        },
      ],
      ["@/components/ui/skeleton", { Skeleton: nullComponent }],
      ["@/components/ui/table", passThroughExports],
      ["@/components/ui/tooltip", passThroughExports],
      ["@/components/app/EmptyState", { EmptyState: ({ title }) => React.createElement("p", null, title) }],
      ["@/components/app/ErrorState", { ErrorState: ({ message }) => React.createElement("p", null, message) }],
      [
        "@/components/portal/billing/hooks/useBilling",
        {
          useBillingUsage: (brandKey, range) => {
            usageMock.calls.push({ brandKey, range });
            return usageMock.query;
          },
        },
      ],
      [
        "@/shared/format",
        { formatTimestamp: () => "22 Dec 2026, 10:00", relativeTime: () => "2 hours ago" },
      ],
      ["./UsageSection", await compileJsx(path.join(here, "UsageSection.tsx"), {
        typescript: true,
        modules: new Map([["react", React]]),
      })],
    ]),
  });
}

const usageData = {
  totalCredits: 72,
  groups: [{ group: "research", label: "Research", credits: 72 }],
  recent: [
    { kind: "debit", credits: 38, action: "keywords.research.run", label: "Keyword research", brandKey: WORKSPACE_ID, createdAt: "2026-12-22T08:00:00.000Z" },
    { kind: "debit", credits: 34, action: "domain.lookup.run", label: "Domain lookup", brandKey: OTHER_ID, createdAt: "2026-12-22T07:00:00.000Z" },
  ],
};

test("qa19-6: debitWorkspaceName never returns an internal id", async () => {
  const { debitWorkspaceName } = await loadCreditsUsage();
  const one = [{ brandKey: WORKSPACE_ID, displayName: "Viento Blinds" }];
  const two = [...one, { brandKey: OTHER_ID, displayName: "Second Brand" }];
  // One workspace on the account: every debit is its own, so no label.
  assert.equal(debitWorkspaceName({ brandKey: WORKSPACE_ID }, one), null);
  assert.equal(debitWorkspaceName({ brandKey: WORKSPACE_ID }, two), "Viento Blinds");
  assert.equal(debitWorkspaceName({ brandKey: "unknown" }, two), null);
  assert.equal(debitWorkspaceName({ brandKey: null }, two), null);
  assert.equal(debitWorkspaceName({ brandKey: WORKSPACE_ID }, null), null);
  // A name that is only the key again is not a name.
  assert.equal(
    debitWorkspaceName({ brandKey: WORKSPACE_ID }, [
      { brandKey: WORKSPACE_ID, displayName: WORKSPACE_ID },
      { brandKey: OTHER_ID, displayName: "Second Brand" },
    ]),
    null,
  );
});

test("qa19-6: recent debits show workspace names, never the raw workspace id", async () => {
  const { CreditsUsage } = await loadCreditsUsage();
  usageMock.query = { ...usageMock.query, data: usageData };

  const withoutNames = renderToHtml(CreditsUsage, { brandKey: WORKSPACE_ID });
  assert.doesNotMatch(textOf(withoutNames), new RegExp(WORKSPACE_ID));
  assert.doesNotMatch(textOf(withoutNames), new RegExp(OTHER_ID));
  assert.doesNotMatch(textOf(withoutNames), /Workspace/);

  const withNames = textOf(
    renderToHtml(CreditsUsage, {
      brandKey: WORKSPACE_ID,
      workspaces: [
        { brandKey: WORKSPACE_ID, displayName: "Viento Blinds" },
        { brandKey: OTHER_ID, displayName: "Second Brand" },
      ],
    }),
  );
  assert.match(withNames, /Viento Blinds/);
  assert.match(withNames, /Second Brand/);
  assert.doesNotMatch(withNames, new RegExp(WORKSPACE_ID));
  assert.doesNotMatch(withNames, /\$/);
});

test("qa19-8: the card label and empty copy name the range that was fetched", async () => {
  const { CreditsUsage } = await loadCreditsUsage();
  usageMock.calls = [];
  usageMock.query = {
    ...usageMock.query,
    data: { totalCredits: 0, groups: [], recent: [] },
  };
  const text = textOf(renderToHtml(CreditsUsage, { brandKey: WORKSPACE_ID, range: "30d" }));
  assert.deepEqual(usageMock.calls.at(-1), { brandKey: WORKSPACE_ID, range: "30d" });
  assert.match(text, /Last 30 days/);
  assert.match(text, /No credits used in the last 30 days\./);
  assert.doesNotMatch(text, /this period/i);
});

async function loadUsagePage(billingData) {
  const creditsProps = [];
  const mod = await compileJsx(path.join(here, "UsagePage.tsx"), {
    typescript: true,
    modules: new Map([
      ["react", React],
      ["@/components/app/cost/CostReviewDialog", { formatCredits: (n) => `${Number(n).toLocaleString("en-US")} ${n === 1 ? "credit" : "credits"}` }],
      ["lucide-react", { Info: nullComponent }],
      ["@/components/ui/button", { Button: passthrough("button") }],
      ["@/components/ui/card", passThroughExports],
      ["@/components/ui/alert", passThroughExports],
      ["@/components/ui/skeleton", { Skeleton: nullComponent }],
      ["@/components/ui/select", passThroughExports],
      [
        "@/components/app/PageHeader",
        {
          PageHeader: ({ title, description }) =>
            React.createElement(
              "header",
              { "data-slot": "page-header" },
              React.createElement("h1", null, title),
              React.createElement("p", null, description),
            ),
        },
      ],
      ["@/components/app/ErrorState", { ErrorState: nullComponent }],
      [
        "@/components/app/workspace/WorkspaceContext",
        { useWorkspace: () => ({ brandKey: WORKSPACE_ID, features: { billing: true } }) },
      ],
      [
        "@/components/app/hooks/useUrlSearchState",
        { useUrlSearchState: (_schema, defaults) => [defaults, () => {}] },
      ],
      [
        "@/components/portal/billing/hooks/useBilling",
        {
          useBillingOverview: () => ({ isPending: false, isError: false, data: billingData }),
        },
      ],
      ["@/shared/money", { formatUsd: (value) => `$${value}` }],
      ["@/shared/costs", {}],
      ["@/shared/telemetry/client", { trackEvent() {} }],
      [
        "./hooks/useUsage",
        {
          useUsage: () => ({ isPending: true, isError: false, data: undefined }),
          viewerTimeZone: () => "UTC",
        },
      ],
      ["@/components/kokonutui/liquid-gauge", { default: nullComponent }],
      [
        "./CreditsUsage",
        {
          CreditsUsage: (props) => {
            creditsProps.push(props);
            return React.createElement("div", { "data-slot": "credits-usage" });
          },
        },
      ],
      ["./UsageLimits", { UsageLimits: nullComponent }],
      ["./UsageChart", { UsageChart: nullComponent }],
      ["./UsageByFeature", { UsageByFeature: nullComponent }],
      ["./UsageRecent", { UsageRecent: nullComponent }],
      ["./UsageSection", { UsageSection: passthrough("section") }],
    ]),
  });
  return { UsagePage: mod.UsagePage, creditsProps };
}

test("qa19-8 / qa19-6 / qa04-1: managed usage page matches its range, passes names, adds no frame", async () => {
  const workspaces = [
    { brandKey: WORKSPACE_ID, displayName: "Viento Blinds", slotState: "active" },
  ];
  const { UsagePage, creditsProps } = await loadUsagePage({
    brandKey: WORKSPACE_ID,
    managed: true,
    workspaces,
  });
  const html = renderToHtml(UsagePage, { brandKey: WORKSPACE_ID });
  const text = textOf(html);
  assert.match(text, /How your plan credits were used in the last 30 days\./);
  assert.doesNotMatch(text, /this period/i);
  assert.equal(creditsProps.length, 1);
  assert.equal(creditsProps[0].range, "30d");
  assert.equal(creditsProps[0].workspaces, workspaces);
  // The shell's PageFrame owns padding and max width (qa04-1).
  assert.doesNotMatch(html, /max-w-7xl|px-4|md:px-6|pb-24/);
});
