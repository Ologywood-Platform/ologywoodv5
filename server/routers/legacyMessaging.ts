import { randomUUID } from "node:crypto";
import { z } from "zod";
import { protectedProcedure, router } from "../_core/trpc";
import { actor, ensureMailbox, sideAccess } from "../messaging/auth";
import { createRequest } from "../messaging/requests";
import { count, fail, found, one, transaction } from "../messaging/store";
import {
  markRead,
  resolveBooking,
  send,
  shareRider,
} from "../messaging/threads";
const id = z.number().int().safe().positive();
const booking = z.object({ bookingId: id }).strict();
const key = z
  .string()
  .min(8)
  .max(100)
  .regex(/^[A-Za-z0-9:_-]+$/)
  .optional();
const p = protectedProcedure.use(({ ctx, next }) => {
  ctx.res.setHeader?.("Cache-Control", "private, no-store");
  return next();
});
export const legacyMessagingRouter = router({
  getForBooking: p.input(booking).query(({ ctx, input }) =>
    transaction(async s => {
      const resolved = await resolveBooking(s, ctx.user.id, input.bookingId);
      if (resolved.historySyncPending)
        fail("CONFLICT", "HISTORY_SYNC_REQUIRED");
      // Preserve the established legacy shape (Date, messageType, metadata) for old
      // booking UI. General threads use messaging.messages only.
      return s.rows<import("../../drizzle/schema").Message>(
        "SELECT m.* FROM messages m JOIN messaging_messages cm ON cm.legacyMessageId=m.id WHERE m.bookingId=? AND cm.threadId=? ORDER BY m.createdAt,m.id LIMIT 1000",
        [input.bookingId, resolved.threadId]
      );
    })
  ),
  send: p
    .input(
      z
        .object({
          bookingId: id,
          receiverId: id,
          messageText: z.string().trim().min(1).max(5000),
          idempotencyKey: key,
        })
        .strict()
    )
    .mutation(({ ctx, input }) =>
      transaction(async s => {
        const resolved = await resolveBooking(s, ctx.user.id, input.bookingId);
        const a = await sideAccess(s, ctx.user.id, resolved, "send");
        const other = found(
          await one<{ ownerUserId: number }>(
            s,
            "SELECT mb.ownerUserId FROM messaging_sides side JOIN messaging_mailboxes mb ON mb.id=side.mailboxId WHERE side.threadId=? AND side.id<>?",
            [resolved.threadId, resolved.sideId]
          )
        );
        if (input.receiverId !== other.ownerUserId) fail("NOT_FOUND");
        await send(s, ctx.user.id, {
          threadId: resolved.threadId,
          sideId: resolved.sideId,
          text: input.messageText,
          idempotencyKey: input.idempotencyKey ?? `legacy-${randomUUID()}`,
        });
        return { success: true };
      })
    ),
  sendRider: p
    .input(
      z
        .object({
          bookingId: id,
          receiverId: id,
          riderTemplateId: id,
          riderTemplateName: z.string().max(255),
          riderTemplateData: z.record(z.string(), z.unknown()),
          idempotencyKey: key,
        })
        .strict()
    )
    .mutation(({ ctx, input }) =>
      transaction(async s => {
        const resolved = await resolveBooking(s, ctx.user.id, input.bookingId);
        const other = found(
          await one<{ ownerUserId: number }>(
            s,
            "SELECT mb.ownerUserId FROM messaging_sides side JOIN messaging_mailboxes mb ON mb.id=side.mailboxId WHERE side.threadId=? AND side.id<>?",
            [resolved.threadId, resolved.sideId]
          )
        );
        if (input.receiverId !== other.ownerUserId) fail("NOT_FOUND");
        await shareRider(s, ctx.user.id, {
          threadId: resolved.threadId,
          sideId: resolved.sideId,
          riderTemplateId: input.riderTemplateId,
          idempotencyKey: input.idempotencyKey ?? `legacy-${randomUUID()}`,
        });
        return { success: true };
      })
    ),
  markAsRead: p.input(z.object({ id }).strict()).mutation(({ ctx, input }) =>
    transaction(async s => {
      const m = found(
        await one<{ bookingId: number; recipientId: number }>(
          s,
          "SELECT bookingId,recipientId FROM messages WHERE id=? AND recipientId=?",
          [input.id, ctx.user.id]
        )
      );
      const resolved = await resolveBooking(s, ctx.user.id, m.bookingId);
      // Individual legacy read does not advance a canonical cursor past unseen rows.
      await s.run(
        "UPDATE messages SET isRead=1,readAt=CURRENT_TIMESTAMP WHERE id=? AND recipientId=?",
        [input.id, ctx.user.id]
      );
      const firstUnread = await one<{ publicSeq: number }>(
        s,
        "SELECT cm.publicSeq FROM messaging_messages cm JOIN messages m ON m.id=cm.legacyMessageId WHERE cm.threadId=? AND m.recipientId=? AND m.isRead=0 ORDER BY cm.publicSeq LIMIT 1",
        [resolved.threadId, ctx.user.id]
      );
      const through = firstUnread
        ? firstUnread.publicSeq - 1
        : Number(
            (await one<{ publicSeq: number }>(
              s,
              "SELECT publicSeq FROM messaging_threads WHERE id=?",
              [resolved.threadId]
            ))!.publicSeq
          );
      await markRead(s, ctx.user.id, {
        threadId: resolved.threadId,
        sideId: resolved.sideId,
        throughPublicSeq: through,
      });
      return { success: true };
    })
  ),
  markBookingAsRead: p.input(booking).mutation(({ ctx, input }) =>
    transaction(async s => {
      const resolved = await resolveBooking(s, ctx.user.id, input.bookingId);
      if (resolved.historySyncPending)
        fail("CONFLICT", "HISTORY_SYNC_REQUIRED");
      const t = found(
        await one<{ publicSeq: number }>(
          s,
          "SELECT publicSeq FROM messaging_threads WHERE id=?",
          [resolved.threadId]
        )
      );
      await markRead(s, ctx.user.id, {
        threadId: resolved.threadId,
        sideId: resolved.sideId,
        throughPublicSeq: t.publicSeq,
      });
      return { success: true };
    })
  ),
  getUnreadCount: p.input(booking).query(({ ctx, input }) =>
    transaction(async s => {
      await resolveBooking(s, ctx.user.id, input.bookingId);
      return {
        count: await count(
          s,
          "SELECT COUNT(*) n FROM messages WHERE bookingId=? AND recipientId=? AND isRead=0",
          [input.bookingId, ctx.user.id]
        ),
      };
    })
  ),
  getTotalUnreadCount: p.query(({ ctx }) =>
    transaction(async s => {
      // No role/admin bypass; count only canonical, real profile participants.
      return {
        count: await count(
          s,
          `SELECT COUNT(*) n FROM messages m JOIN bookings b ON b.id=m.bookingId JOIN artist_profiles a ON a.id=b.artistId JOIN venue_profiles v ON v.id=b.venueId WHERE m.recipientId=? AND m.isRead=0 AND COALESCE(b.bookingSource,'') NOT IN ('client','client_booking') AND (a.userId=? OR v.userId=?) AND ((m.senderId=a.userId AND m.recipientId=v.userId) OR (m.senderId=v.userId AND m.recipientId=a.userId))`,
          [ctx.user.id, ctx.user.id, ctx.user.id]
        ),
      };
    })
  ),
  sendQuickMessage: p
    .input(
      z
        .object({
          artistId: id,
          message: z.string().trim().min(1).max(5000),
          idempotencyKey: key,
        })
        .strict()
    )
    .mutation(async ({ ctx, input }) => {
      const mb = await transaction(s => ensureMailbox(s, ctx.user.id));
      const result = await createRequest(
        ctx.user.id,
        {
          senderMailboxId: mb.id,
          recipient: { profileType: "artist", profileId: input.artistId },
          purpose: "general",
          intro: input.message,
          idempotencyKey: input.idempotencyKey ?? `legacy-${randomUUID()}`,
        },
        ctx.req.ip || ctx.req.socket?.remoteAddress
      );
      // bookingId=0 is a compatibility sentinel, NEVER a persisted booking. New UI
      // must use requestId/state and must not navigate to a booking after this call.
      return { ...result, bookingId: 0, success: true };
    }),
});
