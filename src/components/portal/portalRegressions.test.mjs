import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { compileJsx, renderToHtml, textOf } from "../../server/renderHarness.mjs";
import * as scanProgress from "../../shared/scanProgress.js";
import * as reportData from "./scans/reportData.js";
import {createMetric} from "../../shared/scoring/metricContract.js";
import { createFakeReactQuery } from "../../server/fakeReactQuery.mjs";
import { z } from "zod";

const here = path.dirname(fileURLToPath(import.meta.url));
const noop = () => {};
const named = (name) => Object.defineProperty(() => null, "name", { value: name });
const response = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

// Exercise async state and effect cleanup without adding a DOM dependency.
// Effects run after each render, and changing dependencies cleans up the old effect.
function createLifecycle() {
  const slots = [];
  let cursor = 0, changed = false, renderFn, output, effects;
  const same = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
  const react = {
    __esModule: true,
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    useState(initial) {
      const i = cursor++;
      slots[i] ??= { value: typeof initial === "function" ? initial() : initial };
      return [slots[i].value, (next) => {
        const value = typeof next === "function" ? next(slots[i].value) : next;
        if (!Object.is(value, slots[i].value)) { slots[i].value = value; changed = true; }
      }];
    },
    useRef(value) { const i = cursor++; return (slots[i] ??= { current: value }); },
    useCallback(fn, deps) {
      const i = cursor++;
      if (!slots[i] || !same(slots[i].deps, deps)) slots[i] = { deps, fn };
      return slots[i].fn;
    },
    useMemo(fn, deps) { return react.useCallback(fn, deps)(); },
    useEffect(fn, deps) {
      const i = cursor++;
      if (!slots[i] || !same(slots[i].deps, deps)) {
        const previous = slots[i];
        slots[i] = { deps };
        effects.push(() => { previous?.cleanup?.(); slots[i].cleanup = fn(); });
      }
    },
  };
  react.default = react;
  return {
    react,
    get output() { return output; },
    setRender(fn) { renderFn = fn; changed = true; },
    render() {
      cursor = 0; effects = []; changed = false;
      output = renderFn();
      for (const effect of effects) effect();
      return output;
    },
    async settle() {
      for (let i = 0; i < 50; i++) {
        if (changed) this.render();
        await new Promise(setImmediate);
        if (!changed) return output;
      }
      assert.fail("Lifecycle did not settle; state/effects are looping.");
    },
    close() { for (const slot of slots) slot?.cleanup?.(); },
  };
}

function find(node, match) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) { const found = find(child, match); if (found) return found; }
    return null;
  }
  return match(node) ? node : find(node.props?.children, match);
}

async function trackerLifecycle(t, fetch) {
  const lifecycle = createLifecycle();
  t.after(() => lifecycle.close());
  t.mock.method(globalThis, "fetch", fetch);
  const { useScanTracker } = await compileJsx(path.join(here, "useScanTracker.js"), {
    modules: new Map([
      ["react", lifecycle.react],
      ["@/shared/scanProgress", scanProgress],
      ["@tanstack/react-query", createFakeReactQuery(lifecycle.react)],
      ["@/shared/query/polling", await import("../../shared/query/polling.ts")],
      ["@/shared/query/keys", await import("../../shared/query/keys.ts")],
      ["./scanTrackerModel", await import("./scanTrackerModel.js")],
      ["@/shared/telemetry/client", { trackEvent() {} }],
    ]),
  });
  return { lifecycle, useScanTracker };
}

test("a 404 scan is not re-adopted from stale or refreshed overview data", async (t) => {
  let requests = 0;
  const { lifecycle, useScanTracker } = await trackerLifecycle(t, async () => { requests++; return response(404, {}); });
  let jobs = [{ id: "gone", status: "probing", progress_pct: 40 }];
  lifecycle.setRender(() => useScanTracker({ brandKey: "brand-a", jobs }));
  await lifecycle.settle();
  assert.equal(requests, 1);
  assert.equal(lifecycle.output.active, false);
  jobs = jobs.map((job) => ({ ...job }));
  lifecycle.render(); await lifecycle.settle();
  assert.equal(requests, 1);
  jobs = [{ id: "another-gone", status: "pending" }, ...jobs];
  lifecycle.render(); await lifecycle.settle();
  assert.equal(requests, 2, "a different job can still be adopted");
});

for (const terminal of ["complete", "failed"]) {
  test(`a ${terminal} scan is not re-adopted, and a 409 adopts the next running scan`, async (t) => {
    const polled = [];
    const postedBodies = [];
    let conflict = false;
    const { lifecycle, useScanTracker } = await trackerLifecycle(t, async (url, init) => {
      if (init?.method === "POST") {
        conflict = true;
        postedBodies.push(JSON.parse(init.body || "{}"));
        return response(409, { error: "A scan is already running for this workspace.", code: "scan_already_running" });
      }
      polled.push(url);
      return url.includes("old-job")
        ? response(200, { status: terminal, result_id: "result-a" })
        : response(200, { status: "probing", progress_pct: 15 });
    });
    let jobs = [{ id: "old-job", status: "probing", progress_pct: 90 }];
    const onFinished = () => {
      if (conflict) {
        jobs = [{ id: "new-job", status: "probing", progress_pct: 15 }, ...jobs];
      }
    };
    lifecycle.setRender(() => useScanTracker({ brandKey: "brand-a", jobs, onFinished }));
    await lifecycle.settle();
    assert.equal(lifecycle.output.job.status, terminal);
    assert.equal(polled.length, 1, "stale overview must not resurrect the terminal scan");
    await lifecycle.output.confirmStart(24); await lifecycle.settle();
    assert.equal(postedBodies[0]?.maxUsd, 24);
    assert.equal(lifecycle.output.job.id, "new-job");
    assert.equal(lifecycle.output.active, true);
    assert.equal(lifecycle.output.percent, 15, "a new scan resets the old percentage");
    assert.equal(lifecycle.output.finished, null);
    assert.ok(polled.some((url) => url.includes("new-job")));
  });
}

test("a 409 for an unapproved question panel is an actionable error, not an 'already running' notice", async (t) => {
  let finished = 0, polls = 0;
  const postedBodies = [];
  const { lifecycle, useScanTracker } = await trackerLifecycle(t, async (url, init) => {
    if (init?.method === "POST") {
      postedBodies.push(JSON.parse(init.body || "{}"));
      return response(409, { error: "Review and approve a question panel before starting measurement.", code: "panel_not_approved" });
    }
    polls++;
    return response(200, { status: "probing" });
  });
  lifecycle.setRender(() => useScanTracker({ brandKey: "brand-a", jobs: [], onFinished: () => { finished++; } }));
  await lifecycle.settle();
  await lifecycle.output.confirmStart(24); await lifecycle.settle();
  assert.equal(postedBodies[0]?.maxUsd, 24);
  assert.equal(lifecycle.output.errorCode, "panel_not_approved");
  assert.match(lifecycle.output.error, /approved question panel/);
  assert.match(lifecycle.output.error, /Questions & evidence/);
  assert.equal(lifecycle.output.notice, "", "nothing is running, so no progress notice");
  assert.equal(lifecycle.output.active, false);
  assert.equal(lifecycle.output.job, null);
  assert.equal(finished, 0, "no overview refresh is needed to adopt a run that does not exist");
  assert.equal(polls, 0);
  lifecycle.output.dismiss(); await lifecycle.settle();
  assert.equal(lifecycle.output.errorCode, null);
});

