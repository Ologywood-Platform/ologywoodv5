import { useRef, useState } from "react";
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

export function ShareThread({
  side,
  summary,
  historyPending,
  onShared,
}: {
  side: Side;
  summary: Outputs["threads"]["get"];
  historyPending: boolean;
  onShared: () => void;
}) {
  const api = trpc.useUtils().client,
    scope = useMessagingScope(side);
  const workspaces = useScopedQuery(scope, "share-workspaces", null, signal =>
    api.messaging.workspace.list.query(undefined, { signal })
  );
  const [workspace, setWorkspace] = useState(0),
    [history, setHistory] = useState(false),
    [shared, setShared] = useState<{
      workspaceId: number;
      scopeId: number;
      floor: number;
    } | null>(
      summary.teamScope
        ? {
            workspaceId: summary.teamScope.workspaceId,
            scopeId: summary.teamScope.scopeId,
            floor: summary.publicSeq + 1,
          }
        : null
    );
  const versions = useRef(new Map<number, number>());
  const [memberId, setMemberId] = useState(0),
    [send, setSend] = useState(false),
    [note, setNote] = useState(false),
    [assign, setAssign] = useState(false),
    [version, setVersion] = useState(0),
    [grantSaved, setGrantSaved] = useState(false);
  const share = useIntent(
    scope,
    "workspace.shareThread",
    (i: Inputs["workspace"]["shareThread"]) =>
      api.messaging.workspace.shareThread.mutate(i),
    r => {
      setShared({
        workspaceId: workspace,
        scopeId: r.scopeId,
        floor: r.visibleFromPublicSeq,
      });
      onShared();
    }
  );
  const members = useScopedQuery(
    scope,
    "grant-members",
    shared?.workspaceId,
    signal =>
      api.messaging.workspace.members.list.query(
        { workspaceId: shared!.workspaceId },
        { signal }
      ),
    !!shared
  );
  const grant = useIntent(
    scope,
    "workspace.setGrant",
    (i: Inputs["workspace"]["setGrant"]) =>
      api.messaging.workspace.setGrant.mutate(i),
    r => {
      versions.current.set(memberId, r.version);
      setVersion(r.version);
      setGrantSaved(true);
      onShared();
    }
  );
  const owners = workspaces.data?.items.filter(w => w.owner) ?? [];
  const [grantHistory, setGrantHistory] = useState(false);
  const [readAccess, setReadAccess] = useState(true);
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
                  "Share all currently authorized public history with this workspace? Private notes from any other scope are not included."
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
      ) : (
        <>
          <p className="text-xs text-violet-200">
            Workspace scope ready. Review a member’s separate capabilities.
          </p>
          {members.data?.canManageTeam ? (
            <>
              <label>
                Active member
                <select
                  className="mt-2 w-full"
                  value={memberId || "choose"}
                  disabled={grant.busy}
                  onChange={e => {
                    setMemberId(Number(e.target.value));
                    setVersion(
                      versions.current.get(Number(e.target.value)) ?? 0
                    );
                    setGrantSaved(false);
                    setReadAccess(true);
                    setGrantHistory(false);
                  }}
                >
                  <option value="choose" disabled>
                    Choose teammate
                  </option>
                  {members.data.items
                    .filter(m => m.role !== "owner" && m.status === "active")
                    .map(m => (
                      <option key={m.memberId} value={m.memberId}>
                        {m.displayName} · {m.role}
                      </option>
                    ))}
                </select>
              </label>
              <p className="text-xs text-slate-400">
                Read access is required for other capabilities. Uncheck it to
                revoke a grant saved during this session. Existing grants cannot
                be inspected after reload with the current API.
              </p>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={readAccess}
                  disabled={grant.busy}
                  onChange={e => setReadAccess(e.target.checked)}
                />
                Read this conversation
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={grantHistory}
                  disabled={grant.busy}
                  onChange={e => setGrantHistory(e.target.checked)}
                />
                Explicitly include history from this scope’s reviewed floor
              </label>
              {[
                { label: "Send public messages", value: send, set: setSend },
                {
                  label: "Read/create private notes",
                  value: note,
                  set: setNote,
                },
                {
                  label: "Assign conversations",
                  value: assign,
                  set: setAssign,
                },
              ].map(o => (
                <label key={o.label} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={o.value}
                    onChange={e => o.set(e.target.checked)}
                  />
                  {o.label}
                </label>
              ))}
              <p className="text-xs text-slate-400">
                Default member access starts with future messages (sequence{" "}
                {summary.publicSeq + 1}). Scope floor: {shared.floor}. Existing
                grants cannot be overwritten blindly; conflicts require owner
                review.
              </p>
              <Button
                disabled={!memberId || grant.busy || historyPending}
                onClick={() => {
                  if (
                    !window.confirm(
                      readAccess
                        ? grantHistory
                          ? "Grant read access including public messages from the reviewed scope floor and the selected capabilities?"
                          : "Grant this member future-message read access and the selected capabilities only?"
                        : "Revoke this member’s grant for this thread?"
                    )
                  )
                    return;
                  void grant.run({
                    workspaceId: shared.workspaceId,
                    scopeId: shared.scopeId,
                    memberId,
                    visibleFromPublicSeq: grantHistory
                      ? shared.floor
                      : summary.publicSeq + 1,
                    confirmHistorySharing: grantHistory,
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
                <p className="text-sm text-emerald-200">Member grant saved.</p>
              )}
              <IntentFeedback
                intent={grant}
                onReview={() => void members.refetch()}
              />
            </>
          ) : (
            <p className="text-xs text-slate-400">
              Only authorized team managers can manage grants.
            </p>
          )}
        </>
      )}
    </section>
  );
}
