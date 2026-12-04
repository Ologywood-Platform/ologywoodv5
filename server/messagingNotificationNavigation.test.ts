import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { Router } from "wouter";
import { memoryLocation } from "wouter/memory-location";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

const fixture = vi.hoisted(() => ({
  requests: [] as any[],
  requestOptions: undefined as any,
  threadOptions: undefined as any,
  requestQuery: vi.fn(),
  threadQuery: vi.fn(),
  runIntent: vi.fn(),
  fetchNextPage: vi.fn(),
  refetch: vi.fn(),
  currentSession: true,
  pending: false,
  error: false,
}));
vi.mock("@tanstack/react-query", () => ({
  useInfiniteQuery: (options: any) => {
    const isRequest = options.queryKey.includes("requests");
    if (isRequest) fixture.requestOptions = options;
    else fixture.threadOptions = options;
    return {
      data: {
        pages: [{ items: isRequest ? fixture.requests : [], nextCursor: 999 }],
      },
      isPending: isRequest && fixture.pending,
      isError: isRequest && fixture.error,
      error: new Error("Request list unavailable"),
      hasNextPage: isRequest,
      refetch: fixture.refetch,
      fetchNextPage: fixture.fetchNextPage,
    };
  },
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      client: {
        messaging: {
          requests: { list: { query: fixture.requestQuery } },
          threads: { list: { query: fixture.threadQuery } },
        },
      },
    }),
  },
}));
vi.mock("@/hooks/messaging/useMessaging", () => ({
  useMessagingScope: (extra: any) => ({
    viewerId: 101,
    epoch: 1,
    nonce: "test-session",
    ...extra,
  }),
  useScopedQuery: (_scope: any, resource: string) => ({
    data:
      resource === "settings"
        ? { mailboxId: 11 }
        : {
            items: [
              { workspaceId: 22, name: "Authorized workspace", role: "agent" },
            ],
          },
  }),
  useIntent: () => ({ phase: "idle", busy: false, run: fixture.runIntent }),
}));
vi.mock("@/lib/messaging/privacy", () => ({
  scopeKey: (scope: any) => [
    "fixture-scope",
    scope.viewerId,
    scope.workspaceId,
  ],
  sessionCurrent: () => fixture.currentSession,
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, variant, ...props }: any) =>
    React.createElement("button", props, children),
}));
vi.mock("@/components/messaging/MessagingShell", () => ({
  MessagingShell: ({ children }: any) =>
    React.createElement("main", null, children),
  Status: ({ children }: any) =>
    React.createElement("div", { role: "status" }, children),
  IntentFeedback: () => null,
}));
vi.mock("@/components/messaging/BookingSync", () => ({
  BookingSync: () => null,
}));
vi.mock("@/components/SiteHeader", () => ({ default: () => null }));
vi.mock("@/components/ProfessionalToolbeltChecklist", () => ({
  default: () => null,
}));
vi.mock("@/components/IndustryGlossary", () => ({ default: () => null }));
vi.mock("@/utils/seoMeta", () => ({ setMetaTags: vi.fn(), pageMetaTags: {} }));
vi.mock("./_core/llm", () => ({
  invokeLLM: vi.fn(() => {
    throw new Error("No provider calls allowed");
  }),
}));

import Messages, { parseInboxDestination } from "../client/src/pages/Messages";
import { notificationDestination } from "../client/src/lib/notificationNavigation";
import { RequestList } from "../client/src/components/messaging/RequestList";
import {
  getRequestedHelpArticle,
  MESSAGING_NOTIFICATION_HELP,
} from "../client/src/pages/Help";
import {
  getCanonicalNavigationAnswer,
  MESSAGING_NOTIFICATION_GUIDANCE,
} from "./routers/aiChat";

let renderer: ReactTestRenderer | undefined;
let location: ReturnType<typeof memoryLocation>;
const request = (requestId: number) => ({
  requestId,
  intro: `Authorized introduction ${requestId}`,
  purpose: "general",
  state: "pending",
  version: 1,
  createdAt: 1,
  expiresAt: 2,
  inquiry: null,
});
const visibleText = () => JSON.stringify(renderer!.toJSON());
const folderButton = (name: string) =>
  renderer!.root
    .findAllByType("button")
    .find(
      button =>
        button.props.className?.includes("capitalize") &&
        button.props.children.at(-1) === name
    )!;
