import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import React from "react";
import { compileJsx, renderToHtml } from "../../server/renderHarness.mjs";
import * as reportData from "./scans/reportData.js";
import * as contentShared from "./content/shared.js";
import { FORMATS } from "../../shared/content/agents/formats.js";
import * as agentLabels from "../studio/agentLabels.js";
import * as baseTabs from "@base-ui/react/tabs";
import * as baseSelect from "@base-ui/react/select";
import * as cva from "class-variance-authority";
import * as sharedUtils from "../../shared/utils.ts";

const here = import.meta.dirname;
const context = { brandKey: "workspace-trace", brand: { display_name: "trace" }, refreshOverview() {}, redirectToLogin() {}, scan: { start() {} } };
const navigation = { useRouter: () => ({ replace() {}, push() {} }), usePathname: () => "/portal/content", useSearchParams: () => new URLSearchParams() };
/** The real shared Tabs and Select, so the tests see the rendered roles and labels. */
async function sharedTabs() {
  return compileJsx(path.join(here, "../ui/tabs.tsx"), {
    typescript: true,
    modules: new Map([["react", React], ["@base-ui/react/tabs", baseTabs], ["class-variance-authority", cva], ["@/shared/utils", sharedUtils]]),
  });
}
async function sharedSelect() {
  return compileJsx(path.join(here, "../ui/select.tsx"), {
    typescript: true,
    modules: new Map([["react", React], ["@base-ui/react/select", baseSelect], ["@/shared/utils", sharedUtils]]),
    autoNull: ["lucide-react"],
  });
}
async function primitives() {
  return compileJsx(path.join(here, "ui.jsx"), {
    modules: new Map([["react", React],["next/link", { default: ({ children, ...props }) => React.createElement("a", props, children) }]]), autoNull: ["lucide-react"],
  });
}

test("the actual tenant Studio opens with its workflow canvas and customer agent panel", async () => {
  const ui = await primitives();
  const canvas = await compileJsx(path.join(here, "../studio/AgentCanvas.jsx"), { modules: new Map([["react", React]]), autoNull: ["lucide-react"] });
  const studio = await compileJsx(path.join(here, "content/ContentStudio.jsx"), {
    modules: new Map([["react", React],
      ["next/navigation", navigation], ["../PortalShell", { usePortal: () => context }], ["../ui", ui],
      ["../status", { CONTENT_JOB_ACTIVE: [] }], ["./shared", { contentRequest() {} }],
      ["@/components/studio/AgentCanvas", canvas],
      ["@/components/studio/AgentsPanel", { AgentsPanel: (props) => React.createElement("div", { "data-api": props.apiBase, "data-customer": props.customer }, "Workspace agents") }],
      ["@/components/ui/tabs", await sharedTabs()],
    ]),
    autoNull: ["lucide-react", "./ComposerCard", "./GenerationQueue", "./DraftsLibrary", "./DraftEditor", "./content.css"],
  });
  const html = renderToHtml(studio.default);
  assert.match(html, /Content workflow/);
  assert.match(html, /Researcher/);
  assert.match(html, /No active run/);
  assert.match(html, /data-api="\/api\/customer\/agents"/);
  assert.match(html, /data-customer="true"/);
  // The view switcher is the shared, accessible Tabs: one selected tab, a tab panel, no bespoke buttons.
  assert.match(html, /role="tab"[^>]*aria-selected="true"[^>]*>Overview</);
  assert.match(html, /role="tab"[^>]*aria-selected="false"[^>]*>Drafts</);
  assert.match(html, /role="tab"[^>]*aria-selected="false"[^>]*>Agents</);
  assert.match(html, /role="tabpanel"/);
  assert.doesNotMatch(html, /crew canvas|Workspace &amp; canvas/);
});

