"use client";

import { useUpdateCheck, versionDate, versionName, type UpdateCheck } from "@/lib/fork-version";
import * as React from "react";
import useSWR, { mutate } from "swr";
import * as Dialog from "@radix-ui/react-dialog";
import { Users, Plus, X, Shield, Link2, Check, Send } from "lucide-react";
import { cn, copyToClipboard } from "@/lib/utils";
import { withBasePath } from "@/lib/base-path";
import { api, ApiError } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Avatar } from "@/components/shared/avatar";
import { EmptyState } from "@/components/shared/empty-state";
import { useAuthStore } from "@/stores/auth-store";
import { useParams, useRouter } from "next/navigation";
import {
  INSTANCE_ITEMS,
  isInstanceSection,
  type InstanceSection,
} from "@/lib/settings-nav";
import type { User, UserStatus } from "@/types";
import { InstanceSettingsTab } from "@/components/settings/instance-settings-tab";
import { BrandingTab } from "@/components/settings/branding-tab";
import { StorageTab } from "@/components/settings/storage-tab";
import { ServerHealth } from "@/components/settings/server-health";
import { publicOrigin } from '@/lib/public-url'

// The API requires a name and the dialog doesn't ask for one, so each invitee
// is listed under the local part of their address until they accept the invite
// and type their own.
function parseInvites(text: string) {
  return text
    .split(/[\n,]/)
    .map((e) => e.trim())
    .filter(Boolean)
    .map((email) => ({ email, name: email.split("@")[0] }));
}

