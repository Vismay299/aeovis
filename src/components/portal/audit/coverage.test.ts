import test from "node:test";
import assert from "node:assert/strict";
import { auditOutcome, pagesRead, renderingLabel } from "./coverage.ts";

const clean = { pagesBlocked: 0, pagesRateLimited: 0, pagesUnread: 0 };

test("one page can be successful, blocked, rate limited or unread", () => {
  assert.equal(auditOutcome("completed", 1), "finished");
  assert.equal(auditOutcome("completed", 1, clean), "completed");
  assert.equal(auditOutcome("completed", 1, { ...clean, pagesUnread: 1 }), "unread");
  assert.equal(auditOutcome("completed", 1, { ...clean, pagesBlocked: 1 }), "blocked");
  assert.equal(auditOutcome("completed", 1, { ...clean, pagesRateLimited: 1 }), "rate_limited");
  assert.equal(auditOutcome("completed", 0, clean), "unread");
});

test("unread pages lower coverage without concealing the job status", () => {
  const mixed = { pagesBlocked: 1, pagesRateLimited: 1, pagesUnread: 2 };
  assert.equal(pagesRead(5, mixed), 1);
  assert.equal(auditOutcome("completed", 5, mixed), "partial");
  assert.equal(auditOutcome("completed", 4, mixed), "unread");
  assert.equal(auditOutcome("partial", 4, mixed), "unread");
  assert.equal(auditOutcome("partial", 4, clean), "partial");
  assert.equal(auditOutcome("partial", 1, { ...clean, pagesBlocked: 1 }), "blocked");
  for (const status of ["failed", "running", "cancelled", "queued"] as const) {
    assert.equal(auditOutcome(status, 4, mixed), status);
  }
});

test("requesting rendering is distinct from attempting it or rendering pages", () => {
  assert.equal(renderingLabel(), "JavaScript rendering requested");
  assert.equal(renderingLabel(0, 0), "JavaScript rendering did not run");
  assert.equal(renderingLabel(0, 1), "JavaScript rendering returned no pages");
  assert.equal(renderingLabel(1, 1), "JavaScript rendered on 1 page");
  assert.equal(renderingLabel(3, 4), "JavaScript rendered on 3 pages");
});