test("a 409 for a scan already running keeps the progress notice and adopts the run", async (t) => {
  let finished = 0;
  const postedBodies = [];
  const { lifecycle, useScanTracker } = await trackerLifecycle(t, async (url, init) => {
    if (init?.method === "POST") {
      postedBodies.push(JSON.parse(init.body || "{}"));
      return response(409, { error: "A scan is already running for this workspace.", code: "scan_already_running" });
    }
    return response(200, { status: "probing", progress_pct: 20 });
  });
  lifecycle.setRender(() => useScanTracker({ brandKey: "brand-a", jobs: [], onFinished: () => { finished++; } }));
  await lifecycle.settle();
  await lifecycle.output.confirmStart(24); await lifecycle.settle();
  assert.equal(postedBodies[0]?.maxUsd, 24);
  assert.equal(lifecycle.output.error, "");
  assert.equal(lifecycle.output.errorCode, null);
  assert.match(lifecycle.output.notice, /already running/);
  assert.equal(finished, 1, "the overview is refreshed so the running scan is adopted");
});

test("priceReview: true -> start() makes no fetch and sets review.open", async (t) => {
  let fetchCount = 0;
  const { lifecycle, useScanTracker } = await trackerLifecycle(t, async () => {
    fetchCount++;
    return response(200, {});
  });
  lifecycle.setRender(() => useScanTracker({ brandKey: "brand-a", jobs: [], priceReview: true }));
  await lifecycle.settle();
  assert.equal(lifecycle.output.review.open, false);
  lifecycle.output.start();
  await lifecycle.settle();
  assert.equal(fetchCount, 0, "start() makes no fetch when priceReview is true");
  assert.equal(lifecycle.output.review.open, true, "start() opens the review dialog");
  assert.equal(lifecycle.output.review.error, null);
  assert.equal(lifecycle.output.review.priceChanged, null);
});

test("priceReview: false -> start() POSTs without maxUsd", async (t) => {
  const postedBodies = [];
  const { lifecycle, useScanTracker } = await trackerLifecycle(t, async (url, init) => {
    if (init?.method === "POST") {
      postedBodies.push(JSON.parse(init.body || "{}"));
      return response(201, { job_id: "0c2a4b1e-8d1f-4f35-9b5e-2e0c6f1a7d90", brand: "brand-a", status: "pending" });
    }
    return response(200, { status: "pending" });
  });
  lifecycle.setRender(() => useScanTracker({ brandKey: "brand-a", jobs: [], priceReview: false }));
  await lifecycle.settle();
  await lifecycle.output.start();
  await lifecycle.settle();
  assert.equal(postedBodies.length, 1);
  assert.equal(postedBodies[0]?.brand_key, "brand-a");
  assert.equal(postedBodies[0]?.maxUsd, undefined, "no maxUsd sent without price review");
  assert.equal(lifecycle.output.review.open, false);
});

test("409 price_changed -> review.priceChanged.quote.totalUsd equals the response's", async (t) => {
  const fakeQuote = {
    action: "ai_visibility.scan.run",
    currency: "USD",
    totalUsd: 28.5,
    expectedUsd: 8.0,
    units: [{ key: "answers", label: "answers", count: 140 }],
    lines: [],
    monthly: null,
    warnings: [],
    blocked: null,
    priceVersion: "v1",
    quotedAt: new Date().toISOString(),
    inputsHash: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  };
  const { lifecycle, useScanTracker } = await trackerLifecycle(t, async (url, init) => {
    if (init?.method === "POST") {
      return response(409, {
        error: "This now costs up to $28.50, more than the $24.00 you approved. Review the new price.",
        code: "price_changed",
        details: { approvedMaxUsd: 24, quote: fakeQuote },
      });
    }
    return response(200, {});
  });
  lifecycle.setRender(() => useScanTracker({ brandKey: "brand-a", jobs: [], priceReview: true }));
  await lifecycle.settle();
  await lifecycle.output.confirmStart(24);
  await lifecycle.settle();
  assert.equal(lifecycle.output.review.open, true, "dialog stays open on price_changed");
  assert.equal(lifecycle.output.review.priceChanged?.approvedMaxUsd, 24);
  assert.equal(lifecycle.output.review.priceChanged?.quote?.totalUsd, 28.5);
  assert.equal(lifecycle.output.review.error, null);
});

test("402 daily_cap -> review.error is the API message", async (t) => {
  const { lifecycle, useScanTracker } = await trackerLifecycle(t, async (url, init) => {
    if (init?.method === "POST") {
      return response(402, {
        error: "Your workspace has reached its daily spend cap.",
        code: "daily_cap",
      });
    }
    return response(200, {});
  });
  lifecycle.setRender(() => useScanTracker({ brandKey: "brand-a", jobs: [], priceReview: true }));
  await lifecycle.settle();
  await lifecycle.output.confirmStart(24);
  await lifecycle.settle();
  assert.equal(lifecycle.output.review.error, "Your workspace has reached its daily spend cap.");
});


async function draftLifecycle(t, request) {
  const lifecycle = createLifecycle();
  t.after(() => lifecycle.close());
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { value: { addEventListener: noop, removeEventListener: noop, confirm: () => true }, configurable: true });
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, "window", previousWindow);
    else delete globalThis.window;
  });
  const ui = Object.fromEntries(["Badge", "Banner", "Button", "Skeleton", "Tabs"].map((key) => [key, noop]));
  ui.formatRelative = () => "just now";
  const review = await compileJsx(path.join(here, "content/ReviewFindings.jsx"), {
    modules: new Map([["react", lifecycle.react], ["../ui", ui]]),
  });
  const { default: DraftEditor } = await compileJsx(path.join(here, "content/DraftEditor.jsx"), {
    modules: new Map([
      ["react", lifecycle.react], ["../ui", ui],
      ["./shared", { contentRequest: request, countWords: () => 1, readingMinutes: () => 1, cx: (...parts) => parts.filter(Boolean).join(" "), playbookLabel: () => "" }],
      ["../status", { contentItemStatus: () => ({ label: "Needs review" }) }],
      ["@/components/studio/Markdown", { Markdown: noop }],
      ["./ReviewFindings", review],
      ["@/shared/telemetry/client", { trackEvent() {} }],
    ]),
    autoNull: ["lucide-react", "./IndexNowOffer"],
  });
  const props = { brandKey: "brand-a", itemId: "draft-a", generating: false, onChanged: noop, onUnauthorized: noop, onDirtyChange: noop };
  lifecycle.setRender(() => DraftEditor(props));
  await lifecycle.settle();
  return {
    lifecycle,
    field: (type) => find(lifecycle.output, (node) => node.type === type),
    save: () => find(lifecycle.output, (node) => node.props?.children?.includes("Save changes")).props.onClick(),
  };
}