test("tenant Scans renders a runnable mock inside the tenant page rather than linking out", async () => {
  const ui = await primitives();
  const mock = await compileJsx(path.join(here, "scans/MockScanPanel.jsx"), {
    modules: new Map([["react", React],["../ui", ui], ["./reportData", reportData]]), autoNull: ["lucide-react", "./mock-scan.css"],
  });
  const page = await compileJsx(path.join(here, "../../app/portal/scans/page.jsx"), {
    modules: new Map([
      ["react", React],
      ["next/link", { default: ({ children, ...props }) => React.createElement("a", props, children) }],
      ["@/components/app/PrefetchLink", { PrefetchLink: ({ children, ...props }) => React.createElement("a", props, children), default: ({ children, ...props }) => React.createElement("a", props, children) }],
      ["next/navigation", navigation],
      ["@/components/portal/PortalShell", { usePortal: () => context }],
      ["@/components/portal/ui", ui],
      ["@/components/portal/scans/MockScanPanel", mock],
      ["@/components/portal/scans/reportData", reportData],
      ["@/shared/query/portalQueries", { scanReportQueryOptions: (id) => ({ queryKey: ["portal", "scans", id, "report"] }) }],
      ["@/components/app/table/DataTable", {
        DataTable: () => null,
        makeSelectionColumn: () => ({}),
        useDataTable: () => ({ getSelectedRowModel: () => ({ rows: [] }) }),
        useSelectionAnchor: () => ({ current: null }),
      }],
      ["@/components/app/export/useExportRows", { useExportRows: () => () => {} }],
      ["@/components/app/export/useServerExport", { useServerExport: () => ({ mutate: () => {}, isPending: false }) }],
      ["@/components/app/QueryState", { QueryError: () => null }],
      ["@/shared/export/filenames", await import("../../shared/export/filenames.ts")],
      ["@/components/app/hooks/useUrlSearchState", { useUrlSearchState: (_schema, defaults) => [defaults, () => {}] }],
      ["zod", await import("zod")],
      ["@/shared/query/keys", { keys: { scanHistory: () => ["scanHistory", "workspace-trace", "input"] }, stableStringify: (value) => JSON.stringify(value) }],
      ["@/shared/query/fetchJson", { fetchJson: async () => ({ scans: [], totalCount: 0, page: 1, size: 50 }), withBrand: (path) => path }],
      ["@tanstack/react-query", { useQuery: () => ({ data: { scans: [], totalCount: 0, page: 1, size: 50 }, isLoading: false, isFetching: false, error: null, refetch: () => {} }) }],
    ]),
    autoStub: ["@/components/app/table/", "@/components/app/ExportMenu", "@/components/app/export/", "@/shared/table/", "@/components/ui/"],
    autoNull: ["lucide-react", "@/components/portal/ScanProgressCard", "@/components/portal/scans/scans.css", "@/components/portal/schedule/NextRunBadge"],
  });
  const html = renderToHtml(page.default);
  assert.match(html, /Run mock scan/);
  assert.match(html, /Test the scan and report workflow for trace/);
  assert.match(html, /Simulation only/);
  assert.doesNotMatch(html, /across Google AI Overviews, ChatGPT, Gemini and Perplexity/);
  assert.doesNotMatch(html, /href="\/demo"/);
});

test("mock scan introduction, totals and cards agree with the simulated engines", async () => {
  const ui = await primitives();
  const result = {
    prompt_count: 30, answer_count: 60, results: [],
    scan: { engines: { aio: { visibility_pct: 25 }, chatgpt: { visibility_pct: 30 } } },
  };
  const mock = await compileJsx(path.join(here, "scans/MockScanPanel.jsx"), {
    modules: new Map([
      ["react", { ...React, useState: (initial) => React.useState(initial === null ? result : initial) }],
      ["../ui", ui], ["./reportData", reportData],
    ]),
    autoNull: ["lucide-react"],
  });
  const html = renderToHtml(mock.default);
  assert.match(html, /Google AI Overviews.*ChatGPT/);
  assert.match(html, /30 example questions · 60 simulated answers · 2 engines/);
  assert.equal(html.match(/Simulated visibility/g)?.length, 2);
  assert.doesNotMatch(html, /Gemini|Perplexity|4 engines/);
});

async function composerCard() {
  return compileJsx(path.join(here,"content/ComposerCard.jsx"),{
    modules:new Map([["react",React],["../ui",await primitives()],["./shared",contentShared],
      ["@/components/ui/select",await sharedSelect()],["@/components/studio/agentLabels",agentLabels],
      ["@/shared/telemetry/client",{trackEvent(){}}]]),
    autoNull:["lucide-react"],
  });
}

test("a selected FAQ agent shows its output format rather than the base article pipeline", async () => {
  const composer = await composerCard();
  const html=renderToHtml(composer.default,{brandKey:"workspace-trace",selectedAgent:{id:"own-agent",name:"FAQ Writer",format:"faq",base:"geo_article",channel:"website"}});
  // The shared Select trigger shows the label, not the stored value.
  assert.match(html,/role="combobox"[^>]*>(?:<[^>]+>)*FAQ page</);
  assert.doesNotMatch(html,/Article \(GEO\)|>geo_article</);
  // The run banner names the format and channel in words, not slugs.
  assert.match(html,/FAQ page · Website/);
  assert.doesNotMatch(html,/faq · website/);
});

test("the composer format picker shows the playbook label when no agent is selected", async () => {
  const composer = await composerCard();
  const html=renderToHtml(composer.default,{brandKey:"workspace-trace"});
  assert.match(html,/role="combobox"[^>]*>(?:<[^>]+>)*Article \(GEO\)</);
  assert.doesNotMatch(html,/<select|>geo_article</);
});

