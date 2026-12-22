import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { transform } from "sucrase";

const here = path.dirname(fileURLToPath(import.meta.url));

function loadTsx(relPath: string, req: (id: string) => any) {
  const filePath = path.join(here, relPath);
  const source = readFileSync(filePath, "utf8");
  const { code } = transform(source, {
    transforms: ["jsx", "imports", "typescript"],
    jsxPragma: "React.createElement",
    jsxFragmentPragma: "React.Fragment",
    filePath,
  });
  const moduleObj = { exports: {} as any };
  const fn = new Function("require", "module", "exports", "React", code);
  fn(req, moduleObj, moduleObj.exports, React);
  return moduleObj.exports;
}

const nextLink: any = ({ href, children, ...rest }: any) =>
  React.createElement("a", { href, ...rest }, children);
nextLink.default = nextLink;

const button = ({ children, render, ...rest }: any) => {
  const props = { ...rest };
  delete props.variant;
  delete props.size;
  delete props.nativeButton;
  if (render && React.isValidElement(render)) {
    return React.cloneElement(render as any, props, children);
  }
  return React.createElement("button", { type: "button", ...props }, children);
};

const badge = ({ children, ...rest }: any) =>
  React.createElement("span", { "data-badge": "true", ...rest }, children);

const historyIcon = (props: any) => React.createElement("svg", { "data-icon": "history", ...props });

const archiveConfirmStub = ({ ariaLabel, label = "Archive" }: any) =>
  React.createElement("button", { type: "button", "data-archive-confirm": "true", "aria-label": ariaLabel }, label);

function renderActions(available: boolean, tab: "active" | "paused" | "archived" = "active") {
  const historyAvailability = { QUESTION_HISTORY_AVAILABLE: available };
  const req = (id: string) => {
    if (id === "react") return React;
    if (id === "next/link") return nextLink;
    if (id === "lucide-react") return { History: historyIcon };
    if (id === "@/components/ui/button") return { Button: button };
    if (id === "@/components/ui/badge") return { Badge: badge };
    if (id === "./history/historyAvailability") return historyAvailability;
    if (id === "./ArchiveConfirm") return { ArchiveConfirm: archiveConfirmStub };
    if (id === "./history/QuestionHistoryLink") {
      return loadTsx("history/QuestionHistoryLink.tsx", (inner: string) => {
        if (inner === "react") return React;
        if (inner === "next/link") return nextLink;
        if (inner === "lucide-react") return { History: historyIcon };
        if (inner === "@/components/ui/button") return { Button: button };
        if (inner === "./historyAvailability") return historyAvailability;
        throw new Error(`Unexpected import in QuestionHistoryLink: ${inner}`);
      });
    }
    throw new Error(`Unexpected import in QuestionRow: ${id}`);
  };
  const mod = loadTsx("QuestionRow.tsx", req);
  const QuestionRowActions = mod.QuestionRowActions;
  const question = {
    id: "q-123",
    text: "What is Aeovis?",
    topic: "General",
    origin: "manual",
    status: "active" as const,
    branded: false,
    createdAt: "2026-10-21T09:40:00.000Z",
  };
  return renderToStaticMarkup(
    React.createElement(QuestionRowActions, { question, tab })
  );
}

test("question row renders QuestionHistoryLink when QUESTION_HISTORY_AVAILABLE is true", () => {
  const html = renderActions(true);
  assert.match(html, /aria-label="History for “What is Aeovis\?”"/);
  assert.match(html, />History</);
  assert.match(html, /href="\/portal\/questions\/q-123"/);
});

test("question row renders nothing for history link when QUESTION_HISTORY_AVAILABLE is false", () => {
  const html = renderActions(false);
  assert.doesNotMatch(html, /aria-label="History for/);
  assert.doesNotMatch(html, />History</);
  assert.doesNotMatch(html, /\/portal\/questions\/q-123/);
});

test("row actions name their question and archive goes through a confirm step (qa06-1, qa06-12)", () => {
  const html = renderActions(true);
  assert.match(html, /aria-label="Edit “What is Aeovis\?”"/);
  assert.match(html, /aria-label="Pause “What is Aeovis\?”"/);
  // Archive is the two-step ArchiveConfirm, never a plain one-click button.
  assert.match(html, /data-archive-confirm="true" aria-label="Archive “What is Aeovis\?”"/);
  assert.doesNotMatch(html, /flex-wrap/);
});

test("archived rows offer a named Restore and no archive", () => {
  const html = renderActions(true, "archived");
  assert.match(html, /aria-label="Restore “What is Aeovis\?”"/);
  assert.doesNotMatch(html, /data-archive-confirm/);
});