test("draft fields stay locked during both PATCH and refresh, then unlock with saved text", async (t) => {
  const patch = deferred(), refresh = deferred();
  let server = { id: "draft-a", title: "Draft", body_md: "Original", status: "awaiting_approval" };
  let reads = 0;
  const { lifecycle, field, save } = await draftLifecycle(t, async (url, options = {}) => {
    if (options.method === "PATCH") { await patch.promise; server = { ...server, ...options.body }; return { saved: true }; }
    if (++reads > 1) await refresh.promise;
    return { item: server };
  });
  field("textarea").props.onChange({ target: { value: "Edited body" } });
  await lifecycle.settle();
  const saving = save(); await lifecycle.settle();
  assert.equal(field("textarea").props.readOnly, true);
  assert.equal(field("input").props.readOnly, true);
  patch.resolve(); await lifecycle.settle();
  assert.equal(field("textarea").props.readOnly, true, "refresh must remain locked too");
  refresh.resolve(); await saving; await lifecycle.settle();
  assert.equal(field("textarea").props.value, "Edited body");
  assert.equal(field("textarea").props.readOnly, false);
});

test("a failed draft save unlocks fields and preserves the local edits", async (t) => {
  const { lifecycle, field, save } = await draftLifecycle(t, async (url, options = {}) => {
    if (options.method === "PATCH") throw new Error("Network unavailable");
    return { item: { title: "Draft", body_md: "Original", status: "awaiting_approval" } };
  });
  field("textarea").props.onChange({ target: { value: "Unsaved body" } }); await lifecycle.settle();
  await save(); await lifecycle.settle();
  assert.equal(field("textarea").props.value, "Unsaved body");
  assert.equal(field("textarea").props.readOnly, false);
});

test("engine visibility uses current worker summaries, including measured zero, with legacy fallback", () => {
  assert.deepEqual(reportData.readEngineScores({ aio: 99 }, {
    aio: { engine: "aio", visibility_pct: 42 },
    chatgpt: { engine: "chatgpt", visibility_pct: 0 },
    perplexity: { engine: "perplexity", visibility_pct: null, state: "never_ran" },
  }), [{ name: "aio", pct: 42 }, { name: "chatgpt", pct: 0 }]);
  assert.deepEqual(reportData.readEngineScores({ aio: 25 }, null), [{ name: "aio", pct: 25 }]);
  assert.deepEqual(reportData.readEngineScores(null, [{ engine: "chatgpt", visibility_pct: 12 }]), [{ name: "chatgpt", pct: 12 }]);
});

test("R05 customer report withholds tiny raw 100 but preserves a qualified zero and threshold-qualified partial collection",()=>{
  const metric=(n,planned=n)=>createMetric({metricId:"observed_exposure",numerator:n===5?5:0,denominator:n,eligiblePromptIds:Array.from({length:n},(_,i)=>`q-${i}`),collection:{valid:n,planned}});
  const thin=reportData.engineMetricReading({visibility_pct:100,metrics:{observed_exposure:metric(5)}},100);
  assert.equal(thin.pct,null);assert.equal(thin.exploratory,100);
  assert.equal(reportData.engineMetricReading({metrics:{observed_exposure:metric(30)}},100).pct,0);
  const partial=reportData.engineMetricReading({metrics:{observed_exposure:metric(29,30)}},100);
  assert.equal(partial.pct,0);assert.equal(partial.incomplete,true);
  assert.equal(reportData.customerReportQuality({visibility_pct:100}).headline,null);
});

test("the report renders its By engine card from the actual worker payload shape", async (t) => {
  const lifecycle = createLifecycle();
  t.after(() => lifecycle.close());
  const engineData = { aio: { engine: "aio", visibility_pct: 42 }, chatgpt: { engine: "chatgpt", visibility_pct: 0 } };
  t.mock.method(globalThis, "fetch", async () => response(200, { scan: { id: "scan-a", engines: engineData, engine_scores: null }, results: [] }));
  const fakeRq = createFakeReactQuery(lifecycle.react);
  const nextLink = { __esModule: true, default: "a" };
  const ui = await compileJsx(path.join(here, "ui.jsx"), { modules: new Map([["next/link", nextLink]]), autoNull: ["lucide-react"] });
  const cards = await compileJsx(path.join(here, "scans/ReportCards.jsx"), { modules: new Map([["react", React], ["../ui", ui], ["./reportData", reportData], ["./scans.css", {}]]), autoNull: ["lucide-react", "@/components/portal/questions/history/QuestionHistoryLink"], autoStub: ["@/components/ui/", "@/components/app/markdown/MarkdownAnswer"] });
  const { default: ReportPage } = await compileJsx(path.join(here, "../../app/portal/scans/[scanId]/page.jsx"), {
    modules: new Map([
      ["react", lifecycle.react],
      ["@tanstack/react-query", fakeRq],
      ["next/navigation", { useParams: () => ({ scanId: "scan-a" }) }],
      ["@/components/portal/PortalShell", { usePortal: () => ({ redirectToLogin: noop }) }],
      ["@/components/portal/ui", ui],
      ["@/components/portal/scans/ReportCards", cards],
      ["@/components/portal/cost/ScanCostCard", { ScanCostCard: named("ScanCostCard") }],
      ["@/components/portal/scans/reportData", reportData],
      ["@/components/app/ExportMenu", { ExportMenu: named("ExportMenu") }],
      ["@/components/app/export/useExportRows", { useExportRows: () => noop }],
      ["@/shared/export/filenames", await import("../../shared/export/filenames.ts")],
      ["@/components/portal/scans/reportExport", await import("./scans/reportExport.js")],
      ["@/components/portal/scans/scans.css", {}],
      ["@/shared/query/portalQueries", { scanReportQueryOptions: (id) => ({ queryKey: ["portal", "scans", id, "report"], queryFn: async () => (await fetch("/api/customer/scans/" + id)).json() }) }],
      ["@/shared/query/fetchJson", { isApiError: (err) => Boolean(err?.status) }],
      ["@/shared/query/errors", { describeError: (err) => ({ title: "Error", message: err?.message || String(err) }) }],
      ["@/components/app/hooks/useUrlSearchState", { useUrlSearchState: (_schema, defaults) => [defaults, noop] }],
      ["@/components/app/hooks/useDebouncedDraft", { useDebouncedDraft: (opts) => [opts?.value || "", noop, noop] }],
      ["zod", { z }],
    ]),
    autoNull: ["lucide-react"],
  });
  lifecycle.setRender(() => ReportPage()); await lifecycle.settle();
  const card = find(lifecycle.output, (node) => node.type === cards.EngineScoresCard);
  assert.ok(card, "report must not hide the card when engine_scores is absent");
  const html = textOf(renderToHtml(cards.EngineScoresCard, card.props));
  assert.match(html, /By engine/);
  assert.match(html, /42%/);
  assert.match(html, /0%/);
});


test("a failed engine is visibly unmeasured even when an older score field contains a number", async () => {
  const ui = await compileJsx(path.join(here, "ui.jsx"), { modules: new Map([["react", React]]), autoNull: ["lucide-react", "next/link"] });
  const cards = await compileJsx(path.join(here, "scans/ReportCards.jsx"), { modules: new Map([["react", React], ["../ui", ui], ["./reportData", reportData], ["./scans.css", {}]]), autoNull: ["lucide-react", "@/components/portal/questions/history/QuestionHistoryLink"], autoStub: ["@/components/ui/", "@/components/app/markdown/MarkdownAnswer"] });
  const html = renderToHtml(cards.EngineScoresCard, { engineScores: { aio: 73 }, engines: { aio: { visibility_pct: 73, non_branded_queries: 30, non_branded_with_answer: 7, errored_queries: 26, data_source_issue: true } } });
  const text = textOf(html);
  assert.ok(text.includes("Collection incomplete"));
  assert.ok(text.includes("7 of 30 questions answered"));
  assert.ok(text.includes("26 collection errors"));
  assert.ok(!text.includes("73%"));
});


