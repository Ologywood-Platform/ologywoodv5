import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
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

export default function MessagingInvite() {
  const { user } = useAuth();
  // Deliberately do NOT capture/clear a signed-out fragment: OAuth can leave this
  // document. No tokens in auth return URLs or durable browser storage.
  return (
    <MessagingShell title="Join a team inbox">
      {user && <InviteAcceptance />}
    </MessagingShell>
  );
}
function InviteAcceptance() {
  const api = trpc.useUtils().client,
    scope = useMessagingScope();
  const [token, setToken] = useState(""),
    [joined, setJoined] = useState(false);
  useEffect(() => {
    if (!scope.viewerId) return;
    const value = new URLSearchParams(window.location.hash.slice(1)).get(
      "token"
    );
    if (value && /^[A-Za-z0-9_-]{43}$/.test(value)) {
      setToken(value);
      window.history.replaceState(
        null,
        "",
        window.location.pathname + window.location.search
      );
    }
  }, [scope.viewerId]);
  const preview = useScopedQuery(
    scope,
    "invite-preview",
    null,
    signal =>
      api.messaging.workspace.previewInvite.query({ token }, { signal }),
    !!token
  );
  const accept = useIntent(
    scope,
    "workspace.acceptInvite",
    (i: Inputs["workspace"]["acceptInvite"]) =>
      api.messaging.workspace.acceptInvite.mutate(i),
    () => {
      setToken("");
      setJoined(true);
    }
  );
  if (joined)
    return (
      <div className="msg-card">
        <h2 className="text-xl">You joined the workspace</h2>
        <p className="my-3 text-slate-300">
          Choose the workspace in Inbox. Only explicitly shared threads and
          member grants are visible; personal history is not automatically
          shared.
        </p>
        <Link href="/messages" className="text-violet-200 underline">
          Open Messages
        </Link>
      </div>
    );
  if (!token)
    return (
      <Status>
        Sign in with the exact invited email, then reopen the original
        invitation link. Tokens are never put in sign-in URLs or saved in
        browser storage. Ask the owner for a new link if it expired or was
        rotated.
      </Status>
    );
  if (preview.isPending)
    return (
      <Status>Checking invitation against your verified account email…</Status>
    );
  if (preview.isError)
    return (
      <Status action={() => void preview.refetch()}>
        Invitation unavailable for this account: {errorText(preview.error)}.
        Verify the exact email or ask the owner for a fresh link.
      </Status>
    );
  return (
    <div className="msg-card max-w-2xl">
      <h2 className="text-xl font-semibold">
        Join {preview.data?.workspaceName}
      </h2>
      <p className="my-3 text-slate-300">
        Role: {preview.data?.role}. Expires{" "}
        {preview.data ? new Date(preview.data.expiresAt).toLocaleString() : ""}.
      </p>
      <p className="my-3 text-sm text-slate-400">
        Your included seat requires no personal Enterprise purchase. Existing
        conversation history is not shared automatically. Workspace membership
        alone does not grant thread, signing, finance or billing authority.
      </p>
      <Button
        disabled={accept.busy || !preview.data}
        onClick={() => void accept.run({ token, idempotencyKey: "" })}
      >
        Confirm and join workspace
      </Button>
      <IntentFeedback intent={accept} />
    </div>
  );
}
