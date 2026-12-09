import { beforeEach, describe, expect, it, vi } from "vitest";

const access = vi.hoisted(() => ({ assertRiderDocumentAccess: vi.fn() }));
const workflow = vi.hoisted(() => ({ refreshBookingWorkflowDocumentsOnConnection: vi.fn() }));
vi.mock("./services/riderDocumentAccessService", () => access);
vi.mock("./services/bookingWorkflowService", async importOriginal => ({
  ...await importOriginal<typeof import("./services/bookingWorkflowService")>(),
  ...workflow,
}));

import {
  attachRiderDocumentToBooking,
  authorizeBookingRiderDocumentDownload,
  captureDefaultRiderDocumentForBooking,
  getBookingRiderDocumentContext,
  persistDefaultRiderDocumentForBooking,
} from "./services/bookingRiderDocumentService";

type State = {
  booking?: any; teamPermission?: unknown; planAllowed?: boolean; document?: any; frozen?: boolean;
  links: any[]; failDuplicate?: boolean; defaultDocument?: any; archivedAfterCapture?: boolean;
  workflow?: { id: number; bookingId: number; policyVersion: number; revision: number; candidateVersionId: number };
};
function connection(state: State) {
  const calls: string[] = [];
  let linksBeforeTransaction: any[] = [];
  const conn: any = {
    calls,
    beginTransaction: vi.fn(async () => { calls.push("BEGIN"); linksBeforeTransaction = [...state.links]; }),
    commit: vi.fn(async () => { calls.push("COMMIT"); }),
    rollback: vi.fn(async () => { calls.push("ROLLBACK"); state.links.splice(0, state.links.length, ...linksBeforeTransaction); }),
    execute: vi.fn(async (statement: string, values: any[] = []) => {
      calls.push(statement);
      const b = state.booking;
      if (statement.includes("FROM booking_workflows WHERE bookingId=? FOR UPDATE")) return [state.workflow ? [state.workflow] : [], {}];
      if (statement.includes("SELECT id FROM users WHERE id IN")) return [[], {}];
      if (statement.includes("FROM artist_profiles WHERE userId") && statement.includes("artistName")) return [[{ id: 7, userId: b?.ownerUserId ?? 10, artistName: "Talent" }], {}];
      if (statement.includes("SELECT id, openId, email")) return [[{ id: b?.ownerUserId ?? 10, emailVerified: false }], {}];
      if (statement.includes("user_subscriptions") || statement.includes("complimentary_access_grants")) return [[], {}];
      if (statement.includes("d.isDefault = TRUE")) return [state.defaultDocument ? [state.defaultDocument] : [], {}];
      if (statement.includes("FROM bookings b") && statement.includes("venueUserId")) return [b ? [b] : [], {}];
      if (statement.includes("FROM artist_team_members")) return [[{ permissions: state.teamPermission ?? {} }], {}];
      if (statement.includes("FROM bookings b") && statement.includes("ownerUserId") && statement.includes("FOR UPDATE")) return [b ? [{ id: b.id, ownerUserId: b.ownerUserId }] : [], {}];
      if (statement.includes("FROM bookings b") && statement.includes("ownerUserId") && statement.includes("artist_profiles ap")) return [b ? [{ ownerUserId: b.ownerUserId }] : [], {}];
      if (statement.includes("FROM rider_documents d") && statement.includes("versionDocumentId")) return [state.document ? [state.document] : [], {}];
      if (statement.includes("SELECT d.id, d.ownerUserId") && statement.includes("FROM rider_documents d")) return [state.document ? [{ id: state.document.id, ownerUserId: state.document.ownerUserId }] : [], {}];
      if (statement.includes("SELECT id, documentId FROM rider_document_versions")) return [state.frozen === false ? [] : [{ id: values[0], documentId: values[1] }], {}];
      if (statement.includes("SELECT l.id, l.documentId") && statement.includes("l.versionId")) {
        const link = state.links.find((x) => x.bookingId === values[0] && x.versionId === values[1]);
        return [link ? [link] : [], {}];
      }
      if (statement.includes("INSERT INTO booking_rider_document_links")) {
        if (state.failDuplicate) { const e: any = new Error("duplicate"); e.code = "ER_DUP_ENTRY"; throw e; }
        state.links.push({ id: state.links.length + 1, bookingId: values[0], documentId: values[1], versionId: values[2], title: values[3], attachedAt: new Date(), fileName: "locked.pdf", byteSize: 2, pageCount: 1, versionNumber: 1 });
        return [{ insertId: state.links.length }, {}];
      }
      if (statement.includes("SELECT userId FROM artist_profiles")) return [[{ userId: 10 }], {}];
      if (statement.includes("SELECT v.storageKey")) {
        const link = state.links.find((x) => x.bookingId === values[0] && x.versionId === values[1]);
        return [link ? [{ storageKey: "private/key", fileName: link.fileName, byteSize: link.byteSize, pageCount: link.pageCount, title: link.title }] : [], {}];
      }
      return [[], {}];
    }),
  };
  return conn;
}
function fixture(overrides: Partial<State> = {}) {
  return {
    booking: { id: 99, artistId: 7, venueId: 31, bookingSource: "marketplace", status: "pending", ownerUserId: 10, venueUserId: 20 },
    teamPermission: {}, planAllowed: true,
    document: { id: 50, ownerUserId: 10, title: "Tech rider", currentVersionId: 501, versionId: 501, revision: 3, archivedAt: null, fileName: "locked.pdf", byteSize: 2, pageCount: 1, versionNumber: 1 },
    frozen: true, links: [], ...overrides,
  } as State;
}

