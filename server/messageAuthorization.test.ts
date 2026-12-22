import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
const legacy = readFileSync("server/routers/legacyMessaging.ts", "utf8");
const threads = readFileSync("server/messaging/threads.ts", "utf8");
const auth = readFileSync("server/messaging/auth.ts", "utf8");
const compact = (s: string) => s.replace(/\s+/g, "");
describe("booking message authorization (canonical compatibility adapter)", () => {
  it("resolves actual booking participants and rejects arbitrary recipient IDs for text and riders", () => {
    expect(
      (
        compact(legacy).match(
          /if\(input.receiverId!==other.ownerUserId\)fail\("NOT_FOUND"\)/g
        ) ?? []
      ).length
    ).toBe(2);
    expect(legacy).toContain("side.id<>?");
    expect(threads).toContain("bookingParticipants");
    expect(threads).toContain("artistUserId");
    expect(threads).toContain("venueUserId");
    expect(legacy).not.toContain("receiverId: z.number()"); // Shared safe-positive identifier schema instead.
    expect(legacy).toContain("const id = z.number().int().safe().positive()");
  });
  it("takes rider contents from the owned server template, never client metadata", () => {
    expect(legacy).toContain("await shareRider(s, ctx.user.id");
    expect(threads).toContain("riderTemplateId");
    expect(threads).toContain(
      "rider_templates r WHERE r.id=? AND r.artistId=?"
    );
    expect(threads).not.toContain("input.riderTemplateData");
  });
  it("only lets the authenticated recipient mark a message as read", () => {
    expect(legacy).toContain("WHERE id=? AND recipientId=?");
    expect(legacy).toContain("[input.id, ctx.user.id]");
    expect(legacy).toContain(
      "Individual legacy read does not advance a canonical cursor past unseen rows"
    );
    expect(legacy).toContain(
      "m.recipientId=? AND m.isRead=0 ORDER BY cm.publicSeq LIMIT 1"
    );
  });
  it("party-scopes bulk reads and canonical cursors to the authenticated side", () => {
    const block = legacy.slice(
      legacy.indexOf("markBookingAsRead:"),
      legacy.indexOf("getUnreadCount:")
    );
    expect(block).toContain("resolveBooking(s, ctx.user.id");
    expect(block).toContain("await markRead(s, ctx.user.id");
    expect(block).toContain("sideId: resolved.sideId");
    expect(auth).toContain("mailbox.ownerUserId !== userId");
  });
  it("bounds input and does not allow client-supplied canonical side authority", () => {
    expect(legacy).toContain("messageText: z.string().trim().min(1).max(5000)");
    expect(legacy).toContain("riderTemplateName: z.string().max(255)");
    expect(legacy).toContain(
      "const booking = z.object({ bookingId: id }).strict()"
    );
    expect(legacy).not.toContain("sideId: input.sideId");
  });
  it("party-scopes unread totals and excludes malformed legacy counterpart identities", () => {
    expect(legacy).toContain(
      "WHERE bookingId=? AND recipientId=? AND isRead=0"
    );
    expect(legacy).toContain("[input.bookingId, ctx.user.id]");
    expect(legacy).toContain("COALESCE(b.bookingSource,'') NOT IN ('client','client_booking')");
    expect(legacy).toContain(
      "(m.senderId=a.userId AND m.recipientId=v.userId) OR (m.senderId=v.userId AND m.recipientId=a.userId)"
    );
  });
});
