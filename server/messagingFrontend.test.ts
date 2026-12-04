import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import {
  mergeNotes,
  mergeAssignment,
  visibleAssignment,
  parseThreadRoute,
  threadUrl,
  plainIntroductionValid,
  freshPermission,
  isUncertain,
  type Note,
  type Assignment,
} from "../client/src/lib/messaging/model";
import {
  clearPrivateSession,
  observeViewer,
  privacyState,
  scopeKey,
  sessionCurrent,
  type CacheScope,
} from "../client/src/lib/messaging/privacy";
import { PollFlight, ScopeEpoch } from "../client/src/lib/messaging/poller";
import { IntentSlot } from "../client/src/lib/messaging/intent";
import { ReadBatch } from "../client/src/lib/messaging/reads";

const note = (override: Partial<Note> = {}): Note => ({
  id: 1,
  scopeId: 5,
  authorUserId: 7,
  noteSeq: 1,
  body: "original",
  version: 1,
  createdAt: 1000,
  editedAt: null,
  deletedAt: null,
  canEditUntil: 901000,
  canDelete: true,
  ...override,
});
const assignment = (
  version = 1,
  assigneeMemberId: number | null = 1
): Assignment => ({
  scopeId: 5,
  assigneeMemberId,
  version,
  candidates: [{ memberId: 1, displayName: "A", role: "agent" }],
  canAssign: true,
});
afterEach(() => vi.useRealTimers());

