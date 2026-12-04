import { useEffect, useState } from "react";
import { Link } from "wouter";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import {
  useIntent,
  useMessagingScope,
  useScopedQuery,
} from "@/hooks/messaging/useMessaging";
import { type Inputs, type Outputs, type Side } from "@/lib/messaging/model";
import { IntentFeedback } from "./MessagingShell";

type Props = {
  side: Side;
  summary: Outputs["threads"]["get"];
  historyPending: boolean;
  onShared: () => void;
};
export function ShareThread(props: Props) {
  const context = useMessagingScope(props.side);
  // Remount every context, entitlement/revocation epoch, or discovered scope change.
  return (
    <ShareEditor
      key={JSON.stringify([
        context,
        props.summary.teamScope?.workspaceId,
        props.summary.teamScope?.scopeId,
      ])}
      {...props}
    />
  );
}
function ShareEditor({ side, summary, historyPending, onShared }: Props) {
  const api = trpc.useUtils().client,
    scope = useMessagingScope(side);
  const workspaces = useScopedQuery(scope, "share-workspaces", null, signal =>
    api.messaging.workspace.list.query(undefined, { signal })
  );
  const [workspace, setWorkspace] = useState(0),
    [history, setHistory] = useState(false);
  const [shared, setShared] = useState<{
    workspaceId: number;
    scopeId: number;
  } | null>(
    summary.teamScope
      ? {
          workspaceId: summary.teamScope.workspaceId,
          scopeId: summary.teamScope.scopeId,
        }
      : null
  );
  const owners = workspaces.data?.items.filter(w => w.owner) ?? [];
  const owner =
    !!shared && owners.some(w => w.workspaceId === shared.workspaceId);
  const members = useScopedQuery(
    scope,
    "grant-members",
    shared?.workspaceId,
    signal =>
      api.messaging.workspace.members.list.query(
        { workspaceId: shared!.workspaceId },
        { signal }
      ),
    owner
  );
  const grants = useScopedQuery(
    scope,
    "grant-snapshot",
    shared,
    signal => api.messaging.workspace.grants.get.query(shared!, { signal }),
    owner
  );
  const [memberId, setMemberId] = useState(0),
    [readAccess, setReadAccess] = useState(false),
    [send, setSend] = useState(false),
    [note, setNote] = useState(false),
    [assign, setAssign] = useState(false);
  const [grantHistory, setGrantHistory] = useState(false),
    [grantSaved, setGrantSaved] = useState(false);
  const [reviewed, setReviewed] = useState<typeof grants.data>();
  const existing = grants.data?.items.find(g => g.memberId === memberId);
  const version = existing?.version ?? 0; // Zero means proven absent in this completed server snapshot only.
  useEffect(() => {
    setReadAccess(existing ? existing.active && existing.canRead : true);
    setSend(existing ? existing.active && existing.canSend : false);
    setNote(existing ? existing.active && existing.canNote : false);
    setAssign(existing ? existing.active && existing.canAssign : false);
    setGrantHistory(false);
    setReviewed(grants.data);
  }, [memberId, grants.data, grants.dataUpdatedAt]);
  useEffect(() => {
    if (grants.isError || members.isError || !owner) {
      setMemberId(0);
      setReadAccess(false);
      setSend(false);
      setNote(false);
      setAssign(false);
      setGrantHistory(false);
      setReviewed(undefined);
    }
  }, [grants.isError, members.isError, owner]);
  const refresh = () => {
    setMemberId(0);
    setReviewed(undefined);
    setGrantHistory(false);
    void grants.refetch();
    void members.refetch();
  };
  const share = useIntent(
    scope,
    "workspace.shareThread",
    (i: Inputs["workspace"]["shareThread"]) =>
      api.messaging.workspace.shareThread.mutate(i),
    r => {
      setShared({ workspaceId: workspace, scopeId: r.scopeId });
      onShared();
    }
  );
  const grant = useIntent(
    scope,
    "workspace.setGrant",
    (i: Inputs["workspace"]["setGrant"]) =>
      api.messaging.workspace.setGrant.mutate(i),
    () => {
      setGrantSaved(true);
      refresh();
      onShared();
    }
  );
  const loaded =
    !!grants.data &&
    !grants.isFetching &&
    !grants.isError &&
    !members.isFetching &&
    !members.isError &&
    reviewed === grants.data;
  const disabled =
    !loaded || !grants.data?.canManage || grant.busy || historyPending;
  // Existing floors are preserved only by explicit opt-in; new grants default to future only.
  const floor = grantHistory
    ? (existing?.visibleFromPublicSeq ?? grants.data?.visibleFromPublicSeq)
    : (grants.data?.publicSeq ?? summary.publicSeq) + 1;
  return (
    <section className="msg-card space-y-3">
      <h3 className="font-medium">Share your side with your team</h3>
      <p className="text-xs text-slate-400">
        Nothing is shared automatically. A workspace scope and a separate member
        grant are both required.
      </p>
      {!owners.length ? (
        <Link
          href="/messages/team"
          className="text-sm text-violet-200 underline"
        >
          Create your workspace first
        </Link>
      ) : !shared ? (
        <>
          <label>
            Workspace
            <select
              className="mt-2 w-full"
              value={workspace || "choose"}
              disabled={share.busy}
              onChange={e => setWorkspace(Number(e.target.value))}
            >
              <option value="choose" disabled>
                Choose your workspace
              </option>
              {owners.map(w => (
                <option key={w.workspaceId} value={w.workspaceId}>
                  {w.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={history}
              onChange={e => setHistory(e.target.checked)}
            />
            Include existing public conversation history
          </label>
          <p className="text-xs text-slate-400">
            {history
              ? "Existing messages will be visible to members you authorize."
              : "Default: future messages only, starting at the current public sequence + 1."}
          </p>
          <Button
            disabled={!workspace || share.busy || historyPending}
            onClick={() => {
              if (
                history &&
                !window.confirm(
                  "Share currently authorized public history with this workspace? Private notes from any other scope are not included."
                )
              )
                return;
              void share.run({
                ...side,
                workspaceId: workspace,
                visibleFromPublicSeq: history
                  ? summary.visibleFromPublicSeq
                  : summary.publicSeq + 1,
                confirmHistorySharing: history,
                idempotencyKey: "",
              });
            }}
          >
            Confirm thread scope
          </Button>
          <IntentFeedback intent={share} />
        </>
      ) : owner ? (
        <>
          <p className="text-xs text-violet-200">
            Workspace scope ready. Review a member’s separate capabilities.
          </p>
          {grants.isFetching && (
            <p role="status">Loading current grants. Saving is disabled.</p>
          )}
          {(grants.isError || members.isError) && (
            <p role="alert">
              Access or grant snapshot unavailable. No changes can be saved.
            </p>
          )}
          <Button
            variant="outline"
            disabled={grant.busy || grants.isFetching || members.isFetching}
            onClick={refresh}
          >
            Refresh grants for review
          </Button>
          <label>
            Active member
            <select
              className="mt-2 w-full"
              value={memberId || "choose"}
              disabled={disabled}
              onChange={e => {
                setMemberId(Number(e.target.value));
                setGrantSaved(false);
              }}
            >
              <option value="choose" disabled>
                Choose teammate
              </option>
              {members.data?.items
                .filter(m => m.role !== "owner" && m.status === "active")
                .map(m => (
                  <option key={m.memberId} value={m.memberId}>
                    {m.displayName} · {m.role}
                  </option>
                ))}
            </select>
          </label>
          {existing && (
            <p className="text-xs text-slate-400">
              Current grant:{" "}
              {existing.active
                ? "active"
                : "revoked (not automatically reactivated)"}
              ; version {version}; public history floor{" "}
              {existing.visibleFromPublicSeq}.
            </p>
          )}
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={readAccess}
              disabled={disabled || !memberId}
              onChange={e => setReadAccess(e.target.checked)}
            />
            {existing && !existing.active
              ? "Explicitly reactivate read access"
              : "Read this conversation (uncheck to revoke)"}
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={grantHistory}
              disabled={disabled || !memberId || !readAccess}
              onChange={e => setGrantHistory(e.target.checked)}
            />
            {existing
              ? "Explicitly retain this member’s existing history floor"
              : "Explicitly include history from this scope’s reviewed floor"}
          </label>
          {[
            { label: "Send public messages", value: send, set: setSend },
            { label: "Read/create private notes", value: note, set: setNote },
            { label: "Assign conversations", value: assign, set: setAssign },
          ].map(o => (
            <label key={o.label} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={o.value}
                disabled={disabled || !memberId || !readAccess}
                onChange={e => o.set(e.target.checked)}
              />
              {o.label}
            </label>
          ))}
          <p className="text-xs text-slate-400">
            Default: future messages only, sequence{" "}
            {(grants.data?.publicSeq ?? summary.publicSeq) + 1}. Exact scope
            floor: {grants.data?.visibleFromPublicSeq ?? "loading"}. Keeping an
            existing floor requires explicit confirmation. Conflicts require
            refresh and a new owner decision; versions are never guessed or
            automatically retried.
          </p>
          <Button
            disabled={disabled || !memberId || floor === undefined}
            onClick={() => {
              if (!loaded || !shared || !grants.data || floor === undefined)
                return;
              if (
                !members.data?.items.some(
                  m =>
                    m.memberId === memberId &&
                    m.status === "active" &&
                    m.role !== "owner"
                )
              )
                return;
              const retainedFloor =
                !readAccess && existing ? existing.visibleFromPublicSeq : floor;
              const includesHistory = retainedFloor <= grants.data.publicSeq;
              if (
                !window.confirm(
                  readAccess
                    ? includesHistory
                      ? `Confirm read access from public sequence ${retainedFloor}, including existing history, and the selected capabilities?`
                      : "Confirm future-only read access and the selected capabilities?"
                    : "Revoke this member’s grant? No history or private notes will be shared."
                )
              )
                return;
              void grant.run({
                workspaceId: shared.workspaceId,
                scopeId: shared.scopeId,
                memberId,
                visibleFromPublicSeq: retainedFloor,
                confirmHistorySharing: includesHistory,
                canRead: readAccess,
                canSend: readAccess && send,
                canNote: readAccess && note,
                canAssign: readAccess && assign,
                active: readAccess,
                expectedVersion: version,
                idempotencyKey: "",
              });
            }}
          >
            Save member grant
          </Button>
          {grantSaved && (
            <p className="text-sm text-emerald-200">
              Member grant saved. Reloading current grants for review.
            </p>
          )}
          <IntentFeedback intent={grant} onReview={refresh} />
        </>
      ) : (
        <p className="text-xs text-slate-400">
          Only the workspace owner can manage grants.
        </p>
      )}
    </section>
  );
}