async function mount(path: string) {
  location = memoryLocation({ path });
  await act(async () => {
    renderer = create(
      React.createElement(
        Router,
        {
          hook: location.hook,
          searchHook: location.searchHook,
        },
        React.createElement(Messages)
      )
    );
  });
}
async function navigate(path: string) {
  await act(async () => {
    location.navigate(path);
  });
}
async function rerender() {
  await act(async () => {
    renderer!.update(
      React.createElement(
        Router,
        {
          hook: location.hook,
          searchHook: location.searchHook,
        },
        React.createElement(Messages)
      )
    );
  });
}
const highlightedCards = () =>
  renderer!.root
    .findAllByType("article")
    .filter(
      card => card.props["aria-label"] === "Request from your notification"
    );

beforeEach(() => {
  vi.stubGlobal("React", React); // Existing node TSX tests use the classic JSX transform.
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  fixture.requests = [];
  fixture.requestOptions = undefined;
  fixture.threadOptions = undefined;
  fixture.currentSession = true;
  fixture.pending = false;
  fixture.error = false;
  fixture.requestQuery
    .mockReset()
    .mockResolvedValue({ items: [], nextCursor: null });
  fixture.threadQuery
    .mockReset()
    .mockResolvedValue({ items: [], nextCursor: null });
  fixture.runIntent.mockReset();
  fixture.fetchNextPage.mockReset();
  fixture.refetch.mockReset();
});
afterEach(async () => {
  await act(async () => {
    renderer?.unmount();
    renderer = undefined;
  });
  vi.unstubAllGlobals();
});

describe("safe request notification destination parsing", () => {
  it("accepts a positive safe request ID only in Requests", () => {
    expect(parseInboxDestination("?folder=requests&requestId=42")).toEqual({
      folder: "requests",
      requestId: 42,
    });
    expect(
      parseInboxDestination("folder=requests&requestId=9007199254740991")
    ).toEqual({ folder: "requests", requestId: Number.MAX_SAFE_INTEGER });
    expect(parseInboxDestination("?folder=hidden&requestId=42")).toEqual({
      folder: "hidden",
    });
    expect(parseInboxDestination("?folder=sent&requestId=42")).toEqual({
      folder: "sent",
    });
  });
  it.each([
    "",
    "?requestId=42",
    "?folder=unknown&requestId=42",
    "?folder=Requests&requestId=42",
  ])("ignores no folder or invalid folder %s", search =>
    expect(parseInboxDestination(search)).toBeNull()
  );
  it.each([
    "",
    "0",
    "-1",
    "NaN",
    "Infinity",
    "1e3",
    "1.5",
    "0x10",
    "01",
    "%2B1",
    "%201",
    "9007199254740992",
    "999999999999999999999999999999999999999",
  ])(
    "rejects malformed or unsafe request ID %s without rejecting the Requests folder",
    value => {
      expect(
        parseInboxDestination(`?folder=requests&requestId=${value}`)
      ).toEqual({ folder: "requests" });
    }
  );
});

