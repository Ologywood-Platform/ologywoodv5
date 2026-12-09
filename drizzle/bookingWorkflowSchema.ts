import { bigint, boolean, index, int, json, longtext, mysqlTable, text, timestamp, unique, varchar } from 'drizzle-orm/mysql-core';
import type { FrozenAgreementPackage } from '../shared/bookingWorkflow';

export const bookingWorkflows = mysqlTable('booking_workflows', {
  id: int('id').autoincrement().primaryKey(), bookingId: int('bookingId').notNull(),
  policyVersion: int('policyVersion').default(1).notNull(), revision: int('revision').default(1).notNull(),
  artistUserId: int('artistUserId').notNull(), bookerUserId: int('bookerUserId').notNull(),
  candidateVersionId: int('candidateVersionId'), effectiveVersionId: int('effectiveVersionId'),
  createdAt: timestamp('createdAt').defaultNow().notNull(), updatedAt: timestamp('updatedAt').defaultNow().onUpdateNow().notNull(),
}, t => ({ bookingUnique: unique('uniq_booking_workflows_booking').on(t.bookingId) }));
export const bookingAgreementVersions = mysqlTable('booking_agreement_versions', {
  id: int('id').autoincrement().primaryKey(), bookingId: int('bookingId').notNull(), versionNumber: int('versionNumber').notNull(),
  parentVersionId: int('parentVersionId'), createdByUserId: int('createdByUserId').notNull(), requestId: varchar('requestId', {length:100}).notNull(),
  changeReason: text('changeReason').notNull(), packageJson: json('packageJson').$type<FrozenAgreementPackage>().notNull(),
  packageHash: varchar('packageHash', {length:64}).notNull(), unsignedHtml: longtext('unsignedHtml').notNull(), htmlSha256: varchar('htmlSha256', {length:64}).notNull(),
  createdAt: timestamp('createdAt').defaultNow().notNull(),
}, t => ({ numberUnique: unique('uniq_booking_agreement_versions_number').on(t.bookingId,t.versionNumber), requestUnique: unique('uniq_booking_agreement_versions_request').on(t.bookingId,t.requestId) }));
export const bookingAgreementConsents = mysqlTable('booking_agreement_consents', {
  id: int('id').autoincrement().primaryKey(), bookingId: int('bookingId').notNull(), versionId: int('versionId').notNull(),
  party: varchar('party', {length:16}).notNull(), kind: varchar('kind', {length:16}).notNull(), actorUserId: int('actorUserId').notNull(),
  packageHash: varchar('packageHash',{length:64}).notNull(), requestId: varchar('requestId',{length:100}).notNull(), payloadHash: varchar('payloadHash',{length:64}).notNull(),
  signatureType: varchar('signatureType',{length:16}), signerName: varchar('signerName',{length:255}), signatureEncrypted: longtext('signatureEncrypted'),
  evidenceJson: json('evidenceJson').notNull(), createdAt: timestamp('createdAt').defaultNow().notNull(),
}, t => ({ partyKindUnique: unique('uniq_booking_agreement_consents_party_kind').on(t.versionId,t.party,t.kind), requestUnique: unique('uniq_booking_agreement_consents_request').on(t.bookingId,t.actorUserId,t.requestId), bookingIdx:index('idx_booking_agreement_consents_booking').on(t.bookingId) }));
export const bookingPaymentReceipts = mysqlTable('booking_payment_receipts', {
  id: int('id').autoincrement().primaryKey(), bookingId: int('bookingId').notNull(), versionId: int('versionId').notNull(), packageHash:varchar('packageHash',{length:64}).notNull(),
  provider: varchar('provider',{length:32}).notNull(), accountModeKey:varchar('accountModeKey',{length:255}).notNull(),
  providerPaymentId:varchar('providerPaymentId',{length:255}).notNull(), sessionId:varchar('sessionId',{length:255}).notNull(),
  payerUserId:int('payerUserId').notNull(), amountMinor:bigint('amountMinor',{mode:'number'}).notNull(), currency:varchar('currency',{length:8}).notNull(),
  paymentType:varchar('paymentType',{length:16}).notNull(), kind:varchar('kind',{length:16}).notNull(), refundedMinor:bigint('refundedMinor',{mode:'number'}).default(0).notNull(),
  reviewRequired:boolean('reviewRequired').default(false).notNull(), reviewReason:varchar('reviewReason',{length:255}), evidenceJson:json('evidenceJson').notNull(),
  observationHash:varchar('observationHash',{length:64}).default('').notNull(),
  createdAt:timestamp('createdAt').defaultNow().notNull(),
}, t => ({ evidenceUnique:unique('uniq_booking_payment_receipts_observation').on(t.provider,t.accountModeKey,t.providerPaymentId,t.kind,t.refundedMinor,t.observationHash), bookingIdx:index('idx_booking_payment_receipts_booking_version').on(t.bookingId,t.versionId) }));
export type BookingWorkflow = typeof bookingWorkflows.$inferSelect;
export type BookingAgreementVersion = typeof bookingAgreementVersions.$inferSelect;
export type BookingAgreementConsent = typeof bookingAgreementConsents.$inferSelect;
export type BookingPaymentReceipt = typeof bookingPaymentReceipts.$inferSelect;