test("failed engine slices remain in the report even when their visibility is correctly null",()=>{
  assert.deepEqual(reportData.readEngineScores(null,{aio:{visibility_pct:null,data_source_issue:true}}),[{name:"aio",pct:null}]);
});

test("collection failures are not counted as measured missing-brand answers", async () => {
  const ui = await compileJsx(path.join(here, "ui.jsx"), { modules: new Map([["react", React]]), autoNull: ["lucide-react", "next/link"] });
  const cards = await compileJsx(path.join(here, "scans/ReportCards.jsx"), { modules: new Map([["react", React], ["../ui", ui], ["./reportData", reportData], ["./scans.css", {}]]), autoNull: ["lucide-react", "@/components/portal/questions/history/QuestionHistoryLink"], autoStub: ["@/components/ui/", "@/components/app/markdown/MarkdownAnswer"] });
  const results = [
    { query: "named brand", engine: "chatgpt", answered: true, mentioned: true },
    { query: "measured gap", engine: "chatgpt", answered: true, mentioned: false },
    { query: "failed capture", engine: "chatgpt", answered: true, mentioned: true, raw: { error: "Provider key limit exceeded" } },
    { query: "natural absence", engine: "aio", answered: false, mentioned: false },
  ];
  const text = textOf(renderToHtml(cards.QuestionsCard, { results }));
  assert.match(text, /Naming you 1/);
  assert.match(text, /Not naming you 1/);
  assert.match(text, /No answers 2/);
  assert.match(text, /ChatGPT: Collection failed/);
  assert.match(text, /Google AI Overviews: No answer/);
  const failed = reportData.groupQuestions(results)[2];
  assert.equal(reportData.questionNamesBrand(failed, "all"), false);
  assert.equal(reportData.questionHasAnswer(failed, "all"), false);
});

test("healthy low-sample answers keep their measured score and do not appear as collection failures", async () => {
  const ui = await compileJsx(path.join(here, "ui.jsx"), { modules: new Map([["react", React]]), autoNull: ["lucide-react", "next/link"] });
  const cards = await compileJsx(path.join(here, "scans/ReportCards.jsx"), { modules: new Map([["react", React], ["../ui", ui], ["./reportData", reportData], ["./scans.css", {}]]), autoNull: ["lucide-react", "@/components/portal/questions/history/QuestionHistoryLink"], autoStub: ["@/components/ui/", "@/components/app/markdown/MarkdownAnswer"] });
  const text = textOf(renderToHtml(cards.EngineScoresCard, { engines: {
    gemini: { visibility_pct: 0, data_source_issue: false, insufficient_sample: true, eliciting_queries: 4, non_branded_queries: 30, non_branded_with_answer: 30, errored_queries: 0 },
    chatgpt: { visibility_pct: null, data_source_issue: false, insufficient_sample: true, eliciting_queries: 0, non_branded_queries: 30, non_branded_with_answer: 30, errored_queries: 0 },
  } }));
  assert.match(text, /0%/);
  assert.match(text, /Limited scoring sample · 4 answers named a tracked brand/);
  assert.match(text, /Treat this score as low confidence/);
  assert.match(text, /Limited scoring sample · 0 answers named a tracked brand/);
  assert.match(text, /Visibility is not assessed/);
  assert.doesNotMatch(text, /Collection incomplete|collection errors/);
});

test("an unmeasured engine row draws a still 'not measured' rail, not a loading sweep", async () => {
  const ui = await compileJsx(path.join(here, "ui.jsx"), { modules: new Map([["react", React]]), autoNull: ["lucide-react", "next/link"] });
  const cards = await compileJsx(path.join(here, "scans/ReportCards.jsx"), { modules: new Map([["react", React], ["../ui", ui], ["./reportData", reportData], ["./scans.css", {}]]), autoNull: ["lucide-react", "@/components/portal/questions/history/QuestionHistoryLink"], autoStub: ["@/components/ui/", "@/components/app/markdown/MarkdownAnswer"] });
  const html = renderToHtml(cards.EngineScoresCard, { engines: {
    aio: { visibility_pct: null, data_source_issue: true, non_branded_queries: 30, non_branded_with_answer: 0, errored_queries: 30 },
  } });
  assert.match(html, /By engine/);
  assert.doesNotMatch(html, /pv-progress--indeterminate/, "an unmeasured engine must not run a loading sweep forever");
  assert.match(html, /pv-progress--unmeasured/, "and must not read as a measured 0% bar");
  assert.match(html, /aria-label="Google AI Overviews score: not measured"/);
  assert.doesNotMatch(html, /pv-progress__fill/, "an unmeasured bar draws no fill");
  assert.doesNotMatch(html, /aria-valuenow/);
});

test("a history bar is pending only before finalization, not when collection failed", () => {
  assert.equal(reportData.scanVisibilityState({ visibility_pct: 42 }), "measured");
  assert.equal(reportData.scanVisibilityState({ visibility_pct: 0 }), "measured");
  assert.equal(reportData.scanVisibilityState({ visibility_pct: null, collection_partial: true }), "unmeasured");
  assert.equal(reportData.scanVisibilityState({ visibility_pct: null, collection_partial: false }), "pending");
  assert.equal(reportData.scanVisibilityState({}), "pending");
});

test("a completed healthy scan with no elicited brands renders an unmeasured history bar", async () => {
  const { summarizeEngineSlice, summarizeEngineResults, computeHeadline } = await import("../../shared/scoring/enginePipeline.js");
  const results = Array.from({ length: 30 }, (_, i) => ({
    query: `unbranded question ${i}`, is_branded_query: false,
    answer_present: true, error: null, text: "An answer without vendor names",
    visible: false, brand_mentioned_in_text: false, brand_cited: false,
    brands: [
      { name: "Self", is_self: true, mentioned: false },
      { name: "Rival", is_self: false, mentioned: false },
    ],
  }));
  const engines = Object.fromEntries(["aio", "chatgpt", "perplexity", "gemini"].map((name) => [name, summarizeEngineSlice(results, name)]));
  const { summary } = summarizeEngineResults({ results, engines, headline: computeHeadline(Object.values(engines)) });
  const scan = {
    visibility_pct: summary.visibility_pct,
    scanned_at: "2026-10-14T10:00:00Z",
    collection_partial: Object.values(engines).some((slice) => slice.data_source_issue === true || slice.error_rate_pct > 0),
  };
  assert.equal(scan.visibility_pct, null);
  assert.equal(scan.collection_partial, false);
  assert.equal(reportData.scanVisibilityState(scan), "unmeasured");
  const ui = await compileJsx(path.join(here, "ui.jsx"), { modules: new Map([["react", React]]), autoNull: ["lucide-react", "next/link"] });
  const html = renderToHtml(ui.ProgressBar, {
    value: scan.visibility_pct, indeterminate: reportData.scanVisibilityState(scan) === "pending",
    size: "sm", label: "AI visibility",
  });
  assert.match(html, /aria-label="AI visibility: not measured"/);
  assert.match(html, /pv-progress--unmeasured/);
  assert.doesNotMatch(html, /pv-progress--indeterminate|pv-progress__fill/);
});

