// Launch QA (qa03) guards for the sign-in pages: page titles, the invite
// password rule, error wiring, the show/hide toggle and the /auth/error footer.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { compileJsx, renderToHtml, textOf } from "../../server/renderHarness.mjs";
import * as authErrors from "../../shared/auth-errors.ts";
import * as authRedirect from "../../shared/auth-redirect.ts";
import { PASSWORD_MIN_LENGTH } from "../../shared/password.ts";

const here = import.meta.dirname;
const repo = path.resolve(here, "../../..");
const read = (rel) => readFileSync(path.join(repo, rel), "utf8");
const link = { __esModule: true, default: ({ children, ...props }) => React.createElement("a", props, children) };

test("every sign-in and scan route has its own page title", () => {
  const titles = {
    "src/app/login/page.jsx": "Sign in | Perceev",
    "src/app/signup/page.jsx": "Create account | Perceev",
    "src/app/auth/forgot/page.jsx": "Forgot password | Perceev",
    "src/app/auth/reset/page.jsx": "Reset password | Perceev",
    "src/app/auth/verify/page.jsx": "Verify your email | Perceev",
    "src/app/auth/error/page.jsx": "Sign-in problem | Perceev",
    "src/app/auth/accept/layout.jsx": "Accept invitation | Perceev",
    "src/app/scan/layout.jsx": "Free scan | Perceev",
  };
  for (const [file, title] of Object.entries(titles)) {
    assert.match(read(file), new RegExp(`export const metadata = \\{[^}]*title: "${title.replace("|", "\\|")}"`), file);
  }
});

test("the invitation page uses the same password minimum as sign-up and reset", () => {
  const src = read("src/app/auth/accept/page.jsx");
  assert.match(src, /minLength=\{PASSWORD_MIN_LENGTH\}/);
  assert.doesNotMatch(src, /\b8 characters\b/);
  assert.doesNotMatch(src, /minLength=\{8\}/);
  assert.match(src, /Back to sign in/);
  assert.equal(PASSWORD_MIN_LENGTH, 10);
});

test("password-rule errors sit under Password and mismatch errors under Confirm", () => {
  for (const file of ["src/components/auth/SignUpForm.tsx", "src/components/auth/ResetPasswordForm.tsx"]) {
    const src = read(file);
    const passwordInput = src.indexOf('id="password"');
    const passwordError = src.indexOf('id="password-error"');
    const confirmInput = src.indexOf('id="confirmPassword"');
    const confirmError = src.indexOf('id="confirmPassword-error"');
    assert.ok(passwordInput >= 0 && passwordError > passwordInput && confirmInput > passwordError, `${file}: length error renders under Password`);
    assert.ok(confirmError > confirmInput, `${file}: mismatch error renders under Confirm`);
    assert.match(src, /setConfirmError\("Passwords do not match\."\)/, file);
    assert.match(src, /aria-describedby=\{passwordError \? "password-hint password-error" : "password-hint"\}/, file);
    assert.match(src, /aria-invalid=\{confirmError \? true : undefined\}/, file);
  }
  const signUp = read("src/components/auth/SignUpForm.tsx");
  assert.match(signUp, /aria-describedby=\{emailError \? "email-error" : undefined\}/);
  assert.match(signUp, /<p id="email-error" role="alert"/);
});

test("the email field's accessible name matches what it shows", () => {
  for (const file of ["src/components/auth/SignInForm.tsx", "src/components/auth/SignUpForm.tsx", "src/components/auth/ForgotPasswordForm.tsx"]) {
    const src = read(file);
    // "Work email" is the label the F04/F24 browser harnesses fill by.
    assert.match(src, /Work email\s*<\/label>/, file);
    assert.match(src, /placeholder="Work email…"/, file);
  }
});

test("sign-in and sign-up focus the email field once the signed-in check finishes", () => {
  for (const file of ["src/components/auth/SignInForm.tsx", "src/components/auth/SignUpForm.tsx"]) {
    assert.match(read(file), /\[showEmailForm, checking\]/, file);
  }
});

test("PasswordInput renders a named show/hide toggle bound to its input", async () => {
  const mod = await compileJsx(path.join(here, "PasswordInput.tsx"), {
    typescript: true,
    modules: new Map([
      ["react", React],
      ["lucide-react", { Eye: () => null, EyeOff: () => null }],
      ["@/components/ui/input", { Input: (props) => React.createElement("input", props) }],
      ["@/shared/utils", { cn: (...parts) => parts.filter(Boolean).join(" ") }],
    ]),
  });
  const html = renderToHtml(mod.PasswordInput, { id: "password", placeholder: "Password…", "aria-describedby": "password-hint" });
  assert.match(html, /<input[^>]*id="password"[^>]*type="password"|<input[^>]*type="password"[^>]*id="password"/);
  assert.match(html, /aria-describedby="password-hint"/);
  assert.match(html, /<button type="button"[^>]*aria-label="Show password"[^>]*aria-pressed="false"[^>]*aria-controls="password"/);
});

