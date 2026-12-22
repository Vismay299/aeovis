"use client";

/**
 * /portal/team: owners invite teammates, see members and pending invites,
 * and remove people. Mirrors GET/POST/DELETE /api/customer/team.
 */

import { useCallback, useEffect, useState } from "react";
import { UserPlus, Users } from "lucide-react";
import { usePortal } from "../PortalShell";
import { Banner, formatRelative } from "../ui";
import { trackEvent } from "@/shared/telemetry/client";
import { InlineConfirm } from "@/components/app/InlineConfirm";
import { PageHeader } from "@/components/app/PageHeader";
import { SkeletonTableRows } from "@/components/app/SkeletonPresets";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

const JSON_HEADERS = { "Content-Type": "application/json" };

function initialOf(email) {
  return (email || "?").trim().slice(0, 1).toUpperCase() || "?";
}

// A pragmatic check, not RFC 5322: something@something.tld, no spaces. The
// server validates again; this only catches typos before a request is sent.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The inline error for the invite field, or "" when the address looks sendable. */
export function inviteEmailError(value) {
  const address = (value || "").trim();
  if (!address) return "Enter an email address.";
  if (!EMAIL_PATTERN.test(address)) return "Enter a valid email address, such as name@company.com.";
  return "";
}

/** The shared card with a divided header, the same as Settings' cards. */
function TeamCard({ title, description, flush = false, children }) {
  return (
    <Card size="lg">
      <CardHeader className="border-b">
        <CardTitle>
          <h2 className="leading-tight">{title}</h2>
        </CardTitle>
        {description ? <CardDescription>{description}</CardDescription> : null}
      </CardHeader>
      <CardContent className={flush ? "px-0" : undefined}>{children}</CardContent>
    </Card>
  );
}

function RoleBadge({ role }) {
  return (
    <Badge variant={role === "owner" ? "soft" : "secondary"}>
      {role === "owner" ? "Owner" : "Member"}
    </Badge>
  );
}

const AVATAR_CLASSES =
  "grid size-[30px] shrink-0 place-items-center rounded-full border border-border bg-muted text-xs font-semibold text-muted-foreground";

