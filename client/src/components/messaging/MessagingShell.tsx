import type { ReactNode } from "react";
import { Link } from "wouter";
import { SiteHeader } from "@/components/SiteHeader";
import { useAuth } from "@/_core/hooks/useAuth";
import { QuickSignupModal } from "@/components/QuickSignupModal";
import { Button } from "@/components/ui/button";
import { useState } from "react";
import { usePrivacySession } from "@/lib/messaging/privacy";
import type { IntentStatus } from "@/hooks/messaging/useMessaging";
import type { MessagingHelpArticleId } from "@shared/messagingHelp";
import "./messaging.css";

export function MessagingHelpLink({
  article = "messaging-inbox",
  children = "Help",
}: {
  article?: MessagingHelpArticleId;
  children?: ReactNode;
}) {
  return (
    <a
      href={`/help?article=${article}`}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex min-h-[44px] items-center rounded-md px-2 text-sm text-violet-200 underline underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-300"
    >
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

export function MessagingShell({
  children,
  title = "Messages",
  helpArticle = "messaging-inbox",
}: {
  children: ReactNode;
  title?: string;
  helpArticle?: MessagingHelpArticleId;
}) {
  const { user, loading, error, refresh } = useAuth();
  const session = usePrivacySession();
  const [login, setLogin] = useState(false);
  return (
    <div className="messaging-shell dark min-h-screen bg-[#0c0d18] text-slate-100">
      <SiteHeader />
      <main className="mx-auto max-w-[1600px] p-3 sm:p-6">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs uppercase tracking-[.22em] text-violet-300">
              OlogyWood / connect
            </p>
            <h1 className="text-2xl font-semibold">{title}</h1>
          </div>
          <nav
            className="flex flex-wrap items-center gap-4 text-sm text-violet-200"
            aria-label="Messaging navigation"
          >
            <Link href="/messages">Inbox</Link>
            <Button asChild className="min-h-11">
              <Link href="/messages/new">New message</Link>
            </Button>
            <Link href="/messages/team">Team setup</Link>
            <Link href="/messages/settings">Settings & tools</Link>
            <MessagingHelpLink article={helpArticle} />
          </nav>
        </div>
        {loading ? (
          <Status>Checking your account…</Status>
        ) : error ? (
          <Status action={() => void refresh()}>
            Account unavailable. Retry sign-in check.
          </Status>
        ) : !user || session.locked ? (
          <div className="msg-card">
            <h2 className="text-xl">Your conversations start here</h2>
            <p className="my-3 text-slate-300">
              Sign in to open your private inbox.
            </p>
            {window.location.pathname === "/messages/team/invite" && (
              <p className="mb-3 text-sm text-amber-200">
                Use the exact invited email. If sign-in navigates away, reopen
                the original invitation link afterward. The token is not copied
                into a sign-in URL or saved in browser storage.
              </p>
            )}
            <Button onClick={() => setLogin(true)}>Sign in</Button>
          </div>
        ) : (
          <div key={`${user.id}:${session.epoch}`}>{children}</div>
        )}
      </main>
      <QuickSignupModal
        isOpen={login}
        onClose={() => setLogin(false)}
        defaultTab="login"
      />
    </div>
  );
}
export function Status({
  children,
  action,
}: {
  children: ReactNode;
  action?: () => void;
}) {
  return (
    <div className="msg-card text-sm text-slate-300" role="status">
      {children}
      {action && (
        <Button className="ml-3" variant="outline" onClick={action}>
          Retry
        </Button>
      )}
    </div>
  );
}
export function IntentFeedback({
  intent,
  onReview,
}: {
  intent: IntentStatus;
  onReview?: () => void;
}) {
  if (intent.phase === "idle") return null;
  return (
    <div
      className="my-2 rounded-lg border border-violet-400/30 bg-violet-950/40 p-3 text-sm"
      role="status"
    >
      {intent.phase === "pending" ? "Saving…" : intent.error}
      {intent.phase === "unknown" && (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => void intent.check()}>
            Check status
          </Button>
          <Button variant="outline" onClick={() => void intent.retry()}>
            Retry identical action
          </Button>
        </div>
      )}
      {intent.phase === "conflict" && (
        <Button
          className="mt-2"
          variant="outline"
          onClick={() => {
            onReview?.();
            intent.review();
          }}
        >
          Review latest before deciding again
        </Button>
      )}
    </div>
  );
}