describe("mounted real Messages request navigation with wouter useSearch", () => {
  it("reopens the same alert in Personal Requests and resets a previously closed-state filter", async () => {
    fixture.requests = [request(42)];
    const alert = "/messages?folder=requests&requestId=42";
    const first = notificationDestination(alert);
    await mount(first);
    const stateSelect = renderer!.root.findAllByType("select").find(x => !x.props["aria-label"])!;
    await act(async () => stateSelect.props.onChange({ target: { value: "declined" } }));
    expect(fixture.requestOptions.queryKey.at(-1).state).toBe("declined");
    await act(async () => renderer!.root.findByProps({ "aria-label": "Active inbox" }).props.onChange({ target: { value: "22" } }));
    const second = notificationDestination(alert);
    expect(second).not.toBe(first);
    await navigate(second);
    expect(renderer!.root.findByProps({ "aria-label": "Active inbox" }).props.value).toBe("personal");
    expect(fixture.requestOptions.queryKey.at(-1).state).toBe("pending");
    expect(highlightedCards()).toHaveLength(1);
    expect(fixture.runIntent).not.toHaveBeenCalled();
  });

  it("opens normal pending personal requests and highlights only an authorized loaded target", async () => {
    fixture.requests = [request(42), request(43)];
    await mount(
      "/messages?folder=requests&requestId=42&mailboxId=999&workspaceId=888"
    );
    expect(
      renderer!.root.findByProps({ "aria-label": "Active inbox" }).props.value
    ).toBe("personal");
    expect(fixture.requestOptions.queryKey.at(-1)).toEqual({
      mailboxId: 11,
      direction: "incoming",
      visibility: "normal",
      state: "pending",
      limit: 30,
    });
    expect(highlightedCards()).toHaveLength(1);
    expect(highlightedCards()[0].props.className).toContain("ring-2");
    expect(visibleText()).toContain("No action has been taken");
    const signal = new AbortController().signal;
    await fixture.requestOptions.queryFn({ pageParam: undefined, signal });
    expect(fixture.requestQuery).toHaveBeenCalledWith(
      {
        mailboxId: 11,
        direction: "incoming",
        visibility: "normal",
        state: "pending",
        limit: 30,
        cursor: undefined,
      },
      { signal }
    );
    expect(fixture.runIntent).not.toHaveBeenCalled();
    expect(fixture.fetchNextPage).not.toHaveBeenCalled();
  });
  it("keeps ordinary inbox, folder selection, and workspace privacy intact", async () => {
    await mount("/messages");
    expect(renderer!.root.findAllByType(RequestList)).toHaveLength(0);
    await act(async () => {
      folderButton("Sent requests").props.onClick();
    });
    expect(fixture.requestOptions.queryKey.at(-1).direction).toBe("outgoing");
    await act(async () => {
      renderer!.root
        .findByProps({ "aria-label": "Active inbox" })
        .props.onChange({ target: { value: "22" } });
    });
    expect(renderer!.root.findAllByType(RequestList)).toHaveLength(0);
    expect(folderButton("requests").props.disabled).toBe(true);
    const signal = new AbortController().signal;
    await fixture.threadOptions.queryFn({ pageParam: undefined, signal });
    expect(fixture.threadQuery).toHaveBeenCalledWith(
      { workspaceId: 22, limit: 30, cursor: undefined },
      { signal }
    );
  });
  it("handles query-only same-route navigation from a workspace and later target changes", async () => {
    fixture.requests = [request(42), request(43)];
    await mount("/messages");
    await act(async () => {
      renderer!.root
        .findByProps({ "aria-label": "Active inbox" })
        .props.onChange({ target: { value: "22" } });
    });
    await navigate("/messages?folder=requests&requestId=42");
    expect(
      renderer!.root.findByProps({ "aria-label": "Active inbox" }).props.value
    ).toBe("personal");
    expect(highlightedCards()[0].findAllByType("p")[0].props.children).toBe(
      "Authorized introduction 42"
    );
    // Simulate reviewing a different state before a second notification arrives.
    await act(async () => {
      renderer!.root
        .findAllByType("select")[1]
        .props.onChange({ target: { value: "accepted" } });
    });
    await navigate("/messages?folder=requests&requestId=43");
    expect(fixture.requestOptions.queryKey.at(-1).state).toBe("pending");
    expect(highlightedCards()[0].findAllByType("p")[0].props.children).toBe(
      "Authorized introduction 43"
    );
    await navigate("/messages");
    expect(renderer!.root.findAllByType(RequestList)).toHaveLength(0);
    expect(fixture.runIntent).not.toHaveBeenCalled();
  });
  it("ignores an invalid folder without forcing the current folder or workspace to change", async () => {
    await mount("/messages?folder=invalid&requestId=42");
    expect(renderer!.root.findAllByType(RequestList)).toHaveLength(0);
    await act(async () => {
      renderer!.root
        .findByProps({ "aria-label": "Active inbox" })
        .props.onChange({ target: { value: "22" } });
    });
    await navigate("/messages?folder=still-invalid&requestId=43");
    expect(
      renderer!.root.findByProps({ "aria-label": "Active inbox" }).props.value
    ).toBe(22);
  });
  it("opens Requests without highlighting or looking up an unsafe ID", async () => {
    fixture.requests = [request(42)];
    await mount("/messages?folder=requests&requestId=9007199254740992");
    expect(renderer!.root.findAllByType(RequestList)).toHaveLength(1);
    expect(highlightedCards()).toHaveLength(0);
    expect(visibleText()).not.toContain("currently loaded page");
    expect(fixture.runIntent).not.toHaveBeenCalled();
    expect(fixture.fetchNextPage).not.toHaveBeenCalled();
  });
  it("reports an absent target without probing other pages, mailboxes or private history", async () => {
    fixture.requests = [request(43)];
    await mount("/messages?folder=requests&requestId=42");
    expect(highlightedCards()).toHaveLength(0);
    expect(visibleText()).toContain("not on the currently loaded page");
    expect(visibleText()).toContain("closed, expired, hidden");
    expect(visibleText()).toContain("does not search other inboxes");
    expect(fixture.fetchNextPage).not.toHaveBeenCalled();
    expect(fixture.requestQuery).not.toHaveBeenCalled();
    expect(fixture.runIntent).not.toHaveBeenCalled();
    fixture.requests = [request(43), request(42)]; // User-loaded authorized page now contains it.
    await rerender();
    expect(highlightedCards()).toHaveLength(1);
  });
  it("does not mistake loading or authorization failure for a missing request", async () => {
    fixture.pending = true;
    await mount("/messages?folder=requests&requestId=42");
    expect(visibleText()).toContain("Loading requests");
    expect(visibleText()).not.toContain("currently loaded page");
    fixture.pending = false;
    fixture.error = true;
    await rerender();
    expect(visibleText()).toContain("Request list unavailable");
    expect(visibleText()).not.toContain("currently loaded page");
  });
  it("retains stale-session and abort guards for authorized list responses", async () => {
    await mount("/messages?folder=requests&requestId=42");
    fixture.currentSession = false;
    await expect(
      fixture.requestOptions.queryFn({
        pageParam: undefined,
        signal: new AbortController().signal,
      })
    ).rejects.toThrow("Context changed");
    fixture.currentSession = true;
    const controller = new AbortController();
    controller.abort();
    await expect(
      fixture.requestOptions.queryFn({
        pageParam: undefined,
        signal: controller.signal,
      })
    ).rejects.toThrow("Context changed");
  });
});