describe("canonical frontend routes", () => {
  it("requires an explicit canonical side and never interprets booking IDs as threads", () => {
    expect(parseThreadRoute("12", "")).toBeNull();
    expect(parseThreadRoute("12", "?sideId=5")).toEqual({
      threadId: 12,
      sideId: 5,
    });
  });
  it("binds selected workspace independently of participant profile IDs", () => {
    const s = { threadId: 12, sideId: 5, workspaceId: 9 };
    expect(threadUrl(s)).toBe("/messages/thread/12?sideId=5&workspaceId=9");
    expect(parseThreadRoute("12", "?sideId=5&workspaceId=9")).toEqual(s);
  });
  it.each(["0", "-1", "NaN", "1e3", "9007199254740992"])(
    "rejects invalid canonical identifiers %s",
    value => {
      expect(parseThreadRoute(value, "?sideId=5")).toBeNull();
      expect(parseThreadRoute("12", `?sideId=${value}`)).toBeNull();
      expect(
        parseThreadRoute("12", `?sideId=5&workspaceId=${value}`)
      ).toBeNull();
    }
  );
});
describe("memory-only private session isolation", () => {
  it("isolates viewer/session/workspace/side/thread and private scope", () => {
    const s: CacheScope = {
      viewerId: 7,
      nonce: "s1",
      epoch: 1,
      workspaceId: 1,
      sideId: 2,
      threadId: 3,
      scopeId: 4,
    };
    for (const change of [
      { viewerId: 8 },
      { nonce: "s2" },
      { epoch: 2 },
      { workspaceId: 2 },
      { sideId: 9 },
      { threadId: 8 },
      { scopeId: 6 },
    ])
      expect(scopeKey({ ...s, ...change })).not.toEqual(scopeKey(s));
  });
  it("clears all query and mutation data synchronously before logout completes", () => {
    const q = new QueryClient();
    observeViewer(q, 7);
    const s = { ...privacyState(), viewerId: 7 };
    q.setQueryData(scopeKey(s), { body: "private" });
    const mutation = q
      .getMutationCache()
      .build(q, { mutationFn: async () => 1 });
    expect(q.getMutationCache().getAll()).toHaveLength(1);
    clearPrivateSession(q);
    expect(q.getQueryCache().getAll()).toHaveLength(0);
    expect(q.getMutationCache().getAll()).toHaveLength(0);
    expect(sessionCurrent(s)).toBe(false);
    expect(privacyState().locked).toBe(true);
  });
  it("rejects a lagging non-null auth response during logout and permits a fresh session after definitive null", () => {
    const q = new QueryClient();
    observeViewer(q, null);
    observeViewer(q, 7);
    const old = { ...privacyState(), viewerId: 7 };
    clearPrivateSession(q);
    observeViewer(q, 7);
    expect(privacyState().locked).toBe(true);
    expect(sessionCurrent(old)).toBe(false);
    observeViewer(q, null);
    observeViewer(q, 8);
    expect(privacyState().viewerId).toBe(8);
    expect(sessionCurrent({ ...privacyState(), viewerId: 8 })).toBe(true);
  });
  it("rejects late callbacks after a local scope change", () => {
    const epoch = new ScopeEpoch();
    const old = epoch.capture();
    epoch.invalidate();
    expect(epoch.current(old)).toBe(false);
    expect(epoch.current(epoch.capture())).toBe(true);
  });
  it("preserves only current auth query while switching viewer", () => {
    const q = new QueryClient();
    observeViewer(q, null);
    q.setQueryData([["auth", "me"], { type: "query" }], { id: 9 });
    q.setQueryData(["unrelated-private"], { secret: 1 });
    observeViewer(q, 9);
    expect(q.getQueryData([["auth", "me"], { type: "query" }])).toEqual({
      id: 9,
    });
    expect(q.getQueryData(["unrelated-private"])).toBeUndefined();
  });
});
describe("stable idempotent intents", () => {
  it("keeps identical key and immutable payload for an unknown-outcome retry", () => {
    const s = new IntentSlot<{ body: string; version: number }>();
    const input = { body: "same note", version: 3 };
    const first = s.begin(input, "ui-fixed-key")!;
    input.body = "changed draft";
    expect(s.current()).toBe(first);
    expect(s.current()?.key).toBe("ui-fixed-key");
    expect(s.current()?.input).toEqual({ body: "same note", version: 3 });
    expect(
      s.begin({ body: "duplicate", version: 3 }, "different-key")
    ).toBeNull();
  });
  it("cannot let an old mutation clear a newer intent after context reset", () => {
    const s = new IntentSlot<string>();
    const old = s.begin("old", "key-old")!;
    s.clear();
    const next = s.begin("new", "key-new")!;
    s.clear(old);
    expect(s.current()).toBe(next);
    expect(s.owns(old)).toBe(false);
  });
  it("treats transport/server timeouts as unknown but conflict as a deliberate review", () => {
    expect(isUncertain(new Error("network lost"))).toBe(true);
    expect(isUncertain({ data: { code: "TIMEOUT" } })).toBe(true);
    expect(isUncertain({ data: { code: "CONFLICT" } })).toBe(false);
    expect(isUncertain({ data: { code: "FORBIDDEN" } })).toBe(false);
  });
});
describe("assignment and note canonical version floors", () => {
  it("does not roll back a newer assignment when a stale response arrives", () => {
    const newer = assignment(5, 2);
    expect(mergeAssignment(newer, assignment(4, 1))).toBe(newer);
    expect(
      visibleAssignment(newer, {
        mutationId: "old",
        expectedVersion: 4,
        assignee: 1,
      })
    ).toBe(2);
  });
  it("shows the overlay only over its captured expected version", () => {
    expect(
      visibleAssignment(assignment(4, 2), {
        mutationId: "mine",
        expectedVersion: 4,
        assignee: 1,
      })
    ).toBe(1);
  });
  it("ignores out-of-order note edits across pagination", () => {
    expect(
      mergeNotes(
        [note({ version: 4, body: "newer" })],
        [note({ version: 2, body: "old page" })]
      )[0].body
    ).toBe("newer");
  });
  it("preserves terminal tombstones even over a nominally higher stale-body row", () => {
    const deleted = note({ version: 5, body: null, deletedAt: 6000 });
    expect(
      mergeNotes([deleted], [note({ version: 6, body: "resurrection" })])[0]
    ).toEqual(deleted);
  });
  it("strips any accidentally included tombstone body and deduplicates server IDs", () => {
    const result = mergeNotes(
      [note()],
      [
        note({ version: 2, deletedAt: 6000, body: "must drop" }),
        note({ id: 2, noteSeq: 2 }),
      ]
    );
    expect(result).toHaveLength(2);
    expect(result[0].body).toBeNull();
  });
});
describe("permission freshness, request limits and scoped scheduling", () => {
  it("expires a full permission snapshot at 15 seconds even if poll succeeds", () => {
    const s = { serverNow: 1000, validUntil: 16000 };
    expect(freshPermission(s, 100, 15099)).toBe(true);
    expect(freshPermission(s, 100, 15100)).toBe(false);
  });
  it("honors shorter server validity", () => {
    expect(freshPermission({ serverNow: 1, validUntil: 1001 }, 100, 1100)).toBe(
      false
    );
  });
  it("validates Unicode introduction codepoints, link and HTML exclusion", () => {
    expect(plainIntroductionValid("🎵".repeat(500))).toBe(true);
    expect(plainIntroductionValid("🎵".repeat(501))).toBe(false);
    expect(plainIntroductionValid("Hello, can we discuss an event?")).toBe(
      true
    );
    for (const s of [
      "",
      "https://example.com",
      "www.example.com",
      "example.com",
      "name [dot] com",
      "<b>intro</b>",
    ])
      expect(plainIntroductionValid(s)).toBe(false);
  });
  it("never overlaps poll tasks and does not stall the next scope after failure", async () => {
    const f = new PollFlight();
    let release!: () => void;
    const blocker = new Promise<void>(r => (release = r));
    const events: string[] = [];
    const first = f.run(async () => {
      events.push("old-start");
      await blocker;
      events.push("old-end");
      throw new Error("old disconnected");
    });
    const second = f.run(async () => {
      events.push("new-start");
      events.push("new-end");
      return 2;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(events).toEqual(["old-start"]);
    release();
    await expect(first).rejects.toThrow();
    expect(await second).toBe(2);
    expect(events).toEqual(["old-start", "old-end", "new-start", "new-end"]);
  });
  it("coalesces visible reads and suppresses private hidden-panel delivery", async () => {
    vi.useFakeTimers();
    let allowed = true;
    const send = vi.fn(async () => {});
    const batch = new ReadBatch(send, () => allowed, 100);
    batch.observe(1);
    batch.observe(9);
    batch.observe(4);
    await vi.advanceTimersByTimeAsync(100);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(9);
    allowed = false;
    batch.observe(20);
    await vi.advanceTimersByTimeAsync(100);
    expect(send).toHaveBeenCalledTimes(1);
    allowed = true;
    batch.observe(21);
    batch.stop();
    await vi.advanceTimersByTimeAsync(100);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it("checks visibility again before a queued read, not only at observation time", async () => {
    vi.useFakeTimers();
    let allowed = true;
    const send = vi.fn(async () => {});
    const batch = new ReadBatch(send, () => allowed, 100);
    batch.observe(7);
    allowed = false;
    await vi.advanceTimersByTimeAsync(100);
    expect(send).not.toHaveBeenCalled();
    batch.stop();
  });
});