// Real finalizer output, read back through the customer report API's projection.
async function finalizedReport(valid, planned = 30, mentions = valid) {
  const { runFinalizePhase } = await import("../../server/workers/scanWorker.js");
  const { makeMemoryScanBackend } = await import("../../server/demo/memoryScanBackend.js");
  const backend = makeMemoryScanBackend(), jobId = `portal-${valid}-${planned}-${mentions}`;
  const queries = Array.from({ length: planned }, (_, i) => `Buyer question ${i}`);
  await backend.deps.upsertPromptResults(queries.map((query, i) => ({
    id: `result-${i}`, job_id: jobId, engine: "chatgpt", query, answered: i < valid,
    raw: { engine: "chatgpt", prompt: query, answer_present: i < valid, text: i < valid ? (i < mentions ? "Acme is an option." : "A general answer with no vendor named.") : "",
      error: i < valid ? null : "Fixture provider timeout", visible: i < valid && i < mentions, brand_mentioned_in_text: i < valid && i < mentions,
      brand_cited: false, references: [], brands: [], cost: null },
  })));
  const job = await runFinalizePhase(jobId, { brand: "Acme", url: "https://acme.example", prompt_key: "acme.example", competitors: [], engines: ["chatgpt"],
    queries: queries.map((text) => ({ text })), unbranded_texts: queries.map((q) => q.toLowerCase()), geo: "in", stats: {}, model_policy_version: "fixture-only" },
  { ...backend.deps, resolveEnabledEngines: () => [{ name: "chatgpt" }], extractCompetitors: async () => [] });
  const raw = job.run_record;
  return { id: jobId, brand: "Acme", visibility_pct: raw.visibility_pct, summary_stats: raw.summary_stats ?? null, prompts_tracked: raw.prompts_tracked, prompts_mentioned: raw.prompts_mentioned,
    engines: raw.engines || null, planned_questions: raw.planned_questions || null, engine_scores: raw.engine_scores || null, competitors: [], share_of_voice_pct: raw.share_of_voice_pct ?? null, brand_citation_share_pct: raw.brand_citation_share_pct ?? null };
}

async function renderCustomerReport(t, scan) {
  const lifecycle = createLifecycle();
  t.after(() => lifecycle.close());
  const fakeRq = createFakeReactQuery(lifecycle.react);
  const body = { scan, results: [] };
  t.mock.method(globalThis, "fetch", async () => response(200, body));
  const ui = await compileJsx(path.join(here, "ui.jsx"), { modules: new Map([["next/link", { __esModule: true, default: "a" }]]), autoNull: ["lucide-react"] });
  const cards = await compileJsx(path.join(here, "scans/ReportCards.jsx"), { modules: new Map([["react", React], ["../ui", ui], ["./reportData", reportData], ["./scans.css", {}]]), autoNull: ["lucide-react", "@/components/portal/questions/history/QuestionHistoryLink"], autoStub: ["@/components/ui/", "@/components/app/markdown/MarkdownAnswer"] });
  const { default: ReportPage } = await compileJsx(path.join(here, "../../app/portal/scans/[scanId]/page.jsx"), {
    modules: new Map([
      ["react", lifecycle.react],
      ["@tanstack/react-query", fakeRq],
      ["next/navigation", { useParams: () => ({ scanId: scan.id }) }],
      ["@/components/portal/PortalShell", { usePortal: () => ({ redirectToLogin: noop }) }],
      ["@/components/portal/ui", ui],
      ["@/components/portal/scans/ReportCards", cards],
      ["@/components/portal/cost/ScanCostCard", { ScanCostCard: named("ScanCostCard") }],
      ["@/components/portal/scans/reportData", reportData],
      ["@/components/app/ExportMenu", { ExportMenu: named("ExportMenu") }],
      ["@/components/app/export/useExportRows", { useExportRows: () => noop }],
      ["@/shared/export/filenames", await import("../../shared/export/filenames.ts")],
      ["@/components/portal/scans/reportExport", await import("./scans/reportExport.js")],
      ["@/components/portal/scans/scans.css", {}],
      ["@/shared/query/portalQueries", { scanReportQueryOptions: (id) => ({ queryKey: ["portal", "scans", id, "report"], queryFn: async () => (await fetch("/api/customer/scans/" + id)).json() }) }],
      ["@/shared/query/fetchJson", { isApiError: (err) => Boolean(err?.status) }],
      ["@/shared/query/errors", { describeError: (err) => ({ title: "Error", message: err?.message || String(err) }) }],
      ["@/components/app/hooks/useUrlSearchState", { useUrlSearchState: (_schema, defaults) => [defaults, noop] }],
      ["@/components/app/hooks/useDebouncedDraft", { useDebouncedDraft: (opts) => [opts?.value || "", noop, noop] }],
      ["zod", { z }],
    ]),
    autoNull: ["lucide-react"],
  });
  lifecycle.setRender(() => ReportPage()); await lifecycle.settle();
  const outcome = find(lifecycle.output, (node) => node.props?.["data-testid"] === "customer-collection-outcome");
  const banner = find(outcome, (node) => node.type === ui.Banner);
  const stat = (label) => find(lifecycle.output, (node) => node.type === ui.Stat && node.props.label === label)?.props.value;
  const card = find(lifecycle.output, (node) => node.type === cards.EngineScoresCard);
  return {
    body, banner: banner && { title: banner.props.title, text: [].concat(banner.props.children).join("") },
    visibility: stat("AI visibility"), engineText: card ? textOf(renderToHtml(cards.EngineScoresCard, card.props)) : "",
    download: () => find(outcome, (node) => node.type?.name === "ExportMenu")?.props.onExport("json", "report"),
  };
}

test("R05 customer report page shows honest terminal counts, withholds a thin 100, keeps a measured zero, and labels legacy unknown", async (t) => {
  const thin = await renderCustomerReport(t, await finalizedReport(5, 5));
  assert.equal(thin.visibility, null, "a 5-observation 100% must not become the headline");
  assert.match(thin.engineText, /Exploratory reading: 100% \(5 of 5 eligible observations\); headline withheld/);
  assert.equal(thin.engineText.split("100%").length - 1, 1, "100% appears only in the exploratory note, never as the engine score");

  const zero = await renderCustomerReport(t, await finalizedReport(30, 30, 0));
  assert.equal(zero.visibility, 0, "a qualified zero is a measurement, not missing data");
  assert.match(zero.banner.title, /Collection: complete/);
  assert.match(zero.banner.text, /30 of 30 planned answers collected: 30 answered/);
  assert.doesNotMatch(zero.banner.text, /valid observations|valid without AIO|Diagnostics/, "the outcome banner speaks customer language");

  const partialScan = await finalizedReport(29);
  const partial = await renderCustomerReport(t, partialScan);
  const counts = partialScan.summary_stats.terminal_outcome.counts;
  assert.match(partial.banner.title, /Collection: partial/);
  assert.ok(partial.banner.text.includes(`${counts.valid} of ${counts.planned} planned answers collected`));
  assert.ok(partial.banner.text.includes(`${counts.failed} failed`));
  assert.match(partial.engineText, /Partial collection/);

  const failed = await renderCustomerReport(t, await finalizedReport(0));
  assert.match(failed.banner.title, /Collection: failed/);
  assert.equal(failed.visibility, null);

  const legacy = await renderCustomerReport(t, { id: "legacy-scan", brand: "Acme", visibility_pct: 87, summary_stats: null, engines: { chatgpt: { visibility_pct: 87 } }, engine_scores: null, competitors: [] });
  assert.match(legacy.banner.title, /Collection: legacy/);
  assert.match(legacy.banner.text, /quality is unknown/);
  assert.equal(legacy.visibility, null, "a historical scalar is not presented as a qualified headline");
  assert.match(legacy.engineText, /Legacy reading: qualification is unknown/);
});

