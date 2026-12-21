// F30 R3-F13 — the usage route only bypasses the `usage_page` gate when the
// billing overview confirms the workspace is billing-managed.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { compileJsx, renderToHtml, textOf } from "../../../server/renderHarness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const mocks = {
  portal: { brandKey: "acme", features: { usage_page: false, billing: true } },
  billing: { isPending: true, isError: false, data: undefined },
  enabled: null,
};

async function loadPage() {
  const page = await compileJsx(path.join(here, "page.tsx"), {
    typescript: true,
    modules: new Map([
      ["react", React],
      [
        "@/components/app/EmptyState",
        {
          EmptyState: ({ title }) =>
            React.createElement("div", { "data-slot": "empty-state" }, title),
        },
      ],
      ["@/components/portal/PortalShell", { usePortal: () => mocks.portal }],
      [
        "@/components/portal/billing/hooks/useBilling",
        {
          useBillingOverview: (_brandKey, opts) => {
            mocks.enabled = opts?.enabled ?? null;
            return mocks.billing;
          },
        },
      ],
      [
        "@/components/portal/usage/UsagePage",
        {
          UsagePage: ({ brandKey }) =>
            React.createElement("div", { "data-slot": "usage-page" }, brandKey),
          UsageSkeleton: () =>
            React.createElement("div", { "data-slot": "usage-skeleton" }, "loading"),
        },
      ],
    ]),
  });
  return page.default;
}

function renderPage(Page) {
  return renderToHtml(Page, {});
}

test("F30: usage_page off + billing on shows loading while the billing overview is unknown", async () => {
  const Page = await loadPage();
  mocks.portal = { brandKey: "acme", features: { usage_page: false, billing: true } };
  mocks.billing = { isPending: true, isError: false, data: undefined };
  const html = renderPage(Page);
  assert.match(html, /data-slot="usage-skeleton"/);
  assert.doesNotMatch(html, /data-slot="usage-page"|data-slot="empty-state"/);
  assert.equal(mocks.enabled, true);
});

test("F30: usage_page off + billing on + unmanaged shows the original empty state", async () => {
  const Page = await loadPage();
  mocks.portal = { brandKey: "acme", features: { usage_page: false, billing: true } };
  mocks.billing = {
    isPending: false,
    isError: false,
    data: { brandKey: "acme", managed: false },
  };
  const html = renderPage(Page);
  assert.match(textOf(html), /Usage is not available for this workspace yet\./);
  assert.doesNotMatch(html, /data-slot="usage-page"|data-slot="usage-skeleton"/);
});

test("F30: usage_page off + billing on + managed shows the usage page", async () => {
  const Page = await loadPage();
  mocks.portal = { brandKey: "acme", features: { usage_page: false, billing: true } };
  mocks.billing = {
    isPending: false,
    isError: false,
    data: { brandKey: "acme", managed: true },
  };
  const html = renderPage(Page);
  assert.match(html, /data-slot="usage-page"/);
  assert.doesNotMatch(html, /data-slot="empty-state"/);
});

test("F30: usage_page off + billing off keeps the original gate without querying billing", async () => {
  const Page = await loadPage();
  mocks.portal = { brandKey: "acme", features: { usage_page: false, billing: false } };
  mocks.billing = { isPending: true, isError: false, data: undefined };
  const html = renderPage(Page);
  assert.match(textOf(html), /Usage is not available for this workspace yet\./);
  assert.equal(mocks.enabled, false);
});

test("F30: usage_page on renders the usage page regardless of billing status", async () => {
  const Page = await loadPage();
  mocks.portal = { brandKey: "acme", features: { usage_page: true, billing: true } };
  mocks.billing = {
    isPending: false,
    isError: false,
    data: { brandKey: "acme", managed: false },
  };
  const html = renderPage(Page);
  assert.match(html, /data-slot="usage-page"/);
  assert.doesNotMatch(html, /data-slot="empty-state"/);
});
