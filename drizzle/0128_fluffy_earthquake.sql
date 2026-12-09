CREATE TABLE `booking_agreement_consents` (
	`id` int AUTO_INCREMENT NOT NULL,
	`bookingId` int NOT NULL,
	`versionId` int NOT NULL,
	`party` varchar(16) NOT NULL,
	`kind` varchar(16) NOT NULL,
	`actorUserId` int NOT NULL,
	`packageHash` varchar(64) NOT NULL,
	`requestId` varchar(100) NOT NULL,
	`payloadHash` varchar(64) NOT NULL,
	`signatureType` varchar(16),
	`signerName` varchar(255),
	`signatureEncrypted` longtext,
	`evidenceJson` json NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `booking_agreement_consents_id` PRIMARY KEY(`id`),
	CONSTRAINT `uniq_booking_agreement_consents_party_kind` UNIQUE(`versionId`,`party`,`kind`),
	CONSTRAINT `uniq_booking_agreement_consents_request` UNIQUE(`bookingId`,`actorUserId`,`requestId`),
	INDEX `idx_booking_agreement_consents_booking` (`bookingId`)
);
--> statement-breakpoint
CREATE TABLE `booking_agreement_versions` (
	`id` int AUTO_INCREMENT NOT NULL,
	`bookingId` int NOT NULL,
	`versionNumber` int NOT NULL,
	`parentVersionId` int,
	`createdByUserId` int NOT NULL,
	`requestId` varchar(100) NOT NULL,
	`changeReason` text NOT NULL,
	`packageJson` json NOT NULL,
	`packageHash` varchar(64) NOT NULL,
	`unsignedHtml` longtext NOT NULL,
	`htmlSha256` varchar(64) NOT NULL,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `booking_agreement_versions_id` PRIMARY KEY(`id`),
	CONSTRAINT `uniq_booking_agreement_versions_number` UNIQUE(`bookingId`,`versionNumber`),
	CONSTRAINT `uniq_booking_agreement_versions_request` UNIQUE(`bookingId`,`requestId`)
);
--> statement-breakpoint
CREATE TABLE `booking_payment_receipts` (
	`id` int AUTO_INCREMENT NOT NULL,
	`bookingId` int NOT NULL,
	`versionId` int NOT NULL,
	`packageHash` varchar(64) NOT NULL,
	`provider` varchar(32) NOT NULL,
	`accountModeKey` varchar(255) NOT NULL,
	`providerPaymentId` varchar(255) NOT NULL,
	`sessionId` varchar(255) NOT NULL,
	`payerUserId` int NOT NULL,
	`amountMinor` bigint NOT NULL,
	`currency` varchar(8) NOT NULL,
	`paymentType` varchar(16) NOT NULL,
	`kind` varchar(16) NOT NULL,
	`refundedMinor` bigint NOT NULL DEFAULT 0,
	`reviewRequired` boolean NOT NULL DEFAULT false,
	`reviewReason` varchar(255),
	`evidenceJson` json NOT NULL,
	`observationHash` varchar(64) NOT NULL DEFAULT '',
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `booking_payment_receipts_id` PRIMARY KEY(`id`),
	CONSTRAINT `uniq_booking_payment_receipts_observation` UNIQUE(`provider`,`accountModeKey`,`providerPaymentId`,`kind`,`refundedMinor`,`observationHash`),
	INDEX `idx_booking_payment_receipts_booking_version` (`bookingId`,`versionId`)
);
--> statement-breakpoint
CREATE TABLE `booking_workflows` (
	`id` int AUTO_INCREMENT NOT NULL,
	`bookingId` int NOT NULL,
	`policyVersion` int NOT NULL DEFAULT 1,
	`revision` int NOT NULL DEFAULT 1,
	`artistUserId` int NOT NULL,
	`bookerUserId` int NOT NULL,
	`candidateVersionId` int,
	`effectiveVersionId` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `booking_workflows_id` PRIMARY KEY(`id`),
	CONSTRAINT `uniq_booking_workflows_booking` UNIQUE(`bookingId`)
);
