import { z } from 'zod';

export type BookingWorkflowParty = 'artist' | 'booker';
export type Party = BookingWorkflowParty;
export type BookingWorkflowAction = 'review_package' | 'approve_package' | 'sign_package' | 'pay_deposit' | 'pay_final' | 'review_payment' | 'confirm_booking' | 'complete_booking';
export type RequirementState = 'needed' | 'waiting' | 'satisfied' | 'not_required' | 'blocked';
export interface RequirementRow {
  key: string; actor: Party | 'both' | 'system'; action: BookingWorkflowAction | null;
  state: RequirementState; required: boolean; label: string; reasonCode?: string;
  versionId?: number; evidenceIds?: number[];
}
export interface AgreementPolicy {
  version: 1; signatures: 'required';
  documents: Array<{ key: string; required: boolean; versionIds: number[] }>;
  deposit: { requiredBeforeConfirmation: boolean; amountMinor: number | null; currency: 'USD'; payer: 'booker'; method: 'verified_provider' };
}
export interface FrozenAgreementPackage {
  bookingId: number; schemaVersion: 1; policy: AgreementPolicy;
  parties: Record<Party, { userId: number; profileId?: number | null; legalName: string; displayName?: string; email?: string | null; [key: string]: unknown }>;
  termsText: string; termsHtml: string;
  schedule: { date: string; startAt: number; endAt: number; timezone: string; allDay: boolean; preparationMinutes: number; travelMinutes: number };
  financial: { type: 'flat_guarantee' | 'door_split' | 'guarantee_vs_percentage'; totalMinor: number | null; guaranteeMinor: number | null; artistPercent: number | null; depositMinor: number | null; currency: 'USD'; cancellationTerms: string | null; feePolicy: Readonly<Record<string, unknown>>; [key: string]: unknown };
  riderData: Readonly<Record<string, unknown>>;
  documents: Array<{ requirementKey: string; documentId: number; versionId: number; sha256: string; title: string; storageKey?: string; storageRef?: string; [key: string]: unknown }>;
  venueAgreements?: Array<Record<string, unknown>>;
  venueContracts?: Array<Record<string, unknown>>;
  approvalBlockers?: string[];
  templateVersions: { structured: string; renderer: string; nil?: string; nilTerms?: string; complianceSnapshot?: Readonly<Record<string, unknown>>; [key: string]: unknown };
  unsignedArtifact?: { format: 'html'; sha256: string };
  unsignedPdf?: { artifactId: string; storageKey: string; sha256: string } | null;
  [key: string]: unknown;
}
export interface BookingWorkflowSnapshot {
  bookingId: number; bookingStatus: 'pending' | 'confirmed' | 'completed' | 'cancelled';
  mode: 'managed' | 'legacy_unmanaged' | 'unavailable'; revision: number | null;
  viewerParty: Party | null; viewerCanInspect: boolean;
  candidate: { versionId: number; hash: string; parentVersionId: number | null } | null;
  effective: { versionId: number; hash: string } | null;
  requirements: RequirementRow[]; nextActions: RequirementRow[];
  canConfirm: boolean; canComplete: boolean; blockerCodes: string[];
  payment: { status: 'unpaid' | 'deposit_paid' | 'fully_paid' | 'refunded'; verifiedNetMinor: number; depositSatisfied: boolean; reviewRequired: boolean };
}
export interface VersionCommand {
  bookingId: number; expectedRevision: number; versionId: number; expectedHash: string; requestId: string;
}
export interface VerifiedProviderReceipt {
  providerPaymentId: string; sessionId: string; mode: 'test' | 'live'; accountId: string; bookingId: number;
  versionId: number; packageHash: string; payerUserId: number; amountMinor: number;
  currency: string; paymentType: 'deposit' | 'final'; kind?: 'payment' | 'refund'; refundedMinor?: number;
  /** The trusted adapter must validate provider account and live/test mode before calling. */
  provider?: 'stripe'; evidence?: Record<string, unknown>;
  /** Server adapter only; disqualifies verified money from readiness (for example account/mode mismatch). */
  reviewReason?: string;
}
export interface BookingWorkflowCheckout {
  versionId: number; hash: string; amountMinor: number; payerUserId: number; metadata: Record<string, string>;
  revision: number; artistUserId: number;
}
const id = z.number().int().positive();
export const bookingWorkflowVersionCommandSchema = z.object({
  bookingId: id, expectedRevision: z.number().int().positive(), versionId: id,
  expectedHash: z.string().regex(/^[a-f0-9]{64}$/), requestId: z.string().min(8).max(100),
}).strict();
const money = z.union([z.number().finite().min(0).max(99999999.99).refine(v => Math.abs(v * 100 - Math.round(v * 100)) < 0.000001, 'Use at most two decimal places.'), z.string().regex(/^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/)]).nullable();
export const bookingWorkflowTermsPatchSchema = z.object({
  totalFee: money.optional(), depositAmount: money.optional(), guaranteeAmount: money.optional(),
  paymentTermsType: z.enum(['flat_guarantee', 'door_split', 'guarantee_vs_percentage']).optional(),
  doorSplitArtistPercent: z.number().int().min(0).max(100).nullable().optional(),
  eventDetails: z.string().max(20000).nullable().optional(),
}).strict().refine(value => Object.keys(value).length > 0, 'Provide at least one changed term.');
export type BookingWorkflowTermsPatch = z.infer<typeof bookingWorkflowTermsPatchSchema>;
export const bookingWorkflowProposeSchema = bookingWorkflowVersionCommandSchema.extend({
  patch: bookingWorkflowTermsPatchSchema, changeReason: z.string().trim().min(1).max(1000),
}).strict();
export const bookingWorkflowApproveSchema = bookingWorkflowVersionCommandSchema.extend({ explicitPolicyConsent: z.literal(true) }).strict();
export const bookingWorkflowSignSchema = bookingWorkflowVersionCommandSchema.extend({
  signatureType: z.enum(['typed', 'drawn']), signatureData: z.string().min(1).max(180000),
  signerName: z.string().trim().min(1).max(255), explicitTermsConsent: z.literal(true), explicitAuthorityConsent: z.literal(true),
}).strict();
