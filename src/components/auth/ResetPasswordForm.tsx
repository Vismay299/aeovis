"use client";

// Portions ported from every-app/open-seo@c5f8db1 (MIT, © 2026 Ben Senescu):
//   src/routes/reset-password.tsx
// Modified for Perceev. See THIRD_PARTY_NOTICES.md.

import Link from "next/link";
import React, { useEffect, useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import AuthLayout from "@/components/portal/AuthLayout";
import { PageLoading } from "@/components/app/Spinner";
import { getSupabaseBrowserClient } from "@/shared/supabase/browser";
import { consumeCustomerAuthFragment } from "@/shared/supabase/authLink";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/shared/password";
import { PasswordInput } from "./PasswordInput";

const EXPIRED_MESSAGE = "This reset link may have expired.";

export function ResetPasswordForm() {
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [ready, setReady] = useState(false);
  const [fragmentError, setFragmentError] = useState(false);
  const [isComplete, setIsComplete] = useState(false);
  const [passwordError, setPasswordError] = useState("");
  const [confirmError, setConfirmError] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [busy, setBusy] = useState(false);

  // A reset link either lands here with a token fragment or, through
  // /auth/callback, with a recovery session already set. Opened any other way
  // there is no session to update, so show the expired-link state up front
  // instead of a form that can only fail.
  useEffect(() => {
    let cancelled = false;
    consumeCustomerAuthFragment()
      .then(async () => {
        const supabase = getSupabaseBrowserClient();
        const res = supabase ? await supabase.auth.getUser() : null;
        if (cancelled) return;
        if (!res || res.error || !res.data?.user) {
          setFragmentError(true);
          return;
        }
        setReady(true);
      })
      .catch(() => {
        if (!cancelled) setFragmentError(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleUpdatePassword(e: React.FormEvent) {
    e.preventDefault();
    if (!ready) return;
    setPasswordError("");
    setConfirmError("");
    setErrorMessage("");

    if (password.length < PASSWORD_MIN_LENGTH) {
      setPasswordError(`Password must be at least ${PASSWORD_MIN_LENGTH} characters.`);
      return;
    }
    if (password.length > PASSWORD_MAX_LENGTH) {
      setPasswordError(`Password must be at most ${PASSWORD_MAX_LENGTH} characters.`);
      return;
    }

    if (password !== confirmPassword) {
      setConfirmError("Passwords do not match.");
      return;
    }

    setBusy(true);
    const supabase = getSupabaseBrowserClient();
    if (!supabase) {
      setErrorMessage(EXPIRED_MESSAGE);
      setBusy(false);
      return;
    }

    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) {
        setErrorMessage(EXPIRED_MESSAGE);
        setBusy(false);
        return;
      }
      setIsComplete(true);
    } catch {
      setErrorMessage(EXPIRED_MESSAGE);
    } finally {
      setBusy(false);
    }
  }

  const footerNode = (
    <p className="text-sm">
      <Link
        href="/login"
        className="text-foreground underline underline-offset-2 hover:text-foreground/80"
      >
        Back to sign in
      </Link>
    </p>
  );

  if (fragmentError) {
    return (
      <AuthLayout
        title="Reset link expired"
        titleId="reset-title"
        subtitle="This reset link is no longer valid. Request a new one to keep going."
        footer={footerNode}
      >
        <div className="space-y-4">
          <Link
            href="/auth/forgot"
            className={buttonVariants({ variant: "secondary", className: "w-full font-semibold" })}
          >
            Request a new reset link
          </Link>
        </div>
      </AuthLayout>
    );
  }

  // Until the session check settles, paint neither the form nor the expired
  // state: a dead link must not flash a usable-looking form first (rq02-2).
  if (!ready) {
    return <PageLoading />;
  }

  if (isComplete) {
    return (
      <AuthLayout
        title="Password updated"
        titleId="reset-title"
        subtitle="Your password has been updated. Sign in with your new password."
        footer={footerNode}
      >
        <div className="space-y-4">
          <Link
            href="/login"
            className={buttonVariants({ variant: "secondary", className: "w-full font-semibold" })}
          >
            Continue to sign in
          </Link>
        </div>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Reset password"
      titleId="reset-title"
      subtitle="Choose a new password for your account."
      footer={footerNode}
    >
      <form onSubmit={handleUpdatePassword} className="space-y-4">
        {errorMessage ? (
          <Alert variant="destructive" role="alert">
            <AlertDescription>
              {errorMessage}{" "}
              <Link href="/auth/forgot" className="underline underline-offset-2">
                Request a new reset link
              </Link>
              .
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="space-y-1">
          <label htmlFor="password" className="sr-only">
            New password
          </label>
          <PasswordInput
            id="password"
            placeholder="New password…"
            minLength={PASSWORD_MIN_LENGTH}
            maxLength={PASSWORD_MAX_LENGTH}
            autoComplete="new-password"
            required
            value={password}
            aria-invalid={passwordError ? true : undefined}
            aria-describedby={passwordError ? "password-hint password-error" : "password-hint"}
            onChange={(e) => {
              setPassword(e.target.value);
              if (passwordError) setPasswordError("");
            }}
            className="border-foreground/20 bg-card text-base md:text-base"
          />
          <span id="password-hint" className="block text-xs text-muted-foreground">At least {PASSWORD_MIN_LENGTH} characters.</span>
          {passwordError ? (
            <p id="password-error" role="alert" className="text-sm text-destructive">
              {passwordError}
            </p>
          ) : null}
        </div>

        <div className="space-y-1">
          <label htmlFor="confirmPassword" className="sr-only">
            Confirm new password
          </label>
          <PasswordInput
            id="confirmPassword"
            toggleLabel="confirmation password"
            placeholder="Confirm new password…"
            autoComplete="new-password"
            required
            value={confirmPassword}
            aria-invalid={confirmError ? true : undefined}
            aria-describedby={confirmError ? "confirmPassword-error" : undefined}
            onChange={(e) => {
              setConfirmPassword(e.target.value);
              if (confirmError) setConfirmError("");
            }}
            className="border-foreground/20 bg-card text-base md:text-base"
          />
          {confirmError ? (
            <p id="confirmPassword-error" role="alert" className="text-sm text-destructive">
              {confirmError}
            </p>
          ) : null}
        </div>

        <Button
          type="submit"
          className="w-full font-semibold"
          disabled={busy || !ready}
          pending={busy}
        >
          {busy ? "Updating password…" : "Update password"}
        </Button>
      </form>
    </AuthLayout>
  );
}
