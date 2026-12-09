import { createHash } from 'node:crypto';
import { getDateOnlyKey } from '../../shared/dateOnly';
import { resolveScheduleInterval, localDateAt } from '../../shared/schedule';
import type { FrozenAgreementPackage } from '../../shared/bookingWorkflow';

/** Canonical, detached JSON. Object key order is irrelevant; attachment array order is meaningful. */
export function canonicalAgreementJson(value: unknown): string {
  const seen = new Set<object>();
  function normalize(v: any): any {
    if (v == null) return null;
    if (v instanceof Date) {
      if (!Number.isFinite(v.getTime())) throw new Error('Invalid agreement date');
      return v.toISOString();
    }
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) throw new Error('Non-finite agreement value');
      return Object.is(v, -0) ? 0 : v;
    }
    if (typeof v === 'string' || typeof v === 'boolean') return v;
    if (typeof v !== 'object') throw new Error('Unsupported agreement value');
    if (seen.has(v)) throw new Error('Circular agreement value');
    seen.add(v);
    const result = Array.isArray(v) ? v.map(normalize) : Object.fromEntries(
      Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => [k, normalize(v[k])]),
    );
    seen.delete(v);
    return result;
  }
  return JSON.stringify(normalize(value));
}
export function hashAgreementPackage(value: unknown): string {
  return createHash('sha256').update(canonicalAgreementJson(value), 'utf8').digest('hex');
}
const detached = <T>(v: T): T => JSON.parse(canonicalAgreementJson(v));
export function escapeAgreementHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
export function parseRiderData(value: unknown): Record<string, any> {
  const parsed = typeof value === 'string' ? JSON.parse(value) : value;
  if (parsed == null) return {};
  if (typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Rider data must be an object');
  return detached(parsed);
}
/** Keep the complete raw snapshot separately; formData takes precedence for RiderBuilder fields. */
export function flattenRiderData(value: unknown): Record<string, any> {
  const raw = parseRiderData(value);
  return { ...raw, ...(raw.formData == null ? {} : parseRiderData(raw.formData)) };
}
/** Strict decimal parsing, never parseFloat/round partial strings or turn absent amounts into zero. */
export function agreementAmountMinor(value: unknown): number | null {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error('Invalid monetary amount');
  const text = String(value).trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) throw new Error('Amount must be a nonnegative decimal with at most two decimal places');
  const [whole, fraction = ''] = text.split('.');
  const minor = BigInt(whole) * BigInt(100) + BigInt(fraction.padEnd(2, '0'));
  if (minor > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Monetary amount is too large');
  return Number(minor);
}
const money = (v: number | null) => v === null ? 'Not recorded' : `USD ${(v / 100).toFixed(2)}`;
const present = (v: unknown) => v === null || v === undefined || v === '' ? 'Not recorded' : typeof v === 'object' ? canonicalAgreementJson(v) : String(v);
const positiveId = (v: unknown, name: string) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`Missing or invalid ${name}`);
  return n;
};
export interface AgreementBuilderInput {
  booking: Record<string, any>; artist: Record<string, any>; booker: Record<string, any>;
  riderTemplate: Record<string, any> | null;
  documents: Array<Record<string, any>>; venueContracts: Array<Record<string, any>>;
}

