import { z } from "zod";
import { protectedProcedure, router } from "../_core/trpc";
import { transaction, type Sql } from "../messaging/store";
import * as requests from "../messaging/requests";
import * as threads from "../messaging/threads";
import * as workspaces from "../messaging/workspaces";
import * as notes from "../messaging/notes";
import * as tools from "../messaging/tools";
import * as events from "../messaging/events";
import { syncBookingInbox, threadContext } from "../messaging/inbox";
import { refreshActorWorkspaces } from "../messaging/auth";
async function authorizedTransaction<T>(
  userId: number,
  work: (s: Sql) => Promise<T>
) {
  await transaction(s => refreshActorWorkspaces(s, userId));
  return transaction(work);
}
const id = z.number().int().safe().positive();
const version = z.number().int().min(0);
const key = z
  .string()
  .min(8)
  .max(100)
  .regex(/^[a-zA-Z0-9:_-]+$/);
const paging = {
  cursor: id.optional(),
  limit: z.number().int().min(1).max(100).default(30),
};
const side = { threadId: id, sideId: id, workspaceId: id.optional() };
const scope = { workspaceId: id, scopeId: id };
const recipient = z.union([
  z
    .object({ profileType: z.enum(["artist", "venue"]), profileId: id })
    .strict(),
  z.object({ mailboxId: id }).strict(),
]);
const body = z.string().min(1).max(20000);
// Prevent any intermediate HTTP/proxy caching, including tRPC batches.
const p = protectedProcedure.use(({ ctx, next }) => {
  ctx.res.setHeader?.("Cache-Control", "private, no-store");
  ctx.res.setHeader?.("Pragma", "no-cache");
  return next();
});
export const messagingRouter = router({
  resolveRecipient: p
    .input(recipient)
    .query(({ ctx, input }) =>
      authorizedTransaction(ctx.user.id, s =>
        requests.resolveRecipient(s, ctx.user.id, input)
      )
    ),
  operationStatus: p
    .input(
      z
        .object({
          operation: z.enum([
            "request.create",
            "request.decide",
            "request.cancel",
            "message.send",
            "rider.share",
            "workspace.create",
            "workspace.invite",
            "workspace.revokeInvite",
            "workspace.acceptInvite",
            "workspace.memberChange",
            "workspace.shareThread",
            "workspace.setGrant",
            "assignment.set",
            "note.create",
            "note.edit",
            "note.delete",
            "settings.update",
            "onboarding.save",
            "tool.save",
            "tool.delete",
            "safety.block",
            "safety.report",
          ]),
          idempotencyKey: key,
        })
        .strict()
    )
    .query(({ ctx, input }) =>
      authorizedTransaction(ctx.user.id, s =>
        events.operationStatus(s, ctx.user.id, input)
      )
    ),
  snapshot: p
    .input(z.object({ ...side, scopeId: id.optional() }).strict())
    .query(({ ctx, input }) =>
      authorizedTransaction(ctx.user.id, s =>
        events.snapshot(s, ctx.user.id, input)
      )
    ),
  requests: router({
    create: p
      .input(
        z
          .object({
            senderMailboxId: id,
            recipient,
            purpose: z.enum(["general", "booking"]),
            intro: body,
            inquiry: z
              .object({
                eventDate: z
                  .string()
                  .regex(/^\d{4}-\d{2}-\d{2}$/)
                  .optional(),
                dateFlexible: z.boolean().optional(),
                location: z.string().max(200).optional(),
                description: z.string().max(1000).optional(),
                budget: z
                  .string()
                  .regex(/^\d{1,8}(\.\d{1,2})?$/)
                  .optional(),
                currency: z
                  .string()
                  .regex(/^[A-Z]{3}$/)
                  .optional(),
              })
              .strict()
              .optional(),
            idempotencyKey: key,
          })
          .strict()
      )
      .mutation(({ ctx, input }) =>
        requests.createRequest(
          ctx.user.id,
          input,
          ctx.req.ip || ctx.req.socket?.remoteAddress
        )
      ),
    list: p
      .input(
        z
          .object({
            mailboxId: id,
            direction: z.enum(["incoming", "outgoing"]).default("incoming"),
            visibility: z.enum(["normal", "hidden"]).default("normal"),
            state: z
              .enum(["pending", "accepted", "declined", "cancelled", "expired"])
              .default("pending"),
            ...paging,
          })
          .strict()
      )
      .query(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          requests.requestsList(s, ctx.user.id, input)
        )
      ),
    decide: p
      .input(
        z
          .object({
            requestId: id,
            action: z.enum(["accept", "decline", "hide", "restore", "block"]),
            expectedVersion: version,
            idempotencyKey: key,
          })
          .strict()
      )
      .mutation(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          requests.decide(s, ctx.user.id, input)
        )
      ),
    cancel: p
      .input(
        z
          .object({
            requestId: id,
            expectedVersion: version,
            idempotencyKey: key,
          })
          .strict()
      )
      .mutation(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          requests.cancel(s, ctx.user.id, input)
        )
      ),
  }),
  threads: router({
    syncBookingInbox: p
      .input(z.object(paging).strict())
      .mutation(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          syncBookingInbox(s, ctx.user.id, input)
        )
      ),
    list: p
      .input(
        z
          .object({
            mailboxId: id.optional(),
            workspaceId: id.optional(),
            ...paging,
          })
          .strict()
      )
      .query(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          threads.threadList(s, ctx.user.id, input)
        )
      ),
    get: p
      .input(z.object(side).strict())
      .query(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          threadContext(s, ctx.user.id, input)
        )
      ),
    resolveBooking: p
      .input(z.object({ bookingId: id }).strict())
      .mutation(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          threads.resolveBooking(s, ctx.user.id, input.bookingId)
        )
      ),
  }),
  messages: router({
    list: p
      .input(z.object({ ...side, ...paging }).strict())
      .query(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          threads.messagesList(s, ctx.user.id, input)
        )
      ),
    send: p
      .input(z.object({ ...side, text: body, idempotencyKey: key }).strict())
      .mutation(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          threads.send(s, ctx.user.id, input)
        )
      ),
    shareRider: p
      .input(
        z.object({ ...side, riderTemplateId: id, idempotencyKey: key }).strict()
      )
      .mutation(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          threads.shareRider(s, ctx.user.id, input)
        )
      ),
    search: p
      .input(
        z
          .object({
            ...side,
            query: z.string().trim().min(1).max(100),
            ...paging,
          })
          .strict()
      )
      .query(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          threads.search(s, ctx.user.id, input)
        )
      ),
  }),
  read: router({
    mark: p
      .input(z.object({ ...side, throughPublicSeq: version }).strict())
      .mutation(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          threads.markRead(s, ctx.user.id, input)
        )
      ),
  }),
  safety: router({
    block: p
      .input(
        z
          .object({
            mailboxId: id,
            principalType: z.enum(["actor", "mailbox"]),
            principalId: id,
            blocked: z.boolean(),
            idempotencyKey: key,
          })
          .strict()
      )
      .mutation(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          requests.block(s, ctx.user.id, input)
        )
      ),
    report: p
      .input(
        z
          .object({
            mailboxId: id,
            requestId: id.optional(),
            messageId: id.optional(),
            reason: z.enum(["spam", "harassment", "other"]),
            idempotencyKey: key,
          })
          .strict()
          .refine(
            x => !!x.requestId !== !!x.messageId,
            "Choose exactly one delivered item"
          )
      )
      .mutation(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          requests.report(s, ctx.user.id, input)
        )
      ),
  }),
  workspace: router({
    list: p.query(({ ctx }) =>
      authorizedTransaction(ctx.user.id, s =>
        workspaces.listWorkspaces(s, ctx.user.id)
      )
    ),
    create: p
      .input(
        z
          .object({
            name: z.string().trim().min(1).max(120),
            idempotencyKey: key,
          })
          .strict()
      )
      .mutation(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          workspaces.createWorkspace(s, ctx.user.id, input)
        )
      ),
    invite: p
      .input(
        z
          .object({
            workspaceId: id,
            email: z.string().email().max(320),
            role: z.enum(["manager", "agent"]),
            idempotencyKey: key,
          })
          .strict()
      )
      .mutation(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          workspaces.invite(s, ctx.user.id, input)
        )
      ),
    copyInviteLink: p
      .input(z.object({ workspaceId: id, invitationId: id }).strict())
      .mutation(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          workspaces.copyInvitation(s, ctx.user.id, input)
        )
      ),
    invitations: p
      .input(z.object({ workspaceId: id }).strict())
      .query(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          workspaces.invitationList(s, ctx.user.id, input)
        )
      ),
    revokeInvite: p
      .input(
        z
          .object({ workspaceId: id, invitationId: id, idempotencyKey: key })
          .strict()
      )
      .mutation(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          workspaces.revokeInvitation(s, ctx.user.id, input)
        )
      ),
    previewInvite: p
      .input(
        z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).strict()
      )
      .query(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          workspaces.previewInvite(s, ctx.user.id, input)
        )
      ),
    acceptInvite: p
      .input(
        z
          .object({
            token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
            idempotencyKey: key,
          })
          .strict()
      )
      .mutation(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          workspaces.acceptInvite(s, ctx.user.id, input)
        )
      ),
    members: router({
      list: p
        .input(z.object({ workspaceId: id }).strict())
        .query(({ ctx, input }) =>
          authorizedTransaction(ctx.user.id, s =>
            workspaces.membersList(s, ctx.user.id, input)
          )
        ),
      change: p
        .input(
          z
            .object({
              workspaceId: id,
              memberId: id,
              expectedVersion: version,
              action: z.enum(["remove", "reactivate"]),
              idempotencyKey: key,
            })
            .strict()
        )
        .mutation(({ ctx, input }) =>
          authorizedTransaction(ctx.user.id, s =>
            workspaces.memberChange(s, ctx.user.id, input)
          )
        ),
    }),
    shareThread: p
      .input(
        z
          .object({
            workspaceId: id,
            threadId: id,
            sideId: id,
            visibleFromPublicSeq: id,
            confirmHistorySharing: z.boolean(),
            idempotencyKey: key,
          })
          .strict()
      )
      .mutation(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          workspaces.shareThread(s, ctx.user.id, input)
        )
      ),
    grants: router({
      get: p
        .input(z.object(scope).strict())
        .query(({ ctx, input }) =>
          authorizedTransaction(ctx.user.id, s =>
            workspaces.grantsGet(s, ctx.user.id, input)
          )
        ),
    }),
    setGrant: p
      .input(
        z
          .object({
            ...scope,
            memberId: id,
            visibleFromPublicSeq: id,
            confirmHistorySharing: z.boolean(),
            canRead: z.boolean(),
            canSend: z.boolean(),
            canNote: z.boolean(),
            canAssign: z.boolean(),
            active: z.boolean(),
            expectedVersion: version,
            idempotencyKey: key,
          })
          .strict()
      )
      .mutation(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          workspaces.setGrant(s, ctx.user.id, input)
        )
      ),
  }),
  assignments: router({
    get: p
      .input(z.object(scope).strict())
      .query(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          workspaces.assignmentGet(s, ctx.user.id, input)
        )
      ),
    set: p
      .input(
        z
          .object({
            ...scope,
            assigneeMemberId: id.nullable(),
            expectedVersion: version,
            idempotencyKey: key,
          })
          .strict()
      )
      .mutation(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          workspaces.assignmentSet(s, ctx.user.id, input)
        )
      ),
  }),
  notes: router({
    list: p
      .input(z.object({ ...scope, ...paging }).strict())
      .query(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          notes.listNotes(s, ctx.user.id, input)
        )
      ),
    create: p
      .input(z.object({ ...scope, body, idempotencyKey: key }).strict())
      .mutation(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          notes.createNote(s, ctx.user.id, input)
        )
      ),
    edit: p
      .input(
        z
          .object({
            ...scope,
            noteId: id,
            body,
            expectedVersion: version,
            idempotencyKey: key,
          })
          .strict()
      )
      .mutation(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          notes.changeNote(s, ctx.user.id, input, false)
        )
      ),
    delete: p
      .input(
        z
          .object({
            ...scope,
            noteId: id,
            reason: z.string().trim().min(1).max(100),
            expectedVersion: version,
            idempotencyKey: key,
          })
          .strict()
      )
      .mutation(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          notes.changeNote(s, ctx.user.id, input, true)
        )
      ),
    markRead: p
      .input(z.object({ ...scope, throughNoteSeq: version }).strict())
      .mutation(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          notes.markNotesRead(s, ctx.user.id, input)
        )
      ),
  }),
  events: router({
    poll: p
      .input(
        z
          .object({
            ...side,
            scopeId: id.optional(),
            channel: z.enum(["public", "private"]),
            cursor: z.string().max(3000).optional(),
            limit: z.number().int().min(1).max(100).default(100),
          })
          .strict()
      )
      .query(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          events.eventPoll(s, ctx.user.id, input)
        )
      ),
  }),
  settings: router({
    get: p.query(({ ctx }) =>
      authorizedTransaction(ctx.user.id, s => tools.settingsGet(s, ctx.user.id))
    ),
    update: p
      .input(
        z
          .object({
            mailboxId: id,
            protectedMode: z.boolean(),
            inquiriesOpen: z.boolean(),
            requestDigest: z.enum(["daily", "never"]),
            timezone: z.string().max(100),
            expectedVersion: version,
            idempotencyKey: key,
          })
          .strict()
      )
      .mutation(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          tools.settingsUpdate(s, ctx.user.id, input)
        )
      ),
  }),
  onboarding: router({
    get: p
      .input(
        z.object({ onboardingVersion: id, workspaceId: id.optional() }).strict()
      )
      .query(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          tools.onboardingGet(s, ctx.user.id, input)
        )
      ),
    saveProgress: p
      .input(
        z
          .object({
            onboardingVersion: id,
            workspaceId: id.optional(),
            step: z.enum([
              "intro",
              "requests",
              "notifications",
              "saved_reply",
              "workspace",
              "invite",
              "assignment",
              "notes",
              "complete",
            ]),
            action: z.enum(["viewed", "completed", "skipped", "dismissed"]),
            idempotencyKey: key,
          })
          .strict()
      )
      .mutation(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          tools.onboardingSave(s, ctx.user.id, input)
        )
      ),
  }),
  tools: router({
    list: p
      .input(
        z
          .object({
            kind: z.enum(["saved_reply", "label", "reminder"]),
            ...paging,
          })
          .strict()
      )
      .query(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          tools.toolsList(s, ctx.user.id, input)
        )
      ),
    save: p
      .input(
        z
          .object({
            id: id.optional(),
            kind: z.enum(["saved_reply", "label", "reminder"]),
            threadId: id.optional(),
            sideId: id.optional(),
            title: z.string().trim().min(1).max(100),
            body: body.optional(),
            dueAt: id.optional(),
            done: z.boolean().default(false),
            expectedVersion: version,
            idempotencyKey: key,
          })
          .strict()
      )
      .mutation(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          tools.toolSave(s, ctx.user.id, input)
        )
      ),
    delete: p
      .input(
        z.object({ id, expectedVersion: version, idempotencyKey: key }).strict()
      )
      .mutation(({ ctx, input }) =>
        authorizedTransaction(ctx.user.id, s =>
          tools.toolDelete(s, ctx.user.id, input)
        )
      ),
    metrics: p.query(({ ctx }) =>
      authorizedTransaction(ctx.user.id, s => tools.metrics(s, ctx.user.id))
    ),
  }),
});