function BulkInviteDialog() {
  const [open, setOpen] = React.useState(false);
  const [emails, setEmails] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState("");
  const [success, setSuccess] = React.useState("");

  const invites = parseInvites(emails);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (invites.length === 0) return;
    setLoading(true);
    setError("");
    setSuccess("");
    let sent = 0;
    const skipped: string[] = [];
    const deleted: string[] = [];
    const failed: string[] = [];
    try {
      for (const { email, name } of invites) {
        try {
          await api.post("/users/invite", { email, name });
          sent++;
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : "";
          if (msg.toLowerCase().includes("already registered")) {
            skipped.push(email);
          } else if (msg.toLowerCase().includes("deleted user")) {
            deleted.push(email);
          } else {
            failed.push(email);
          }
        }
      }
      const parts: string[] = [];
      if (sent > 0) parts.push(`${sent} invite(s) sent`);
      if (skipped.length > 0)
        parts.push(`${skipped.length} already registered`);
      if (deleted.length > 0)
        parts.push(`${deleted.length} belonged to a deleted user`);
      if (failed.length > 0) parts.push(`${failed.length} failed`);
      if (sent > 0 || skipped.length > 0) {
        setSuccess(parts.join(", "));
        if (failed.length === 0 && deleted.length === 0) {
          setEmails("");
          setTimeout(() => setOpen(false), 1500);
        }
      }
      const errors: string[] = [];
      if (deleted.length > 0)
        errors.push(
          `Can't invite ${deleted.join(", ")}: the email belonged to a deleted user`,
        );
      if (failed.length > 0) errors.push(`Failed to invite: ${failed.join(", ")}`);
      if (errors.length > 0) setError(errors.join(". "));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to send invites");
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <Button variant="secondary" size="sm">
          <Users className="h-4 w-4" />
          Bulk Invite
        </Button>
      </Dialog.Trigger>

      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2 data-[state=open]:slide-in-from-left-1/2 data-[state=open]:slide-in-from-top-[48%] data-[state=closed]:slide-out-to-left-1/2 data-[state=closed]:slide-out-to-top-[48%] rounded-xl border border-border bg-bg-secondary p-6 shadow-xl data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95">
          <Dialog.Close className="absolute right-4 top-4 text-text-tertiary hover:text-text-primary transition-colors">
            <X className="h-4 w-4" />
          </Dialog.Close>

          <Dialog.Title className="text-base font-semibold text-text-primary">
            Bulk Invite Users
          </Dialog.Title>
          <Dialog.Description className="mt-1 text-sm text-text-secondary">
            Enter email addresses separated by commas or newlines.
          </Dialog.Description>

          <form onSubmit={handleSubmit} className="mt-4 space-y-4">
            <div className="flex flex-col gap-1.5">
              <label className="text-sm font-medium text-text-secondary">
                Email addresses
              </label>
              <textarea
                value={emails}
                onChange={(e) => setEmails(e.target.value)}
                placeholder="user1@example.com&#10;user2@example.com"
                rows={5}
                className="flex w-full rounded-md border border-border bg-bg-secondary px-3 py-2 text-sm text-text-primary placeholder:text-text-tertiary transition-colors focus:outline-none focus:border-border-focus focus:ring-1 focus:ring-border-focus resize-none"
              />
            </div>
            {invites.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <p className="text-xs text-text-tertiary">
                  Each person sets their own name when they accept the invite.
                  Until then they show as:
                </p>
                <ul
                  aria-label="Invite preview"
                  className="max-h-32 overflow-y-auto rounded-md border border-border divide-y divide-border"
                >
                  {invites.map(({ email, name }, i) => (
                    <li
                      key={`${i}-${email}`}
                      className="flex items-center justify-between gap-3 px-3 py-1.5 text-xs"
                    >
                      <span className="truncate text-text-secondary">{email}</span>
                      <span className="shrink-0 font-medium text-text-primary">
                        {name}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {error && <p className="text-xs text-status-error">{error}</p>}
            {success && (
              <p className="text-xs text-status-success">{success}</p>
            )}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setOpen(false)}
              >
                Close
              </Button>
              <Button type="submit" size="sm" loading={loading}>
                Send Invites
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function userStatusBadge(status: UserStatus) {
  const map: Record<UserStatus, { label: string; className: string }> = {
    active: {
      label: "Active",
      className: "bg-status-success/15 text-status-success",
    },
    deactivated: {
      label: "Deactivated",
      className: "bg-status-error/15 text-status-error",
    },
    pending_invite: {
      label: "Pending",
      className: "bg-status-warning/15 text-status-warning",
    },
    pending_verification: {
      label: "Unverified",
      className: "bg-bg-tertiary text-text-secondary",
    },
  };
  const cfg = map[status] ?? map.active;
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium",
        cfg.className,
      )}
    >
      {cfg.label}
    </span>
  );
}

/** What the header says under the title, one line per page. */
const SUBTITLE: Record<InstanceSection, string> = {
  users: "Manage platform users",
  storage: "See what takes up space, and clear it out",
  health: "Workers, queues, failed processing, disk and updates",
  settings: "Configure this instance",
  branding: "Make this instance look like yours",
};

export default function InstancePage() {
  const { user, isSuperAdmin } = useAuthStore();
  const router = useRouter();
  const { section } = useParams<{ section: string }>();
  const tab = isInstanceSection(section) ? section : null;

  const { data: usersResp, isLoading: loadingUsers } = useSWR<User[]>(
    isSuperAdmin ? "/admin/users" : null,
    () => api.get<User[]>("/admin/users"),
  );

  React.useEffect(() => {
    if (user && !isSuperAdmin) {
      router.replace("/");
    }
  }, [user, isSuperAdmin, router]);

  // An address that is not one of the four pages opens Users.
  React.useEffect(() => {
    if (!tab && isSuperAdmin) router.replace("/settings/instance/users");
  }, [tab, isSuperAdmin, router]);

  const handleDeactivate = async (userId: string) => {
    try {
      await api.patch(`/admin/users/${userId}/deactivate`);
      mutate("/admin/users");
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to deactivate user";
      alert(message);
    }
  };

  const handleReactivate = async (userId: string) => {
    try {
      await api.patch(`/admin/users/${userId}/reactivate`);
      mutate("/admin/users");
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to reactivate user";
      alert(message);
    }
  };

  const [deleteTarget, setDeleteTarget] = React.useState<User | null>(null);
  const [deleteError, setDeleteError] = React.useState<string | null>(null);
  // A pending invitee is deleted the same way; for them it withdraws the invite.
  const revokingInvite = deleteTarget?.status === "pending_invite";

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleteError(null);
    try {
      await api.delete(`/users/${deleteTarget.id}`);
      mutate("/admin/users");
    } catch (err: unknown) {
      // Rethrow so ConfirmDialog stays open and shows the message instead of
      // closing as if the delete had worked.
      setDeleteError(
        err instanceof Error ? err.message : "Failed to delete user",
      );
      throw err;
    }
  };

  const [copiedId, setCopiedId] = React.useState<string | null>(null);

  const handleCopyInviteLink = async (u: User) => {
    if (!u.invite_token) return;
    const link = `${publicOrigin()}${withBasePath(`/invite/${u.invite_token}`)}`;
    // copyToClipboard falls back to execCommand in insecure contexts (e.g. plain
    // HTTP on a LAN IP), where navigator.clipboard is undefined and would throw.
    if (await copyToClipboard(link)) {
      setCopiedId(u.id);
      setTimeout(() => setCopiedId(null), 2000);
    }
  };

  const [resendingId, setResendingId] = React.useState<string | null>(null);
  const [resentId, setResentId] = React.useState<string | null>(null);

  // Emails a fresh 7-day link; the old link stops working. Disabled while the
  // request is out, so a double click doesn't send the invitee two emails.
  const handleResendInvite = async (u: User) => {
    setResendingId(u.id);
    try {
      await api.post(`/users/${u.id}/resend-invite`);
      mutate("/admin/users");
      setResentId(u.id);
      setTimeout(() => setResentId(null), 2000);
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to resend invite";
      alert(message);
    } finally {
      setResendingId(null);
    }
  };

  const handleToggleAdmin = async (
    userId: string,
    isCurrentlyAdmin: boolean,
  ) => {
    try {
      await api.patch(`/admin/users/${userId}/role`, {
        is_admin: !isCurrentlyAdmin,
      });
      mutate("/admin/users");
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to update user role";
      alert(message);
    }
  };

  if (!isSuperAdmin) {
    return null;
  }

  if (!tab) {
    return null;
  }

  return (
    <div className="p-6 space-y-8">
      {/* Header */}
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent-muted">
          <Shield className="h-5 w-5 text-text-primary" />
        </div>
        <div>
          <h2 className="text-xl font-semibold text-text-primary">
            {INSTANCE_ITEMS.find((item) => item.key === tab)?.label}
          </h2>
          <p className="text-sm text-text-secondary">{SUBTITLE[tab]}</p>
        </div>
      </div>

      {tab === "settings" && <InstanceSettingsTab />}
      {tab === "branding" && <BrandingTab />}
      {tab === "storage" && <StorageTab />}
      {tab === "health" && <ServerHealth />}
      {tab === "users" && <ServerVersionCard />}
      {tab === "users" && <VersionUpdatesCard />}

      {/* User management */}
      {tab === "users" && (
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-text-primary">
            Platform Users
          </h3>
          <BulkInviteDialog />
        </div>

        {loadingUsers ? (
          <div className="space-y-2">
            {Array.from({ length: 5 }).map((_, i) => (
              <div
                key={i}
                className="h-12 animate-pulse rounded-lg bg-bg-tertiary"
              />
            ))}
          </div>
        ) : !usersResp || usersResp.length === 0 ? (
          <div className="rounded-lg border border-border bg-bg-secondary">
            <EmptyState
              icon={Users}
              title="No users"
              description="Users will appear here once they register or are invited."
            />
          </div>
        ) : (
          <div className="rounded-lg border border-border bg-bg-secondary overflow-x-auto">
            {/* Scrolls rather than clips: a row with every action can be wider
                than the page, and a clipped button cannot be reached at all. */}
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border bg-bg-tertiary">
                  <th className="px-4 py-2.5 text-left text-xs font-medium text-text-tertiary">
                    User
                  </th>
                  <th className="px-4 py-2.5 text-left text-xs font-medium text-text-tertiary">
                    Role
                  </th>
                  <th className="px-4 py-2.5 text-left text-xs font-medium text-text-tertiary">
                    Status
                  </th>
                  <th className="px-4 py-2.5 text-left text-xs font-medium text-text-tertiary">
                    Joined
                  </th>
                  <th className="px-4 py-2.5 text-right text-xs font-medium text-text-tertiary">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {usersResp.map((u: User) => (
                  <tr
                    key={u.id}
                    className="border-b border-border last:border-0 hover:bg-bg-tertiary transition-colors"
                  >
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2.5">
                        <Avatar src={u.avatar_url} name={u.name} color={u.avatar_color} size="sm" />
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-text-primary truncate">
                            {u.name}
                          </p>
                          <p className="text-xs text-text-tertiary truncate">
                            {u.email}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      {u.is_superadmin ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-accent/10 px-2 py-0.5 text-xs font-medium text-accent">
                          <Shield className="h-3 w-3" />
                          Admin
                        </span>
                      ) : (
                        <span className="text-xs text-text-tertiary">User</span>
                      )}
                    </td>
                    <td className="px-4 py-3">{userStatusBadge(u.status)}</td>
                    <td className="px-4 py-3 text-xs text-text-tertiary">
                      {u.created_at
                        ? new Date(u.created_at).toLocaleDateString()
                        : "—"}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        {u.status === "pending_invite" && u.invite_token && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleCopyInviteLink(u)}
                            className="gap-1"
                          >
                            {copiedId === u.id ? (
                              <>
                                <Check className="h-3.5 w-3.5 text-status-success" />{" "}
                                Copied
                              </>
                            ) : (
                              <>
                                <Link2 className="h-3.5 w-3.5" /> Copy Invite
                                Link
                              </>
                            )}
                          </Button>
                        )}
                        {u.id !== user?.id &&
                          u.status === "pending_invite" &&
                          !u.email_verified && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleResendInvite(u)}
                              disabled={resendingId === u.id}
                              className="gap-1"
                            >
                              {resentId === u.id ? (
                                <>
                                  <Check className="h-3.5 w-3.5 text-status-success" />{" "}
                                  Sent
                                </>
                              ) : (
                                <>
                                  <Send className="h-3.5 w-3.5" /> Resend Invite
                                </>
                              )}
                            </Button>
                          )}
                        {u.id !== user?.id && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() =>
                              handleToggleAdmin(u.id, u.is_superadmin)
                            }
                          >
                            {u.is_superadmin ? "Remove Admin" : "Make Admin"}
                          </Button>
                        )}
                        {/* A pending row with a verified email is an invitee who
                            signed in with a code while a code still let them in: a
                            working account, so it is deactivated, not revoked. */}
                        {u.id !== user?.id &&
                        (u.status === "active" ||
                          (u.status === "pending_invite" && u.email_verified)) ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleDeactivate(u.id)}
                            className="text-status-error hover:text-status-error"
                          >
                            Deactivate
                          </Button>
                        ) : u.id !== user?.id && u.status === "deactivated" ? (
                          <>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => handleReactivate(u.id)}
                            >
                              Reactivate
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                setDeleteError(null);
                                setDeleteTarget(u);
                              }}
                              className="text-status-error hover:text-status-error"
                            >
                              Delete
                            </Button>
                          </>
                        ) : u.id !== user?.id && u.status === "pending_invite" ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setDeleteError(null);
                              setDeleteTarget(u);
                            }}
                            className="text-status-error hover:text-status-error"
                          >
                            Revoke Invite
                          </Button>
                        ) : u.id === user?.id ? (
                          <span className="text-xs text-text-tertiary italic">
                            You
                          </span>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      )}

      <ConfirmDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title={
          revokingInvite
            ? `Revoke the invite for ${deleteTarget?.email}?`
            : `Delete ${deleteTarget?.name ?? "user"}?`
        }
        description={
          revokingInvite
            ? "Their invite link stops working, they can't sign in, and they're removed from the user list. This email can't be invited again."
            : "They'll be removed from the user list and can't sign in. Their comments and activity stay. Give any projects they solely own a new owner first, or nobody will be able to manage them. This email can't be invited again."
        }
        confirmLabel={revokingInvite ? "Revoke Invite" : "Delete"}
        variant="danger"
        error={deleteError}
        onConfirm={handleDelete}
      />
    </div>
  );
}