export function buildFrozenAgreementPackage(input: AgreementBuilderInput): { packageData: FrozenAgreementPackage; hash: string; html: string } {
  const { booking, artist, booker } = detached(input);
  const riderTemplate = input.riderTemplate ? detached(input.riderTemplate) : null;
  const riderData = parseRiderData(riderTemplate?.templateData);
  const riderView = flattenRiderData(riderData);
  const artistUserId = positiveId(artist.userId, 'artist user ID');
  const isClient = ['client_booking', 'client'].includes(booking.bookingSource);
  const bookerUserId = positiveId(isClient ? booking.venueId : booker.userId, 'booker user ID');
  if (booker.userId != null && Number(booker.userId) !== bookerUserId) throw new Error('Booker identity changed');
  if (artistUserId === bookerUserId) throw new Error('Two distinct booking principals are required');
  if (artist.id != null && Number(artist.id) !== Number(booking.artistId)) throw new Error('Artist profile mismatch');
  if (!isClient && booker.id != null && Number(booker.id) !== Number(booking.venueId)) throw new Error('Booker profile mismatch');
  const parties = {
    artist: { userId: artistUserId, profileId: positiveId(booking.artistId, 'artist profile ID'),
      legalName: String(artist.legalName ?? artist.name ?? artist.artistName ?? ''),
      displayName: String(artist.artistName ?? artist.displayName ?? artist.name ?? ''), email: artist.email ?? null },
    booker: { userId: bookerUserId, profileId: isClient ? null : positiveId(booking.venueId, 'booker profile ID'),
      legalName: String(booker.legalName ?? booker.name ?? booking.clientName ?? booker.organizationName ?? ''),
      displayName: String(booker.organizationName ?? booker.displayName ?? booker.name ?? booking.clientName ?? ''),
      email: booker.email ?? (isClient ? booking.clientEmail ?? null : null) },
  };
  const approvalBlockers: string[] = [];
  for (const party of ['artist', 'booker'] as const) if (!parties[party].legalName.trim()) approvalBlockers.push(`identity.${party}.legal_name_missing`);
  function amount(field: string): number | null {
    try { return agreementAmountMinor(booking[field]); }
    catch { approvalBlockers.push(`financial.${field}.invalid`); return null; }
  }
  const totalMinor = amount('totalFee'), guaranteeMinor = amount('guaranteeAmount'), depositMinor = amount('depositAmount');
  const type = booking.paymentTermsType ?? 'flat_guarantee';
  if (!['flat_guarantee', 'door_split', 'guarantee_vs_percentage'].includes(type)) approvalBlockers.push('financial.type.invalid');
  let artistPercent: number | null = booking.doorSplitArtistPercent == null || booking.doorSplitArtistPercent === '' ? null : Number(booking.doorSplitArtistPercent);
  if (artistPercent !== null && (!Number.isInteger(artistPercent) || artistPercent < 0 || artistPercent > 100)) {
    approvalBlockers.push('financial.artist_percent.invalid'); artistPercent = null;
  }
  if (type === 'flat_guarantee' && totalMinor === null) approvalBlockers.push('financial.total_missing');
  if (type !== 'flat_guarantee' && artistPercent === null) approvalBlockers.push('financial.artist_percent_missing');
  if (type === 'guarantee_vs_percentage' && guaranteeMinor === null) approvalBlockers.push('financial.guarantee_missing');
  // Overrides are proposal metadata supplied by foundation's authorized new-version command, not rider fields.
  const overrides = parseRiderData(booking.financialOverrides ?? {});
  const contradictions: Array<{ field: string; riderField: string; bookingValue: unknown; riderValue: unknown; overridden: boolean }> = [];
  const checks: Array<[string, string[], unknown, (v: unknown) => unknown]> = [
    ['totalFee', ['performance_fee', 'totalFee'], totalMinor, agreementAmountMinor],
    ['guaranteeAmount', ['guarantee_amount', 'guaranteeAmount', 'minimum_guarantee'], guaranteeMinor, agreementAmountMinor],
    ['depositAmount', ['deposit_amount', 'depositAmount'], depositMinor, agreementAmountMinor],
    ['doorSplitArtistPercent', ['door_split_artist_percent', 'doorSplitArtistPercent', 'artist_percentage'], artistPercent, v => {
      if (!/^\d+(?:\.\d+)?$/.test(String(v))) throw new Error('Invalid percent'); return Number(v);
    }],
    ['paymentTermsType', ['payment_terms_type', 'paymentTermsType'], type, v => v],
  ];
  for (const [field, keys, canonical, parse] of checks) for (const key of keys) {
    const raw = riderView[key]; if (raw === undefined || raw === null || raw === '') continue;
    let parsed: unknown; try { parsed = parse(raw); } catch { parsed = 'invalid'; }
    if (parsed !== canonical) {
      const overridden = overrides[field] === true;
      contradictions.push({ field, riderField: key, bookingValue: canonical, riderValue: raw, overridden });
      if (!overridden) approvalBlockers.push(`financial.rider_conflict.${field}`);
    }
  }
  // A percentage deposit in a rider never creates a booking amount, but an explicit conflict is visible.
  if (riderView.deposit_required != null && riderView.deposit_required !== '') {
    const recorded = String(riderView.deposit_required).toLowerCase();
    const saysNo = /^(no deposit|none|no|false|0)$/.test(recorded);
    const saysYes = /\d+%|^yes$|^true$|required/.test(recorded) && !saysNo;
    if ((saysNo && depositMinor !== null && depositMinor > 0) || (saysYes && !(depositMinor !== null && depositMinor > 0))) {
      const overridden = overrides.depositAmount === true;
      contradictions.push({ field: 'depositAmount', riderField: 'deposit_required', bookingValue: depositMinor, riderValue: riderView.deposit_required, overridden });
      if (!overridden) approvalBlockers.push('financial.rider_conflict.depositAmount');
    }
  }
  const cancellationTerms = booking.cancellationTerms ?? riderView.cancellation_terms ?? riderView.cancellation_policy ?? null;
  const feePolicy = parseRiderData(booking.feePolicy ?? {});
  const financial = { type, totalMinor, guaranteeMinor, artistPercent, depositMinor, currency: 'USD' as const,
    cancellationTerms: cancellationTerms == null ? null : String(cancellationTerms), feePolicy, contradictions, overrides };
  const date = getDateOnlyKey(booking.eventDate) ?? null;
  let schedule: FrozenAgreementPackage['schedule'];
  const timezone = booking.scheduleTimezone || 'UTC';
  if (booking.scheduleStartAt != null || booking.scheduleEndAt != null) {
    const startAt = Number(booking.scheduleStartAt), endAt = Number(booking.scheduleEndAt);
    const allDay = booking.scheduleAllDay === true || booking.scheduleAllDay === 1;
    const preparationMinutes = allDay ? 0 : Number(booking.preparationMinutes ?? 0), travelMinutes = allDay ? 0 : Number(booking.travelMinutes ?? 0);
    if (booking.scheduleStartAt == null || booking.scheduleEndAt == null || !Number.isSafeInteger(startAt) || !Number.isSafeInteger(endAt) || endAt <= startAt || ![preparationMinutes, travelMinutes].every(v => Number.isInteger(v) && v >= 0 && v <= 720)) throw new Error('Invalid booking schedule');
    schedule = { date: date ?? localDateAt(startAt, timezone), startAt, endAt, timezone, allDay, preparationMinutes, travelMinutes };
  } else if (date) schedule = resolveScheduleInterval({ date, timezone, allDay: true });
  else throw new Error('Booking event date is required');
  const documents = detached(input.documents).map(d => {
    const documentId = positiveId(d.documentId, 'document ID'), versionId = positiveId(d.versionId ?? d.id, 'document version ID');
    if (!/^[a-fA-F0-9]{64}$/.test(d.sha256 ?? '') || !d.storageKey) throw new Error('Exact document byte identity is required');
    return { requirementKey: d.requirementKey ?? `pdf.${documentId}`, documentId, versionId,
      sha256: String(d.sha256).toLowerCase(), storageKey: String(d.storageKey), title: String(d.title ?? d.titleSnapshot ?? d.fileName ?? ''),
      required: d.required !== false, snapshot: d };
  });
  const venueContracts = detached(input.venueContracts);
  const policy = { version: 1 as const, signatures: 'required' as const,
    documents: documents.map(d => ({ key: d.requirementKey, required: d.required, versionIds: [d.versionId] })),
    deposit: { requiredBeforeConfirmation: depositMinor !== null && depositMinor > 0, amountMinor: depositMinor,
      currency: 'USD' as const, payer: 'booker' as const, method: 'verified_provider' as const } };
  const nilMetadata = parseRiderData(artist.agreementNilMetadata ?? booking.agreementNilMetadata ?? {});
  const templateVersions = { structured: String(riderTemplate?.templateVersion ?? riderData.templateVersion ?? 'basic-booking-v1'),
    renderer: 'frozen-booking-html-v1', nil: nilMetadata.templateVersion ?? riderTemplate?.nilTemplateVersion ?? booking.nilTemplateVersion ?? undefined,
    nilTerms: nilMetadata.nilTermsVersion ?? riderTemplate?.nilTermsVersion ?? booking.nilTermsVersion ?? undefined,
    complianceSnapshot: nilMetadata.complianceSnapshot ?? riderTemplate?.complianceSnapshot ?? booking.complianceSnapshot ?? undefined,
    legacyNilContentHash: riderTemplate?.contentHash ?? booking.nilContentHash ?? null };
  const nilFieldNames = ['photography_allowed','video_allowed','social_media_posting','likeness_usage','likeness_duration','content_approval','exclusivity_period',
    'athlete_self_certified','school_approval_required','school_approval_obtained','conference_rules','disclosure_method','conflicting_brands',
    'representative_name','representative_contact','representative_registration_state','representative_registration_number','written_agency_contract_confirmed',
    'proposed_protection_enabled','written_agreement_confirmed','not_conditioned_on_enrollment_or_residency','eligibility_ends_at','nonperformance_termination_terms',
    'platform_service_fee','payment_processing_fee','agent_fee_percent','agent_fee_amount','bonuses','revenue_share','additional_terms'];
  const athleteTerms = artist.talentType === 'athlete' ? {
    talentType: 'athlete', sport: artist.sportCategory ?? null, teamOrInstitution: artist.sportTeam ?? null, position: artist.sportPosition ?? null,
    templateVersion: templateVersions.nil ?? null, termsVersion: templateVersions.nilTerms ?? null,
    complianceSnapshot: templateVersions.complianceSnapshot ?? null,
    recordedTerms: Object.fromEntries(nilFieldNames.map(key => [key, riderView[key] ?? null])),
    feeClassification: 'Recorded platform service, payment processing and representative fees are separate fields; absent amounts are not recorded.',
  } : null;
  const termsText = [
    `Booking #${booking.id}`, `Artist: ${parties.artist.legalName} (${parties.artist.displayName}); user ${artistUserId}; profile ${parties.artist.profileId}; email ${present(parties.artist.email)}`,
    `Booker: ${parties.booker.legalName} (${parties.booker.displayName}); user ${bookerUserId}; profile ${present(parties.booker.profileId)}; email ${present(parties.booker.email)}`,
    `Engagement: ${present(booking.eventDetails)}`, `Type: ${present(booking.bookingType ?? booking.eventType)}`,
    `Venue: ${present(booking.venueName ?? booker.organizationName)}; address: ${present(booking.venueAddress ?? booker.address)}`,
    `Schedule: ${present(schedule.date)}; UTC start ${present(schedule.startAt)}; UTC end ${present(schedule.endAt)}; timezone ${timezone}; all-day ${schedule.allDay}; preparation ${schedule.preparationMinutes} minutes; travel ${schedule.travelMinutes} minutes`,
    `Financial model: ${type}${type === 'guarantee_vs_percentage' ? ' (higher of minimum guarantee or artist percentage of door proceeds)' : ''}`, `Recorded total: ${money(totalMinor)}`, `Minimum guarantee: ${money(guaranteeMinor)}`,
    `Artist door percentage: ${artistPercent === null ? 'Not recorded' : `${artistPercent}%`}`, `Explicit deposit: ${money(depositMinor)}; required before confirmation: ${policy.deposit.requiredBeforeConfirmation}`,
    `Cancellation terms: ${present(cancellationTerms)}`, `Recorded fee policy: ${present(feePolicy)}`,
    `Attached structured rider: ${riderTemplate ? `${present(riderTemplate.templateName)}; ID ${riderTemplate.id}; version ${templateVersions.structured}` : 'None'}`,
    ...documents.map(d => `Attached PDF: ${d.title}; document ${d.documentId}; version ${d.versionId}; SHA-256 ${d.sha256}; storage key ${d.storageKey}; required ${d.required}`),
    ...venueContracts.map(v => `Venue agreement: ${present(v.title)}; ID ${present(v.id)}; file URL ${present(v.fileUrl)}; status ${present(v.status)}; data ${present(v.contractData)}`),
    ...(athleteTerms ? ['Athlete NIL engagement: recorded rights, compliance attestations and separate fee fields follow. No unrecorded consent is inferred.',
      `Athlete profile: sport ${present(athleteTerms.sport)}; team/institution ${present(athleteTerms.teamOrInstitution)}; position ${present(athleteTerms.position)}`,
      `NIL contract template version: ${present(athleteTerms.templateVersion)}; NIL terms version: ${present(athleteTerms.termsVersion)}`,
      `Recorded compliance snapshot: ${present(athleteTerms.complianceSnapshot)}`, athleteTerms.feeClassification,
      ...Object.entries(athleteTerms.recordedTerms).map(([key,value]) => `${key}: ${present(value)}`)] : []),
    `Source conflicts: ${present(contradictions)}`, `Approval blockers: ${present([...new Set(approvalBlockers)])}`,
    'Both parties approve the recorded booking terms and attached versions',
  ].join('\n');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Booking agreement ${escapeAgreementHtml(booking.id)}</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:900px;margin:2rem auto;padding:1rem;color:#111}pre{white-space:pre-wrap;overflow-wrap:anywhere}h1,h2{break-after:avoid}@media print{body{margin:0}}</style></head><body><h1>Recorded booking agreement</h1><pre>${escapeAgreementHtml(termsText)}</pre><h2>Complete structured rider snapshot</h2><pre>${escapeAgreementHtml(canonicalAgreementJson(riderData))}</pre><h2>Frozen template snapshot</h2><pre>${escapeAgreementHtml(canonicalAgreementJson(riderTemplate))}</pre><h2>Exact attachment metadata</h2><pre>${escapeAgreementHtml(canonicalAgreementJson(documents))}</pre><h2>Venue agreement snapshots and recorded evidence</h2><pre>${escapeAgreementHtml(canonicalAgreementJson(venueContracts))}</pre><h2>Template and NIL metadata</h2><pre>${escapeAgreementHtml(canonicalAgreementJson(templateVersions))}</pre></body></html>`;
  const packageData: FrozenAgreementPackage = { bookingId: positiveId(booking.id, 'booking ID'), schemaVersion: 1 as const, policy, parties,
    termsText, termsHtml: html, schedule, financial, riderData, riderView, riderTemplateSnapshot: riderTemplate,
    documents, venueContracts, templateVersions, athleteTerms, approvalBlockers: [...new Set(approvalBlockers)],
    unsignedArtifact: { format: 'html' as const, sha256: createHash('sha256').update(html, 'utf8').digest('hex') } };
  return { packageData: detached(packageData), hash: hashAgreementPackage(packageData), html };
}

/** Historical contractData only. It deliberately has no invented historical package/byte hash. */
export function renderLegacyContractSnapshot(contract: Record<string, any>): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Legacy contract snapshot</title></head><body><h1>Legacy contract — reconstructed known snapshot</h1><p>This presentation uses stored contractData. The exact original signed PDF is not reconstructed or verified here.</p><pre style="white-space:pre-wrap;overflow-wrap:anywhere">${escapeAgreementHtml(canonicalAgreementJson(parseRiderData(contract.contractData)))}</pre><h2>Recorded template and NIL metadata</h2><pre>${escapeAgreementHtml(canonicalAgreementJson({ templateVersion: contract.templateVersion, nilTermsVersion: contract.nilTermsVersion, complianceSnapshot: contract.complianceSnapshot, legacyNilContentHash: contract.contentHash }))}</pre></body></html>`;
}