test("R05 customer report download is the exact report DTO the page rendered", async (t) => {
  const scan = await finalizedReport(5, 5);
  const view = await renderCustomerReport(t, scan);
  let blob, filename;
  const link = { click() { filename = this.download; } };
  t.mock.method(URL, "createObjectURL", (value) => { blob = value; return "blob:fixture"; });
  t.mock.method(URL, "revokeObjectURL", noop);
  globalThis.document = { createElement: () => link };
  t.after(() => { delete globalThis.document; });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  view.download();
  assert.equal(filename, `measurement-${scan.id}.json`);
  const downloaded = JSON.parse(await blob.text());
  assert.deepEqual(downloaded, JSON.parse(JSON.stringify(view.body)));
  assert.deepEqual(downloaded.scan.summary_stats.headline_metric, scan.summary_stats.headline_metric);
  assert.deepEqual(downloaded.scan.summary_stats.terminal_outcome, scan.summary_stats.terminal_outcome);
});

test("R05 scan-level share and citation use the primary slice DTO only for single-engine scans",()=>{
  const dto=(pct)=>createMetric({metricId:"observed_exposure",numerator:pct===0?0:30,denominator:30,eligiblePromptIds:Array.from({length:30},(_,i)=>`q-${i}`),collection:{valid:30,planned:30}});
  const summary_stats={metrics:{share_of_voice:dto(100),owned_citation:dto(0)}};
  const multi=reportData.customerReportQuality({summary_stats,share_of_voice_pct:41,brand_citation_share_pct:12,engines:{aio:{metrics:{}},chatgpt:{metrics:{}}}});
  assert.equal(multi.share,41);assert.equal(multi.citation,12);
  const single=reportData.customerReportQuality({summary_stats,share_of_voice_pct:41,brand_citation_share_pct:12,engines:{chatgpt:{metrics:{}}}});
  assert.equal(single.share,qualifiedMetricValueOf(summary_stats.metrics.share_of_voice));assert.equal(single.citation,0);
});
function qualifiedMetricValueOf(metric){return reportData.qualifiedMetricValue(metric);}

test("rq04-3: a scan that collected no usable answer shows no share or citation figure",()=>{
  const terminal_outcome={version:"r03-v1",outcome:"blocked",outcome_reason:"no_usable_collection",execution_phase:"terminal",blocked:null,
    counts:{planned:30,answered:0,valid_no_aio:0,failed:30,not_attempted:0,valid:0},failed_reasons:{},equation:{holds:true},
    metrics:{measured:false,aio_trigger:{surfaces:{}}},engines:[]};
  const blocked=reportData.customerReportQuality({summary_stats:{terminal_outcome},share_of_voice_pct:null,brand_citation_share_pct:0});
  assert.equal(blocked.citation,null);assert.equal(blocked.share,null);assert.equal(blocked.outcome.outcome,"blocked");
  const measured=reportData.customerReportQuality({summary_stats:{terminal_outcome:{...terminal_outcome,outcome:"complete",metrics:{measured:true,aio_trigger:{surfaces:{}}}}},brand_citation_share_pct:0});
  assert.equal(measured.citation,0);
});

test("every planned question is listed, including those with no collected row, with the engines that were not collected", async () => {
  const planned = { engines: ["aio", "chatgpt"], prompts: Array.from({ length: 30 }, (_, i) => `Planned question ${i}`) };
  const results = Array.from({ length: 5 }, (_, i) => ({ id: `r${i}`, engine: "chatgpt", query: `Planned question ${i}`, answered: true, mentioned: i === 0, raw: {} }));
  const groups = reportData.groupQuestions(results, planned);
  assert.equal(groups.length, 30, "30 planned questions are listed although only 5 have rows");
  assert.deepEqual(groups.map((g) => g.query), planned.prompts, "panel order is kept");
  assert.deepEqual(groups[0].missing, ["aio"]);assert.deepEqual(groups[29].missing, ["aio", "chatgpt"]);
  assert.deepEqual(reportData.engineOptions(results, planned).map((o) => o.value), ["aio", "chatgpt"]);
  assert.equal(reportData.groupQuestions(results, null).length, 5, "legacy reports without a plan keep their row-only list");
  const ui = await compileJsx(path.join(here, "ui.jsx"), { modules: new Map([["react", React]]), autoNull: ["lucide-react", "next/link"] });
  const cards = await compileJsx(path.join(here, "scans/ReportCards.jsx"), { modules: new Map([["react", React], ["../ui", ui], ["./reportData", reportData], ["./scans.css", {}]]), autoNull: ["lucide-react", "@/components/portal/questions/history/QuestionHistoryLink"], autoStub: ["@/components/ui/", "@/components/app/markdown/MarkdownAnswer"] });
  const text = textOf(renderToHtml(cards.QuestionsCard, { results, planned }));
  assert.match(text, /All\D*30/);
  assert.ok(text.includes("Planned question 29"));
  assert.match(text, /2 engines not collected/);
});

test("the finalizer stores the planned question list in panel order with the planned engines", async () => {
  const scan = await finalizedReport(30);
  assert.equal(scan.planned_questions.prompts.length, 30);assert.equal(scan.planned_questions.prompts[0], "Buyer question 0");assert.deepEqual(scan.planned_questions.engines, ["chatgpt"]);
  const { plannedQuestions } = await import("../../server/workers/scanWorker.js");
  assert.deepEqual(plannedQuestions([{ text: "Best CRM?" }, { text: "Acme pricing" }, "Best ERP?"], ["best crm?", "best erp?"], ["aio"]), { engines: ["aio"], prompts: ["Best CRM?", "Best ERP?"] });
  assert.ok(scan);
});

test("the Google card states the AI Overview trigger count from the terminal outcome, not '0 questions answered'", async () => {
  const ui = await compileJsx(path.join(here, "ui.jsx"), { modules: new Map([["react", React]]), autoNull: ["lucide-react", "next/link"] });
  const cards = await compileJsx(path.join(here, "scans/ReportCards.jsx"), { modules: new Map([["react", React], ["../ui", ui], ["./reportData", reportData], ["./scans.css", {}]]), autoNull: ["lucide-react", "@/components/portal/questions/history/QuestionHistoryLink"], autoStub: ["@/components/ui/", "@/components/app/markdown/MarkdownAnswer"] });
  const metric = createMetric({ metricId: "observed_exposure", numerator: null, denominator: 0, eligiblePromptIds: [], collection: { valid: 26, planned: 30 } });
  const engines = { aio: { metrics: { observed_exposure: metric }, non_branded_queries: 30, non_branded_with_answer: 0, errored_queries: 4, data_source_issue: true } };
  const terminalOutcome = { engines: [{ name: "aio", planned: 30, valid: 26, answered: 0, valid_no_aio: 26, failed: 4, not_attempted: 0 }] };
  const text = textOf(renderToHtml(cards.EngineScoresCard, { engineScores: null, engines, terminalOutcome }));
  assert.match(text, /AI Overview shown on 0 of 26 valid Google searches · 4 searches could not be collected/);
  assert.doesNotMatch(text, /0 of 30 questions answered/);
});

