import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import React from "react";
import { compileJsx, renderToHtml, textOf } from "../../../server/renderHarness.mjs";
import * as reportData from "./reportData.js";
import { questionExportRows } from "./reportExport.js";

const here = path.dirname(fileURLToPath(import.meta.url));

function MarkdownAnswerStub({ text }) {
  return React.createElement("div", { "data-testid": "markdown-answer" }, text);
}

async function loadCards() {
  const ui = await compileJsx(path.join(here, "../ui.jsx"), {
    modules: new Map([["next/link", { __esModule: true, default: "a" }]]),
    autoNull: ["lucide-react"],
  });
  return compileJsx(path.join(here, "ReportCards.jsx"), {
    modules: new Map([
      ["react", React],
      ["../ui", ui],
      ["./reportData", reportData],
      ["@/components/app/markdown/MarkdownAnswer", { MarkdownAnswer: MarkdownAnswerStub }],
    ]),
    autoNull: ["lucide-react", "@/components/portal/questions/history/QuestionHistoryLink"],
    autoStub: ["@/components/ui/"],
    exposeInternals: ["QuestionRow", "AnswerBlock"],
  });
}

test("report cards use no retired pv-* classes and no native select", () => {
  const source = readFileSync(path.join(here, "ReportCards.jsx"), "utf8");
  assert.doesNotMatch(source, /className="[^"]*\bpv-/);
  assert.doesNotMatch(source, /<select\b/);
});

test("By engine and Competitors rows keep the label and the value in separate, spaced cells", async () => {
  const cards = await loadCards();
  const engines = renderToHtml(cards.EngineScoresCard, {
    engines: { chatgpt: { engine: "chatgpt", visibility_pct: 37 }, aio: { engine: "aio", visibility_pct: 30 } },
  });
  assert.match(engines, /justify-between[^>]*><span[^>]*>ChatGPT<\/span><span[^>]*>37%<\/span>/);
  assert.match(engines, /Google AI Overviews<\/span><span[^>]*>30%/);

  const competitors = renderToHtml(cards.CompetitorsCard, {
    competitors: [{ name: "Hunter Douglas", mentions: 9 }, { name: "Lutron", mentions: 1 }],
    engines: null,
    brand: "Viento",
  });
  assert.match(competitors, /<span class="truncate">Hunter Douglas<\/span><\/span><span[^>]*>9 mentions<\/span>/);
  assert.match(competitors, /Lutron[\s\S]*1 mention</);
  assert.match(competitors, /aria-label="Lutron: 1 mention"/);
});

test("the questions toolbar has visually hidden labels and named controls", async () => {
  const cards = await loadCards();
  const html = renderToHtml(cards.QuestionsCard, {
    results: [{ query: "Best blinds?", engine: "aio", answered: true, mentioned: false, raw: {} }],
    planned: null,
  });
  assert.match(html, /<label[^>]*class="sr-only"[^>]*>Search questions<\/label>/);
  assert.match(textOf(html), /All 1 Naming you 0 Not naming you 1 No answers 0/);
});

test("an answer is shown without highlight markers or zero-width joiners, with its linked sources", async () => {
  const cards = await loadCards();
  const html = renderToHtml(cards.AnswerBlock, {
    brandKey: "acme",
    row: {
      engine: "aio",
      answered: true,
      answer_text: "Blinds work mainly by [Highlight start] stopping solar radiation [Highlight end] . In India.\u2060Vista Fashions +4",
      raw: {
        observation_id: "obs-1",
        attempt_id: "att-1",
        references: [
          { href: "https://example.com/a", title: "Window guide", source: "example.com" },
          { href: "javascript:alert(1)", title: "Bad" },
        ],
        citations: ["https://example.com/a", "https://other.test/b"],
        evidence_captures: [{ state: "stored", object_key: "x" }],
      },
    },
  });
  const text = textOf(html);
  assert.doesNotMatch(text, /Highlight/);
  assert.doesNotMatch(html, /\u2060/);
  assert.match(text, /stopping solar radiation\. In India\. Vista Fashions/);
  assert.match(text, /Sources \(2\)/);
  assert.match(html, /href="https:\/\/example.com\/a" target="_blank" rel="noopener noreferrer"/);
  assert.match(html, /href="https:\/\/other.test\/b"/);
  assert.doesNotMatch(html, /javascript:/);
  assert.match(html, /href="\/api\/customer\/measurement\/evidence\?brand_key=acme&amp;observation=obs-1&amp;attempt=att-1&amp;index=0"/);
});

test("a stored Markdown answer renders through MarkdownAnswer", async () => {
  const cards = await loadCards();
  const html = renderToHtml(cards.AnswerBlock, {
    row: { engine: "chatgpt", answered: true, answer_text: "plain", raw: { answer_markdown: "**Acme** leads." } },
  });
  assert.match(html, /data-testid="markdown-answer">\*\*Acme\*\* leads\.</);
  assert.doesNotMatch(html, /Sources/);
});

test("a failed answer shows no sources", async () => {
  const cards = await loadCards();
  const html = renderToHtml(cards.AnswerBlock, {
    row: { engine: "chatgpt", answered: false, raw: { error: "timeout", citations: ["https://a.test"] } },
  });
  assert.match(textOf(html), /Collection failed/);
  assert.doesNotMatch(html, /a\.test/);
});

test("the question export carries the cleaned answer text", () => {
  const { rows } = questionExportRows(
    [{ query: "Q?", engine: "aio", answered: true, answer_text: "by [Highlight start] shade [Highlight end] .", raw: {} }],
    null,
  );
  assert.equal(rows[0][6], "by shade.");
});
