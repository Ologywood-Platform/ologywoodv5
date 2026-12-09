import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { buildFrozenAgreementPackage, canonicalAgreementJson, hashAgreementPackage, agreementAmountMinor, flattenRiderData, renderLegacyContractSnapshot, type AgreementBuilderInput } from './services/bookingAgreementService';
import { captureBookingNilMetadataOnConnection } from './services/bookingAgreementNilCaptureService';
import { NIL_CONTRACT_TEMPLATE_VERSION, NIL_TERMS_VERSION } from '../shared/nilCompliance';

const fixture = (): AgreementBuilderInput => ({
  booking: { id: 9, artistId: 2, venueId: 3, eventDate: '2026-12-21', totalFee: '0.00', depositAmount: null,
    guaranteeAmount: null, paymentTermsType: 'flat_guarantee', doorSplitArtistPercent: null, eventDetails: 'Concert' },
  artist: { id: 2, userId: 12, artistName: 'Artist', name: 'Legal Artist', email: 'a@example.com' },
  booker: { id: 3, userId: 13, organizationName: 'Venue', name: 'Legal Booker', email: 'b@example.com' },
  riderTemplate: null, documents: [], venueContracts: [],
});

describe('frozen agreement package (pure production helper)', () => {
  it('requires two signatures without a paid rider/template, preserves zero fee and null deposit', () => {
    const { packageData, hash, html } = buildFrozenAgreementPackage(fixture());
    expect(packageData.policy.signatures).toBe('required');
    expect(packageData.financial.totalMinor).toBe(0);
    expect(packageData.financial.guaranteeMinor).toBeNull();
    expect(packageData.policy.deposit).toMatchObject({ requiredBeforeConfirmation: false, amountMinor: null });
    expect(packageData.approvalBlockers).toEqual([]);
    expect(packageData.termsText).toContain('Both parties approve the recorded booking terms and attached versions');
    expect(packageData.termsText).toContain('Cancellation terms: Not recorded');
    expect(packageData.termsHtml).toBe(html);
    expect(packageData.unsignedArtifact?.sha256).toBe(createHash('sha256').update(html).digest('hex'));
    expect(hash).toBe(hashAgreementPackage(packageData));
    expect('hash' in packageData).toBe(false);
  });
  it('preserves proposed performers, crew and audience in the exact saved event details', () => {
    const input = fixture();
    input.booking.eventDetails = 'Concert\nPerformers and crew for this event: 3 (artist to confirm)\nExpected audience size: 200';
    const saved = buildFrozenAgreementPackage(input);
    expect(saved.packageData.termsText).toContain(input.booking.eventDetails);
    expect(saved.html).toContain('Performers and crew for this event: 3');
    expect(saved.html).toContain('Expected audience size: 200');
    expect(saved.packageData.financial.totalMinor).toBe(0);
    expect(saved.packageData.policy.signatures).toBe('required');
    input.booking.eventDetails = 'Concert\nPerformers and crew for this event: 6 (artist to confirm)\nExpected audience size: 200';
    expect(buildFrozenAgreementPackage(input).hash).not.toBe(saved.hash);
    expect(saved.html).toContain('Performers and crew for this event: 3');
    expect(saved.html).not.toContain('Performers and crew for this event: 6');
    expect(saved.hash).toBe(hashAgreementPackage(saved.packageData));
  });
  it('never changes an event-specific agreement from later profile fee or touring defaults', () => {
    const input = fixture();
    input.booking.eventDetails = 'Concert\nPerformers and crew for this event: artist to confirm';
    const saved = buildFrozenAgreementPackage(input);
    input.artist.feeRangeMin = 8000;
    input.artist.feeRangeMax = 9000;
    input.artist.touringPartySize = 40;
    expect(buildFrozenAgreementPackage(input).hash).toBe(saved.hash);
    expect(saved.packageData.termsText).toContain('artist to confirm');
    expect(saved.packageData.financial.totalMinor).toBe(0);
  });
  it('canonicalizes deep objects without conflating array order and rejects cycles/nonfinite data', () => {
    expect(canonicalAgreementJson({ z: { b: 1, a: 0 }, a: [null, 'x'] })).toBe(canonicalAgreementJson({ a: [null, 'x'], z: { a: 0, b: 1 } }));
    expect(hashAgreementPackage([1, 2])).not.toBe(hashAgreementPackage([2, 1]));
    expect(canonicalAgreementJson({ date: new Date('2026-12-21T00:00:00Z'), absent: undefined })).toBe('{"date":"2026-12-21T00:00:00.000Z"}');
    expect(() => canonicalAgreementJson(Infinity)).toThrow('Non-finite');
    const cycle: any = {}; cycle.self = cycle;
    expect(() => canonicalAgreementJson(cycle)).toThrow('Circular');
  });
  it('uses strict decimal cents, rejecting suffixes, precision loss and negative values', () => {
    expect(agreementAmountMinor('0.00')).toBe(0);
    expect(agreementAmountMinor('120.09')).toBe(12009);
    expect(agreementAmountMinor(null)).toBeNull();
    for (const v of ['12abc', '-1', '0.001', '1e3', {}, NaN]) expect(() => agreementAmountMinor(v)).toThrow();
    const input = fixture(); input.booking.totalFee = '12abc';
    const { packageData } = buildFrozenAgreementPackage(input);
    expect(packageData.financial.totalMinor).toBeNull();
    expect(packageData.approvalBlockers).toContain('financial.totalFee.invalid');
  });
  it('freezes full nested RiderBuilder data and template text; later template edits cannot change rendering', () => {
    const input = fixture();
    input.riderTemplate = { id: 20, templateName: 'Rider', templateData: JSON.stringify({ baseTemplate: 'solo_artist', formData: { performance_fee: '0', technical: { inputs: ['mic', 'DI'] } }, unknown: { preserve: true } }), templateText: 'Exact previous terms', templateVersion: 'v7' };
    const saved = buildFrozenAgreementPackage(input);
    input.riderTemplate.templateData = { formData: { performance_fee: '900', technical: {} } };
    input.riderTemplate.templateText = 'Changed live terms';
    expect(saved.packageData.riderData).toEqual({ baseTemplate: 'solo_artist', formData: { performance_fee: '0', technical: { inputs: ['mic', 'DI'] } }, unknown: { preserve: true } });
    expect(saved.html).toContain('Exact previous terms');
    expect(saved.html).not.toContain('Changed live terms');
    expect(saved.hash).toBe(hashAgreementPackage(saved.packageData));
    expect(buildFrozenAgreementPackage(input).hash).not.toBe(saved.hash);
    expect(flattenRiderData({ performance_fee: '5', formData: { performance_fee: '0' } }).performance_fee).toBe('0');
  });
  it('escapes every user-controlled artifact field without remote assets or new legal policy', () => {
    const input = fixture(); const malicious = '<img src=x onerror="evil()">&\'script';
    input.booking.eventDetails = malicious; input.artist.name = malicious;
    input.riderTemplate = { id: 4, templateName: malicious, templateData: { formData: { notes: malicious } }, templateText: malicious };
    input.venueContracts = [{ id: 5, title: malicious, contractData: { terms: malicious }, fileUrl: malicious, signatures: [{ signerName: malicious }] }];
    const { html } = buildFrozenAgreementPackage(input);
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
    expect(html).toContain('&quot;evil()&quot;');
    expect(html).not.toContain('governing law');
  });
  it('preserves PDF exact version, bytes, storage identity, and deep venue signed evidence', () => {
    const input = fixture();
    input.documents = [{ documentId: 4, versionId: 17, sha256: 'a'.repeat(64), storageKey: 'private/v17.pdf', titleSnapshot: 'Full rider', byteSize: 998, pageCount: 6 }];
    input.venueContracts = [{ id: 7, fileUrl: 'private/signed.pdf', status: 'fully_signed', contractData: { clauses: ['recorded'] }, signatures: [{ id: 6, userId: 13, signedAt: '2026-12-10', signatureData: 'existing evidence' }] }];
    const saved = buildFrozenAgreementPackage(input);
    expect(saved.packageData.documents[0]).toMatchObject({ documentId: 4, versionId: 17, sha256: 'a'.repeat(64), storageKey: 'private/v17.pdf', title: 'Full rider' });
    expect(saved.packageData.venueContracts).toEqual(input.venueContracts);
    input.documents[0].versionId = 18;
    expect(buildFrozenAgreementPackage(input).hash).not.toBe(saved.hash);
    input.documents[0].versionId = 17; input.documents[0].storageKey = 'private/changed.pdf';
    expect(buildFrozenAgreementPackage(input).hash).not.toBe(saved.hash);
    input.documents[0].sha256 = '';
    expect(() => buildFrozenAgreementPackage(input)).toThrow('byte identity');
  });
  it('keeps canonical booking financial values and blocks rider conflict until explicit new-version override', () => {
    const input = fixture(); input.booking.totalFee = '100.00';
    input.riderTemplate = { id: 5, templateData: { formData: { performance_fee: '200.00', deposit_required: '50%' } } };
    const first = buildFrozenAgreementPackage(input).packageData;
    expect(first.financial.totalMinor).toBe(10000);
    expect(first.policy.deposit.amountMinor).toBeNull();
    expect(first.policy.deposit.requiredBeforeConfirmation).toBe(false);
    expect(first.approvalBlockers).toContain('financial.rider_conflict.totalFee');
    expect(first.approvalBlockers).toContain('financial.rider_conflict.depositAmount');
    input.booking.financialOverrides = { totalFee: true, depositAmount: true };
    const revised = buildFrozenAgreementPackage(input).packageData;
    expect(revised.approvalBlockers).toEqual([]);
    expect(revised.financial.totalMinor).toBe(10000);
  });
  it('preserves split zero and guarantee semantics and builds initial missing-fee candidate as blocked', () => {
    const input = fixture(); input.booking.totalFee = null;
    expect(buildFrozenAgreementPackage(input).packageData.approvalBlockers).toContain('financial.total_missing');
    input.booking.paymentTermsType = 'guarantee_vs_percentage'; input.booking.guaranteeAmount = '0'; input.booking.doorSplitArtistPercent = 0;
    const { packageData } = buildFrozenAgreementPackage(input);
    expect(packageData.financial).toMatchObject({ totalMinor: null, guaranteeMinor: 0, artistPercent: 0 });
    expect(packageData.approvalBlockers).toEqual([]);
    expect(packageData.termsText).toContain('higher of minimum guarantee or artist percentage');
    input.booking.depositAmount = '25.01';
    expect(buildFrozenAgreementPackage(input).packageData.policy.deposit).toMatchObject({ requiredBeforeConfirmation: true, amountMinor: 2501 });
  });
  it('uses stored UTC schedule and date-only all-day fallback including timezone and buffers', () => {
    const input = fixture(); input.booking.scheduleTimezone = 'America/New_York';
    const fallback = buildFrozenAgreementPackage(input).packageData.schedule;
    expect(fallback).toMatchObject({ date: '2026-12-21', allDay: true, timezone: 'America/New_York', preparationMinutes: 0 });
    input.booking.scheduleStartAt = Date.parse('2026-12-21T19:00:00Z'); input.booking.scheduleEndAt = Date.parse('2026-12-21T21:00:00Z'); input.booking.scheduleAllDay = false;
    input.booking.preparationMinutes = 20; input.booking.travelMinutes = 30;
    expect(buildFrozenAgreementPackage(input).packageData.schedule).toMatchObject({ startAt: input.booking.scheduleStartAt, endAt: input.booking.scheduleEndAt, preparationMinutes: 20, travelMinutes: 30 });
  });
  it('resolves clients by actual user ID without venue-profile collision and rejects same-principal parties', () => {
    const input = fixture(); input.booking.bookingSource = 'client_booking'; input.booking.venueId = 44;
    input.booker = { id: 44, userId: 44, name: 'Client', email: 'client@example.com' };
    expect(buildFrozenAgreementPackage(input).packageData.parties.booker).toMatchObject({ userId: 44, profileId: null, legalName: 'Client' });
    input.booking.venueId = 12; input.booker.userId = 12;
    expect(() => buildFrozenAgreementPackage(input)).toThrow('distinct');
  });
  it('labels legacy stored data and keeps NIL contentHash separate from any historical package hash', () => {
    const html = renderLegacyContractSnapshot({ contractData: { formData: { fee: '<b>old</b>' } }, contentHash: 'old-nil-hash' });
    expect(html).toContain('reconstructed known snapshot');
    expect(html).toContain('&lt;b&gt;old&lt;/b&gt;');
    expect(html).toContain('legacyNilContentHash');
    expect(html).not.toContain('historicalPackageHash');
  });
  it('captures exact existing NIL safe metadata on caller connection and freezes recorded athlete rights and separate fees', async () => {
    const input = fixture(); input.artist.talentType = 'athlete'; input.artist.sportCategory = 'Basketball';
    const queries: any[] = [];
    const conn = { execute: async (sql: string, args: any[]) => {
      queries.push({ sql, args });
      return [[{ athleticStatus: 'college_student_athlete', institutionName: 'College', institutionState: 'CA', associationName: 'NCAA', divisionLevel: 'I',
        eligibilityEndsAt: new Date('2027-06-01T00:00:00Z'), representativeInvolved: 0, athleteAttestedAt: null, termsVersion: 'recorded-attestation-v1' }], []];
    } } as any;
    const metadata = await captureBookingNilMetadataOnConnection(conn, input.artist);
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toContain('FROM nil_athlete_compliance_profiles WHERE artistProfileId=?');
    expect(queries[0].sql).not.toContain('guardian');
    expect(queries[0].args).toEqual([2]);
    expect(metadata).toMatchObject({ templateVersion: NIL_CONTRACT_TEMPLATE_VERSION, nilTermsVersion: NIL_TERMS_VERSION,
      complianceSnapshot: { eligibilityEndsAt: '2027-06-01T00:00:00.000Z', representativeInvolved: false, athleteAttestedAt: null } });
    input.artist.agreementNilMetadata = metadata;
    input.riderTemplate = { id: 40, templateData: { formData: { performance_fee: '0', photography_allowed: false, agent_fee_percent: 0, likeness_usage: 'none' } } };
    const saved = buildFrozenAgreementPackage(input);
    expect(saved.packageData.templateVersions).toMatchObject({ nil: NIL_CONTRACT_TEMPLATE_VERSION, nilTerms: NIL_TERMS_VERSION });
    expect(saved.packageData.termsText).toContain('photography_allowed: false');
    expect(saved.packageData.termsText).toContain('agent_fee_percent: 0');
    expect(saved.packageData.termsText).toContain('platform_service_fee: Not recorded');
    expect(saved.packageData.termsText).toContain('likeness_usage: none');
    expect(saved.packageData.termsText).not.toContain('14 days');
    metadata.complianceSnapshot.institutionName = 'Changed live';
    expect(saved.html).not.toContain('Changed live');
  });
  it('does not query NIL for nonathletes; missing safe profile is null and read failures are not hidden', async () => {
    let calls = 0;
    const conn = { execute: async () => { calls++; return [[], []]; } } as any;
    expect(await captureBookingNilMetadataOnConnection(conn, fixture().artist)).toEqual({});
    expect(calls).toBe(0);
    expect(await captureBookingNilMetadataOnConnection(conn, { id: 2, talentType: 'athlete' })).toMatchObject({ complianceSnapshot: null });
    await expect(captureBookingNilMetadataOnConnection({ execute: async () => { throw new Error('missing NIL schema'); } } as any, { id: 2, talentType: 'athlete' })).rejects.toThrow('missing NIL schema');
  });
});
