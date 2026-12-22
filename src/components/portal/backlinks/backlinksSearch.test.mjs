// qa13 — Backlinks.
// - qa13-3 / qa04-6: the empty search card must not price an empty target
//   (HTTP 400, red "Price unavailable. Retry" before anything was typed).
// - qa13-6: the raw provider link type "anchor" is not shown; other types get
//   a readable name.
// - qa13-8: one message for an invalid target, whether the price check or the
//   lookup rejects it.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { compileJsx, renderToHtml, anyNamedExport } from "../../../server/renderHarness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const researchScope = await import("../../../shared/researchScope.ts");

async function loadSearchCard() {
  const priced = [];
  const mod = await compileJsx(path.join(here, "BacklinksSearchCard.tsx"), {
    typescript: true,
    modules: new Map([
      ["react", React],
      ["@/components/app/ResearchScopeSelect", anyNamedExport],
      ["@/components/app/SearchCard", anyNamedExport],
      ["@/components/ui/card", { Card: ({ children }) => children, CardContent: ({ children }) => children }],
      ["@/components/app/cost/PricedActionButton", {
        PricedActionButton: (props) => {
          priced.push(props);
          return null;
        },
      }],
      ["@/shared/researchScope", researchScope],
      ["./BacklinksQuickPicks", anyNamedExport],
    ]),
  });
  return { mod, priced };
}

test("no target typed: the search card does not ask for a price", async () => {
  const { mod, priced } = await loadSearchCard();
  renderToHtml(mod.BacklinksSearchCard, {
    brandKey: "acme",
    initialValues: { target: "", scope: "domain" },
    onSubmit() {},
  });
  assert.equal(priced.at(-1).enabled, false);
});

test("a target typed (or in the URL): the search card prices it", async () => {
  const { mod, priced } = await loadSearchCard();
  renderToHtml(mod.BacklinksSearchCard, {
    brandKey: "acme",
    initialValues: { target: "vientoblinds.com", scope: "domain" },
    onSubmit() {},
  });
  assert.equal(priced.at(-1).enabled, true);
  assert.equal(priced.at(-1).input.target, "vientoblinds.com");
});

async function loadColumns() {
  return compileJsx(path.join(here, "BacklinksTableColumns.tsx"), {
    typescript: true,
    autoNull: ["@/", "lucide-react"],
    modules: new Map([["react", React]]),
  });
}

test("link type: plain text links get no label, others a readable one", async () => {
  const { linkTypeLabel } = await loadColumns();
  assert.equal(linkTypeLabel("anchor"), "");
  assert.equal(linkTypeLabel("ANCHOR"), "");
  assert.equal(linkTypeLabel(null), "");
  assert.equal(linkTypeLabel("image"), "Image link");
  assert.equal(linkTypeLabel("redirect"), "Redirect");
  assert.equal(linkTypeLabel("canonical"), "Canonical link");
  assert.equal(linkTypeLabel("some_new_type"), "Some new type");
});

test("invalid target: the lookup error uses the price check's words", async () => {
  const { INVALID_TARGET_MESSAGE } = await compileJsx(path.join(here, "hooks", "useBacklinksPageData.ts"), {
    typescript: true,
    autoNull: ["@/", "@tanstack/react-query"],
    modules: new Map([["react", React]]),
  });
  const parsed = researchScope.parseResearchTarget("foo", "domain");
  assert.equal(parsed.ok, false);
  assert.equal(INVALID_TARGET_MESSAGE, parsed.message);
});