test("rq02-1: two password fields in one form get distinct toggle names", async () => {
  const mod = await compileJsx(path.join(here, "PasswordInput.tsx"), {
    typescript: true,
    modules: new Map([
      ["react", React],
      ["lucide-react", { Eye: () => null, EyeOff: () => null }],
      ["@/components/ui/input", { Input: (props) => React.createElement("input", props) }],
      ["@/shared/utils", { cn: (...parts) => parts.filter(Boolean).join(" ") }],
    ]),
  });
  const html = renderToHtml(mod.PasswordInput, { id: "confirmPassword", toggleLabel: "confirmation password" });
  assert.match(html, /aria-label="Show confirmation password"/);
  assert.doesNotMatch(html, /toggleLabel|togglelabel/);
  for (const file of ["src/components/auth/SignUpForm.tsx", "src/components/auth/ResetPasswordForm.tsx"]) {
    assert.match(read(file), /id="confirmPassword"\s+toggleLabel="confirmation password"/, file);
  }
});

test("every password field on the auth pages has the show/hide toggle", () => {
  for (const file of ["src/components/auth/SignInForm.tsx", "src/components/auth/SignUpForm.tsx", "src/components/auth/ResetPasswordForm.tsx", "src/app/auth/accept/page.jsx"]) {
    const src = read(file);
    assert.doesNotMatch(src, /type="password"/, `${file} renders a bare password input`);
    assert.match(src, /<PasswordInput/, file);
  }
});

test("rq02-2: reset and invite pages paint a loader, not the form, until the link is checked", () => {
  const reset = read("src/components/auth/ResetPasswordForm.tsx");
  assert.match(reset, /if \(!ready\) \{\s*return <PageLoading \/>;/);
  assert.ok(reset.indexOf("<PageLoading />") < reset.indexOf("<form"), "reset: loader returns before the form");
  const accept = read("src/app/auth/accept/page.jsx");
  assert.match(accept, /if \(!ready && !message\) return <PageLoading \/>;/);
  assert.ok(accept.indexOf("Invitation link inactive") < accept.indexOf("<form"), "accept: inactive state returns before the form");
});

test("the reset page checks for a recovery session before offering the form", () => {
  const src = read("src/components/auth/ResetPasswordForm.tsx");
  assert.match(src, /supabase\.auth\.getUser\(\)/);
  assert.match(src, /setFragmentError\(true\)/);
  assert.match(src, /href="\/auth\/forgot"[^>]*>\s*Request a new reset link/);
});

test("'Back to sign in' links are underlined like the other auth links", () => {
  for (const file of ["src/components/auth/ForgotPasswordForm.tsx", "src/components/auth/ResetPasswordForm.tsx", "src/components/auth/VerifyEmailCard.tsx"]) {
    const src = read(file);
    assert.doesNotMatch(src, /text-muted-foreground transition-colors hover:text-foreground/, file);
    assert.match(src, /className="text-foreground underline underline-offset-2 hover:text-foreground\/80"\s*>\s*Back to sign in/, file);
  }
});

test("/auth/error shows a code only where it helps support", async () => {
  const layout = { __esModule: true,
    default: ({ title, subtitle, footer, children }) =>
      React.createElement("main", null, React.createElement("h1", null, title), subtitle, children, footer),
  };
  const page = await compileJsx(path.join(repo, "src/app/auth/error/page.jsx"), {
    modules: new Map([
      ["react", React],
      ["next/link", link],
      ["@/components/portal/AuthLayout", layout],
      ["@/shared/auth-errors", authErrors],
      ["@/shared/auth-redirect", authRedirect],
    ]),
  });
  const render = async (error) =>
    textOf(renderToStaticMarkup(await page.default({ searchParams: Promise.resolve(error ? { error } : {}) })));

  for (const error of [undefined, "unknown", "junk<script>", "link_expired"]) {
    const text = await render(error);
    assert.doesNotMatch(text, /Code:/, `no code footer for ${error}`);
    assert.match(text, /Back to sign in/);
  }
  // F24-AC-10 / browser B6 still see the specific code.
  assert.match(await render("access_denied"), /Code: access_denied/);
});