beforeEach(() => {
  access.assertRiderDocumentAccess.mockReset();
  workflow.refreshBookingWorkflowDocumentsOnConnection.mockReset();
  workflow.refreshBookingWorkflowDocumentsOnConnection.mockResolvedValue(undefined);
  access.assertRiderDocumentAccess.mockImplementation(async (_c: any, actorId: number, owner: number) => {
    if (actorId !== owner && actorId !== 11) throw Object.assign(new Error("manager denied"), { code: "FORBIDDEN" });
    return { canManage: true, planAllowed: true };
  });
});

describe("booking rider-document service (all persistence mocked)", () => {
  it("allows only the booking talent owner or exact manageRiders manager to attach; venue cannot attach", async () => {
    const state = fixture();
    await expect(attachRiderDocumentToBooking(connection(state), 10, { bookingId: 99, documentId: 50, expectedRevision: 3 })).resolves.toMatchObject({ versionId: 501 });
    await expect(attachRiderDocumentToBooking(connection(fixture()), 20, { bookingId: 99, documentId: 50, expectedRevision: 3 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const manager = fixture({ teamPermission: { manageRiders: true } });
    await expect(attachRiderDocumentToBooking(connection(manager), 11, { bookingId: 99, documentId: 50, expectedRevision: 3 })).resolves.toMatchObject({ documentId: 50 });
  });

  it("fails closed after manager revocation and rejects stale document revisions", async () => {
    const revoked = fixture({ teamPermission: { manageRiders: false } });
    await expect(attachRiderDocumentToBooking(connection(revoked), 11, { bookingId: 99, documentId: 50, expectedRevision: 3 })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(attachRiderDocumentToBooking(connection(fixture()), 10, { bookingId: 99, documentId: 50, expectedRevision: 2 })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("keeps old version links immutable and treats duplicate attach races as idempotent", async () => {
    const state = fixture({ links: [{ id: 1, bookingId: 99, documentId: 50, versionId: 501, title: "Old title", attachedAt: new Date(), fileName: "locked.pdf", byteSize: 2, pageCount: 1, versionNumber: 1 }] });
    const result = await attachRiderDocumentToBooking(connection(state), 10, { bookingId: 99, documentId: 50, expectedRevision: 3 });
    expect(result.title).toBe("Old title");
    expect(state.links).toHaveLength(1);
    // A replacement makes a new current version; it never mutates the retained old link.
    state.document.versionId = 502; state.document.currentVersionId = 502; state.document.versionNumber = 2;
    await attachRiderDocumentToBooking(connection(state), 10, { bookingId: 99, documentId: 50, expectedRevision: 3 });
    expect(state.links.map((x) => x.versionId)).toEqual([501, 502]);
  });

  it("captures a default frozen version and persists it even if the library is later archived/replaced", async () => {
    const state = fixture({ defaultDocument: { documentId: 50, versionId: 501, ownerUserId: 10, title: "Default tech" } });
    const conn = connection(state);
    const snapshot = await captureDefaultRiderDocumentForBooking(conn, 7);
    expect(snapshot).toEqual({ documentId: 50, versionId: 501, ownerUserId: 10, title: "Default tech" });
    state.document.archivedAt = new Date(); state.document.currentVersionId = 502;
    await persistDefaultRiderDocumentForBooking(conn, 99, snapshot, 10);
    expect(state.links[0]).toMatchObject({ versionId: 501, title: "Default tech" });
  });

  it("permits private downloads only to the actual artist, actual venue, exact manager, or client-booking venue user", async () => {
    const state = fixture({ links: [{ id: 1, bookingId: 99, documentId: 50, versionId: 501, title: "PDF", attachedAt: new Date(), fileName: "locked.pdf", byteSize: 2, pageCount: 1, versionNumber: 1 }] });
    await expect(authorizeBookingRiderDocumentDownload(connection(state), 20, 99, 501)).resolves.toMatchObject({ storageKey: "private/key" });
    await expect(authorizeBookingRiderDocumentDownload(connection(state), 44, 99, 501)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const client = fixture({ booking: { id: 99, artistId: 7, venueId: 77, bookingSource: "client", ownerUserId: 10, venueUserId: null }, links: state.links });
    await expect(authorizeBookingRiderDocumentDownload(connection(client), 77, 99, 501)).resolves.toMatchObject({ fileName: "locked.pdf" });
  });
});

function managedFixture(overrides: Partial<State> = {}) {
  return fixture({ workflow: { id: 900, bookingId: 99, policyVersion: 1, revision: 5, candidateVersionId: 1001 }, ...overrides });
}

describe("managed booking PDF attachment transaction (persistence mocked)", () => {
  const input = { bookingId: 99, documentId: 50, expectedRevision: 3 };

  it("locks the workflow after the booking boundary and before document rows", async () => {
    const conn = connection(managedFixture());
    await attachRiderDocumentToBooking(conn, 10, input);
    const bookingLock = conn.calls.findIndex((sql: string) => sql.includes("FROM bookings b") && sql.includes("venueUserId") && sql.includes("FOR UPDATE"));
    const workflowLock = conn.calls.findIndex((sql: string) => sql.includes("FROM booking_workflows") && sql.includes("FOR UPDATE"));
    const documentLock = conn.calls.findIndex((sql: string) => sql.includes("FROM rider_documents d") && sql.includes("FOR UPDATE"));
    expect(bookingLock).toBeGreaterThan(-1);
    expect(workflowLock).toBeGreaterThan(bookingLock);
    expect(documentLock).toBeGreaterThan(workflowLock);
    expect(conn.beginTransaction).toHaveBeenCalledOnce();
    expect(conn.calls.indexOf("BEGIN")).toBeLessThan(bookingLock);
  });

  it.each(["confirmed", "completed", "cancelled"])("rejects a %s managed package before document access or link insertion", async status => {
    const state = managedFixture();
    state.booking.status = status;
    const conn = connection(state);
    await expect(attachRiderDocumentToBooking(conn, 10, input)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(conn.calls.some((sql: string) => sql.includes("FROM booking_workflows") && sql.includes("FOR UPDATE"))).toBe(true);
    expect(conn.calls.some((sql: string) => sql.includes("FROM rider_documents d"))).toBe(false);
    expect(conn.calls.some((sql: string) => sql.includes("INSERT INTO booking_rider_document_links"))).toBe(false);
    expect(state.links).toEqual([]);
    expect(workflow.refreshBookingWorkflowDocumentsOnConnection).not.toHaveBeenCalled();
    expect(conn.commit).not.toHaveBeenCalled();
    expect(conn.rollback).toHaveBeenCalledOnce();
  });

  it("refreshes a newly inserted link on the exact caller connection before commit", async () => {
    const state = managedFixture();
    const conn = connection(state);
    let finishRefresh!: () => void;
    const refreshFinished = new Promise<void>(resolve => { finishRefresh = resolve; });
    workflow.refreshBookingWorkflowDocumentsOnConnection.mockImplementationOnce(async (caller, bookingId, actorId, requestId) => {
      expect(caller).toBe(conn);
      expect(bookingId).toBe(99);
      expect(actorId).toBe(10);
      expect(requestId).toBe("rider-document-link-1");
      expect(state.links).toHaveLength(1);
      expect(state.links[0]).toMatchObject({ documentId: 50, versionId: 501 });
      expect(conn.commit).not.toHaveBeenCalled();
      conn.calls.push("REFRESH");
      await refreshFinished;
      conn.calls.push("REFRESH_FINISHED");
    });
    const attaching = attachRiderDocumentToBooking(conn, 10, input);
    try {
      await vi.waitFor(() => expect(workflow.refreshBookingWorkflowDocumentsOnConnection).toHaveBeenCalledOnce());
      expect(conn.commit).not.toHaveBeenCalled();
    } finally { finishRefresh(); }
    await expect(attaching).resolves.toMatchObject({ id: 1, versionId: 501 });
    const insert = conn.calls.findIndex((sql: string) => sql.includes("INSERT INTO booking_rider_document_links"));
    expect(conn.calls.indexOf("REFRESH")).toBeGreaterThan(insert);
    expect(conn.calls.indexOf("COMMIT")).toBeGreaterThan(conn.calls.indexOf("REFRESH_FINISHED"));
    expect(workflow.refreshBookingWorkflowDocumentsOnConnection).toHaveBeenCalledOnce();
    expect(conn.commit).toHaveBeenCalledOnce();
    expect(conn.rollback).not.toHaveBeenCalled();
  });

  it("replays an existing link without another refresh, candidate version, or revision", async () => {
    const state = managedFixture();
    const conn = connection(state);
    const versions = [1001];
    workflow.refreshBookingWorkflowDocumentsOnConnection.mockImplementation(async caller => {
      expect(caller).toBe(conn);
      versions.push(1002);
      state.workflow!.candidateVersionId = 1002;
      state.workflow!.revision += 1;
    });
    const attached = await attachRiderDocumentToBooking(conn, 10, input);
    const afterFirst = { ...state.workflow };
    expect(versions).toEqual([1001, 1002]);
    expect(await attachRiderDocumentToBooking(conn, 10, input)).toEqual(attached);
    expect(state.links).toHaveLength(1);
    expect(state.workflow).toEqual(afterFirst);
    expect(versions).toEqual([1001, 1002]);
    expect(conn.calls.filter((sql: string) => sql.includes("INSERT INTO booking_rider_document_links"))).toHaveLength(1);
    expect(workflow.refreshBookingWorkflowDocumentsOnConnection).toHaveBeenCalledOnce();
    expect(conn.commit).toHaveBeenCalledTimes(2);
    expect(conn.rollback).not.toHaveBeenCalled();
  });

  it("rolls back the inserted link when refreshing the candidate fails", async () => {
    const state = managedFixture();
    const conn = connection(state);
    const failure = new Error("injected candidate refresh failure");
    workflow.refreshBookingWorkflowDocumentsOnConnection.mockImplementationOnce(async caller => {
      expect(caller).toBe(conn);
      expect(state.links).toHaveLength(1);
      throw failure;
    });
    await expect(attachRiderDocumentToBooking(conn, 10, input)).rejects.toBe(failure);
    expect(workflow.refreshBookingWorkflowDocumentsOnConnection).toHaveBeenCalledWith(conn, 99, 10, "rider-document-link-1");
    expect(conn.commit).not.toHaveBeenCalled();
    expect(conn.rollback).toHaveBeenCalledOnce();
    expect(conn.calls.at(-1)).toBe("ROLLBACK");
    expect(state.links).toEqual([]);
    expect(state.workflow).toMatchObject({ candidateVersionId: 1001, revision: 5 });
  });
});
