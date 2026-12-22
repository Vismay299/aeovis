/**
 * qa05: the Overview names engines the way the rest of the app does, explains
 * an unmeasured scan instead of printing a bare dash, and keeps the dial's
 * micro-copy on the AA-contrast token.
 */
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { compileJsx, renderToHtml, textOf } from "../../../server/renderHarness.mjs";
import * as model from "./overviewModel.js";

const here = path.dirname(fileURLToPath(import.meta.url));

async function loadUi() {
  return compileJsx(path.join(here, "../ui.jsx"), {
    modules: new Map([["next/link", { __esModule: true, default: "a" }]]),
    autoNull: ["lucide-react"],
  });
}

test("engine keys read as customer names; the blended row is Overall", () => {
  assert.equal(model.engineLabel("aio"), "Google AI Overviews");
  assert.equal(model.engineLabel("all"), "Overall");
  assert.equal(model.engineLabel("chatgpt"), "ChatGPT");
  assert.equal(model.engineLabel("chatgpt_web"), "Chatgpt web");
});

async function loadTrend() {
  const ui = await loadUi();
  return compileJsx(path.join(here, "VisibilityTrend.jsx"), {
    modules: new Map([["react", React], ["../ui", ui], ["./overviewModel", model]]),
    autoNull: ["lucide-react", "d3-shape", "@/components/charts"],
  });
}

test("By engine leads with Overall and names AI Overviews, not 'All' and 'Aio'", async () => {
  const { default: VisibilityTrend } = await loadTrend();
  const html = renderToHtml(VisibilityTrend, {
    overview: {
      scans: [],
      metrics: [
        { date: "2026-12-18", engine: "aio", visibility_pct: 10 },
        { date: "2026-12-18", engine: "all", visibility_pct: 5 },
      ],
    },
  });
  const text = textOf(html);
  assert.match(text, /By engine Overall 5% Google AI Overviews 10%/);
  assert.doesNotMatch(text, /\bAio\b|\bAll\b/);
});

test("two scans with one visibility reading say why there is no line yet", async () => {
  const { default: VisibilityTrend } = await loadTrend();
  const html = renderToHtml(VisibilityTrend, {
    overview: {
      metrics: [],
      scans: [
        { id: "a", scanned_at: "2026-12-17T20:19:20Z", visibility_pct: 0 },
        { id: "b", scanned_at: "2026-12-17T20:02:03Z", visibility_pct: null },
      ],
    },
  });
  const text = textOf(html);
  assert.match(text, /Your trend needs two scans with a visibility reading/);
  assert.match(text, /Only 1 of your 2 scans has a visibility reading/);
  assert.doesNotMatch(text, /after your second scan/);
});

test("one scan keeps the 'second scan' prompt", async () => {
  const { default: VisibilityTrend } = await loadTrend();
  const text = textOf(renderToHtml(VisibilityTrend, { overview: { metrics: [], scans: [{ id: "a", visibility_pct: 4 }] } }));
  assert.match(text, /Your trend appears after your second scan/);
});

test("recent scans show the time and say 'Not measured' for a finished scan without a reading", async () => {
  const ui = await loadUi();
  const link = ({ children, prefetch: _prefetch, ...props }) => React.createElement("a", props, children);
  const { default: RecentScans } = await compileJsx(path.join(here, "RecentScans.jsx"), {
    modules: new Map([
      ["react", React],
      ["next/link", { __esModule: true, default: link }],
      ["@/components/app/PrefetchLink", { PrefetchLink: link }],
      ["@/shared/query/portalQueries", { scanReportQueryOptions: () => ({}) }],
      ["../ui", ui],
      ["./overviewModel", model],
    ]),
    autoNull: ["lucide-react"],
  });
  const html = renderToHtml(RecentScans, {
    scan: {},
    overview: {
      scans: [
        { id: "new", scanned_at: "2026-12-17T20:19:20Z", visibility_pct: 0, prompts_tracked: 30, prompts_mentioned: 0 },
        { id: "old", scanned_at: "2026-12-17T20:02:03Z", visibility_pct: null, prompts_tracked: 30, prompts_mentioned: 0 },
        { id: "run", scanned_at: null, visibility_pct: null },
      ],
    },
  });
  const text = textOf(html);
  assert.match(text, /0%/);
  assert.match(text, /Not measured/);
  assert.match(text, /Pending/);
  assert.match(text, /\d{1,2}:\d{2}/, "the row title carries the scan time");
  assert.doesNotMatch(html, /pv-list/);
});

test("dial micro-copy uses the muted-foreground token, not the 38% faint one", async () => {
  const { VerdictDial } = await compileJsx(path.join(here, "OverviewHero.jsx"), {
    modules: new Map([
      ["react", React],
      ["next/dynamic", { __esModule: true, default: () => () => null }],
      ["@/components/app/motion/WordReveal", { WordReveal: ({ text }) => text }],
      ["@/components/app/motion/RollingNumber", { RollingNumber: ({ children }) => children }],
      ["./overviewModel", model],
    ]),
  });
  const html = renderToHtml(VerdictDial, {
    latest: { prompts_tracked: 30, prompts_mentioned: 3, visibility_pct: 10, scanned_at: "2026-12-18T00:00:00Z" },
  });
  assert.match(html, /class="ov-dial__label text-\[11px\]! text-muted-foreground!"/);
  assert.match(html, /<small class="text-muted-foreground!">%<\/small>/);
  assert.match(html, /<span class="text-muted-foreground!"> · /);
});
