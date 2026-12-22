import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import React from "react";
import { compileJsx, renderToHtml } from "../../../server/renderHarness.mjs";

const here = import.meta.dirname;

async function teamPage(portal) {
  return compileJsx(path.join(here, "TeamPage.jsx"), {
    modules: new Map([
      ["react", React],
      ["../PortalShell", { usePortal: () => portal }],
      ["../ui", {
        Banner: ({ children }) => React.createElement("div", { role: "status" }, children),
        formatRelative: () => "today",
      }],
      ["@/shared/telemetry/client", { trackEvent() {} }],
      ["@/components/ui/input", { Input: (props) => React.createElement("input", props) }],
      ["@/components/ui/label", { Label: ({ children, ...props }) => React.createElement("label", props, children) }],
      ["@/components/ui/button", { Button: ({ children, pending, ...props }) => React.createElement("button", props, children) }],
    ]),
    autoStub: ["@/components/app/", "@/components/ui/"],
    autoNull: ["lucide-react"],
  });
}

const owner = { brandKey: "acme", isOwner: true, user: { id: "u1" }, redirectToLogin() {} };

test("qa20-12: the invite address is checked before a request, with a visible message", async () => {
  const { inviteEmailError } = await teamPage(owner);
  assert.equal(inviteEmailError("not-an-email"), "Enter a valid email address, such as name@company.com.");
  assert.equal(inviteEmailError("a@b"), "Enter a valid email address, such as name@company.com.");
  assert.equal(inviteEmailError("  "), "Enter an email address.");
  assert.equal(inviteEmailError("colleague@company.com"), "");
  assert.equal(inviteEmailError("  colleague@company.co.uk "), "");
});

test("qa20-12: the invite form validates itself and labels the field visibly", async () => {
  const { default: TeamPage } = await teamPage(owner);
  const html = renderToHtml(TeamPage);
  // noValidate: the browser bubble no longer replaces the inline error.
  assert.match(html, /<form[^>]*novalidate/i);
  assert.match(html, /<label[^>]*for="team-invite-email"[^>]*>Email address<\/label>/);
  assert.match(html, /<input[^>]*id="team-invite-email"/);
  assert.match(html, /Send invite/);
});

test("a member sees why the team cannot be managed", async () => {
  const { default: TeamPage } = await teamPage({ ...owner, isOwner: false });
  const html = renderToHtml(TeamPage);
  assert.match(html, /Only workspace owners can manage the team\./);
  assert.doesNotMatch(html, /Send invite/);
});
