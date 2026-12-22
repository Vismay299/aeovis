import test from "node:test";
import assert from "node:assert/strict";
import { compareIssueTitle } from "./issueTitle.ts";
import { AUDIT_ISSUE_TYPES } from "../../../../shared/audit-issues.ts";

test("compare rows use the Issues tab titles", () => {
  assert.equal(compareIssueTitle("robots-txt-unavailable"), AUDIT_ISSUE_TYPES["robots-txt-unavailable"].title);
  for (const [slug, descriptor] of Object.entries(AUDIT_ISSUE_TYPES)) {
    assert.equal(compareIssueTitle(slug), descriptor.title);
    assert.notEqual(compareIssueTitle(slug), slug);
  }
});

test("an unknown issue type reads as words, not a slug", () => {
  assert.equal(compareIssueTitle("brand-new-check"), "Brand new check");
});
