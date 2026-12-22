"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { getSupabaseBrowserClient } from "@/shared/supabase/browser";
import { consumeCustomerAuthFragment } from "@/shared/supabase/authLink";
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/shared/password";
import AuthLayout from "@/components/portal/AuthLayout";
import { PageLoading } from "@/components/app/Spinner";
import { PasswordInput } from "@/components/auth/PasswordInput";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

const INACTIVE_LINK = "This invitation link is no longer active. Ask your Perceev contact to send a new one.";

export default function AcceptInvitePage() {
  const [password, setPassword] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);

  // An invitation lands with a token fragment or, through /auth/callback, with
  // a session already set. Without either the form can only fail, so say so up front.
  useEffect(() => {
    let cancelled = false;
    consumeCustomerAuthFragment()
      .then(async () => {
        const supabase = getSupabaseBrowserClient();
        const res = supabase ? await supabase.auth.getUser() : null;
        if (cancelled) return;
        if (!res || res.error || !res.data?.user) {
          setMessage(INACTIVE_LINK);
          return;
        }
        setReady(true);
      })
      .catch((error) => {
        if (!cancelled) setMessage(error.message);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function savePassword(event) {
    event.preventDefault();
    if (!ready) return;
    setPasswordError("");
    if (password.length < PASSWORD_MIN_LENGTH) {
      setPasswordError(`Password must be at least ${PASSWORD_MIN_LENGTH} characters.`);
      return;
    }
    if (password.length > PASSWORD_MAX_LENGTH) {
      setPasswordError(`Password must be at most ${PASSWORD_MAX_LENGTH} characters.`);
      return;
    }
    setBusy(true);
    setMessage("");
    const supabase = getSupabaseBrowserClient();
    const { data: { user } = {}, error: userError } = supabase ? await supabase.auth.getUser() : { data: {}, error: new Error("not configured") };
    if (userError || !user) {
      setMessage(INACTIVE_LINK);
      setBusy(false);
      return;
    }
    const { error } = await supabase.auth.updateUser({ password });
    if (error) {
      setMessage(`We could not save that password. Use at least ${PASSWORD_MIN_LENGTH} characters and try again.`);
      setBusy(false);
      return;
    }
    const { error: inviteError } = await supabase.rpc("accept_customer_team_invites");
    if (inviteError) {
      setMessage("Your password was saved, but workspace access could not be assigned. Please retry.");
      setBusy(false);
      return;
    }
    window.location.assign("/portal");
  }

  const footer = (
    <p className="text-sm">
      <Link href="/login" className="text-foreground underline underline-offset-2 hover:text-foreground/80">
        Back to sign in
      </Link>
    </p>
  );

  // Until the session check settles, paint neither the form nor the inactive
  // state: a dead link must not flash a usable-looking form first (rq02-2).
  if (!ready && !message) return <PageLoading />;

  if (!ready) {
    return (
      <AuthLayout
        eyebrow="Your customer workspace"
        title="Invitation link inactive"
        titleId="accept-title"
        footer={footer}
      >
        <Alert variant="info" role="status">
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      eyebrow="Your customer workspace"
      title="Set your password."
      titleId="accept-title"
      subtitle="Choose a password to finish setting up your Perceev account."
      footer={footer}
    >
      <form onSubmit={savePassword} className="space-y-4">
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
            onChange={(event) => {
              setPassword(event.target.value);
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
        <Button className="w-full font-semibold" type="submit" pending={busy} disabled={busy || !ready}>
          {busy ? "Saving…" : "Set password"}
        </Button>
      </form>
      {message ? (
        <Alert variant="info" role="status">
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      ) : null}
    </AuthLayout>
  );
}
