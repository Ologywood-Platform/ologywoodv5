-- ADDITIVE MESSAGING FOUNDATION. APPLIED/VERIFIED IN TiDB AND RUNTIME RDS 2026-12-04.
-- Do not replay in either provisioned database. Generated offline and reviewed.
-- Managed SQL installed TiDB; a separately reviewed CREATE-only installer installed
-- runtime AWS RDS. No legacy rows changed. No foreign keys: service validates references under a DB mutex.
-- This file is deliberately outside the historical drizzle migration journal.
-- MySQL 8 / TiDB: ordinary CREATE TABLE/INDEX, nullable UNIQUE (no partial indexes).
-- DDL is not transactionally rollbackable: inspect information_schema on retry.
CREATE TABLE `messaging_actor_contacts` (
	`id` int AUTO_INCREMENT NOT NULL,
	`actorUserId` int NOT NULL,
	`recipientMailboxId` int NOT NULL,
	`cooldownUntil` bigint,
	CONSTRAINT `messaging_actor_contacts_id` PRIMARY KEY(`id`),
	CONSTRAINT `messaging_actor_contact` UNIQUE(`actorUserId`,`recipientMailboxId`)
);
--> statement-breakpoint
CREATE TABLE `messaging_actor_state` (
	`userId` int NOT NULL,
	`verifiedObservedAt` bigint,
	`restrictedUntil` bigint,
	`confirmedEnforcementAt` bigint,
	`revision` int NOT NULL DEFAULT 1,
	CONSTRAINT `messaging_actor_state_userId` PRIMARY KEY(`userId`)
);
--> statement-breakpoint
CREATE TABLE `messaging_admissions` (
	`id` int AUTO_INCREMENT NOT NULL,
	`principal` varchar(100) NOT NULL,
	`kind` varchar(20) NOT NULL,
	`entityId` int NOT NULL,
	`createdAt` bigint NOT NULL,
	CONSTRAINT `messaging_admissions_id` PRIMARY KEY(`id`),
	CONSTRAINT `messaging_admission_once` UNIQUE(`principal`,`kind`,`entityId`)
);
--> statement-breakpoint
CREATE TABLE `messaging_audit` (
	`id` int AUTO_INCREMENT NOT NULL,
	`actorUserId` int NOT NULL,
	`action` varchar(64) NOT NULL,
	`workspaceId` int,
	`scopeId` int,
	`entityId` int,
	`createdAt` bigint NOT NULL,
	CONSTRAINT `messaging_audit_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `messaging_blocks` (
	`id` int AUTO_INCREMENT NOT NULL,
	`mailboxId` int NOT NULL,
	`principalType` varchar(16) NOT NULL,
	`principalId` int NOT NULL,
	`createdBy` int NOT NULL,
	`createdAt` bigint NOT NULL,
	CONSTRAINT `messaging_blocks_id` PRIMARY KEY(`id`),
	CONSTRAINT `messaging_block_unique` UNIQUE(`mailboxId`,`principalType`,`principalId`)
);
--> statement-breakpoint
CREATE TABLE `messaging_edges` (
	`id` int AUTO_INCREMENT NOT NULL,
	`senderMailboxId` int NOT NULL,
	`recipientMailboxId` int NOT NULL,
	`pendingRequestId` int,
	`acceptedThreadId` int,
	`cooldownUntil` bigint,
	CONSTRAINT `messaging_edges_id` PRIMARY KEY(`id`),
	CONSTRAINT `messaging_edge_pair` UNIQUE(`senderMailboxId`,`recipientMailboxId`)
);
--> statement-breakpoint
CREATE TABLE `messaging_events` (
	`id` int AUTO_INCREMENT NOT NULL,
	`stream` varchar(100) NOT NULL,
	`streamSeq` int NOT NULL,
	`kind` varchar(32) NOT NULL,
	`entityId` int NOT NULL,
	`entityVersion` int NOT NULL,
	`createdAt` bigint NOT NULL,
	CONSTRAINT `messaging_events_id` PRIMARY KEY(`id`),
	CONSTRAINT `messaging_event_sequence` UNIQUE(`stream`,`streamSeq`)
);
--> statement-breakpoint
CREATE TABLE `messaging_grants` (
	`id` int AUTO_INCREMENT NOT NULL,
	`scopeId` int NOT NULL,
	`memberId` int NOT NULL,
	`visibleFromSeq` int NOT NULL,
	`canRead` boolean NOT NULL,
	`canSend` boolean NOT NULL,
	`canAssign` boolean NOT NULL,
	`canNote` boolean NOT NULL,
	`active` boolean NOT NULL DEFAULT true,
	`version` int NOT NULL DEFAULT 1,
	CONSTRAINT `messaging_grants_id` PRIMARY KEY(`id`),
	CONSTRAINT `messaging_grant_member` UNIQUE(`scopeId`,`memberId`)
);
--> statement-breakpoint
CREATE TABLE `messaging_invitations` (
	`id` int AUTO_INCREMENT NOT NULL,
	`workspaceId` int NOT NULL,
	`inviterUserId` int NOT NULL,
	`email` varchar(320) NOT NULL,
	`tokenHash` varchar(64) NOT NULL,
	`role` varchar(16) NOT NULL,
	`status` varchar(16) NOT NULL DEFAULT 'pending',
	`expiresAt` bigint NOT NULL,
	`createdAt` bigint NOT NULL,
	`acceptedAt` bigint,
	CONSTRAINT `messaging_invitations_id` PRIMARY KEY(`id`),
	CONSTRAINT `messaging_invite_token` UNIQUE(`tokenHash`)
);
--> statement-breakpoint
CREATE TABLE `messaging_limits` (
	`principal` varchar(140) NOT NULL,
	`tokens` double NOT NULL,
	`refilledAt` bigint NOT NULL,
	CONSTRAINT `messaging_limits_principal` PRIMARY KEY(`principal`)
);
--> statement-breakpoint
CREATE TABLE `messaging_locks` (
	`principal` varchar(100) NOT NULL,
	CONSTRAINT `messaging_locks_principal` PRIMARY KEY(`principal`)
);
--> statement-breakpoint
CREATE TABLE `messaging_mailboxes` (
	`id` int AUTO_INCREMENT NOT NULL,
	`ownerUserId` int NOT NULL,
	`protectedMode` boolean NOT NULL DEFAULT false,
	`inquiriesOpen` boolean NOT NULL DEFAULT true,
	`digest` varchar(16) NOT NULL DEFAULT 'daily',
	`timezone` varchar(100) NOT NULL DEFAULT 'UTC',
	`version` int NOT NULL DEFAULT 1,
	`createdAt` bigint NOT NULL,
	CONSTRAINT `messaging_mailboxes_id` PRIMARY KEY(`id`),
	CONSTRAINT `messaging_mailbox_owner` UNIQUE(`ownerUserId`)
);
--> statement-breakpoint
CREATE TABLE `messaging_members` (
	`id` int AUTO_INCREMENT NOT NULL,
	`workspaceId` int NOT NULL,
	`userId` int NOT NULL,
	`role` varchar(16) NOT NULL,
	`status` varchar(16) NOT NULL DEFAULT 'active',
	`revision` int NOT NULL DEFAULT 1,
	`createdAt` bigint NOT NULL,
	CONSTRAINT `messaging_members_id` PRIMARY KEY(`id`),
	CONSTRAINT `messaging_member_user` UNIQUE(`workspaceId`,`userId`)
);
--> statement-breakpoint
CREATE TABLE `messaging_messages` (
	`id` int AUTO_INCREMENT NOT NULL,
	`threadId` int NOT NULL,
	`fromSideId` int NOT NULL,
	`actorUserId` int NOT NULL,
	`publicSeq` int NOT NULL,
	`kind` varchar(20) NOT NULL,
	`body` text NOT NULL,
	`approvedMetadata` json,
	`legacyMessageId` int,
	`introRequestId` int,
	`createdAt` bigint NOT NULL,
	CONSTRAINT `messaging_messages_id` PRIMARY KEY(`id`),
	CONSTRAINT `messaging_message_sequence` UNIQUE(`threadId`,`publicSeq`),
	CONSTRAINT `messaging_message_legacy` UNIQUE(`legacyMessageId`),
	CONSTRAINT `messaging_message_intro` UNIQUE(`introRequestId`)
);
--> statement-breakpoint
CREATE TABLE `messaging_note_reads` (
	`id` int AUTO_INCREMENT NOT NULL,
	`scopeId` int NOT NULL,
	`userId` int NOT NULL,
	`throughSeq` int NOT NULL DEFAULT 0,
	CONSTRAINT `messaging_note_reads_id` PRIMARY KEY(`id`),
	CONSTRAINT `messaging_note_read` UNIQUE(`scopeId`,`userId`)
);
--> statement-breakpoint
CREATE TABLE `messaging_note_revisions` (
	`id` int AUTO_INCREMENT NOT NULL,
	`noteId` int NOT NULL,
	`version` int NOT NULL,
	`body` text NOT NULL,
	`editorUserId` int NOT NULL,
	`reason` varchar(100) NOT NULL,
	`createdAt` bigint NOT NULL,
	CONSTRAINT `messaging_note_revisions_id` PRIMARY KEY(`id`),
	CONSTRAINT `messaging_note_revision` UNIQUE(`noteId`,`version`)
);
--> statement-breakpoint
CREATE TABLE `messaging_notes` (
	`id` int AUTO_INCREMENT NOT NULL,
	`scopeId` int NOT NULL,
	`authorUserId` int NOT NULL,
	`noteSeq` int NOT NULL,
	`body` text NOT NULL,
	`version` int NOT NULL DEFAULT 1,
	`createdAt` bigint NOT NULL,
	`editedAt` bigint,
	`deletedAt` bigint,
	CONSTRAINT `messaging_notes_id` PRIMARY KEY(`id`),
	CONSTRAINT `messaging_note_sequence` UNIQUE(`scopeId`,`noteSeq`)
);
--> statement-breakpoint
CREATE TABLE `messaging_onboarding` (
	`id` int AUTO_INCREMENT NOT NULL,
	`userId` int NOT NULL,
	`workspaceId` int NOT NULL DEFAULT 0,
	`onboardingVersion` int NOT NULL,
	`step` varchar(32) NOT NULL,
	`action` varchar(16) NOT NULL,
	`updatedAt` bigint NOT NULL,
	CONSTRAINT `messaging_onboarding_id` PRIMARY KEY(`id`),
	CONSTRAINT `messaging_onboarding_identity` UNIQUE(`userId`,`workspaceId`,`onboardingVersion`)
);
--> statement-breakpoint
CREATE TABLE `messaging_operations` (
	`id` int AUTO_INCREMENT NOT NULL,
	`actorUserId` int NOT NULL,
	`operation` varchar(64) NOT NULL,
	`key` varchar(100) NOT NULL,
	`payloadHash` varchar(64) NOT NULL,
	`result` json NOT NULL,
	`authorization` json NOT NULL,
	`createdAt` bigint NOT NULL,
	CONSTRAINT `messaging_operations_id` PRIMARY KEY(`id`),
	CONSTRAINT `messaging_operation_key` UNIQUE(`actorUserId`,`operation`,`key`)
);
--> statement-breakpoint
CREATE TABLE `messaging_reads` (
	`id` int AUTO_INCREMENT NOT NULL,
	`sideId` int NOT NULL,
	`userId` int NOT NULL,
	`throughSeq` int NOT NULL DEFAULT 0,
	`archived` boolean NOT NULL DEFAULT false,
	`muted` boolean NOT NULL DEFAULT false,
	CONSTRAINT `messaging_reads_id` PRIMARY KEY(`id`),
	CONSTRAINT `messaging_read_side_user` UNIQUE(`sideId`,`userId`)
);
--> statement-breakpoint
CREATE TABLE `messaging_reports` (
	`id` int AUTO_INCREMENT NOT NULL,
	`reporterUserId` int NOT NULL,
	`mailboxId` int NOT NULL,
	`requestId` int,
	`messageId` int,
	`reason` varchar(32) NOT NULL,
	`createdAt` bigint NOT NULL,
	CONSTRAINT `messaging_reports_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `messaging_requests` (
	`id` int AUTO_INCREMENT NOT NULL,
	`senderMailboxId` int NOT NULL,
	`recipientMailboxId` int NOT NULL,
	`actorUserId` int NOT NULL,
	`intro` text NOT NULL,
	`purpose` varchar(16) NOT NULL,
	`inquiry` json,
	`state` varchar(16) NOT NULL DEFAULT 'pending',
	`visibility` varchar(16) NOT NULL DEFAULT 'normal',
	`reason` varchar(64),
	`version` int NOT NULL DEFAULT 1,
	`threadId` int,
	`createdAt` bigint NOT NULL,
	`expiresAt` bigint NOT NULL,
	`decidedAt` bigint,
	`decisionActorId` int,
	`fingerprint` varchar(64) NOT NULL,
	`trigrams` json,
	`keyGeneration` varchar(32) NOT NULL,
	`reputationEligible` boolean NOT NULL DEFAULT false,
	`negativeOutcome` boolean NOT NULL DEFAULT false,
	CONSTRAINT `messaging_requests_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `messaging_risk_decisions` (
	`requestId` int NOT NULL,
	`policyVersion` varchar(32) NOT NULL,
	`score` int NOT NULL,
	`signals` json NOT NULL,
	`reviewRequired` boolean NOT NULL,
	CONSTRAINT `messaging_risk_decisions_requestId` PRIMARY KEY(`requestId`)
);
--> statement-breakpoint
CREATE TABLE `messaging_scopes` (
	`id` int AUTO_INCREMENT NOT NULL,
	`sideId` int NOT NULL,
	`workspaceId` int NOT NULL,
	`visibleFromSeq` int NOT NULL,
	`noteSeq` int NOT NULL DEFAULT 0,
	`privateRevision` int NOT NULL DEFAULT 0,
	`version` int NOT NULL DEFAULT 1,
	`assigneeMemberId` int,
	`assignmentVersion` int NOT NULL DEFAULT 1,
	CONSTRAINT `messaging_scopes_id` PRIMARY KEY(`id`),
	CONSTRAINT `messaging_scope_side` UNIQUE(`sideId`)
);
--> statement-breakpoint
CREATE TABLE `messaging_sides` (
	`id` int AUTO_INCREMENT NOT NULL,
	`threadId` int NOT NULL,
	`mailboxId` int NOT NULL,
	CONSTRAINT `messaging_sides_id` PRIMARY KEY(`id`),
	CONSTRAINT `messaging_side_pair` UNIQUE(`threadId`,`mailboxId`)
);
--> statement-breakpoint
CREATE TABLE `messaging_threads` (
	`id` int AUTO_INCREMENT NOT NULL,
	`kind` varchar(16) NOT NULL,
	`bookingId` int,
	`pairKey` varchar(80),
	`publicSeq` int NOT NULL DEFAULT 0,
	`publicRevision` int NOT NULL DEFAULT 0,
	`lastPublicMessageId` int,
	`lastPublicAt` bigint,
	`createdAt` bigint NOT NULL,
	CONSTRAINT `messaging_threads_id` PRIMARY KEY(`id`),
	CONSTRAINT `messaging_thread_booking` UNIQUE(`bookingId`),
	CONSTRAINT `messaging_thread_pair` UNIQUE(`pairKey`)
);
--> statement-breakpoint
CREATE TABLE `messaging_tools` (
	`id` int AUTO_INCREMENT NOT NULL,
	`userId` int NOT NULL,
	`kind` varchar(20) NOT NULL,
	`sideId` int,
	`title` varchar(100) NOT NULL,
	`body` text,
	`dueAt` bigint,
	`done` boolean NOT NULL DEFAULT false,
	`version` int NOT NULL DEFAULT 1,
	CONSTRAINT `messaging_tools_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `messaging_workspaces` (
	`id` int AUTO_INCREMENT NOT NULL,
	`ownerUserId` int NOT NULL,
	`name` varchar(120) NOT NULL,
	`authRevision` int NOT NULL DEFAULT 1,
	`entitlementKey` varchar(64) NOT NULL,
	`createdAt` bigint NOT NULL,
	CONSTRAINT `messaging_workspaces_id` PRIMARY KEY(`id`),
	CONSTRAINT `messaging_workspace_owner` UNIQUE(`ownerUserId`)
);
--> statement-breakpoint
CREATE INDEX `messaging_admission_window` ON `messaging_admissions` (`principal`,`kind`,`createdAt`);--> statement-breakpoint
CREATE INDEX `messaging_invite_capacity` ON `messaging_invitations` (`workspaceId`,`status`,`expiresAt`);--> statement-breakpoint
CREATE INDEX `messaging_member_inbox` ON `messaging_members` (`userId`,`status`);--> statement-breakpoint
CREATE INDEX `messaging_request_inbox` ON `messaging_requests` (`recipientMailboxId`,`state`,`visibility`,`id`);--> statement-breakpoint
CREATE INDEX `messaging_request_actor` ON `messaging_requests` (`actorUserId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `messaging_request_sender` ON `messaging_requests` (`senderMailboxId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `messaging_scope_workspace` ON `messaging_scopes` (`workspaceId`,`sideId`);--> statement-breakpoint
CREATE INDEX `messaging_side_mailbox` ON `messaging_sides` (`mailboxId`,`threadId`);--> statement-breakpoint
CREATE INDEX `messaging_thread_order` ON `messaging_threads` (`lastPublicAt`,`id`);--> statement-breakpoint
CREATE INDEX `messaging_tools_owner` ON `messaging_tools` (`userId`,`kind`,`id`);