test("multi-engine reports count questions named by any engine, once per question", async () => {
  const { questionsNamingBrand } = await import("../../server/workers/scanWorker.js");
  const rows = [
    { query: "Best tees?", engine: "aio", raw: { visible: false } },
    { query: "Best tees?", engine: "chatgpt", mentioned: true, raw: {} },
    { query: "best tees?", engine: "gemini", raw: { brand_cited: true } },
    { query: "Garment dyed?", engine: "perplexity", raw: { error: "timeout", brand_mentioned_in_text: true } },
    { query: "Drop shoulder?", engine: "gemini", raw: { brand_mentioned_in_text: false } },
  ];
  assert.equal(questionsNamingBrand(rows), 1);
});

test("measurement page displays approved question panel, counts questions, runs scan, and preserves exact approve payload", async (t) => {
  const lifecycle = createLifecycle();
  t.after(() => lifecycle.close());

  let postedBody = null;
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    const urlStr = String(url);
    if (init.method === "POST" && urlStr.includes("/api/customer/repairs/panel")) {
      postedBody = JSON.parse(init.body);
      return response(200, { ok: true, items: [] });
    }
    if (urlStr.includes("/api/customer/repairs/panel")) {
      return response(200, {
        items: [{
          artifact_key: "default",
          version: 1,
          state: "approved",
          payload: {
            persona: "B2B SaaS buyers",
            context: { country: "us", language: "en" },
            prompts: [
              { text: "What is Aeovis?", origin: "manual", weight: 1 },
              { text: "How does Aeovis compare?", origin: "manual", weight: 1 },
            ],
          },
        }],
      });
    }
    if (urlStr.includes("/api/customer/repairs/")) {
      return response(200, { items: [] });
    }
    if (urlStr.includes("/api/customer/measurement")) {
      return response(200, { observations: [], windows: [] });
    }
    return response(200, {});
  });

  const ui = await compileJsx(path.join(here, "ui.jsx"), {
    modules: new Map([["react", React], ["next/link", { __esModule: true, default: "a" }]]),
    autoNull: ["lucide-react"],
  });

  let scanStarted = false;
  const scan = { start: () => { scanStarted = true; }, starting: false, active: false };

  const QuestionsWorkspaceStub = () => React.createElement("div", { "data-testid": "questions-workspace-stub" }, "QuestionsWorkspace");
  const { default: MeasurementPage } = await compileJsx(path.join(here, "../../app/portal/measurement/page.jsx"), {
    modules: new Map([
      ["react", lifecycle.react],
      ["@/components/portal/PortalShell", { usePortal: () => ({ brandKey: "acme", brand: { display_name: "Acme" }, redirectToLogin: noop, scan, features: {} }) }],
      ["@/components/app/onboarding/useOnboardingRedirect", { decideOnboardingRedirect: () => null }],
      ["@/components/portal/ui", ui],
      ["@/components/portal/questions/QuestionsWorkspace", { QuestionsWorkspace: QuestionsWorkspaceStub }],
    ]),
    autoNull: ["lucide-react"],
  });

  lifecycle.setRender(() => MeasurementPage());
  await lifecycle.settle();

  function findAllNodes(node, match, acc = []) {
    if (!node || typeof node !== "object") return acc;
    if (Array.isArray(node)) {
      for (const child of node) findAllNodes(child, match, acc);
      return acc;
    }
    if (match(node)) acc.push(node);
    if (node.props) {
      for (const [key, val] of Object.entries(node.props)) {
        if (key !== "children" && val && typeof val === "object") {
          findAllNodes(val, match, acc);
        }
      }
      findAllNodes(node.props.children, match, acc);
    }
    return acc;
  }

  // 1. Header title
  const header = find(lifecycle.output, (node) => node.type === ui.PageHeader);
  assert.ok(header, "PageHeader should be rendered");
  assert.equal(header.props.title, "Questions and evidence");

  // 2. First card title: "Question panel"
  const cards = findAllNodes(lifecycle.output, (node) => node.type === ui.Card);
  assert.ok(cards.length > 0, "At least one Card should be rendered");
  assert.equal(cards[0].props.title, "Question panel");

  // 3. "Approved" badge
  const badges = findAllNodes(cards[0], (node) => node.type === ui.Badge);
  const approvedBadge = badges.find((b) => [].concat(b.props.children).join("") === "Approved");
  assert.ok(approvedBadge, "Card should contain an Approved badge");

  // 4. Run scan wired to scan.start
  const buttons = findAllNodes(cards[0], (node) => node.type === ui.Button);
  const runScanBtn = buttons.find((btn) => [].concat(btn.props.children).join("") === "Run scan");
  assert.ok(runScanBtn, "Run scan button should exist for approved panel");
  assert.equal(scanStarted, false);
  runScanBtn.props.onClick();
  assert.equal(scanStarted, true, "Clicking Run scan should trigger scan.start");

  // 5. Textarea rows 14 & "2 questions" count
  const textarea = find(cards[0], (node) => node.type === "textarea" && node.props["aria-label"] === "Questions, one per line");
  assert.ok(textarea, "Textarea for questions should be present");
  assert.equal(textarea.props.rows, 14);

  const countNode = find(cards[0], (node) => [].concat(node.props?.children).join("").includes("2 questions"));
  assert.ok(countNode, "Should render live count line with '2 questions'");

  // 6. Primary and secondary button variants
  const approveBtn = buttons.find((btn) => [].concat(btn.props.children).join("") === "Approve this panel");
  const saveReviewBtn = buttons.find((btn) => [].concat(btn.props.children).join("") === "Save for review");
  assert.ok(approveBtn, "Approve this panel button should exist");
  assert.ok(saveReviewBtn, "Save for review button should exist");
  assert.equal(approveBtn.props.variant ?? "default", "default", "Approve this panel should be primary");
  assert.equal(saveReviewBtn.props.variant, "secondary", "Save for review should be secondary variant");

  // 7. Clicking "Approve this panel" posts exact request body
  await approveBtn.props.onClick();
  await lifecycle.settle();

  assert.deepEqual(postedBody, {
    key: "default",
    expected_version: 1,
    state: "approved",
    payload: {
      persona: "B2B SaaS buyers",
      context: {
        country: "us",
        language: "en",
        device: "desktop",
        session_policy: "fresh_anonymous",
      },
      prompts: [
        { text: "What is Aeovis?", origin: "manual", weight: 1 },
        { text: "How does Aeovis compare?", origin: "manual", weight: 1 },
      ],
    },
  });
});