type UpdateState = {
  available: boolean
  pending: { requested_at: string; by: string } | false | null
  status: { state: 'running' | 'done' | 'failed' | 'stalled'; started_at: string; finished_at: string | null; commit: string } | null
  log: string[]
  progress?: { fraction: number | null; step: number | null; steps?: number; label: string } | null
  watcher_seen_at?: string | null
  watcher_recent?: boolean
}

/** "Update now" (fork): leaves a request the NAS task picks up, then shows
 *  its progress, the log, and when FreeFrame is back. */
function UpdateNow({ behind }: { behind: boolean }) {
  const [asked, setAsked] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [showLog, setShowLog] = React.useState(false)
  const { data: st, error: loadError, mutate: reload } = useSWR<UpdateState>(
    "/admin/update",
    (k: string) => api.get<UpdateState>(k),
    {
      // Every 3 s while an update is waiting or running, and while the server
      // is away restarting after one.
      refreshInterval: (latest) =>
        latest?.pending || latest?.status?.state === "running" || asked ? 3000 : 0,
      shouldRetryOnError: true,
      errorRetryInterval: 3000,
    },
  )
  const offline = !!loadError
  const busy = !!st?.pending || st?.status?.state === "running"

  if (!st || typeof st !== "object" || Array.isArray(st)) return null
  const seen = st.watcher_seen_at ? new Date(st.watcher_seen_at) : null
  const watcherOk = !!st.watcher_recent
  const log = Array.isArray(st.log) ? st.log : []
  const finished = st.status?.state === "done" || st.status?.state === "failed"

  return (
    <div className="mt-4 rounded-md border border-border-default bg-bg-primary/40 p-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-text-primary">Update this server</span>
        <span className="flex-1 text-text-tertiary">
          {!st.available
            ? "Not set up yet: add the NAS task below, then run one update by hand."
            : offline && asked
              ? "FreeFrame is restarting with the update…"
              : st.pending
                ? `Waiting for the NAS to pick it up${watcherOk ? "" : " (its task hasn't checked in lately)"}…`
                : st.status?.state === "running"
                  ? "Updating: pulling, rebuilding and restarting (a few minutes)…"
                  : st.status?.state === "done"
                    ? `Last update finished ${st.status.finished_at ? new Date(st.status.finished_at).toLocaleString() : ""} · ${st.status.commit}`
                    : st.status?.state === "failed"
                      ? "The last update stopped (the running version was left as it was). See the log."
                      : st.status?.state === "stalled"
                        ? "The last update stopped responding (its log hasn't moved in 30 minutes). Check the log, then try again."
                      : watcherOk
                        ? `The NAS task last checked in ${seen!.toLocaleTimeString()}.`
                        : "The NAS task hasn't checked in yet."}
        </span>
        {st.available && (
          <button
            type="button"
            disabled={busy || (asked && offline)}
            onClick={async () => {
              setError(null)
              if (!window.confirm("Update FreeFrame to the newest version now? It restarts for a minute or two when it's done.")) return
              try {
                await reload(await api.post<UpdateState>("/admin/update", {}), { revalidate: false })
                setAsked(true)
              } catch (err) {
                setError(err instanceof ApiError ? err.detail : "Couldn't ask for an update")
              }
            }}
            className={`h-7 rounded px-2.5 text-xs font-medium disabled:opacity-50 ${behind ? "bg-accent text-text-inverse" : "border border-border-default bg-bg-tertiary text-text-primary hover:bg-bg-hover"}`}
          >
            {busy ? "Updating…" : "Update now"}
          </button>
        )}
        {finished && st.status?.state === "done" && asked && (
          <button type="button" onClick={() => window.location.reload()} className="h-7 rounded bg-accent/15 px-2.5 text-xs font-medium text-accent">
            Reload
          </button>
        )}
        {log.length > 0 && (
          <button type="button" onClick={() => setShowLog((v) => !v)} className="text-accent hover:underline">
            {showLog ? "Hide log" : "Log"}
          </button>
        )}
      </div>
      {(busy || (asked && offline) || (asked && finished)) && (
        <UpdateProgress st={st} offline={offline} />
      )}
      {error && <p className="mt-2 text-status-error">{error}</p>}
      {showLog && (
        <pre className="mt-2 max-h-64 overflow-auto rounded bg-bg-primary p-2 text-[11px] text-text-secondary">{log.join("\n")}</pre>
      )}
      {!st.available || !watcherOk ? (
        <div className="mt-2 space-y-1 text-text-tertiary">
          <p>
            Once, in DSM: Control Panel › Task Scheduler › Create › Triggered Task › User-defined script. User{" "}
            <span className="font-medium text-text-secondary">root</span>, event{" "}
            <span className="font-medium text-text-secondary">Boot-up</span>, script:
          </p>
          <pre className="overflow-x-auto rounded bg-bg-primary p-2 text-[11px] text-text-primary">bash /volume1/docker/freeframe/deploy/nas-update-watch.sh --loop</pre>
          <p>Then select the task and click Run, so it starts now. It keeps running and checks every 20 seconds (Task Scheduler shows it as running).</p>
          <p>Or start it now over SSH:</p>
          <pre className="overflow-x-auto rounded bg-bg-primary p-2 text-[11px] text-text-primary">sudo bash /volume1/docker/freeframe/deploy/nas-update-watch.sh --loop --detach</pre>
          <p>Its log is update-requests/watch.log in the freeframe folder.</p>
        </div>
      ) : null}
    </div>
  )
}

