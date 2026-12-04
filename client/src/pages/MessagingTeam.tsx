import { useState } from "react";
import { Link } from "wouter";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import {
  MessagingShell,
  IntentFeedback,
  Status,
} from "@/components/messaging/MessagingShell";
import {
  useIntent,
  useMessagingScope,
  useScopedQuery,
} from "@/hooks/messaging/useMessaging";
import { errorText, type Inputs } from "@/lib/messaging/model";
import { sessionCurrent } from "@/lib/messaging/privacy";

export default function MessagingTeam() {
  return (
    <MessagingShell title="Team inbox setup">
      <TeamSetup />
    </MessagingShell>
  );
}
function TeamSetup() {
  const api = trpc.useUtils().client,
    scope = useMessagingScope();
  const settings = useScopedQuery(scope, "settings", null, signal =>
    api.messaging.settings.get.query(undefined, { signal })
  );
  const workspaces = useScopedQuery(scope, "workspaces", null, signal =>
    api.messaging.workspace.list.query(undefined, { signal })
  );
  const [name, setName] = useState(""),
    [selected, setSelected] = useState(0);
  const create = useIntent(
    scope,
    "workspace.create",
    (i: Inputs["workspace"]["create"]) =>
      api.messaging.workspace.create.mutate(i),
    r => {
      setSelected(r.workspaceId);
      void workspaces.refetch();
    }
  );
  const current =
    workspaces.data?.items.find(w => w.workspaceId === selected) ??
    workspaces.data?.items[0];
  if (settings.isPending || workspaces.isPending)
    return <Status>Loading team setup…</Status>;
  if (settings.isError || workspaces.isError)
    return (
      <Status
        action={() => {
          void settings.refetch();
          void workspaces.refetch();
        }}
      >
        Team setup unavailable. Retry authorization.
      </Status>
    );
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
      <section className="space-y-4">
        <div className="msg-card">
          <h2 className="text-xl font-semibold">
            A workspace, not a shared password
          </h2>
          <p className="my-3 text-sm text-slate-300">
            Enterprise includes three seats total: you and up to two teammates.
            Pending invitations reserve seats. Each person signs in with their
            own verified account.
          </p>
          <p className="text-sm text-slate-400">
            Creating a workspace never shares personal conversation history.
            Open a thread → Details to authorize your side and grant each member
            read, send, note or assignment access.
          </p>
        </div>
        {!workspaces.data?.items.some(w => w.owner) &&
          settings.data?.capabilities.workspaceOwner && (
            <form
              className="msg-card"
              onSubmit={e => {
                e.preventDefault();
                if (
                  window.confirm(
                    `Create workspace “${name.trim()}”? No conversation history will be shared.`
                  )
                )
                  void create.run({ name: name.trim(), idempotencyKey: "" });
              }}
            >
              <h3 className="font-medium">Create your workspace</h3>
              <label>
                Workspace name
                <input
                  className="mt-2 w-full"
                  value={name}
                  maxLength={120}
                  onChange={e => setName(e.target.value)}
                />
              </label>
              <Button disabled={!name.trim() || create.busy}>
                Review & create workspace
              </Button>
              <IntentFeedback
                intent={create}
                onReview={() => void workspaces.refetch()}
              />
            </form>
          )}
        {!current && !settings.data?.capabilities.workspaceOwner && (
          <Status>
            Team workspaces require owner Enterprise access. An invited teammate
            does not need a personal Enterprise purchase.{" "}
            <Link href="/pricing" className="underline">
              Review plans
            </Link>
          </Status>
        )}
        {current && (
          <>
            <label>
              Workspace
              <select
                className="ml-3"
                value={current.workspaceId}
                onChange={e => setSelected(Number(e.target.value))}
              >
                {workspaces.data?.items.map(w => (
                  <option key={w.workspaceId} value={w.workspaceId}>
                    {w.name}
                  </option>
                ))}
              </select>
            </label>
            <WorkspaceMembers
              key={current.workspaceId}
              workspaceId={current.workspaceId}
              owner={current.owner}
            />
          </>
        )}
      </section>
      <aside className="msg-card h-fit space-y-3">
        <h3 className="font-medium">Safe setup checklist</h3>
        <ol className="list-decimal space-y-3 pl-5 text-sm text-slate-300">
          <li>Name your workspace.</li>
          <li>Create an invitation for the exact email.</li>
          <li>
            Explicitly copy the link and share it yourself. No invitation email
            is sent by this system.
          </li>
          <li>
            Share an individual conversation. Default access starts with future
            messages.
          </li>
          <li>Grant each teammate only the capabilities they need.</li>
        </ol>
        <p className="text-xs text-slate-400">
          Inbox access does not grant finance, payouts, billing or signing
          authority. Downgrading suspends staff and deactivates grants.
          Upgrading does not silently restore access.
        </p>
        <Link
          className="block text-sm text-violet-200 underline"
          href="/help?article=messaging-team"
        >
          Read team inbox guide
        </Link>
      </aside>
    </div>
  );
}
function WorkspaceMembers({
  workspaceId,
  owner,
}: {
  workspaceId: number;
  owner: boolean;
}) {
  const api = trpc.useUtils().client,
    scope = useMessagingScope({ workspaceId });
  const members = useScopedQuery(scope, "members", null, signal =>
    api.messaging.workspace.members.list.query({ workspaceId }, { signal })
  );
  const invites = useScopedQuery(
    scope,
    "invitations",
    null,
    signal =>
      api.messaging.workspace.invitations.query({ workspaceId }, { signal }),
    owner
  );
  const [email, setEmail] = useState(""),
    [role, setRole] = useState<"manager" | "agent">("agent"),
    [notice, setNotice] = useState(""),
    [copying, setCopying] = useState(false),
    [manualLink, setManualLink] = useState("");
  const reload = () => {
    void members.refetch();
    if (owner) void invites.refetch();
  };
  const invite = useIntent(
    scope,
    "workspace.invite",
    (i: Inputs["workspace"]["invite"]) =>
      api.messaging.workspace.invite.mutate(i),
    () => {
      setEmail("");
      setNotice(
        "Invitation created; copy the link below. No email has been sent."
      );
      reload();
    }
  );
  const change = useIntent(
    scope,
    "workspace.memberChange",
    (i: Inputs["workspace"]["members"]["change"]) =>
      api.messaging.workspace.members.change.mutate(i),
    () => {
      setNotice(
        "Membership updated. Reactivation does not restore old thread grants; review each separately."
      );
      reload();
    }
  );
  const revoke = useIntent(
    scope,
    "workspace.revokeInvite",
    (i: Inputs["workspace"]["revokeInvite"]) =>
      api.messaging.workspace.revokeInvite.mutate(i),
    reload
  );
  const copy = async (invitationId: number) => {
    if (copying) return;
    setCopying(true);
    setManualLink("");
    try {
      const result = await api.messaging.workspace.copyInviteLink.mutate({
        workspaceId,
        invitationId,
      });
      if (!sessionCurrent(scope)) return;
      const link = new URL(result.invitePath, window.location.origin).href;
      try {
        await navigator.clipboard.writeText(link);
        if (sessionCurrent(scope))
          setNotice(
            "Invitation link copied. Earlier copied links are now invalid. Share this link directly; no email was sent."
          );
      } catch {
        if (sessionCurrent(scope)) setManualLink(link);
      }
    } catch (e) {
      if (sessionCurrent(scope)) setNotice(errorText(e));
    } finally {
      if (sessionCurrent(scope)) setCopying(false);
    }
  };
  const capacity = invites.data?.capacity;
  return (
    <div className="space-y-4">
      {notice && <Status>{notice}</Status>}
      {manualLink && (
        <div className="msg-card">
          <label>
            Clipboard unavailable. Select and copy this private link
            <input
              readOnly
              value={manualLink}
              className="mt-2 w-full"
              onFocus={e => e.target.select()}
            />
          </label>
          <p className="text-xs text-amber-200">
            Treat this as a private invitation. Re-copying below rotates the
            token.
          </p>
        </div>
      )}
      <div className="msg-card">
        <h3 className="text-lg font-medium">Members</h3>
        <p className="my-2 text-xs text-slate-400">
          Billing management is not included in any staff seat.
        </p>
        {members.isPending ? (
          <Status>Loading members…</Status>
        ) : members.isError ? (
          <Status action={() => void members.refetch()}>
            {errorText(members.error)}
          </Status>
        ) : (
          members.data?.items.map(m => (
            <div
              className="msg-row justify-between border-t border-white/10 py-3"
              key={m.memberId}
            >
              <div>
                <p className="font-medium">{m.displayName}</p>
                <p className="text-xs text-slate-400">
                  {m.role} · {m.status}
                </p>
              </div>
              {members.data.canManageTeam && m.role !== "owner" && (
                <Button
                  variant="outline"
                  disabled={change.busy}
                  onClick={() => {
                    const action =
                      m.status === "active" ? "remove" : "reactivate";
                    if (
                      window.confirm(
                        `${action === "remove" ? "Remove this member and revoke their workspace access" : "Reactivate this member? Old grants will not be restored"}?`
                      )
                    )
                      void change.run({
                        workspaceId,
                        memberId: m.memberId,
                        expectedVersion: m.revision,
                        action,
                        idempotencyKey: "",
                      });
                  }}
                >
                  {m.status === "active" ? "Remove member" : "Reactivate"}
                </Button>
              )}
            </div>
          ))
        )}
        <IntentFeedback intent={change} onReview={reload} />
      </div>
      {owner && (
        <div className="msg-card space-y-3">
          <h3 className="text-lg font-medium">Invitations</h3>
          {capacity && (
            <p className="text-sm text-slate-300">
              {capacity.active} active + {capacity.pending} pending /{" "}
              {capacity.limit} total seats
            </p>
          )}
          <form
            onSubmit={e => {
              e.preventDefault();
              if (
                window.confirm(
                  `Create a seven-day invitation for ${email.trim().toLowerCase()} as ${role}? You must copy and share the link yourself.`
                )
              )
                void invite.run({
                  workspaceId,
                  email: email.trim().toLowerCase(),
                  role,
                  idempotencyKey: "",
                });
            }}
          >
            <label>
              Exact invited email
              <input
                type="email"
                className="mt-1 w-full"
                value={email}
                maxLength={320}
                onChange={e => setEmail(e.target.value)}
                required
              />
            </label>
            <label>
              Role
              <select
                className="ml-3"
                value={role}
                onChange={e => setRole(e.target.value as typeof role)}
              >
                <option value="agent">Agent · thread-specific access</option>
                <option value="manager">
                  Manager · scoped team management
                </option>
              </select>
            </label>
            <Button
              disabled={
                !email.trim() ||
                invite.busy ||
                (!!capacity &&
                  capacity.active + capacity.pending >= capacity.limit)
              }
            >
              Create invitation
            </Button>
          </form>
          <IntentFeedback intent={invite} onReview={reload} />
          {invites.isError && (
            <Status action={() => void invites.refetch()}>
              {errorText(invites.error)}
            </Status>
          )}
          {invites.data?.invitations.map(i => (
            <div key={i.invitationId} className="border-t border-white/10 py-3">
              <p className="break-words text-sm">
                {i.email} · {i.role}
              </p>
              <p className="my-2 text-xs text-slate-400">
                {i.status} · expires {new Date(i.expiresAt).toLocaleString()}
              </p>
              {i.status === "pending" && (
                <div className="msg-row">
                  <Button
                    variant="outline"
                    disabled={copying}
                    onClick={() => void copy(i.invitationId)}
                  >
                    Copy invitation link
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={revoke.busy}
                    onClick={() => {
                      if (
                        window.confirm(
                          "Revoke this invitation and invalidate its link?"
                        )
                      )
                        void revoke.run({
                          workspaceId,
                          invitationId: i.invitationId,
                          idempotencyKey: "",
                        });
                    }}
                  >
                    Revoke
                  </Button>
                </div>
              )}
            </div>
          ))}
          <IntentFeedback intent={revoke} onReview={reload} />
        </div>
      )}
    </div>
  );
}
