import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { useIntent, useVisibleRead } from "@/hooks/messaging/useMessaging";
import type { Side, Message, Inputs } from "@/lib/messaging/model";
import type { ThreadController } from "./ThreadScreen";
import { IntentFeedback } from "./MessagingShell";

export function PublicMessage({
  message: m,
  side,
  controller,
  mailboxId,
}: {
  message: Message;
  side: Side;
  controller: ThreadController;
  mailboxId?: number;
}) {
  const api = trpc.useUtils().client;
  const ref = useVisibleRead(
    m.publicSeq,
    async through => {
      controller.markPublicVisible(through);
    },
    controller.ready
  );
  const report = useIntent(
    controller.scope,
    "safety.report",
    (i: Inputs["safety"]["report"]) => api.messaging.safety.report.mutate(i)
  );
  const mine = m.actorUserId === controller.scope.viewerId;
  return (
    <div ref={ref} className={`msg-bubble ${mine ? "msg-bubble-own" : ""}`}>
      <p className="mb-1 text-xs text-violet-200">
        {mine
          ? "You"
          : m.fromSideId === side.sideId
            ? "Your team"
            : "Other participant"}
      </p>
      <p className="text-sm">{m.body}</p>
      {m.kind === "rider" && (
        <p className="mt-2 text-xs text-violet-200">
          Shared rider reference · review current documents in the booking
          workflow.
        </p>
      )}
      <div className="msg-row mt-2 justify-between">
        <time className="text-[11px] text-slate-300">
          {new Date(m.createdAt).toLocaleString()}
        </time>
        {!mine && mailboxId && !side.workspaceId && (
          <Button
            variant="ghost"
            className="h-auto text-xs"
            disabled={report.busy}
            onClick={() => {
              if (
                window.confirm(
                  "Report this message as inappropriate for review?"
                )
              )
                void report.run({
                  mailboxId,
                  messageId: m.id,
                  reason: "other",
                  idempotencyKey: "",
                });
            }}
          >
            Report
          </Button>
        )}
      </div>
      <IntentFeedback intent={report} />
    </div>
  );
}