test("measurement page swaps legacy question panel for QuestionsWorkspace when question_curation is on", async (t) => {
  const lifecycle = createLifecycle();
  t.after(() => lifecycle.close());

  t.mock.method(globalThis, "fetch", async (url) => {
    const urlStr = String(url);
    if (urlStr.includes("/api/customer/repairs/")) return response(200, { items: [] });
    if (urlStr.includes("/api/customer/measurement")) return response(200, { observations: [], windows: [] });
    return response(200, {});
  });

  const ui = await compileJsx(path.join(here, "ui.jsx"), {
    modules: new Map([["react", React], ["next/link", { __esModule: true, default: "a" }]]),
    autoNull: ["lucide-react"],
  });

  const QuestionsWorkspaceStub = () => React.createElement("div", { "data-testid": "questions-workspace-stub" }, "QuestionsWorkspace");
  const { default: MeasurementPage } = await compileJsx(path.join(here, "../../app/portal/measurement/page.jsx"), {
    modules: new Map([
      ["react", lifecycle.react],
      ["@/components/portal/PortalShell", { usePortal: () => ({ brandKey: "acme", brand: { display_name: "Acme" }, redirectToLogin: noop, scan: { start: noop, starting: false, active: false }, features: { question_curation: true } }) }],
      ["@/components/app/onboarding/useOnboardingRedirect", { decideOnboardingRedirect: () => null }],
      ["@/components/portal/ui", ui],
      ["@/components/portal/questions/QuestionsWorkspace", { QuestionsWorkspace: QuestionsWorkspaceStub }],
    ]),
    autoNull: ["lucide-react"],
  });

  lifecycle.setRender(() => MeasurementPage());
  await lifecycle.settle();

  function findAllNodes(node, match, acc = []) {
    if (!node || typeof node !== "object") return acc;
    if (Array.isArray(node)) { for (const child of node) findAllNodes(child, match, acc); return acc; }
    if (match(node)) acc.push(node);
    if (node.props) {
      for (const [key, val] of Object.entries(node.props)) {
        if (key !== "children" && val && typeof val === "object") findAllNodes(val, match, acc);
      }
      findAllNodes(node.props.children, match, acc);
    }
    return acc;
  }

  const cards = findAllNodes(lifecycle.output, (node) => node.type === ui.Card);
  const legacy = cards.find((c) => c.props?.title === "Question panel");
  assert.equal(legacy, undefined, "legacy Question panel card must not render when question_curation is on");
  // The page has loaded (other cards render), so the missing legacy card is a swap, not a skeleton.
  assert.ok(cards.some((c) => c.props?.title === "Website technical evidence"), "measurement page must have loaded");
  // The render tree holds elements, not their output, so match the stub by type.
  const stub = findAllNodes(lifecycle.output, (node) => node.type === QuestionsWorkspaceStub)[0];
  assert.ok(stub, "QuestionsWorkspace must render when question_curation is on");
});

test("Overview renders SetupChecklist only when onboarding_wizard is on, else nothing", async () => {
  // The old checklist was retired by the owner's decision; flag off renders nothing.
  const ui = {
    PageHeader: ({ title, description, actions, children }) =>
      React.createElement(
        "header",
        null,
        React.createElement("h1", null, title),
        description,
        actions,
        children,
      ),
    Button: ({ children, href, onClick, loading, disabled, icon, ...rest }) =>
      React.createElement(
        href ? "a" : "button",
        { ...rest, href, onClick, disabled },
        children,
      ),
    Card: ({ title, description, actions, children }) =>
      React.createElement(
        "section",
        null,
        title ? React.createElement("h2", null, title) : null,
        description,
        actions,
        children,
      ),
    ProgressBar: () => null,
  };

  const SetupChecklistStub = () =>
    React.createElement(
      "div",
      { "data-testid": "setup-checklist" },
      "Get started",
    );

  let workspaceFeatures = { onboarding_wizard: false };
  const OverviewPage = await compileJsx(
    path.join(here, "../../app/portal/page.jsx"),
    {
      modules: new Map([
        ["react", React],
        [
          "@tanstack/react-query",
          createFakeReactQuery(React),
        ],
        [
          "@/components/portal/PortalShell",
          {
            usePortal: () => ({
              brand: { display_name: "Acme", website: "https://acme.example" },
              brandKey: "acme",
              overview: {},
              overviewError: null,
              overviewQueryError: null,
              refreshOverview: noop,
              gsc: null,
              scan: { start: noop, starting: false, active: false },
            }),
          },
        ],
        ["@/components/portal/ScanProgressCard", { ScanProgressCard: () => null }],
        ["@/components/portal/ui", ui],
        ["@/components/app/QueryState", { QueryError: () => null }],
        [
          "@/shared/query/portalQueries",
          {
            panelQueryOptions: () => ({
              queryKey: ["panel", "acme"],
              queryFn: async () => ({ items: [] }),
            }),
          },
        ],
        ["@/components/portal/overview/KpiRow", { __esModule: true, default: () => null }],
        ["@/components/portal/overview/VisibilityTrend", { __esModule: true, default: () => null }],
        ["@/components/portal/overview/EngineCards", { __esModule: true, default: () => null }],
        ["@/components/portal/overview/RecentScans", { __esModule: true, default: () => null }],
        ["@/components/portal/overview/ContentStudioCard", { __esModule: true, default: () => null }],
        [
          "@/components/portal/overview/overviewModel",
          { websiteHost: () => "acme.example" },
        ],
        [
          "@/components/portal/overview/OverviewHero",
          {
            __esModule: true,
            default: ({ name, description, actions }) =>
              React.createElement("header", null, React.createElement("h1", null, name), description, actions),
          },
        ],
        ["@/components/portal/schedule/NextRunBadge", { NextRunBadge: () => null }],
        [
          "@/components/app/workspace/WorkspaceContext",
          {
            useWorkspace: () => ({
              brandKey: "acme",
              features: workspaceFeatures,
              isOwner: true,
            }),
          },
        ],
        [
          "@/components/portal/overview/SetupChecklist",
          { SetupChecklist: SetupChecklistStub },
        ],
      ]),
      autoNull: ["lucide-react"],
    },
  );

  const flagOff = renderToHtml(OverviewPage.default);
  // The page has loaded (header renders), so the missing checklist is a retirement, not a skeleton.
  assert.match(textOf(flagOff), /Acme/);
  assert.doesNotMatch(flagOff, /setup-checklist/);
  assert.doesNotMatch(textOf(flagOff), /Getting started/);
  assert.doesNotMatch(textOf(flagOff), /Get started/);

  workspaceFeatures = { onboarding_wizard: true };
  const flagOn = renderToHtml(OverviewPage.default);
  assert.match(flagOn, /data-testid="setup-checklist"/);
  assert.doesNotMatch(textOf(flagOn), /Getting started/);
});

test("Content Studio shows Coming soon only when its flag is off", async () => {
  let features = null;
  const page = await compileJsx(path.join(here, "../../app/portal/content/page.jsx"), {
    modules: new Map([
      ["react", React],
      ["@/components/portal/PortalShell", { usePortal: () => ({ features }) }],
      ["@/components/portal/content/ContentStudio", { __esModule: true, default: () => React.createElement("main", null, "Studio is here") }],
      ["@/components/portal/ui", {
        PageHeader: ({ title }) => React.createElement("h1", null, title),
        Button: ({ children, href }) => React.createElement("a", { href }, children),
        EmptyState: ({ title, children, action }) => React.createElement("section", null, title, children, action),
        SkeletonRows: () => React.createElement("div", null, "loading"),
      }],
    ]),
    autoNull: ["lucide-react"],
  });
  assert.equal(textOf(renderToHtml(page.default)), "loading");
  features = { content_studio: false };
  assert.match(textOf(renderToHtml(page.default)), /Coming soon/);
  assert.doesNotMatch(textOf(renderToHtml(page.default)), /Studio is here/);
  features = { content_studio: true };
  assert.equal(textOf(renderToHtml(page.default)), "Studio is here");
});
