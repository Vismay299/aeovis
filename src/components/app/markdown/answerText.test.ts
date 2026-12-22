import test from "node:test";
import assert from "node:assert/strict";
import { answerSources, cleanAnswerMarkdown, cleanAnswerText } from "./answerText.ts";

test("highlight markers become bold in Markdown and vanish from plain text", () => {
  const raw = "Blinds help mainly by [Highlight start] stopping direct solar radiation [Highlight end] . They also insulate.";
  assert.equal(cleanAnswerMarkdown(raw), "Blinds help mainly by **stopping direct solar radiation**. They also insulate.");
  assert.equal(cleanAnswerText(raw), "Blinds help mainly by stopping direct solar radiation. They also insulate.");
});

test("an unpaired or multi-line highlight marker is dropped, never shown", () => {
  const md = "Intro [Highlight start] first line\n- second line [Highlight end] end";
  const out = cleanAnswerMarkdown(md);
  assert.doesNotMatch(out, /Highlight/i);
  assert.match(out, /Intro first line/);
  assert.doesNotMatch(cleanAnswerText("[highlight END]Tail"), /highlight/i);
});

test("zero-width joiners are removed, keeping a space after a sentence", () => {
  assert.equal(cleanAnswerText("in India.\u2060Vista Fashions +4"), "in India. Vista Fashions +4");
  assert.equal(cleanAnswerText("co\u200Bop"), "coop");
  // An emoji ZWJ sequence is left intact.
  assert.equal(cleanAnswerText("Team \uD83D\uDC69\u200D\uD83D\uDCBB"), "Team \uD83D\uDC69\u200D\uD83D\uDCBB");
});

test("a name printed as text and again as its link keeps only the link", () => {
  const md = "Trusted names are Hunter Douglas India[Hunter Douglas India](https://example.com/hd), Vista Furnishing[Vista Furnishing](https://example.com/vf).";
  assert.equal(
    cleanAnswerMarkdown(md),
    "Trusted names are [Hunter Douglas India](https://example.com/hd), [Vista Furnishing](https://example.com/vf).",
  );
  // A label that is only the tail of a longer word is not touched.
  assert.equal(cleanAnswerMarkdown("Megacorp[corp](https://x.test)"), "Megacorp[corp](https://x.test)");
  assert.equal(cleanAnswerText("Hunter Douglas IndiaHunter Douglas India, Lutron"), "Hunter Douglas India, Lutron");
});

test("empty citation markers are removed", () => {
  assert.equal(cleanAnswerMarkdown("strong Houzz ratings. () Next"), "strong Houzz ratings. Next");
  assert.equal(cleanAnswerText("an A+ rating. ()"), "an A+ rating.");
  assert.equal(cleanAnswerMarkdown("call `fn()` here"), "call `fn()` here");
  assert.equal(cleanAnswerText("one () two"), "one two");
});

test("edge spaces of a text fragment are kept (excerpts are joined back together)", () => {
  assert.equal(cleanAnswerText("the "), "the ");
  assert.equal(cleanAnswerText(" and more"), " and more");
});

test("clean text passes through unchanged", () => {
  const md = "# Title\n\n- **Acme** is [good](https://acme.test).  \nNext line";
  assert.equal(cleanAnswerMarkdown(md), md);
  assert.equal(cleanAnswerText(null), "");
});

test("answerSources reads references and citations, drops unsafe URLs and duplicates", () => {
  const sources = answerSources({
    references: [
      { href: "https://www.example.com/a?x=1", title: "Example A", source: "example.com" },
      { href: "javascript:alert(1)", title: "bad" },
      { url: "https://other.test/b", title: "" },
    ],
    citations: ["https://www.example.com/a?x=1", "https://third.test/c"],
  });
  assert.deepEqual(sources, [
    { url: "https://www.example.com/a?x=1", domain: "example.com", title: "Example A" },
    { url: "https://other.test/b", domain: "other.test", title: null },
    { url: "https://third.test/c", domain: "third.test", title: null },
  ]);
  assert.deepEqual(answerSources(null), []);
  assert.equal(answerSources({ citations: ["https://a.test", "https://b.test"] }, 1).length, 1);
});

test("a highlight wrapped in inline-code backticks renders as bold, not as code (rq05-1)", () => {
  const input = "Blinds work mainly by ` [Highlight start] stopping direct solar radiation at the window [Highlight end] ` .";
  const out = cleanAnswerMarkdown(input);
  assert.equal(out.includes("`"), false);
  assert.match(out, /\*\*stopping direct solar radiation at the window\*\*/);
  assert.equal(/\[highlight/i.test(out), false);
});
