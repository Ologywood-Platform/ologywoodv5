import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Execute the real component and event handlers with preserved hook cells;
// no browser, database, provider, or DOM/network simulation is needed.
const runtime = vi.hoisted(() => ({
  cells: [] as any[],
  cursor: 0,
  options: {} as any,
  result: {} as any,
  query: vi.fn(),
}));
vi.mock("react", async importOriginal => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState(initial: any) {
      const index = runtime.cursor++;
      if (!(index in runtime.cells)) runtime.cells[index] = initial;
      return [
        runtime.cells[index],
        (value: any) => {
          runtime.cells[index] = value;
        },
      ];
    },
  };
});
vi.mock("@tanstack/react-query", () => ({
  useInfiniteQuery: (options: any) => {
    runtime.options = options;
    return runtime.result;
  },
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      client: {
        messaging: { requests: { list: { query: runtime.query } } },
      },
    }),
  },
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, variant, ...props }: any) =>
    React.createElement("button", props, children),
}));
vi.mock("../../client/src/components/messaging/MessagingShell", () => ({
  Status: ({ children }: any) =>
    React.createElement("div", { role: "status" }, children),
  IntentFeedback: () => null,
}));
vi.mock("@/hooks/messaging/useMessaging", () => ({
  useIntent: () => ({ phase: "idle", busy: false }),
}));
vi.mock("@/lib/messaging/privacy", () => ({
  scopeKey: () => ["fixture-scope"],
  sessionCurrent: () => true,
}));
vi.mock("wouter", () => ({
  Link: ({ children, ...props }: any) =>
    React.createElement("a", props, children),
}));
import { RequestList } from "../../client/src/components/messaging/RequestList";

const scope = { viewerId: 101, epoch: 1 } as any;
type Element = React.ReactElement<any>;
function elements(node: React.ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!React.isValidElement(node)) return [];
  return [node as Element, ...elements((node as Element).props.children)];
}
function text(node: React.ReactNode): string {
  if (Array.isArray(node)) return node.map(text).join("");
  if (React.isValidElement(node)) return text((node as Element).props.children);
  return typeof node === "string" || typeof node === "number"
    ? String(node)
    : "";
}
function render(folder: "sent" | "requests" | "hidden" = "sent") {
  runtime.cursor = 0;
  const tree = RequestList({ scope, mailboxId: 11, folder });
  return { tree, html: renderToStaticMarkup(tree) };
}
const accepted = {
  requestId: 1,
  senderMailboxId: 11,
  recipientMailboxId: 22,
  intro: "Venue introduction to Adonis",
  purpose: "general",
  inquiry: null,
  state: "accepted",
  version: 2,
  threadId: 7,
  createdAt: 1,
  expiresAt: 2,
};
beforeEach(() => {
  // TSX components in this Node test convention use the classic JSX transform.
  vi.stubGlobal("React", React);
  runtime.cells = [];
  runtime.cursor = 0;
  runtime.result = {
    isPending: false,
    isError: false,
    data: { pages: [{ items: [], nextCursor: null }] },
    refetch: vi.fn(),
  };
  runtime.query
    .mockReset()
    .mockResolvedValue({ items: [accepted], nextCursor: null });
});

describe("Sent Requests pending-to-accepted guidance", () => {
  it("explains that pending is a filter, not missing sent history", () => {
    const { html } = render();
    expect(runtime.options.queryKey.at(-1)).toMatchObject({
      state: "pending",
      direction: "outgoing",
    });
    expect(html).toContain("No pending sent requests.");
    expect(html).toContain(
      "Accepted requests appear in the accepted state and their conversations are in Inbox."
    );
    expect(html).toContain("View accepted requests");
    expect(html).toContain('href="/messages"');
  });

  it("switches the actual state filter and query key when View accepted requests is clicked", async () => {
    const { tree } = render();
    const action = elements(tree).find(
      e =>
        text(e.props.children) === "View accepted requests" && e.props.onClick
    );
    expect(action).toBeDefined();
    action!.props.onClick();
    render();
    expect(runtime.options.queryKey.at(-1)).toMatchObject({
      state: "accepted",
      mailboxId: 11,
      direction: "outgoing",
    });
    const signal = new AbortController().signal;
    await runtime.options.queryFn({ pageParam: undefined, signal });
    expect(runtime.query).toHaveBeenCalledWith(
      {
        mailboxId: 11,
        direction: "outgoing",
        visibility: "normal",
        state: "accepted",
        limit: 30,
        cursor: undefined,
      },
      { signal }
    );
    runtime.result.data.pages[0].items = [accepted];
    const html = render().html;
    expect(html).toContain("Venue introduction to Adonis");
    expect(html).toContain("Open accepted conversation in Inbox");
    expect(html).not.toContain("No pending sent requests.");
    expect(html).not.toContain("Cancel request");
  });

  it.each(["requests", "hidden"] as const)(
    "does not add sent-history guidance to %s",
    folder => {
      const html = render(folder).html;
      expect(html).toContain("No pending requests here.");
      expect(html).not.toContain("View accepted requests");
      expect(runtime.options.queryKey.at(-1).direction).toBe("incoming");
    }
  );

  it("does not claim request history is empty when loading or failed", () => {
    runtime.result.isPending = true;
    expect(render().html).toContain("Loading requests");
    expect(render().html).not.toContain("View accepted requests");
    runtime.result.isPending = false;
    runtime.result.isError = true;
    runtime.result.error = new Error("Request query unavailable");
    expect(render().html).toContain("Request query unavailable");
    expect(render().html).not.toContain("No pending sent requests.");
  });

  it("preserves the existing state selector for other history states", () => {
    const { tree } = render();
    const select = elements(tree).find(e => e.type === "select")!;
    select.props.onChange({ target: { value: "declined" } });
    const html = render().html;
    expect(runtime.options.queryKey.at(-1).state).toBe("declined");
    expect(html).toContain("No declined requests here.");
    expect(html).not.toContain("View accepted requests");
  });
});
