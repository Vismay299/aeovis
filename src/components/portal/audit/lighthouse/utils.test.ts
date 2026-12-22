import test from "node:test";
import assert from "node:assert/strict";
import { categoryLabel, describeLighthouseItem, formatBytes, severityLabel } from "./utils.ts";

test("category labels spell SEO and best practices properly", () => {
  assert.equal(categoryLabel("seo"), "SEO");
  assert.equal(categoryLabel("best-practices"), "Best practices");
  assert.equal(categoryLabel("performance"), "Performance");
  assert.equal(categoryLabel("all"), "All");
});

test("severity labels are capitalised", () => {
  assert.equal(severityLabel("critical"), "Critical");
  assert.equal(severityLabel("warning"), "Warning");
  assert.equal(severityLabel("info"), "Info");
});

test("bytes read as B, KiB or MiB", () => {
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(71835), "70.2 KiB");
  assert.equal(formatBytes(3 * 1024 * 1024), "3.0 MiB");
});

test("a stored JSON item becomes a link with formatted sizes", () => {
  const view = describeLighthouseItem(
    '{"url":"https://www.googletagmanager.com/gtag/js?id=G-1","totalBytes":187044,"wastedBytes":71835}',
  );
  assert.equal(view.primary, "https://www.googletagmanager.com/gtag/js?id=G-1");
  assert.equal(view.href, "https://www.googletagmanager.com/gtag/js?id=G-1");
  assert.deepEqual(view.details, ["Size 182.7 KiB", "Savings 70.2 KiB"]);
  assert.equal(view.snippet, null);
  assert.ok(!view.details.join(" ").includes("{"));
});

test("an element item shows its label and snippet, never JSON", () => {
  const view = describeLighthouseItem(
    '{"nodeLabel":"Book a consultation","snippet":"<a class=\\"cta\\">","wastedMs":120}',
  );
  assert.equal(view.primary, "Book a consultation");
  assert.equal(view.href, null);
  assert.equal(view.snippet, '<a class="cta">');
  assert.deepEqual(view.details, ["Savings 120 ms"]);
});

test("unsafe or non-http URLs are not linked", () => {
  assert.equal(describeLighthouseItem('{"url":"javascript:alert(1)"}').href, null);
  assert.equal(describeLighthouseItem('{"url":"data:text/html,hi"}').href, null);
});

test("a source location names its file", () => {
  const view = describeLighthouseItem(
    '{"source":{"type":"source-location","url":"https://cdn.example.com/app.js","line":10},"wastedBytes":2048}',
  );
  assert.equal(view.primary, "https://cdn.example.com/app.js");
  assert.equal(view.href, "https://cdn.example.com/app.js");
  assert.deepEqual(view.details, ["Savings 2.0 KiB"]);
});

test("plain text items are shown as they are", () => {
  assert.equal(describeLighthouseItem("Some text").primary, "Some text");
  const fallback = describeLighthouseItem('{"cacheLifetimeMs":0,"protocol":"h2"}');
  assert.equal(fallback.primary, "Cache lifetime ms: 0");
  assert.deepEqual(fallback.details, ["Protocol: h2"]);
});

test("rq08-2: a nested node item shows the element, not a \"Node:\" field", () => {
  const view = describeLighthouseItem(
    '{"node":{"type":"node","nodeLabel":"PRODUCT FEATURES","snippet":"<h2 class=\\"eyebrow\\">"}}',
  );
  assert.equal(view.primary, "PRODUCT FEATURES");
  assert.equal(view.snippet, '<h2 class="eyebrow">');
  assert.deepEqual(view.details, []);
  assert.ok(!JSON.stringify(view).includes("Node:"));
});
