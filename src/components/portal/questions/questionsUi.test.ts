import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { transform } from "sucrase";

const here = path.dirname(fileURLToPath(import.meta.url));

function loadTsx(relPath: string, modules: Record<string, any>) {
  const filePath = path.join(here, relPath);
  const { code } = transform(readFileSync(filePath, "utf8"), {
    transforms: ["jsx", "imports", "typescript"],
    jsxPragma: "React.createElement",
    jsxFragmentPragma: "React.Fragment",
    filePath,
  });
  const moduleObj = { exports: {} as any };
  const req = (id: string) => {
    if (id === "react") return React;
    if (id in modules) return modules[id];
    throw new Error(`Unexpected import in ${relPath}: ${id}`);
  };
  new Function("require", "module", "exports", "React", code)(req, moduleObj, moduleObj.exports, React);
  return moduleObj.exports;
}

function el(tag: string) {
  function Stub({ children, ...rest }: any) {
    const props = { ...rest };
    for (const key of ["variant", "size", "kind", "nativeButton", "onCheckedChange", "onValueChange", "items"]) delete props[key];
    return React.createElement(tag, props, children);
  }
  return Stub;
}
const emptyState = ({ title, description, action }: any) =>
  React.createElement("div", { "data-empty": "true" }, title, description ? React.createElement("p", null, description) : null, action ?? null);
const icons = new Proxy({}, { get: () => () => null });
const table = {
  Table: el("table"),
  TableHeader: el("thead"),
  TableBody: el("tbody"),
  TableRow: el("tr"),
  TableHead: el("th"),
  TableCell: el("td"),
};

test("questions table: empty copy follows the tab, and Clear filters is a real button (qa06-7, qa06-8)", () => {
  const { QuestionsTable } = loadTsx("QuestionsTable.tsx", {
    "lucide-react": icons,
    "@/components/ui/button": { Button: el("button") },
    "@/components/ui/checkbox": { Checkbox: el("input") },
    "@/components/ui/badge": { Badge: el("span") },
    "@/components/ui/select": { Select: el("div"), SelectContent: el("div"), SelectItem: el("div"), SelectTrigger: el("button"), SelectValue: el("span") },
    "@/components/ui/table": table,
    "@/components/app/EmptyState": { EmptyState: emptyState },
    "@/components/portal/ui": { formatDate: (value: string) => value },
    sonner: { toast: { error() {} } },
    "./QuestionRow": { QuestionRowActions: () => null, QuestionOriginBadge: () => null },
    "./ArchiveConfirm": { ArchiveConfirm: () => null },
    "./hooks/useQuestionMutations": { useQuestionMutations: () => ({ patch: { mutateAsync: async () => {} } }), isRevisionConflict: () => false },
  });
  const base = { allQuestions: [], expectedRevision: 1, brandKey: "b", onEdit() {}, onChanged() {}, onConflict() {} };
  const paused = renderToStaticMarkup(React.createElement(QuestionsTable, { ...base, questions: [], tab: "paused", searchActive: false }));
  assert.match(paused, /No paused questions/);
  assert.doesNotMatch(paused, /No active questions/);

  const filtered = renderToStaticMarkup(
    React.createElement(QuestionsTable, { ...base, questions: [], tab: "active", searchActive: true, onClearFilters() {} }),
  );
  assert.match(filtered, /<button[^>]*>Clear filters<\/button>/);

  const rows = renderToStaticMarkup(
    React.createElement(QuestionsTable, {
      ...base,
      questions: [{ id: "q1", text: "Which blinds?", topic: "Blinds", origin: "manual", status: "active", branded: false, createdAt: "2026-12-01" }],
      tab: "active",
      searchActive: false,
    }),
  );
  // Sortable headers expose their state.
  assert.equal((rows.match(/aria-sort="none"/g) || []).length, 3);
});

test("research table prompts before the first search instead of saying nothing was found (qa06-6)", () => {
  const { QuestionResearchTable } = loadTsx("research/QuestionResearchTable.tsx", {
    "@/components/ui/checkbox": { Checkbox: el("input") },
    "@/components/ui/badge": { Badge: el("span") },
    "@/components/ui/button": { Button: el("button") },
    "@/components/ui/table": table,
    "@/components/app/EmptyState": { EmptyState: emptyState },
    "@/shared/safe-url": { safeHttpUrl: (value: string) => (/^https?:/.test(value) ? value : null) },
  });
  const before = renderToStaticMarkup(React.createElement(QuestionResearchTable, { searched: false, questions: [], selected: {}, onSelectedChange() {} }));
  assert.match(before, /Search a keyword/);
  assert.doesNotMatch(before, /No questions found/);
  const after = renderToStaticMarkup(React.createElement(QuestionResearchTable, { searched: true, questions: [], selected: {}, onSelectedChange() {} }));
  assert.match(after, /No questions found/);
});

test("answer provenance uses customer words, not raw codes (qa06-13)", () => {
  const mod = loadTsx("history/AnswerEvidence.tsx", {
    "lucide-react": icons,
    sonner: { toast: { error() {} } },
    "@/components/ui/accordion": { Accordion: el("div"), AccordionContent: el("div"), AccordionItem: el("div"), AccordionTrigger: el("button") },
    "@/components/ui/badge": { Badge: el("span") },
    "@/components/ui/button": { Button: el("button") },
    "@/components/ui/tabs": { Tabs: el("div"), TabsContent: el("div"), TabsList: el("div"), TabsTrigger: el("button") },
    "@/components/app/markdown/MarkdownAnswer": { MarkdownAnswer: ({ text }: any) => React.createElement("div", null, text) },
    "@/components/app/markdown/answerText": { cleanAnswerText: (value: string) => value.replace(/\[Highlight (start|end)\]/g, "").trim() },
    "@/shared/question-history": { excerpt: () => ({ before: "", match: "", after: "" }) },
    "./MentionBadge": { MentionBadge: () => null },
  });
  assert.equal(mod.countryName("in"), "India");
  assert.equal(mod.gatewayLabel("dataforseo"), "DataForSEO");
  assert.equal(mod.gatewayLabel("brightdata"), "Bright Data");
  assert.equal(mod.statusLabel("no_answer"), "No answer returned");

  const html = renderToStaticMarkup(
    React.createElement(mod.AnswerEvidence, {
      answer: {
        execution: { status: "no_answer", engine: "chatgpt", quality: "measured" },
        provenance: { methodLabel: "Google search", gateway: "dataforseo", requestedLocation: "in" },
        citations: [],
        brands: [],
        markdown: null,
        text: "",
        evidence: null,
      },
    }),
  );
  assert.match(html, /via DataForSEO/);
  assert.match(html, /requested location India/);
  assert.doesNotMatch(html, /no_answer/);
});
