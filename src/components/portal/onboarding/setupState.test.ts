import assert from "node:assert/strict";
import test from "node:test";
import { alreadySetUp } from "./setupState.ts";

const workspace = {
  brandKey: "acme",
  displayName: "Acme",
  website: "https://acme.example",
  websiteHost: "acme.example",
  role: "owner" as const,
  telemetryId: "t-1",
  hasScans: true,
};

test("qa20-4: an owner whose workspace predates the wizard goes back to it", () => {
  // Memberships but no onboarding row: the server sends no workspace and
  // needsOnboarding false. The wizard used to show step 1 here.
  assert.equal(alreadySetUp({ enabled: true, needsOnboarding: false, completedAt: null, workspace: null }), true);
});

test("a finished setup with its workspace leaves the wizard", () => {
  assert.equal(alreadySetUp({ enabled: true, needsOnboarding: false, completedAt: "2026-12-01T00:00:00Z", workspace }), true);
  assert.equal(alreadySetUp({ enabled: true, needsOnboarding: false, completedAt: null, workspace }), true);
});

test("a new account still sees the wizard", () => {
  assert.equal(alreadySetUp({ enabled: true, needsOnboarding: true, completedAt: null, workspace: null }), false);
  assert.equal(alreadySetUp({ enabled: true, needsOnboarding: true, completedAt: null, workspace: { ...workspace, hasScans: false } }), false);
});

test("a completed setup with no workspace keeps the wizard so it can make one", () => {
  assert.equal(alreadySetUp({ enabled: true, needsOnboarding: false, completedAt: "2026-12-01T00:00:00Z", workspace: null }), false);
});

test("the wizard flag off never redirects from here", () => {
  assert.equal(alreadySetUp({ enabled: false, needsOnboarding: false, completedAt: null, workspace: null }), false);
});