describe("messaging notification help and deterministic support", () => {
  it("adds alert guidance to the existing Messaging guide destination", () => {
    const guide = getRequestedHelpArticle("?article=messaging-inbox")!;
    expect(guide.answer).toContain(MESSAGING_NOTIFICATION_HELP);
    for (const phrase of [
      "unread alerts, not unread conversation messages",
      "coalesced",
      "Mark all read clears alerts only",
      "visible latest",
      "currently loaded authorized list",
      "Message Notifications",
      "not backfilled",
      "permission flow is unchanged",
      "no messaging email or offline/background push",
    ]) {
      expect(guide.answer).toContain(phrase);
    }
    const faq = readFileSync("client/src/pages/FAQ.tsx", "utf8");
    expect(faq).toContain("Mark all read clears alerts only");
    expect(faq).toContain("no messaging email or offline/background push");
    expect(faq).not.toContain(
      "Email notifications are also sent for important events."
    );
  });
  it.each([
    "What does the bell count mean?",
    "Does mark all read clear conversation messages?",
    "How do message request notifications work?",
    "Do messaging alerts send emails?",
    "Why are there no notifications for my old messages?",
  ])("answers %s without a model/provider call", question => {
    expect(getCanonicalNavigationAnswer(question)).toBe(
      MESSAGING_NOTIFICATION_GUIDANCE
    );
  });
});
