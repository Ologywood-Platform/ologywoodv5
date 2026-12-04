import {
  mysqlTable,
  int,
  bigint,
  varchar,
  text,
  json,
  boolean,
  double,
  uniqueIndex,
  index,
} from "drizzle-orm/mysql-core";

// Messaging timestamps are UTC epoch milliseconds. No legacy table is altered.
const id = () => int("id").autoincrement().primaryKey();
const ms = (name: string) => bigint(name, { mode: "number" });
// Manually migrated, atomically maintained effective-source continuity evidence.
export const messagingEntitlementContinuity = mysqlTable("messaging_entitlement_continuity", {
  userId: int("userId").primaryKey(),
  epoch: varchar("epoch", { length: 64 }).notNull(),
  generation: int("generation").notNull(),
  evidence: json("evidence").notNull(),
});
export const messagingMailboxes = mysqlTable(
  "messaging_mailboxes",
  {
    id: id(),
    ownerUserId: int("ownerUserId").notNull(),
    protectedMode: boolean("protectedMode").default(false).notNull(),
    inquiriesOpen: boolean("inquiriesOpen").default(true).notNull(),
    digest: varchar("digest", { length: 16 }).default("daily").notNull(),
    timezone: varchar("timezone", { length: 100 }).default("UTC").notNull(),
    version: int("version").default(1).notNull(),
    createdAt: ms("createdAt").notNull(),
  },
  t => [uniqueIndex("messaging_mailbox_owner").on(t.ownerUserId)]
);
export const messagingActorState = mysqlTable("messaging_actor_state", {
  userId: int("userId").primaryKey(),
  verifiedObservedAt: ms("verifiedObservedAt"),
  restrictedUntil: ms("restrictedUntil"),
  confirmedEnforcementAt: ms("confirmedEnforcementAt"),
  revision: int("revision").default(1).notNull(),
});
export const messagingLocks = mysqlTable("messaging_locks", {
  principal: varchar("principal", { length: 100 }).primaryKey(),
});
export const messagingLimits = mysqlTable("messaging_limits", {
  principal: varchar("principal", { length: 140 }).primaryKey(),
  tokens: double("tokens").notNull(),
  refilledAt: ms("refilledAt").notNull(),
});
export const messagingAdmissions = mysqlTable(
  "messaging_admissions",
  {
    id: id(),
    principal: varchar("principal", { length: 100 }).notNull(),
    kind: varchar("kind", { length: 20 }).notNull(),
    entityId: int("entityId").notNull(),
    createdAt: ms("createdAt").notNull(),
  },
  t => [
    uniqueIndex("messaging_admission_once").on(t.principal, t.kind, t.entityId),
    index("messaging_admission_window").on(t.principal, t.kind, t.createdAt),
  ]
);
export const messagingEdges = mysqlTable(
  "messaging_edges",
  {
    id: id(),
    senderMailboxId: int("senderMailboxId").notNull(),
    recipientMailboxId: int("recipientMailboxId").notNull(),
    pendingRequestId: int("pendingRequestId"),
    acceptedThreadId: int("acceptedThreadId"),
    cooldownUntil: ms("cooldownUntil"),
  },
  t => [
    uniqueIndex("messaging_edge_pair").on(
      t.senderMailboxId,
      t.recipientMailboxId
    ),
  ]
);
export const messagingActorContacts = mysqlTable(
  "messaging_actor_contacts",
  {
    id: id(),
    actorUserId: int("actorUserId").notNull(),
    recipientMailboxId: int("recipientMailboxId").notNull(),
    cooldownUntil: ms("cooldownUntil"),
  },
  t => [
    uniqueIndex("messaging_actor_contact").on(
      t.actorUserId,
      t.recipientMailboxId
    ),
  ]
);
export const messagingRequests = mysqlTable(
  "messaging_requests",
  {
    id: id(),
    senderMailboxId: int("senderMailboxId").notNull(),
    recipientMailboxId: int("recipientMailboxId").notNull(),
    actorUserId: int("actorUserId").notNull(),
    intro: text("intro").notNull(),
    purpose: varchar("purpose", { length: 16 }).notNull(),
    inquiry: json("inquiry"),
    state: varchar("state", { length: 16 }).default("pending").notNull(),
    visibility: varchar("visibility", { length: 16 })
      .default("normal")
      .notNull(),
    reason: varchar("reason", { length: 64 }),
    version: int("version").default(1).notNull(),
    threadId: int("threadId"),
    createdAt: ms("createdAt").notNull(),
    expiresAt: ms("expiresAt").notNull(),
    decidedAt: ms("decidedAt"),
    decisionActorId: int("decisionActorId"),
    fingerprint: varchar("fingerprint", { length: 64 }).notNull(),
    trigrams: json("trigrams"),
    keyGeneration: varchar("keyGeneration", { length: 32 }).notNull(),
    reputationEligible: boolean("reputationEligible").default(false).notNull(),
    negativeOutcome: boolean("negativeOutcome").default(false).notNull(),
  },
  t => [
    index("messaging_request_inbox").on(
      t.recipientMailboxId,
      t.state,
      t.visibility,
      t.id
    ),
    index("messaging_request_actor").on(t.actorUserId, t.createdAt),
    index("messaging_request_sender").on(t.senderMailboxId, t.createdAt),
  ]
);
export const messagingRiskDecisions = mysqlTable("messaging_risk_decisions", {
  requestId: int("requestId").primaryKey(),
  policyVersion: varchar("policyVersion", { length: 32 }).notNull(),
  score: int("score").notNull(),
  signals: json("signals").notNull(),
  reviewRequired: boolean("reviewRequired").notNull(),
});
export const messagingBlocks = mysqlTable(
  "messaging_blocks",
  {
    id: id(),
    mailboxId: int("mailboxId").notNull(),
    principalType: varchar("principalType", { length: 16 }).notNull(),
    principalId: int("principalId").notNull(),
    createdBy: int("createdBy").notNull(),
    createdAt: ms("createdAt").notNull(),
  },
  t => [
    uniqueIndex("messaging_block_unique").on(
      t.mailboxId,
      t.principalType,
      t.principalId
    ),
  ]
);
export const messagingReports = mysqlTable("messaging_reports", {
  id: id(),
  reporterUserId: int("reporterUserId").notNull(),
  mailboxId: int("mailboxId").notNull(),
  requestId: int("requestId"),
  messageId: int("messageId"),
  reason: varchar("reason", { length: 32 }).notNull(),
  createdAt: ms("createdAt").notNull(),
});
export const messagingThreads = mysqlTable(
  "messaging_threads",
  {
    id: id(),
    kind: varchar("kind", { length: 16 }).notNull(),
    bookingId: int("bookingId"),
    pairKey: varchar("pairKey", { length: 80 }),
    publicSeq: int("publicSeq").default(0).notNull(),
    publicRevision: int("publicRevision").default(0).notNull(),
    lastPublicMessageId: int("lastPublicMessageId"),
    lastPublicAt: ms("lastPublicAt"),
    createdAt: ms("createdAt").notNull(),
  },
  t => [
    uniqueIndex("messaging_thread_booking").on(t.bookingId),
    uniqueIndex("messaging_thread_pair").on(t.pairKey),
    index("messaging_thread_order").on(t.lastPublicAt, t.id),
  ]
);
export const messagingSides = mysqlTable(
  "messaging_sides",
  {
    id: id(),
    threadId: int("threadId").notNull(),
    mailboxId: int("mailboxId").notNull(),
  },
  t => [
    uniqueIndex("messaging_side_pair").on(t.threadId, t.mailboxId),
    index("messaging_side_mailbox").on(t.mailboxId, t.threadId),
  ]
);
export const messagingMessages = mysqlTable(
  "messaging_messages",
  {
    id: id(),
    threadId: int("threadId").notNull(),
    fromSideId: int("fromSideId").notNull(),
    actorUserId: int("actorUserId").notNull(),
    publicSeq: int("publicSeq").notNull(),
    kind: varchar("kind", { length: 20 }).notNull(),
    body: text("body").notNull(),
    approvedMetadata: json("approvedMetadata"),
    legacyMessageId: int("legacyMessageId"),
    introRequestId: int("introRequestId"),
    createdAt: ms("createdAt").notNull(),
  },
  t => [
    uniqueIndex("messaging_message_sequence").on(t.threadId, t.publicSeq),
    uniqueIndex("messaging_message_legacy").on(t.legacyMessageId),
    uniqueIndex("messaging_message_intro").on(t.introRequestId),
  ]
);
export const messagingReads = mysqlTable(
  "messaging_reads",
  {
    id: id(),
    sideId: int("sideId").notNull(),
    userId: int("userId").notNull(),
    throughSeq: int("throughSeq").default(0).notNull(),
    archived: boolean("archived").default(false).notNull(),
    muted: boolean("muted").default(false).notNull(),
  },
  t => [uniqueIndex("messaging_read_side_user").on(t.sideId, t.userId)]
);
export const messagingWorkspaces = mysqlTable(
  "messaging_workspaces",
  {
    id: id(),
    ownerUserId: int("ownerUserId").notNull(),
    name: varchar("name", { length: 120 }).notNull(),
    authRevision: int("authRevision").default(1).notNull(),
    entitlementKey: varchar("entitlementKey", { length: 64 }).notNull(),
    createdAt: ms("createdAt").notNull(),
  },
  t => [uniqueIndex("messaging_workspace_owner").on(t.ownerUserId)]
);
export const messagingMembers = mysqlTable(
  "messaging_members",
  {
    id: id(),
    workspaceId: int("workspaceId").notNull(),
    userId: int("userId").notNull(),
    role: varchar("role", { length: 16 }).notNull(),
    status: varchar("status", { length: 16 }).default("active").notNull(),
    revision: int("revision").default(1).notNull(),
    createdAt: ms("createdAt").notNull(),
  },
  t => [
    uniqueIndex("messaging_member_user").on(t.workspaceId, t.userId),
    index("messaging_member_inbox").on(t.userId, t.status),
  ]
);
export const messagingInvitations = mysqlTable(
  "messaging_invitations",
  {
    id: id(),
    workspaceId: int("workspaceId").notNull(),
    inviterUserId: int("inviterUserId").notNull(),
    email: varchar("email", { length: 320 }).notNull(),
    tokenHash: varchar("tokenHash", { length: 64 }).notNull(),
    role: varchar("role", { length: 16 }).notNull(),
    status: varchar("status", { length: 16 }).default("pending").notNull(),
    expiresAt: ms("expiresAt").notNull(),
    createdAt: ms("createdAt").notNull(),
    acceptedAt: ms("acceptedAt"),
  },
  t => [
    uniqueIndex("messaging_invite_token").on(t.tokenHash),
    index("messaging_invite_capacity").on(t.workspaceId, t.status, t.expiresAt),
  ]
);
export const messagingScopes = mysqlTable(
  "messaging_scopes",
  {
    id: id(),
    sideId: int("sideId").notNull(),
    workspaceId: int("workspaceId").notNull(),
    visibleFromSeq: int("visibleFromSeq").notNull(),
    noteSeq: int("noteSeq").default(0).notNull(),
    privateRevision: int("privateRevision").default(0).notNull(),
    version: int("version").default(1).notNull(),
    assigneeMemberId: int("assigneeMemberId"),
    assignmentVersion: int("assignmentVersion").default(1).notNull(),
  },
  t => [
    uniqueIndex("messaging_scope_side").on(t.sideId),
    index("messaging_scope_workspace").on(t.workspaceId, t.sideId),
  ]
);
export const messagingGrants = mysqlTable(
  "messaging_grants",
  {
    id: id(),
    scopeId: int("scopeId").notNull(),
    memberId: int("memberId").notNull(),
    visibleFromSeq: int("visibleFromSeq").notNull(),
    canRead: boolean("canRead").notNull(),
    canSend: boolean("canSend").notNull(),
    canAssign: boolean("canAssign").notNull(),
    canNote: boolean("canNote").notNull(),
    active: boolean("active").default(true).notNull(),
    version: int("version").default(1).notNull(),
  },
  t => [uniqueIndex("messaging_grant_member").on(t.scopeId, t.memberId)]
);
export const messagingNotes = mysqlTable(
  "messaging_notes",
  {
    id: id(),
    scopeId: int("scopeId").notNull(),
    authorUserId: int("authorUserId").notNull(),
    noteSeq: int("noteSeq").notNull(),
    body: text("body").notNull(),
    version: int("version").default(1).notNull(),
    createdAt: ms("createdAt").notNull(),
    editedAt: ms("editedAt"),
    deletedAt: ms("deletedAt"),
  },
  t => [uniqueIndex("messaging_note_sequence").on(t.scopeId, t.noteSeq)]
);
export const messagingNoteRevisions = mysqlTable(
  "messaging_note_revisions",
  {
    id: id(),
    noteId: int("noteId").notNull(),
    version: int("version").notNull(),
    body: text("body").notNull(),
    editorUserId: int("editorUserId").notNull(),
    reason: varchar("reason", { length: 100 }).notNull(),
    createdAt: ms("createdAt").notNull(),
  },
  t => [uniqueIndex("messaging_note_revision").on(t.noteId, t.version)]
);
export const messagingNoteReads = mysqlTable(
  "messaging_note_reads",
  {
    id: id(),
    scopeId: int("scopeId").notNull(),
    userId: int("userId").notNull(),
    throughSeq: int("throughSeq").default(0).notNull(),
  },
  t => [uniqueIndex("messaging_note_read").on(t.scopeId, t.userId)]
);
export const messagingOperations = mysqlTable(
  "messaging_operations",
  {
    id: id(),
    actorUserId: int("actorUserId").notNull(),
    operation: varchar("operation", { length: 64 }).notNull(),
    key: varchar("key", { length: 100 }).notNull(),
    payloadHash: varchar("payloadHash", { length: 64 }).notNull(),
    result: json("result").notNull(),
    authorization: json("authorization").notNull(),
    createdAt: ms("createdAt").notNull(),
  },
  t => [
    uniqueIndex("messaging_operation_key").on(
      t.actorUserId,
      t.operation,
      t.key
    ),
  ]
);
export const messagingEvents = mysqlTable(
  "messaging_events",
  {
    id: id(),
    stream: varchar("stream", { length: 100 }).notNull(),
    streamSeq: int("streamSeq").notNull(),
    kind: varchar("kind", { length: 32 }).notNull(),
    entityId: int("entityId").notNull(),
    entityVersion: int("entityVersion").notNull(),
    createdAt: ms("createdAt").notNull(),
  },
  t => [uniqueIndex("messaging_event_sequence").on(t.stream, t.streamSeq)]
);
export const messagingAudit = mysqlTable("messaging_audit", {
  id: id(),
  actorUserId: int("actorUserId").notNull(),
  action: varchar("action", { length: 64 }).notNull(),
  workspaceId: int("workspaceId"),
  scopeId: int("scopeId"),
  entityId: int("entityId"),
  createdAt: ms("createdAt").notNull(),
});
export const messagingOnboarding = mysqlTable(
  "messaging_onboarding",
  {
    id: id(),
    userId: int("userId").notNull(),
    workspaceId: int("workspaceId").default(0).notNull(),
    onboardingVersion: int("onboardingVersion").notNull(),
    step: varchar("step", { length: 32 }).notNull(),
    action: varchar("action", { length: 16 }).notNull(),
    updatedAt: ms("updatedAt").notNull(),
  },
  t => [
    uniqueIndex("messaging_onboarding_identity").on(
      t.userId,
      t.workspaceId,
      t.onboardingVersion
    ),
  ]
);
export const messagingTools = mysqlTable(
  "messaging_tools",
  {
    id: id(),
    userId: int("userId").notNull(),
    kind: varchar("kind", { length: 20 }).notNull(),
    sideId: int("sideId"),
    title: varchar("title", { length: 100 }).notNull(),
    body: text("body"),
    dueAt: ms("dueAt"),
    done: boolean("done").default(false).notNull(),
    version: int("version").default(1).notNull(),
  },
  t => [index("messaging_tools_owner").on(t.userId, t.kind, t.id)]
);