/** The bar under "Update this server": waiting, each step of the update,
 *  restarting, then done (or stopped). */
function UpdateProgress({ st, offline }: { st: UpdateState; offline: boolean }) {
  const state = st.status?.state
  const p = st.progress
  const failed = state === "failed"
  const done = state === "done" && !offline
  const fraction = st.pending ? 0.01 : done ? 1 : offline ? Math.max(p?.fraction ?? 0.85, 0.85) : p?.fraction ?? 0.01
  const label = st.pending
    ? "Waiting for the NAS to pick it up"
    : offline
      ? "Restarting FreeFrame: this page reconnects by itself"
      : done
        ? `Updated${st.status?.commit ? ` to ${st.status.commit}` : ""}: reload to use the new version`
        : failed
          ? "Stopped: nothing was changed. See the log."
          : p?.step && p.steps
            ? `Step ${p.step} of ${p.steps}: ${p.label}`
            : p?.label ?? "Starting"
  return (
    <div className="mt-2.5" role="status" aria-live="polite">
      <div className="h-1.5 overflow-hidden rounded-full bg-bg-tertiary">
        <div
          className={`h-full rounded-full transition-[width] duration-700 ${failed ? "bg-status-error" : done ? "bg-emerald-500" : "bg-accent"} ${!done && !failed ? "animate-pulse" : ""}`}
          style={{ width: `${Math.round((failed ? 1 : fraction) * 100)}%` }}
        />
      </div>
      <p className={`mt-1 ${failed ? "text-status-error" : done ? "text-emerald-400" : "text-text-tertiary"}`}>
        {label}
        {!done && !failed && !st.pending && !offline && fraction > 0.02 ? ` · ${Math.round(fraction * 100)}%` : ""}
      </p>
    </div>
  )
}

