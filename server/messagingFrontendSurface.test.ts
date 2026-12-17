import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import {
  messagingHelpArticles,
  MESSAGING_SUPPORT_GUIDANCE,
} from "../shared/messagingHelp";
const normalize = (s: string) => s.replace(/\s+/g, "").replace(/"/g, "'").replace(/,([)}\]])/g, "$1");
const read = (file: string) => normalize(readFileSync(resolve(file), "utf8"));
const component = (name: string) =>
  read(`client/src/components/messaging/${name}`);
const page = (name: string) => read(`client/src/pages/${name}`);

describe("real messaging frontend surface regressions (node, no DOM simulation)", () => {
  it("places canonical, compose, team and invite routes ahead of legacy booking resolver", () => {
    const app = read("client/src/App.tsx");
    for (const route of [
      "/messages/thread/:threadId",
      "/messages/new",
      "/messages/team",
      "/messages/team/invite",
      "/messages/settings",
    ])
      expect(app.indexOf(normalize(`path="${route}"`))).toBeLessThan(
        app.indexOf(normalize('path="/messages/:id"'))
      );
    expect(app).toContain(normalize("component={LegacyMessageRedirect}"));
    expect(app).toContain(normalize('lazy(() => import("./pages/MessagingInvite"))'));
  });
  it("replaces demo detail and resolves booking notification links before navigation", () => {
    const detail = page("MessagesDetail.tsx");
    expect(detail).not.toMatch(/Sarah Johnson|Mock data|dicebear/);
    expect(detail).toContain(normalize("threads.resolveBooking.mutate({bookingId})"));
    expect(detail).toContain(normalize("navigate(threadUrl(result),{replace:true})"));
    expect(detail).toContain(normalize("parseThreadRoute"));
  });
  it("uses canonical unreads/previews and scopes workspace separate from personal mailbox", () => {
    const inbox = page("Messages.tsx");
    expect(inbox).toContain(normalize("workspaceId?{workspaceId}:{mailboxId:settings.data!.mailboxId}"));
    expect(inbox).toContain(normalize("t.unreadCount"));
    expect(inbox).toContain(normalize("t.lastMessage?.body"));
    expect(inbox).not.toContain(normalize("getMyArtistBookings"));
    expect(inbox).not.toContain(normalize("participantId"));
  });
  it("bounds booking backfill, shows progress and continues every pending history item", () => {
    const sync = component("BookingSync.tsx");
    expect(sync).toContain(normalize("i<8"));
    expect(sync).toContain(normalize("limit:30"));
    expect(sync).toContain(normalize("historySyncPending"));
    expect(sync).toContain(normalize("pending.current.shift()"));
    expect(sync).toContain(normalize("Continue history sync"));
    expect(sync).toContain(normalize("Retry history sync"));
  });
  it("routes both public profile message entries to generic recipient resolution", () => {
    expect(page("ArtistProfile.tsx")).toContain(normalize("/messages/new?profileType=artist&profileId=${resolvedArtistId}"));
    expect(page("VenueProfile.tsx")).toContain(normalize("/messages/new?profileType=venue&profileId=${resolvedVenueId}"));
    const composer = page("MessageRequestNew.tsx");
    expect(composer).toContain(normalize("messaging.resolveRecipient.query(recipient!"));
    expect(composer).toContain(normalize("messaging.requests.create.mutate"));
    expect(composer).not.toContain(normalize("recipientUserId"));
    expect(composer).not.toContain(normalize("receiverId"));
    expect(composer).toContain(normalize("Request created"));
  });
  it("removes legacy wrong-profile-ID composers and placeholder booking navigation", () => {
    const files = [
      page("Messages.tsx"),
      page("MessagesDetail.tsx"),
      page("VenueProfile.tsx"),
      read("client/src/components/BookingMessages.tsx"),
    ];
    for (const s of files)
      expect(s).not.toMatch(
        /trpc\.message\.send|data\.bookingId\)|receiverId\s*=/
      );
    expect(read("client/src/components/BookingMessages.tsx")).toContain(normalize("href={`/messages/${bookingId}`}"));
  });
  it("uses only durable scoped polling with distinct public/private cursor inputs and no typing pause", () => {
    const s = read("client/src/hooks/messaging/useThreadController.ts");
    expect(s).toContain(normalize("new PollFlight()"));
    expect(s).toContain(normalize("channel:'public'"));
    expect(s).toContain(normalize("channel:'private'"));
    expect(s).toContain(normalize("resnapshotRequired"));
    expect(s).toContain(normalize("clearTeam();await snapshot"));
    expect(s).toContain(normalize("freshPermission"));
    expect(s).toContain(normalize("team.workspaceId,scopeId:team.scopeId"));
    expect(s).not.toMatch(
      /WebSocket|EventSource|socket\.on|inputFocused|setInterval/
    );
  });
  it("keeps human chat plain text and separate from private note composers", () => {
    const pub = component("ThreadScreen.tsx"),
      team = component("TeamPanel.tsx");
    expect(pub).toContain(normalize("public-draft"));
    expect(team).toContain(normalize("internal-note-draft"));
    expect(team).toContain(normalize("Only your team can see this"));
    expect(team).toContain(normalize("Add internal note"));
    expect(team).not.toContain(normalize("messages.send"));
    for (const s of [pub, team])
      expect(s).not.toMatch(/dangerouslySetInnerHTML|Streamdown/);
  });
  it("marks notes only through rendered Team rows and coalesces read writes", () => {
    const team = component("TeamPanel.tsx");
    expect(team).toContain(normalize("useVisibleRead(n.noteSeq"));
    expect(team).toContain(normalize("c.markNoteVisible(through)"));
    const hook = read("client/src/hooks/messaging/useMessaging.ts");
    expect(hook).toContain(normalize("IntersectionObserver"));
    expect(hook).toContain(normalize("document.visibilityState === 'visible'"));
    const poll = read("client/src/hooks/messaging/useThreadController.ts");
    expect(poll).toContain(normalize("new ReadBatch"));
    expect(poll).toContain(normalize("readAllowed.current&&teamOpen"));
  });
  it("defaults sharing to current public sequence + 1 and requires separate member grants", () => {
    const share = component("ShareThread.tsx");
    expect(share).toContain(normalize("summary.publicSeq+1"));
    expect(share).toContain(normalize("confirmHistorySharing:history"));
    expect(share).toContain(normalize("workspace.setGrant.mutate"));
    expect(share).toContain(normalize("expectedVersion:version"));
    expect(share).toContain(normalize("canRead:readAccess,canSend:readAccess&&send,canNote:readAccess&&note,canAssign:readAccess&&assign"));
    expect(share).toContain(normalize("workspace.grants.get.query"));
    expect(share).toContain(normalize("!grants.isFetching"));
    expect(share).toContain(normalize("reviewed === grants.data"));
    expect(share).toContain(normalize("existing?.version ?? 0"));
    expect(share).toContain(normalize("existing.active && existing.canRead"));
    expect(share).toContain(normalize("existing?.visibleFromPublicSeq ?? grants.data?.visibleFromPublicSeq"));
    expect(share).toContain(normalize("onReview={refresh}"));
    expect(share).toContain(normalize("void grants.refetch()"));
    expect(share).not.toContain(normalize("versions.current"));
    const css = component("messaging.css");
    expect(css).toContain(normalize("background: #0c0d18"));
    expect(css).toContain(normalize("color: #f1f5f9"));
  });
  it("uses exact signed-in invite fragment capture and explicit copy rotation", () => {
    const invite = page("MessagingInvite.tsx");
    expect(invite).toContain(normalize("if(!scope.viewerId)return"));
    expect(invite).toContain(normalize("window.location.hash.slice(1)"));
    expect(invite).toContain(normalize("window.history.replaceState(null,'',window.location.pathname+window.location.search)"));
    expect(invite).toContain(normalize("reopen the original invitation link"));
    expect(invite).toContain(normalize("Confirm and join workspace"));
    const setup = page("MessagingTeam.tsx");
    expect(setup).toContain(normalize("copyInviteLink.mutate({workspaceId,invitationId})"));
    expect(setup).toContain(normalize("Copy invitation link"));
    expect(setup).toContain(normalize("Invitation created; copy the link"));
    expect(setup).not.toContain(normalize("Invitation sent"));
  });
  it("purges session caches on logout and definitive viewer changes", () => {
    const auth = read("client/src/_core/hooks/useAuth.ts");
    expect(auth.indexOf("clearPrivateSession(queryClient)")).toBeLessThan(
      auth.indexOf(normalize("await logoutMutation.mutateAsync()"))
    );
    expect(auth).toContain(normalize("privacy.viewerId !== meQuery.data?.id"));
    const main = read("client/src/main.tsx");
    expect(main).toContain(normalize("observeViewer(queryClient, value?.id ?? null)"));
    expect(read("client/src/lib/messaging/privacy.ts")).toContain(normalize("client.getMutationCache().clear()"));
    expect(main).toContain(normalize("clearPrivateSession(queryClient, false)"));
  });
  it("never persists message bodies, notes, tokens, drafts or intent queues", () => {
    const paths = [
      "client/src/components/messaging",
      "client/src/hooks/messaging",
      "client/src/lib/messaging",
    ];
    for (const folder of paths)
      for (const file of readdirSync(resolve(folder)).filter(f =>
        /\.tsx?$/.test(f)
      )) {
        expect(read(`${folder}/${file}`)).not.toMatch(
          /(?:localStorage|sessionStorage|indexedDB)\./
        );
      }
    for (const file of [
      "MessagingInvite.tsx",
      "MessageRequestNew.tsx",
      "MessagingTeam.tsx",
      "MessagingSettings.tsx",
    ])
      expect(page(file)).not.toMatch(
        /(?:localStorage|sessionStorage|indexedDB)\./
      );
    const worker = read("client/public/sw.js");
    expect(worker).toContain(normalize("url.pathname.startsWith('/api/trpc')"));
    expect(worker).toContain(normalize("cache: 'no-store'"));
  });
  it("offers saved-reply insertion and real tools, not delivery automation", () => {
    const tools = component("MessagingTools.tsx");
    expect(tools).toContain(normalize("Insert into public draft"));
    expect(tools).toContain(normalize("tools.save.mutate"));
    expect(tools).toContain(normalize("tools.delete.mutate"));
    expect(tools).toContain(normalize("in-app due items"));
    expect(tools).not.toContain(normalize("messages.send"));
  });
  it("exposes all three Help articles and honest AI support guidance", () => {
    expect(messagingHelpArticles.map(a => a.id)).toEqual([
      "messaging-inbox",
      "messaging-tools",
      "messaging-team",
      "messaging-troubleshooting",
    ]);
    expect(page("Help.tsx")).toContain(normalize("...messagingHelpArticles"));
    expect(normalize(MESSAGING_SUPPORT_GUIDANCE)).toContain(normalize("no invitation email is sent"));
    expect(normalize(MESSAGING_SUPPORT_GUIDANCE)).toContain(normalize("selected thread only"));
    expect(read("server/routers/aiChat.ts")).toContain(normalize("return MESSAGING_SUPPORT_GUIDANCE"));
  });
  it("documents explicit persisted grant review and permanent loss without an obsolete reload warning", () => {
    const team = messagingHelpArticles.find(a => a.id === "messaging-team")!.answer;
    for (const text of [team, MESSAGING_SUPPORT_GUIDANCE]) {
      expect(text).toContain("Refresh grants for review");
      expect(text).toContain("Save member grant");
      expect(text).toContain("does not silently restore");
      expect(text).not.toMatch(/cannot currently be inspected|known UI limitation/);
    }
  });
});