test("agent labels replace internal slugs with customer-facing names", () => {
  assert.equal(agentLabels.formatLabel("linkedin_post"), "LinkedIn post");
  assert.equal(agentLabels.formatLabel("article"), "GEO article");
  assert.equal(agentLabels.channelLabel("linkedin"), "LinkedIn");
  assert.equal(agentLabels.channelLabel("x"), "X");
  assert.equal(agentLabels.agentSummary({ format: "linkedin_post", channel: "linkedin" }), "LinkedIn post · LinkedIn");
  assert.equal(agentLabels.formatLabel("some_new_format"), "Some new format");
  assert.deepEqual(agentLabels.CHANNEL_OPTIONS.map((option) => option.label), ["Website", "Blog", "LinkedIn", "X", "Newsletter", "Other"]);
});

test("starter agents render in a two-column grid with readable labels", async () => {
  const panel = await compileJsx(path.join(here, "../studio/AgentsPanel.jsx"), {
    modules: new Map([["react", React], ["./agentLabels", agentLabels], ["./AgentBuilder", { AgentBuilder: () => null }]]),
    autoStub: ["@/components/ui/"],
    autoNull: ["lucide-react"],
    exposeInternals: ["AgentCard", "AGENT_GRID"],
  });
  assert.match(panel.AGENT_GRID, /\bgrid\b/);
  assert.match(panel.AGENT_GRID, /md:grid-cols-2/);
  const html = renderToHtml(panel.AgentCard, {
    agent: { slug: "linkedin-cxo", name: "LinkedIn CXO", format: "linkedin_post", channel: "linkedin", is_builtin: true, is_template: true },
    onEdit() {}, onRun() {},
  });
  assert.match(html, /LinkedIn post/);
  assert.match(html, /For LinkedIn/);
  assert.match(html, /Starter/);
  assert.doesNotMatch(html, /linkedin_post|→/);
  // While agents load, the panel shows a card-framed skeleton, not a bare spinner.
  const loading = renderToHtml(panel.AgentsPanel, { brand: "workspace-trace", customer: true, apiBase: "/api/customer/agents", onRun() {} });
  assert.match(loading, /Loading agents/);
  assert.match(loading, /Starter agents|Agents/);
  assert.doesNotMatch(loading, /pv-grid/);
});

test("the workflow canvas scales to fit a slightly narrow card and pans only when it would be unreadable", async () => {
  const canvas = await compileJsx(path.join(here, "../studio/AgentCanvas.jsx"), { modules: new Map([["react", React]]), autoNull: ["lucide-react"] });
  assert.equal(canvas.canvasScale(1200), 1);
  assert.ok(Math.abs(canvas.canvasScale(1074) - 1074 / 1130) < 1e-9, "a 1440 desktop card fits all six nodes");
  assert.equal(canvas.canvasScale(600), 1, "too narrow to read scaled down: pan instead");
  assert.equal(canvas.canvasScale(0), 1);
});

test("tenant generation review exposes failed checks even with a high overall score", async () => {
  const component = await compileJsx(path.join(here, "content/ReviewFindings.jsx"), {
    modules: new Map([["react", React], ["../ui", await primitives()]]),
  });
  const html = renderToHtml(component.default, { rubric: {
    verdict: "fail", weighted_total: 0.88, below_threshold: true,
    violations: [{ rule: "facts_vs_research", detail: "Unsupported product claim <script>bad</script>" }],
    critique: "Remove the unsupported promise.",
  } });
  assert.match(html, /Generated draft needs corrections/);
  assert.match(html, /88 \/ 100/);
  assert.match(html, /Reviewer findings \(1\)/);
  assert.match(html, /Remove the unsupported promise/);
  assert.match(html, /Review any later edits separately/);
  assert.match(html, /&lt;script&gt;bad&lt;\/script&gt;/);
  assert.doesNotMatch(html, /Generated draft passed|<script>/);
});

test("tenant generation review distinguishes a pass, a sensitive-claims flag and an absent review", async () => {
  const component = await compileJsx(path.join(here, "content/ReviewFindings.jsx"), {
    modules: new Map([["react", React], ["../ui", await primitives()]]),
  });
  const passed = renderToHtml(component.default, { rubric: { verdict: "pass", weighted_total: 0.95 } });
  assert.match(passed, /Generated draft passed automated review/);
  assert.match(passed, /Your review is still required/);
  const flagged = renderToHtml(component.default, { rubric: { verdict: "pass", ymyl_violation: true } });
  assert.match(flagged, /Sensitive claims flagged/);
  assert.doesNotMatch(flagged, /Generated draft passed/);
  assert.equal(renderToHtml(component.default, {}), "");
});
