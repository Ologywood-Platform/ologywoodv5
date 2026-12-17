import React, { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { Router, useLocation } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  user: { id: 401 } as { id: number } | null,
  settings: vi.fn(),
  workspaces: vi.fn(),
  onboarding: vi.fn(),
  update: vi.fn(),
  createWorkspace: vi.fn(),
}));
// Render the real Shell, pages, messaging hooks/privacy and Help FAQ module.
// Only unrelated external wrappers, auth and API transport are isolated.
vi.mock("@/components/SiteHeader", () => ({ default: () => null, SiteHeader: () => null }));
vi.mock("@/components/QuickSignupModal", () => ({ QuickSignupModal: () => null }));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: fixture.user, loading: false, error: null, refresh: vi.fn() }),
}));
vi.mock("@/utils/seoMeta", () => ({ setMetaTags: vi.fn(), pageMetaTags: { help: {} } }));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      client: {
        messaging: {
          settings: { get: { query: fixture.settings }, update: { mutate: fixture.update } },
          workspace: { list: { query: fixture.workspaces }, create: { mutate: fixture.createWorkspace } },
          onboarding: { get: { query: fixture.onboarding } },
        },
      },
    }),
  },
}));

import { MessagingShell } from "../client/src/components/messaging/MessagingShell";
import MessagingTeam from "../client/src/pages/MessagingTeam";
import MessagingSettings from "../client/src/pages/MessagingSettings";
import Help, { getRequestedHelpArticle, MESSAGING_NOTIFICATION_HELP } from "../client/src/pages/Help";
import { clearPrivateSession, observeViewer } from "../client/src/lib/messaging/privacy";
import { messagingHelpArticles } from "../shared/messagingHelp";

let root: ReactTestRenderer | undefined;
let cache: QueryClient;
let renderedPath: string;
function RouteProbe() {
  [renderedPath] = useLocation();
  return null;
}
const text = (node: ReactTestInstance): string => node.children.map(child =>
  typeof child === "string" ? child : text(child)).join("");
const navigation = () => root!.root.findByProps({ "aria-label": "Messaging navigation" });
const helpLinks = (node = root!.root) => node.findAllByType("a").filter(link =>
  String(link.props.href).startsWith("/help?article=messaging-"));
const assertNativeHelp = (link: ReactTestInstance, id: string) => {
  expect(link.type).toBe("a");
  expect(link.props.href).toBe(`/help?article=${id}`);
  expect(link.props.target).toBe("_blank");
  expect(link.props.rel).toBe("noopener noreferrer");
  expect(link.props.className).toContain("min-h-[44px]");
  expect(link.props.className).toContain("focus-visible:outline-2");
  expect(link.props.className).toContain("focus-visible:outline-offset-2");
  expect(link.props.tabIndex).not.toBe(-1);
  expect(link.props.role).toBeUndefined();
  expect(link.props.onClick).toBeUndefined();
  expect(link.props.onSubmit).toBeUndefined();
  expect(link.findAllByType("button")).toHaveLength(0);
  expect(text(link)).toContain("opens in a new tab");
};
async function settle() {
  await act(async () => {
    for (let index = 0; index < 10; index++) {
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(1);
    }
  });
}
async function mount(component: React.ReactElement, path = "/messages") {
  const location = memoryLocation({ path });
  await act(async () => {
    root = create(
      <QueryClientProvider client={cache}>
        <Router hook={location.hook} searchHook={location.searchHook}>
          <RouteProbe />
          {component}
        </Router>
      </QueryClientProvider>
    );
  });
  await settle();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const win = new EventTarget();
  Object.assign(win, { location: { pathname: "/messages", origin: "https://fixture.invalid" } });
  const doc = new EventTarget();
  Object.assign(doc, { visibilityState: "visible", getElementById: vi.fn(() => null) });
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 1; });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  fixture.user = { id: 401 };
  observeViewer(cache, null);
  observeViewer(cache, 401);
  fixture.settings.mockReset().mockResolvedValue({
    mailboxId: 11, version: 1, protectedMode: false, inquiriesOpen: true,
    timezone: "America/New_York", requestDigest: "never",
    capabilities: { professional: false, workspaceOwner: true },
  });
  fixture.workspaces.mockReset().mockResolvedValue({ items: [] });
  fixture.onboarding.mockReset().mockResolvedValue({ progress: null });
  fixture.update.mockReset();
  fixture.createWorkspace.mockReset();
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  cache.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("rendered contextual messaging Help access", () => {
  it.each(["/messages", "/messages/new", "/messages/thread/10?sideId=11"])(
    "defaults to the Inbox guide without replacing the child draft at %s", async path => {
      const submit = vi.fn();
      function Draft() {
        const [draft, setDraft] = useState("");
        return <form onSubmit={submit}>
          <textarea aria-label="Fixture message draft" value={draft}
            onChange={event => setDraft(event.target.value)} />
        </form>;
      }
      await mount(<MessagingShell><Draft /></MessagingShell>, path);
      const input = root!.root.findByType("textarea");
      await act(async () => input.props.onChange({ target: { value: "Unsent private draft" } }));
      const links = helpLinks(navigation());
      expect(links).toHaveLength(1);
      assertNativeHelp(links[0], "messaging-inbox");
      expect(input.props.value).toBe("Unsent private draft");
      expect(renderedPath).toBe(path.split("?")[0]);
      expect(submit).not.toHaveBeenCalled();
      expect(fixture.update).not.toHaveBeenCalled();
      expect(fixture.createWorkspace).not.toHaveBeenCalled();
    }
  );

  it("renders team-context native guides without submitting the actual workspace form", async () => {
    await mount(<MessagingTeam />, "/messages/team");
    const name = root!.root.findAllByType("input").find(input => input.props.maxLength === 120)!;
    await act(async () => name.props.onChange({ target: { value: "Unsubmitted workspace" } }));
    assertNativeHelp(helpLinks(navigation())[0], "messaging-team");
    const checklist = root!.root.findByType("aside");
    assertNativeHelp(helpLinks(checklist)[0], "messaging-team");
    expect(text(helpLinks(checklist)[0])).toContain("Read team inbox guide");
    expect(name.props.value).toBe("Unsubmitted workspace");
    expect(fixture.createWorkspace).not.toHaveBeenCalled();
    expect(renderedPath).toBe("/messages/team");
    expect(text(checklist)).toContain("No invitation email");
    expect(text(checklist)).toContain("does not grant finance, payouts, billing or signing");
  });

  it("renders tools-context and all four native guides while actual settings stay unsaved", async () => {
    await mount(<MessagingSettings />, "/messages/settings");
    assertNativeHelp(helpLinks(navigation())[0], "messaging-tools");
    const section = root!.root.findAllByType("section").find(node =>
      node.findAllByType("h2").some(heading => text(heading) === "Messaging guides"))!;
    const links = helpLinks(section);
    expect(links).toHaveLength(4);
    messagingHelpArticles.forEach((article, index) => assertNativeHelp(links[index], article.id));
    const timezone = root!.root.findByProps({ placeholder: "America/New_York" });
    await act(async () => timezone.props.onChange({ target: { value: "America/Chicago" } }));
    expect(timezone.props.value).toBe("America/Chicago");
    expect(fixture.update).not.toHaveBeenCalled();
    expect(renderedPath).toBe("/messages/settings");
    expect(text(section)).toContain("Connection and send troubleshooting");
  });

  it("keeps Help available to signed-out users without exposing private child content", async () => {
    fixture.user = null;
    observeViewer(cache, null);
    await mount(<MessagingShell><p>Private child fixture</p></MessagingShell>);
    assertNativeHelp(helpLinks(navigation())[0], "messaging-inbox");
    expect(text(root!.root)).toContain("Sign in to open your private inbox.");
    expect(text(root!.root)).not.toContain("Private child fixture");
  });

  it("keeps the actual locked privacy session masked without blocking Help", async () => {
    clearPrivateSession(cache);
    await mount(<MessagingShell><p>Private child fixture</p></MessagingShell>);
    assertNativeHelp(helpLinks(navigation())[0], "messaging-inbox");
    expect(text(root!.root)).not.toContain("Private child fixture");
  });
});

