// qa10-1: the research pages read their feature flag from
// /api/customer/features, which lands after the shell renders. Reading the
// not-yet-loaded flags (null) as "off" flashed "This page is not available for
// your workspace yet" on every cold load. The gate must show the skeleton
// while the flags load, a retry if they failed, the unavailable state only for
// a flag that is really off, and the page otherwise.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { compileJsx, renderToHtml, textOf } from "../../../server/renderHarness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const on = (features) => features.keyword_research === true;

async function loadGate({ features, isError = false }) {
  const refetches = [];
  const mod = await compileJsx(path.join(here, "ResearchFeatureGate.tsx"), {
    typescript: true,
    modules: new Map([
      ["react", React],
      ["@tanstack/react-query", {
        useQuery: () => ({ isError, isFetching: false, refetch: () => refetches.push(1) }),
      }],
      ["@/components/app/EmptyState", {
        EmptyState: ({ title, description }) => React.createElement("div", { "data-state": "unavailable" }, title, " ", description),
      }],
      ["@/components/app/ErrorState", {
        ErrorState: ({ title, message }) => React.createElement("div", { "data-state": "error" }, title, " ", message, " Retry"),
      }],
      ["@/components/app/SkeletonPresets", {
        SkeletonPageContent: () => React.createElement("div", { "data-state": "loading" }),
      }],
      ["@/components/app/workspace/WorkspaceContext", {
        useWorkspace: () => ({ brandKey: "acme", features, isOwner: true }),
      }],
      ["@/shared/query/portalQueries", {
        featuresQueryOptions: (brandKey) => ({ queryKey: ["features", brandKey], queryFn: async () => ({}) }),
      }],
    ]),
  });
  return { mod, refetches };
}

function render(mod, props = {}) {
  return renderToHtml(mod.ResearchFeatureGate, {
    isEnabled: on,
    unavailableDescription: "Ask Perceev support to turn on keyword research.",
    children: React.createElement("main", { "data-state": "page" }, "Keyword Research"),
    ...props,
  });
}

test("flags still loading: the skeleton, never the unavailable state", async () => {
  const { mod } = await loadGate({ features: null });
  const html = render(mod);
  assert.match(html, /data-state="loading"/);
  assert.doesNotMatch(textOf(html), /not available/);
  assert.doesNotMatch(textOf(html), /Keyword Research/);
});

test("flags failed to load: a retryable error, not 'ask support'", async () => {
  const { mod } = await loadGate({ features: null, isError: true });
  const html = render(mod);
  assert.match(html, /data-state="error"/);
  assert.doesNotMatch(textOf(html), /Ask Perceev support/);
});

test("flag off: the unavailable state", async () => {
  const { mod } = await loadGate({ features: { keyword_research: false } });
  const html = render(mod);
  assert.match(html, /data-state="unavailable"/);
  assert.match(textOf(html), /not available for your workspace yet/);
});

test("flag on: the page itself", async () => {
  const { mod } = await loadGate({ features: { keyword_research: true } });
  const html = render(mod);
  assert.match(html, /data-state="page"/);
  assert.doesNotMatch(textOf(html), /not available/);
});

test("featureGateState covers every case without rendering", async () => {
  const { mod } = await loadGate({ features: null });
  const { featureGateState } = mod;
  assert.equal(featureGateState(null, on, false), "loading");
  assert.equal(featureGateState(undefined, on, false), "loading");
  assert.equal(featureGateState(null, on, true), "error");
  assert.equal(featureGateState({}, on, false), "unavailable");
  assert.equal(featureGateState({ keyword_research: true }, on, true), "ready");
  // Domain research is on unless switched off.
  const domainOn = (features) => features.domain_research !== false;
  assert.equal(featureGateState({}, domainOn, false), "ready");
  assert.equal(featureGateState({ domain_research: false }, domainOn, false), "unavailable");
});
