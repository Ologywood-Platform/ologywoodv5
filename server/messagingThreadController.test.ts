import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  snapshot: vi.fn(),
  messages: vi.fn(),
  poll: vi.fn(),
  mark: vi.fn(),
  viewer: 1,
}));
vi.mock("../client/src/lib/trpc", () => {
  const client = {
    messaging: {
      snapshot: { query: fixture.snapshot },
      messages: { list: { query: fixture.messages } },
      events: { poll: { query: fixture.poll } },
      read: { mark: { mutate: fixture.mark } },
      notes: { markRead: { mutate: fixture.mark } },
    },
  };
  return { trpc: { useUtils: () => ({ client }) } };
});
vi.mock("../client/src/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: fixture.viewer } }),
}));
import { useThreadController } from "../client/src/hooks/messaging/useThreadController";
import { observeViewer } from "../client/src/lib/messaging/privacy";

let online: boolean, visibility: string;
let win: EventTarget, doc: EventTarget;
let renderer: ReactTestRenderer | undefined;
let cache: QueryClient;
let controller: ReturnType<typeof useThreadController>;
const side = { threadId: 10, sideId: 11 };
const permission = () => ({
  scope: { viewerId: fixture.viewer, ...side },
  serverNow: Date.now(),
  validUntil: Date.now() + 15000,
  public: {},
  publicCursor: "cursor",
  publicHighWater: 0,
  authRevision: "revision",
  capabilities: { publicRead: true, publicSend: true },
});
const emptyHistory = () => ({
  items: [],
  nextCursor: null,
  historySyncPending: false,
});
async function settle() {
  await act(async () => {
    for (let i = 0; i < 10; i++) {
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(1);
    }
  });
}
async function mount() {
  function Probe() {
    controller = useThreadController(side, null, false);
    return null;
  }
  await act(async () => {
    renderer = create(
      createElement(
        QueryClientProvider,
        { client: cache },
        createElement(Probe)
      )
    );
  });
  await settle();
}
async function event(target: EventTarget, type: string) {
  await act(async () => {
    target.dispatchEvent(new Event(type));
  });
  await settle();
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  win = new EventTarget();
  doc = new EventTarget();
  online = true;
  visibility = "visible";
  Object.defineProperty(doc, "visibilityState", { get: () => visibility });
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("navigator", {
    get onLine() {
      return online;
    },
  });
  cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  fixture.viewer = 1;
  observeViewer(cache, null);
  observeViewer(cache, 1);
  fixture.snapshot.mockReset().mockImplementation(async () => permission());
  fixture.messages.mockReset().mockImplementation(async () => emptyHistory());
  fixture.poll.mockReset().mockResolvedValue({
    events: [],
    cursor: "cursor",
    resnapshotRequired: false,
  });
  fixture.mark.mockReset().mockResolvedValue({ throughPublicSeq: 0 });
});
afterEach(async () => {
  await act(async () => {
    renderer?.unmount();
    renderer = undefined;
  });
  cache.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("mounted thread permission/history lifecycle", () => {
  it("loads an accepted empty thread and authorizes only after history succeeds", async () => {
    await mount();
    expect(controller.ready).toBe(true);
    expect(controller.historyPending).toBe(false);
    expect(await controller.ensureFresh()).toMatchObject({
      capabilities: { publicSend: true },
    });
  });
  it("recovers a thread initially hidden when focus returns without a visibility event", async () => {
    visibility = "hidden";
    await mount();
    expect(controller.ready).toBe(false);
    expect(fixture.snapshot).not.toHaveBeenCalled();
    visibility = "visible";
    await event(win, "focus");
    expect(controller.ready).toBe(true);
    expect(controller.historyPending).toBe(false);
  });
  it("recovers a restored page on pageshow without a network/visibility event", async () => {
    visibility = "hidden";
    await mount();
    visibility = "visible";
    await event(win, "pageshow");
    expect(controller.ready).toBe(true);
  });
  it("does not mark a failed initial history read as securely live", async () => {
    fixture.messages.mockRejectedValue(
      new Error("History temporarily unavailable")
    );
    await mount();
    expect(controller.ready).toBe(false);
    expect(controller.status).not.toBe("Live · securely checked");
    expect(controller.historyPending).toBe(true);
    await expect(controller.ensureFresh()).rejects.toThrow();
    fixture.messages.mockImplementation(async () => emptyHistory());
    await act(async () => {
      await controller.refresh();
    });
    await settle();
    expect(controller.ready).toBe(true);
    expect(controller.historyPending).toBe(false);
  });
  it("pauses hidden/offline writes even during a manual refresh and resumes after reconnect", async () => {
    await mount();
    online = false;
    await event(win, "offline");
    await act(async () => {
      await controller.refresh();
    });
    await settle();
    expect(controller.ready).toBe(false);
    expect(controller.status).not.toBe("Live · securely checked");
    await expect(controller.ensureFresh()).rejects.toThrow();
    online = true;
    await event(win, "online");
    expect(controller.ready).toBe(true);
  });
  it("discards an old snapshot after suspension and rechecks before restoring sends", async () => {
    let release!: (value: unknown) => void;
    fixture.snapshot.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          release = resolve;
        })
    );
    await mount();
    visibility = "hidden";
    await event(doc, "visibilitychange");
    await act(async () => {
      release(permission());
    });
    await settle();
    expect(controller.ready).toBe(false);
    visibility = "visible";
    await event(win, "focus");
    expect(fixture.snapshot.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(controller.ready).toBe(true);
  });
  it("keeps server-denied permissions fail closed", async () => {
    fixture.snapshot.mockRejectedValue({
      data: { code: "NOT_FOUND" },
      message: "Resource unavailable",
    });
    await mount();
    expect(controller.ready).toBe(false);
    expect(controller.publicSnapshot).toBeUndefined();
    expect(fixture.messages).not.toHaveBeenCalled();
    await expect(controller.ensureFresh()).rejects.toThrow();
  });
  it("keeps focus/pageshow fail closed while the actual document is still hidden", async () => {
    visibility = "hidden";
    await mount();
    await event(win, "focus");
    await event(win, "pageshow");
    expect(controller.ready).toBe(false);
    expect(fixture.snapshot).not.toHaveBeenCalled();
    expect(fixture.poll).not.toHaveBeenCalled();
  });
  it("does not use retained successful history after a failed refresh", async () => {
    await mount();
    expect(controller.historyPending).toBe(false);
    fixture.messages.mockRejectedValue(new Error("History refresh failed"));
    await act(async () => {
      await controller.refresh();
    });
    await settle();
    expect(controller.ready).toBe(false);
    expect(controller.historyPending).toBe(true);
    expect(controller.status).not.toBe("Live · securely checked");
    await expect(controller.ensureFresh()).rejects.toThrow();
  });
  it("purges public snapshot/history when a manual refresh is denied", async () => {
    await mount();
    fixture.snapshot.mockRejectedValue({
      data: { code: "NOT_FOUND" },
      message: "Resource unavailable",
    });
    await act(async () => {
      await controller.refresh();
    });
    await settle();
    expect(controller.ready).toBe(false);
    expect(controller.publicSnapshot).toBeUndefined();
    expect(controller.timeline.data).toBeUndefined();
  });
  it("takes a new snapshot after quick hidden-to-visible recovery during an old flight", async () => {
    let release!: (value: unknown) => void;
    fixture.snapshot.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          release = resolve;
        })
    );
    await mount();
    visibility = "hidden";
    await event(doc, "visibilitychange");
    visibility = "visible";
    await event(win, "focus");
    expect(controller.ready).toBe(false);
    await act(async () => {
      release(permission());
    });
    await settle();
    expect(fixture.snapshot.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(controller.ready).toBe(true);
    expect(controller.historyPending).toBe(false);
  });
});