/** This server's version, and what's on GitHub that it doesn't run yet
 *  (fork). "Update now" lives here: it updates to the fork's newest main. */
function ServerVersionCard() {
  const { data: check, isValidating, mutate } = useUpdateCheck()
  const [checking, setChecking] = React.useState(false)
  const cur = check?.current ?? null
  const behind = check?.behind ?? null
  return (
    <div id="updates" className="scroll-mt-6 rounded-lg border border-border-default bg-bg-secondary p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-medium text-text-primary">This server&apos;s version</h3>
          <p className="mt-0.5 text-xs text-text-secondary">
            {cur ? (
              <>
                <span className="font-medium text-text-primary">FreeFrame {versionName(cur)}</span>
                {` · ${cur.title}`}
                {cur.date ? ` · ${versionDate(cur)}` : ""}
                <code className="ml-1.5 text-[11px] text-text-tertiary">{cur.short}</code>
                {cur.branch && cur.branch !== check?.branch ? (
                  <span className="ml-1.5 text-amber-400">(branch {cur.branch})</span>
                ) : null}
              </>
            ) : (
              "Not known yet: it's noted after the next update (or within a minute once the NAS task runs)."
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {check && !check.error && behind !== null && (
            <span
              className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${
                behind === 0 ? "bg-status-success/10 text-status-success" : "bg-accent/15 text-accent"
              }`}
            >
              {behind === 0 ? "Up to date" : `${behind} update${behind === 1 ? "" : "s"} available`}
            </span>
          )}
          {check?.error && <span className="text-xs text-status-error">{check.error}</span>}
          <button
            type="button"
            disabled={checking || isValidating}
            onClick={async () => {
              setChecking(true)
              try {
                const fresh = await api.get<UpdateCheck>("/admin/update/check?refresh=true")
                await mutate?.(fresh, { revalidate: false })
              } catch {
                // the badge keeps the last answer
              } finally {
                setChecking(false)
              }
            }}
            className="h-7 rounded border border-border-default bg-bg-tertiary px-2.5 text-xs font-medium text-text-primary hover:bg-bg-hover disabled:opacity-50"
          >
            {checking ? "Checking…" : "Check now"}
          </button>
        </div>
      </div>
      {check && check.changes.length > 0 && (
        <div className="mt-3 space-y-1 border-t border-border-default pt-3">
          <p className="text-[11px] font-medium uppercase tracking-wide text-text-tertiary">
            New on GitHub ({check.branch}), newest first
          </p>
          {check.changes.map((c) => (
            <div key={c.commit} className="flex items-center gap-2 text-xs text-text-secondary">
              <code className="w-12 shrink-0 text-[11px] text-accent">{versionName(c)}</code>
              <span className="min-w-0 flex-1 truncate">{c.title}</span>
              <span className="shrink-0 text-[11px] text-text-tertiary">{versionDate(c)}</span>
            </div>
          ))}
          {(behind ?? 0) > check.changes.length && (
            <p className="text-[11px] text-text-tertiary">…and {(behind ?? 0) - check.changes.length} more</p>
          )}
        </div>
      )}
      {check?.diverged && (
        <p className="mt-2 text-xs text-amber-400">
          This server runs a commit that isn&apos;t on {check.branch} (a test branch?). Updating puts it back on {check.branch}.
        </p>
      )}
      <UpdateNow behind={(behind ?? 0) > 0} />
    </div>
  )
}

function VersionUpdatesCard() {
  const [data, setData] = React.useState<{
    status?: string;
    aheadBy?: number;
    behindBy?: number;
    compareUrl?: string;
    commits?: { sha: string; message: string }[];
    overlap?: string[];
    overlapKnown?: boolean;
    error?: string;
  } | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [showCmds, setShowCmds] = React.useState(false);
  const [copiedKey, setCopiedKey] = React.useState<string | null>(null);

  const checkUpdates = React.useCallback(async () => {
    setLoading(true);
    try {
      // Asked of FreeFrame's own server (fork): on a server, /api/... is the
      // API, so the page's old /api/version-check never got there, came back
      // "not found" and read as up to date.
      const json = await api.get<NonNullable<typeof data>>(`/admin/update/upstream?refresh=true`);
      setData(typeof json?.aheadBy === "number" || json?.error ? json : { error: "No answer from GitHub" });
    } catch (e) {
      setData({ error: e instanceof ApiError ? e.detail : "Network error checking GitHub" });
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    checkUpdates();
  }, [checkUpdates]);

  const copyCmd = (key: string, text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  // Updating (fork): GitHub's own "Sync fork" merges upstream into this fork
  // when nothing conflicts; then the NAS pulls and rebuilds as usual. Nothing
  // is merged on the NAS itself: a merge that stops half way there leaves the
  // working copy broken for the next update.
  const syncUrl = "https://github.com/smithandahalf/freeframe";
  const updateCmd = "cd /volume1/docker/freeframe && ./nas-update.sh";
  // The same as "Sync fork", from any computer with the GitHub CLI signed in.
  // It merges on GitHub and refuses when anything conflicts, like the button.
  const syncCmd = "gh repo sync smithandahalf/freeframe --source Techiebutler/freeframe --branch main";

  return (
    <div className="mt-8 rounded-lg border border-border-default bg-bg-secondary p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-medium text-text-primary">Upstream Version &amp; Updates</h3>
          <p className="text-xs text-text-tertiary mt-0.5">
            Comparing <code className="text-text-secondary">smithandahalf:main</code> against <code className="text-text-secondary">Techiebutler:main</code>
          </p>
        </div>
        <div className="flex items-center gap-2">
          {data && !data.error && (
            <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${
              (data.aheadBy ?? 0) === 0
                ? "bg-status-success/10 text-status-success"
                : "bg-amber-500/10 text-amber-400"
            }`}>
              {(data.aheadBy ?? 0) === 0 ? "Up to date" : `${data.aheadBy} commit${data.aheadBy === 1 ? "" : "s"} behind`}
            </span>
          )}
          {data?.error && (
            <span className="text-xs text-status-error">{data.error}</span>
          )}
          <button
            type="button"
            onClick={checkUpdates}
            disabled={loading}
            className="h-7 rounded border border-border-default bg-bg-tertiary px-2.5 text-xs font-medium text-text-primary hover:bg-bg-hover disabled:opacity-50"
          >
            {loading ? "Checking..." : "Check now"}
          </button>
          <button
            type="button"
            onClick={() => setShowCmds((v) => !v)}
            className="h-7 rounded bg-accent/15 px-2.5 text-xs font-medium text-accent hover:bg-accent/25"
          >
            {showCmds ? "Hide commands" : "Update commands"}
          </button>
        </div>
      </div>

      {data?.commits && data.commits.length > 0 && (
        <div className="mt-3 space-y-1 border-t border-border-default pt-3">
          <p className="text-[11px] font-medium text-text-tertiary uppercase tracking-wide">Latest upstream commits</p>
          {data.commits.map((c) => (
            <div key={c.sha} className="flex items-center gap-2 text-xs text-text-secondary">
              <code className="text-[11px] text-accent">{c.sha}</code>
              <span className="truncate">{c.message}</span>
            </div>
          ))}
        </div>
      )}

      {data && !data.error && (data.aheadBy ?? 0) > 0 && data.overlapKnown && (
        <div className="mt-3 border-t border-border-default pt-3 text-xs">
          {(data.overlap ?? []).length === 0 ? (
            <p className="text-status-success">
              No file was changed on both sides: this update should merge without conflicts.
            </p>
          ) : (
            <>
              <p className="text-amber-400">
                {data.overlap!.length} file{data.overlap!.length === 1 ? " was" : "s were"} changed both here and
                upstream, so the merge may need resolving by hand. Have it done as a pull request (and
                tested) rather than on the NAS.
              </p>
              <ul className="mt-2 max-h-48 space-y-0.5 overflow-y-auto font-mono text-[11px] text-text-secondary">
                {data.overlap!.map((f) => (
                  <li key={f} className="truncate" title={f}>{f}</li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {showCmds && (
        <div className="mt-4 space-y-3 border-t border-border-default pt-3 text-xs">
          <p className="text-text-secondary">
            <span className="font-medium">1.</span> If no files are listed above, open{" "}
            <a href={syncUrl} target="_blank" rel="noreferrer" className="text-accent hover:underline">
              your fork on GitHub
            </a>{" "}
            and click <span className="font-medium">Sync fork › Update branch</span>. If files are listed, have the
            merge done as a pull request instead.
          </p>
          <div>
            <div className="flex items-center justify-between mb-1">
              <span className="text-text-tertiary">Or from a terminal (GitHub CLI, signed in)</span>
              <button type="button" onClick={() => copyCmd("sync", syncCmd)} className="text-accent hover:underline">
                {copiedKey === "sync" ? "Copied!" : "Copy"}
              </button>
            </div>
            <pre className="overflow-x-auto rounded bg-bg-primary p-2 text-[11px] text-text-primary">{syncCmd}</pre>
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <span className="font-medium text-text-secondary">2. Then update the NAS</span>
              <button type="button" onClick={() => copyCmd("update", updateCmd)} className="text-accent hover:underline">
                {copiedKey === "update" ? "Copied!" : "Copy"}
              </button>
            </div>
            <pre className="overflow-x-auto rounded bg-bg-primary p-2 text-[11px] text-text-primary">{updateCmd}</pre>
          </div>
        </div>
      )}
    </div>
  );
}