describe("real messaging FAQ registration and troubleshooting content", () => {
  it("resolves each unique shared article through the existing FAQ module", () => {
    expect(messagingHelpArticles.map(article => article.id)).toEqual([
      "messaging-inbox", "messaging-tools", "messaging-team", "messaging-troubleshooting",
    ]);
    for (const article of messagingHelpArticles) {
      const resolved = getRequestedHelpArticle(`?article=${article.id}`)!;
      expect(resolved.question).toBe(article.question);
      expect(resolved.category).toBe("Messages");
      if (article.id === "messaging-inbox") {
        expect(resolved.answer).toBe(`${article.answer} ${MESSAGING_NOTIFICATION_HELP}`);
        expect(resolved.answer.split("Messaging alerts:")).toHaveLength(2);
      } else expect(resolved.answer).toBe(article.answer);
    }
    expect(getRequestedHelpArticle("?article=messaging-not-a-guide")).toBeUndefined();
  });

  it("uses actual controls and preserves connection, retry, privacy and permission boundaries", () => {
    const answer = getRequestedHelpArticle("?article=messaging-troubleshooting")!.answer;
    for (const phrase of [
      "authorized short polling", "visible and online", "Refresh connection",
      "disabled while the page is hidden or offline", "completed history sync",
      "Details / Team", "Team content is hidden until a new authorized snapshot is available",
      "Use Retry", "cannot restore revoked membership or grants", "Outcome unknown",
      "Check status", "Retry identical action", "missing receipt does not prove failure",
      "do not choose Send message again as a new action", "Review latest before deciding again",
      "memory-only", "no stored offline queue", "reloading or signing out discards them",
      "without submitting or saving", "does not change billing, invitation delivery",
    ]) expect(answer).toContain(phrase);
    expect(answer).not.toContain("Messaging alerts:");
    expect(answer).not.toMatch(/automatically resends|drafts are saved|offline push|attachment upload/i);
  });

  it("finds troubleshooting by an actual control name through rendered Help search", async () => {
    await mount(<Help />, "/help");
    const search = root!.root.findByProps({ placeholder: "Search help articles..." });
    await act(async () => search.props.onChange({ target: { value: "refresh connection" } }));
    const article = root!.root.findByProps({ id: "messaging-troubleshooting" });
    await act(async () => article.findByType("button").props.onClick());
    expect(text(root!.root.findByProps({ id: "messaging-troubleshooting-answer" })))
      .toBe(getRequestedHelpArticle("?article=messaging-troubleshooting")!.answer);
  });
});