export default function TeamPage() {
  const { brandKey, isOwner, user, redirectToLogin } = usePortal();

  const [team, setTeam] = useState(null); // { members, pending_invites }
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [banner, setBanner] = useState(null); // { tone, text }
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState("");
  const [inviting, setInviting] = useState(false);
  const [removingId, setRemovingId] = useState("");

  const loadTeam = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const response = await fetch(`/api/customer/team?brand_key=${encodeURIComponent(brandKey)}`, { cache: "no-store" });
      if (response.status === 401) { redirectToLogin(); return; }
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not load team members.");
      setTeam(body);
    } catch (failure) {
      setLoadError(failure.message || "Could not load team members.");
    } finally {
      setLoading(false);
    }
  }, [brandKey, redirectToLogin]);

  useEffect(() => {
    if (isOwner) loadTeam();
  }, [isOwner, loadTeam]);

  async function sendInvite(event) {
    event.preventDefault();
    const address = email.trim();
    const problem = inviteEmailError(address);
    if (problem) {
      setEmailError(problem);
      return;
    }
    setEmailError("");
    setInviting(true);
    setBanner(null);
    try {
      const response = await fetch("/api/customer/team", {
        method: "POST",
        headers: JSON_HEADERS,
        body: JSON.stringify({ brand_key: brandKey, email: address }),
      });
      if (response.status === 401) { redirectToLogin(); return; }
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not invite this person.");
      trackEvent("team:invite_sent", {
        role: body.role === "owner" ? "owner" : "member",
        user_exists: body.user_exists === true,
      });
      setBanner({
        tone: "success",
        text: body.added ? `${address} already has an account and was added to the workspace.` : `Invite sent to ${address}.`,
      });
      setEmail("");
      await loadTeam();
    } catch (failure) {
      setBanner({ tone: "error", text: failure.message || "Could not invite this person." });
    } finally {
      setInviting(false);
    }
  }

  async function removeMember(member) {
    const label = member.email || "this member";
    setRemovingId(member.user_id);
    setBanner(null);
    try {
      const response = await fetch("/api/customer/team", {
        method: "DELETE",
        headers: JSON_HEADERS,
        body: JSON.stringify({ brand_key: brandKey, user_id: member.user_id }),
      });
      if (response.status === 401) { redirectToLogin(); return; }
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not remove this team member.");
      setBanner({ tone: "success", text: `${label} was removed from the workspace.` });
      await loadTeam();
    } catch (failure) {
      setBanner({ tone: "error", text: failure.message || "Could not remove this team member." });
    } finally {
      setRemovingId("");
    }
  }

  return (
    <div className="space-y-8">
      <PageHeader title="Team" description="People who can see this workspace." />

      {!isOwner ? (
        <Banner tone="info">Only workspace owners can manage the team.</Banner>
      ) : (
        <div className="space-y-6">
          {banner ? (
            <Banner tone={banner.tone} onDismiss={() => setBanner(null)}>{banner.text}</Banner>
          ) : null}

          <TeamCard title="Invite a teammate" description="They receive an email with a link to join this workspace.">
            <form className="space-y-1.5" onSubmit={sendInvite} noValidate>
              <Label htmlFor="team-invite-email">Email address</Label>
              <div className="flex flex-wrap items-start gap-2">
                <Input
                  id="team-invite-email"
                  className="max-w-md flex-1 basis-64"
                  type="email"
                  inputMode="email"
                  value={email}
                  onChange={(event) => {
                    setEmail(event.target.value);
                    if (emailError) setEmailError("");
                  }}
                  placeholder="colleague@company.com"
                  autoComplete="off"
                  required
                  aria-invalid={emailError ? true : undefined}
                  aria-describedby={emailError ? "team-invite-email-error" : undefined}
                />
                <Button type="submit" pending={inviting} disabled={inviting || !email.trim()}>
                  <UserPlus data-icon="inline-start" aria-hidden="true" />
                  Send invite
                </Button>
              </div>
              {emailError ? (
                <p id="team-invite-email-error" className="text-xs text-destructive">{emailError}</p>
              ) : null}
            </form>
          </TeamCard>

          {loadError ? (
            <Banner tone="error" action={<Button variant="outline" size="sm" onClick={loadTeam}>Retry</Button>}>
              {loadError}
            </Banner>
          ) : null}

          {loading && !team ? (
            <TeamCard title="Members"><SkeletonTableRows rows={3} columns={2} /></TeamCard>
          ) : null}

          {team ? (
            <>
              <TeamCard title="Members" description={`${team.members?.length || 0} with access`} flush>
                {team.members?.length ? (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead scope="col">Member</TableHead>
                        <TableHead scope="col">Role</TableHead>
                        <TableHead scope="col"><span className="sr-only">Actions</span></TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {team.members.map((member) => {
                        const isSelf = member.user_id === user?.id;
                        const address = member.email || "this member";
                        return (
                          <TableRow key={member.user_id}>
                            {/* w-full + max-w-0 lets a long address truncate, so the
                                role and the remove action stay inside the card on a phone. */}
                            <TableCell className="w-full max-w-0">
                              <div className="flex min-w-0 items-center gap-3">
                                <span className={AVATAR_CLASSES} aria-hidden="true">{initialOf(member.email)}</span>
                                <span className="flex min-w-0 items-baseline gap-1.5">
                                  <span className="truncate font-medium text-foreground" title={member.email || undefined}>{member.email || "Unknown address"}</span>
                                  {isSelf ? <span className="shrink-0 text-xs text-muted-foreground">(you)</span> : null}
                                </span>
                              </div>
                            </TableCell>
                            <TableCell className="w-px whitespace-nowrap">
                              <RoleBadge role={member.role} />
                            </TableCell>
                            <TableCell className="w-px whitespace-nowrap text-right">
                              {!isSelf ? (
                                <InlineConfirm
                                  label={`Remove ${address}`}
                                  pending={removingId === member.user_id}
                                  disabled={!!removingId && removingId !== member.user_id}
                                  onConfirm={() => removeMember(member)}
                                />
                              ) : null}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                ) : (
                  <div className="flex items-center justify-center gap-2 px-4 py-7 text-sm text-muted-foreground">
                    <Users aria-hidden="true" className="size-4" />No members yet.
                  </div>
                )}
              </TeamCard>

              {team.pending_invites?.length ? (
                <TeamCard title="Pending invites" description="Waiting for the recipient to accept." flush>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead scope="col">Email</TableHead>
                        <TableHead scope="col">Role</TableHead>
                        <TableHead scope="col">Sent</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {team.pending_invites.map((invite) => (
                        <TableRow key={invite.id}>
                          <TableCell className="w-full max-w-0">
                            <div className="flex min-w-0 items-center gap-3">
                              <span className={AVATAR_CLASSES + " border-dashed bg-card text-muted-foreground"} aria-hidden="true">{initialOf(invite.email)}</span>
                              <span className="truncate font-medium text-foreground" title={invite.email || undefined}>{invite.email}</span>
                            </div>
                          </TableCell>
                          <TableCell className="w-px whitespace-nowrap">
                            <RoleBadge role={invite.role} />
                          </TableCell>
                          <TableCell className="w-px whitespace-nowrap text-muted-foreground">{invite.created_at ? `Sent ${formatRelative(invite.created_at)}` : "Sent"}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </TeamCard>
              ) : null}
            </>
          ) : null}
        </div>
      )}
    </div>
  );
}
