import { useEffect, useState } from "react";
import { Link } from "wouter";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import {
  MessagingShell,
  MessagingHelpLink,
  IntentFeedback,
  Status,
} from "@/components/messaging/MessagingShell";
import { MessagingTools } from "@/components/messaging/MessagingTools";
import {
  useIntent,
  useMessagingScope,
  useScopedQuery,
} from "@/hooks/messaging/useMessaging";
import { errorText, type Inputs, type Outputs } from "@/lib/messaging/model";

export default function MessagingSettings() {
  return (
    <MessagingShell
      title="Messaging settings & tools"
      helpArticle="messaging-tools"
    >
      <SettingsContent />
    </MessagingShell>
  );
}
function SettingsContent() {
  const api = trpc.useUtils().client,
    scope = useMessagingScope();
  const settings = useScopedQuery(scope, "settings", null, signal =>
    api.messaging.settings.get.query(undefined, { signal })
  );
  const metrics = useScopedQuery(
    scope,
    "metrics",
    null,
    signal => api.messaging.tools.metrics.query(undefined, { signal }),
    !!settings.data?.capabilities.professional
  );
  if (settings.isPending) return <Status>Loading messaging settings…</Status>;
  if (settings.isError || !settings.data)
    return (
      <Status action={() => void settings.refetch()}>
        {errorText(settings.error)}
      </Status>
    );
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="space-y-4">
        <SettingsForm
          key={settings.data.version}
          settings={settings.data}
          reload={() => void settings.refetch()}
        />
        <MessagingTools enabled={settings.data.capabilities.professional} />
        {settings.data.capabilities.professional && (
          <section className="msg-card">
            <h2 className="font-medium">Your messaging summary</h2>
            {metrics.isPending ? (
              <p>Loading usage…</p>
            ) : metrics.isError ? (
              <Status action={() => void metrics.refetch()}>
                {errorText(metrics.error)}
              </Status>
            ) : (
              <>
                <p className="mt-3 text-sm">
                  {metrics.data?.publicMessagesSent} public messages sent ·{" "}
                  {metrics.data?.dueReminders} in-app follow-ups due
                </p>
                <div className="msg-row mt-2">
                  {metrics.data?.requestCounts.map(r => (
                    <span
                      key={r.state}
                      className="rounded-lg bg-violet-900/30 p-2 text-xs"
                    >
                      {r.state}: {r.count}
                    </span>
                  ))}
                </div>
                <p className="mt-2 text-xs text-slate-400">
                  Counts exclude internal notes. No email or push is scheduled
                  for these follow-ups.
                </p>
              </>
            )}
          </section>
        )}
      </div>
      <div className="space-y-4">
        <MessagingOnboarding
          professional={settings.data.capabilities.professional}
          owner={settings.data.capabilities.workspaceOwner}
        />
        <section className="msg-card space-y-3">
          <h2 className="font-medium">Messaging guides</h2>
          <div className="flex flex-col items-start">
            <MessagingHelpLink article="messaging-inbox">
              Inbox and message requests
            </MessagingHelpLink>
            <MessagingHelpLink article="messaging-tools">
              Organize conversations with Professional
            </MessagingHelpLink>
            <MessagingHelpLink article="messaging-team">
              Manage your Enterprise team inbox
            </MessagingHelpLink>
            <MessagingHelpLink article="messaging-troubleshooting">
              Connection and send troubleshooting
            </MessagingHelpLink>
          </div>
        </section>
      </div>
    </div>
  );
}
function SettingsForm({
  settings: s,
  reload,
}: {
  settings: Outputs["settings"]["get"];
  reload: () => void;
}) {
  const api = trpc.useUtils().client,
    scope = useMessagingScope();
  const [protectedMode, setProtected] = useState(s.protectedMode),
    [inquiriesOpen, setInquiries] = useState(s.inquiriesOpen),
    [timezone, setTimezone] = useState(s.timezone),
    [saved, setSaved] = useState(false);
  const update = useIntent(
    scope,
    "settings.update",
    (i: Inputs["settings"]["update"]) =>
      api.messaging.settings.update.mutate(i),
    () => {
      setSaved(true);
      reload();
    }
  );
  return (
    <form
      className="msg-card"
      onSubmit={e => {
        e.preventDefault();
        void update.run({
          mailboxId: s.mailboxId,
          protectedMode,
          inquiriesOpen,
          requestDigest: s.requestDigest === "daily" ? "daily" : "never",
          timezone,
          expectedVersion: s.version,
          idempotencyKey: "",
        });
      }}
    >
      <h2 className="text-lg font-medium">Your inbox, your boundaries</h2>
      <p className="my-3 text-sm text-slate-400">
        Defaults are loaded from your account, never silently changed by a tour.
        Protected mode pauses new general requests without closing existing
        conversations.
      </p>
      <label className="flex items-center gap-3">
        <input
          type="checkbox"
          checked={protectedMode}
          disabled={update.busy}
          onChange={e => setProtected(e.target.checked)}
        />
        Protected mode
      </label>
      <label className="flex items-center gap-3">
        <input
          type="checkbox"
          checked={inquiriesOpen}
          disabled={update.busy}
          onChange={e => setInquiries(e.target.checked)}
        />
        Allow new structured booking inquiries
      </label>
      <label>
        Timezone
        <input
          className="mt-2 w-full"
          value={timezone}
          maxLength={100}
          onChange={e => setTimezone(e.target.value)}
          placeholder="America/New_York"
        />
      </label>
      <div className="my-3 rounded-lg border border-white/10 p-3 text-xs text-slate-400">
        Request digest preference: {s.requestDigest}. Digest delivery is not
        configured; this page does not promise email delivery. Existing
        notification and marketing-consent controls stay separate.
      </div>
      <Button disabled={update.busy || !timezone.trim()}>
        Save inbox settings
      </Button>
      {saved && (
        <p role="status" className="mt-2 text-sm text-emerald-200">
          Settings saved.
        </p>
      )}
      <IntentFeedback intent={update} onReview={reload} />
    </form>
  );
}
function MessagingOnboarding({
  professional,
  owner,
}: {
  professional: boolean;
  owner: boolean;
}) {
  const api = trpc.useUtils().client,
    scope = useMessagingScope();
  const progress = useScopedQuery(
    scope,
    "onboarding",
    { onboardingVersion: 1 },
    signal =>
      api.messaging.onboarding.get.query({ onboardingVersion: 1 }, { signal })
  );
  const steps = [
    "intro",
    "requests",
    "notifications",
    ...(professional ? (["saved_reply"] as const) : []),
    ...(owner ? (["workspace", "invite", "assignment", "notes"] as const) : []),
    "complete",
  ] as const;
  const [open, setOpen] = useState(false),
    [index, setIndex] = useState(0);
  const save = useIntent(
    scope,
    "onboarding.save",
    (i: Inputs["onboarding"]["saveProgress"]) =>
      api.messaging.onboarding.saveProgress.mutate(i),
    () => void progress.refetch()
  );
  const copy: Record<string, { title: string; body: string; href?: string }> = {
    intro: {
      title: "Your conversations, with a clearer next step",
      body: "Keep booking details beside the discussion. New people arrive in Requests so you can choose who can message you.",
    },
    requests: {
      title: "You choose who enters your inbox",
      body: "Accept to allow conversation, decline, hide, block or report. Accepting a message request does not accept a booking.",
      href: "/messages",
    },
    notifications: {
      title: "Set your boundaries",
      body: "Protected mode pauses general requests. Booking inquiries have their own switch. Digests are not delivered by this implementation; marketing consent is separate.",
    },
    saved_reply: {
      title: "Save a reply you use often",
      body: "Open Manage tools, name a saved reply and write your text. Inserting it only adds to your draft; nothing is sent automatically.",
    },
    workspace: {
      title: "Create your team workspace",
      body: "Name one workspace with three seats total, including you. Creating it does not share history.",
      href: "/messages/team",
    },
    invite: {
      title: "Invite the exact email",
      body: "Create the invitation, explicitly copy its seven-day link, and share it yourself. The system does not email invitations.",
      href: "/messages/team",
    },
    assignment: {
      title: "Assign only an authorized candidate",
      body: "Share a thread from Details, grant access per member, then choose a server-approved candidate from Team. Assignment grants no new access.",
    },
    notes: {
      title: "Only your team can see this",
      body: "Internal notes use a separate composer in Team. Authors have 15 minutes to edit; authorized managers can remove notes with a reason.",
    },
    complete: {
      title: "Continue at your own pace",
      body: "Only completed setup actions are saved. This guide does not send messages, invite people, share history or start a trial.",
    },
  };
  const step = steps[index] ?? "complete";
  const record = (action: Inputs["onboarding"]["saveProgress"]["action"]) =>
    void save.run({ onboardingVersion: 1, step, action, idempotencyKey: "" });
  return (
    <section className="msg-card">
      <h2 className="text-lg font-medium">Optional messaging guide</h2>
      <p className="my-3 text-sm text-slate-400">
        Skip or resume anytime. No trial starts and no account setting changes
        simply by opening this guide.
      </p>
      {!open ? (
        <Button
          variant="outline"
          onClick={() => {
            const last = progress.data?.progress?.step;
            setIndex(
              last
                ? Math.max(
                    0,
                    steps.findIndex(s => s === last)
                  )
                : 0
            );
            setOpen(true);
          }}
        >
          Show me / resume
        </Button>
      ) : (
        <>
          <p className="text-xs text-violet-200">
            Step {index + 1} of {steps.length}
          </p>
          <h3 className="mt-2 font-medium">{copy[step].title}</h3>
          <p className="my-3 text-sm text-slate-300">{copy[step].body}</p>
          {copy[step].href && (
            <Link
              className="mb-3 inline-block text-sm text-violet-200 underline"
              href={copy[step].href!}
            >
              Open this feature
            </Link>
          )}
          <div className="msg-row">
            <Button
              disabled={save.busy}
              onClick={() => {
                record("completed");
                if (index < steps.length - 1) setIndex(i => i + 1);
                else setOpen(false);
              }}
            >
              Continue
            </Button>
            <Button
              variant="ghost"
              disabled={save.busy}
              onClick={() => {
                record("skipped");
                setOpen(false);
              }}
            >
              Skip tour
            </Button>
          </div>
          <IntentFeedback
            intent={save}
            onReview={() => void progress.refetch()}
          />
        </>
      )}
    </section>
  );
}
