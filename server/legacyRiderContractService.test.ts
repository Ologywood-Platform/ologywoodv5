import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TRPCError } from '@trpc/server';

const state = vi.hoisted(() => ({
  booking: {} as any, artist: {} as any, venue: {} as any, users: [] as any[], contract: null as any,
  signatures: [] as any[], revision: null as any, template: {} as any, workflow: null as any,
  queries: [] as Array<{ sql: string; args: any[] }>, queue: Promise.resolve(), templateReads: 0,
}));
vi.mock('./services/scheduleSchemaService', () => ({ ensureScheduleSchema: vi.fn(async () => {}) }));
vi.mock('./services/bookingWorkflowSchemaService', () => ({ ensureBookingWorkflowSchema: vi.fn(async () => {}),
  bookingWorkflowUnavailable: () => new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'WORKFLOW_UNAVAILABLE' }) }));
vi.mock('./services/riderTemplateService', () => ({ getRiderTemplate: vi.fn(async () => { state.templateReads++; return structuredClone(state.template); }) }));
vi.mock('./services/nilComplianceService', () => ({ getContractSafeComplianceSnapshot: vi.fn(async () => ({})) }));
vi.mock('./services/notificationService', () => ({ notifyContractFullySigned: vi.fn(async () => {}), notifyContractReadyToSign: vi.fn(async () => {}),
  notifyRiderRevisionProposed: vi.fn(async () => {}), notifyRiderRevisionApproved: vi.fn(async () => {}), notifyRiderRevisionRejected: vi.fn(async () => {}) }));
vi.mock('./email', () => ({ sendContractSigned: vi.fn(async () => true), sendContractForSignature: vi.fn(async () => true),
  sendRiderRevisionProposedEmail: vi.fn(async () => true), sendRiderRevisionDecisionEmail: vi.fn(async () => true) }));
vi.mock('./services/riderPdfService', () => ({ generateRiderPdf: vi.fn(async () => Buffer.from('fixture PDF')) }));
vi.mock('./db', () => {
  async function connection() {
    let unlock: (() => void) | null = null;
    return {
      beginTransaction: vi.fn(async () => {}),
      commit: vi.fn(async () => { unlock?.(); unlock = null; }),
      rollback: vi.fn(async () => { unlock?.(); unlock = null; }),
      release: vi.fn(),
      execute: async (sql: string, args: any[] = []) => {
        state.queries.push({ sql, args });
        if (/^SET /.test(sql)) return [[], []];
        if (/SELECT id FROM users WHERE id IN/.test(sql)) {
          const before = state.queue;
          state.queue = new Promise<void>(resolve => { unlock = resolve; });
          await before;
          return [args.map(id => ({ id })), []];
        }
        if (/SELECT .*FROM bookings WHERE id=/.test(sql)) return [[structuredClone(state.booking)], []];
        if (/SELECT \* FROM artist_profiles/.test(sql)) return [[structuredClone(state.artist)], []];
        if (/SELECT \* FROM venue_profiles/.test(sql)) return [[structuredClone(state.venue)], []];
        if (/SELECT \* FROM users WHERE id=/.test(sql)) return [state.users.filter(u => u.id === Number(args[0])).map(u => ({ ...u })), []];
        if (/SELECT \* FROM booking_workflows/.test(sql)) return [state.workflow ? [{ ...state.workflow }] : [], []];
        if (/SELECT \* FROM contracts WHERE bookingId=/.test(sql)) return [state.contract ? [structuredClone(state.contract)] : [], []];
        if (/SELECT \* FROM signatures WHERE contractId=/.test(sql)) return [structuredClone(state.signatures), []];
        if (/SELECT \* FROM rider_templates/.test(sql)) { state.templateReads++; return [[structuredClone(state.template)], []]; }
        if (/SELECT \* FROM rider_revisions/.test(sql)) return [state.revision ? [structuredClone(state.revision)] : [], []];
        if (/INSERT INTO contracts/.test(sql)) {
          state.contract = { id: 71, bookingId: args[0], artistId: args[1], venueId: args[2], riderTemplateId: args[3], contractData: JSON.parse(args[4]), status: 'pending', templateVersion: args[5], nilTermsVersion: args[6], complianceSnapshot: args[7] };
          return [{ insertId: 71, affectedRows: 1 }, []];
        }
        if (/INSERT INTO signatures/.test(sql)) {
          const id = 80 + state.signatures.length;
          state.signatures.push({ id, contractId: args[0], userId: args[1], signerRole: args[2], signerName: args[3], ipAddress: args[4], signatureData: args[5], signedAt: new Date('2026-12-09T00:00:00Z') });
          return [{ insertId: id, affectedRows: 1 }, []];
        }
        if (/UPDATE contracts SET status=/.test(sql)) { state.contract.status = args[0]; return [{ affectedRows: 1 }, []]; }
        if (/UPDATE contracts SET contractData=/.test(sql)) { state.contract.contractData = JSON.parse(args[0]); return [{ affectedRows: 1 }, []]; }
        if (/UPDATE bookings SET riderStatus=/.test(sql)) { state.booking.riderStatus = 'signed'; return [{ affectedRows: 1 }, []]; }
        if (/UPDATE bookings SET totalFee=/.test(sql)) { state.booking.totalFee = args[0]; return [{ affectedRows: 1 }, []]; }
        if (/UPDATE rider_revisions SET status=/.test(sql)) { state.revision.status = args[0]; return [{ affectedRows: 1 }, []]; }
        if (/INSERT INTO rider_revisions/.test(sql)) {
          state.revision = { id: 5, bookingId: args[0], contractId: args[1], proposedByUserId: args[2], proposedByRole: args[3], changes: JSON.parse(args[4]), status: 'pending' };
          return [{ insertId: 5, affectedRows: 1 }, []];
        }
        throw new Error(`Unexpected fixture SQL: ${sql}`);
      },
    };
  }
  return {
    getDb: vi.fn(async () => ({})), getPool: () => ({ getConnection: connection }),
    getBookingById: vi.fn(async () => ({ ...state.booking })),
    getArtistProfileById: vi.fn(async () => ({ ...state.artist })),
    getVenueProfileById: vi.fn(async () => ({ ...state.venue })),
    getUserById: vi.fn(async (id: number) => state.users.find(u => u.id === id)),
    getContractByBookingId: vi.fn(async () => state.contract ? structuredClone(state.contract) : null),
    getContractById: vi.fn(async () => state.contract ? structuredClone(state.contract) : null),
    getSignaturesByContractId: vi.fn(async () => structuredClone(state.signatures)),
    getRiderRevisionById: vi.fn(async () => state.revision ? structuredClone(state.revision) : null),
    getRiderRevisionsByBookingId: vi.fn(async () => state.revision ? [structuredClone(state.revision)] : []),
  };
});
import { signLegacyRiderContract, decideLegacyRiderRevision, setLegacyPerformanceFee, createLegacyRiderContract } from './services/legacyRiderContractService';
import { riderContractRouter } from './routers/riderContract';
import { sendContractSigned, sendContractForSignature, sendRiderRevisionDecisionEmail, sendRiderRevisionProposedEmail } from './email';
import { notifyRiderRevisionApproved, notifyRiderRevisionRejected, notifyRiderRevisionProposed } from './services/notificationService';

const signature = (actorUserId = 12) => ({ bookingId: 9, actorUserId, signerName: actorUserId === 12 ? 'Artist Legal' : 'Booker Legal',
  signatureData: actorUserId === 12 ? 'Artist Legal' : 'Booker Legal', signatureType: 'typed' as const, ipAddress: '127.0.0.1' });
const caller = (id: number, role = 'user') => riderContractRouter.createCaller({ user: { id, role }, req: { headers: {}, socket: { remoteAddress: '127.0.0.1' } }, res: {} } as any);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('PRIVATE_DATA_ENCRYPTION_KEY', 'a'.repeat(64));
  state.booking = { id: 9, artistId: 2, venueId: 3, bookingSource: 'venue_dashboard', eventDate: '2026-12-21', status: 'pending', paymentStatus: 'unpaid', totalFee: '10.00', riderTemplateId: 40 };
  state.artist = { id: 2, userId: 12, artistName: 'Artist', talentType: 'musician' };
  state.venue = { id: 3, userId: 13, organizationName: 'Venue' };
  state.users = [{ id: 12, name: 'Artist Legal', email: 'artist@example.test' }, { id: 13, name: 'Booker Legal', email: 'booker@example.test' }, { id: 44, name: 'Client' }];
  state.template = { id: 40, artistId: 2, templateName: 'Reusable rider', templateType: 'solo_artist', templateData: { formData: { performance_fee: '10.00', notes: 'Original' } } };
  state.contract = { id: 71, bookingId: 9, artistId: 2, venueId: 3, riderTemplateId: 40, contractData: { formData: { performance_fee: '10.00', notes: 'Original' } }, status: 'pending' };
  state.signatures = []; state.revision = { id: 5, bookingId: 9, contractId: 71, proposedByUserId: 13, proposedByRole: 'venue', status: 'pending', changes: { notes: { oldValue: 'Original', newValue: 'Revised', label: 'Notes' } } };
  state.workflow = null; state.queries = []; state.queue = Promise.resolve(); state.templateReads = 0;
});

describe('legacy rider commands using actual foundation user→booking locks and SQL mocks', () => {
  it('binds both signatures to the existing nested contractData, not an edited live reusable template', async () => {
    state.template.templateData.formData.performance_fee = 'junk';
    await signLegacyRiderContract(signature(12));
    state.template.templateData.formData.notes = 'Changed live';
    const result = await signLegacyRiderContract(signature(13));
    expect(result.contractStatus).toBe('fully_signed');
    expect(state.contract.contractData.formData.notes).toBe('Original');
    expect(state.templateReads).toBe(0);
    expect(state.signatures).toHaveLength(2);
    expect(state.signatures[0].signatureData).toMatch(/^enc:v1:/);
    expect(state.booking.totalFee).toBe('10.00');
    expect(state.booking.depositAmount).toBeUndefined();
    expect(state.queries.some(q => /UPDATE contracts SET contractData/.test(q.sql))).toBe(false);
  });
  it('preserves existing SignaturePad rasterized typed-image input', async () => {
    const result = await signLegacyRiderContract({ ...signature(), signatureData: 'data:image/png;base64,aGVsbG8=' });
    expect(result.contractStatus).toBe('signed_by_artist');
    expect(state.signatures).toHaveLength(1);
  });
  it('creates first snapshot inside locks, supports RiderBuilder nested fee and zero without library mutation', async () => {
    state.contract = null; state.template.templateData.formData.performance_fee = '0';
    const result = await signLegacyRiderContract(signature());
    expect(result.contractStatus).toBe('signed_by_artist');
    expect(state.contract.contractData.formData.performance_fee).toBe('0');
    const locking = state.queries.filter(q => /FOR UPDATE/.test(q.sql));
    expect(locking[0]).toMatchObject({ args: [12, 13] });
    expect(locking.map(q => q.sql).join('\n')).toMatch(/users[\s\S]*bookings[\s\S]*booking_workflows[\s\S]*contracts[\s\S]*rider_templates/);
  });
  it('uses client user ID, not colliding venue profile ID, and rejects outsider/admin signing', async () => {
    state.booking.bookingSource = 'client_booking'; state.booking.venueId = 44;
    state.venue = { id: 44, userId: 13, organizationName: 'Unrelated colliding profile' };
    await expect(signLegacyRiderContract(signature(13))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await signLegacyRiderContract({ ...signature(44), signerName: 'Client', signatureData: 'Client' })).signerRole).toBe('venue');
    await expect(caller(99, 'admin').sign({ bookingId: 9, signatureData: 'Admin', signerName: 'Admin', signatureType: 'typed' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
  it('rejects same-user artist/booker principals and no manufactured authority', async () => {
    state.venue.userId = 12;
    await expect(signLegacyRiderContract(signature())).rejects.toThrow('WORKFLOW_UNAVAILABLE');
    expect(state.signatures).toHaveLength(0);
  });
  it('serializes concurrent same-party signatures so only one append succeeds', async () => {
    const results = await Promise.allSettled([signLegacyRiderContract(signature()), signLegacyRiderContract(signature())]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(r => r.status === 'rejected')).toHaveLength(1);
    expect(state.signatures).toHaveLength(1);
  });
  it('rechecks pending revision after signing under actual contract/signature locks, rejecting safely', async () => {
    await signLegacyRiderContract(signature(13));
    await expect(decideLegacyRiderRevision({ bookingId: 9, revisionId: 5, actorUserId: 12, approve: true })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(state.contract.contractData.formData.notes).toBe('Original');
    expect(state.revision.status).toBe('pending');
    expect(state.template.templateData.formData.notes).toBe('Original');
    await decideLegacyRiderRevision({ bookingId: 9, revisionId: 5, actorUserId: 12, approve: false, reason: 'Signed terms remain unchanged' });
    expect(state.revision.status).toBe('rejected');
    expect(state.contract.contractData.formData.notes).toBe('Original');
  });
  it('serializes a sign→approval race without keeping old signatures over changed data', async () => {
    const results = await Promise.allSettled([signLegacyRiderContract(signature(13)), decideLegacyRiderRevision({ bookingId: 9, revisionId: 5, actorUserId: 12, approve: true })]);
    expect(results[0].status).toBe('fulfilled'); expect(results[1].status).toBe('rejected');
    expect(state.signatures).toHaveLength(1);
    expect(state.contract.contractData.formData.notes).toBe('Original');
  });
  it('applies unsigned revisions only to this contract snapshot and guards stale oldValue', async () => {
    await decideLegacyRiderRevision({ bookingId: 9, revisionId: 5, actorUserId: 12, approve: true });
    expect(state.contract.contractData.formData.notes).toBe('Revised');
    expect(state.template.templateData.formData.notes).toBe('Original');
    expect(state.revision.status).toBe('approved');
    state.revision.status = 'pending';
    await expect(decideLegacyRiderRevision({ bookingId: 9, revisionId: 5, actorUserId: 12, approve: true })).rejects.toThrow('Stored rider terms changed');
  });
  it('blocks fee changes after any signature, confirmation, paid state or partial status evidence', async () => {
    for (const mode of ['signed', 'confirmed', 'paid', 'status']) {
      state.booking.status = mode === 'confirmed' ? 'confirmed' : 'pending';
      state.booking.paymentStatus = mode === 'paid' ? 'deposit_paid' : 'unpaid';
      state.contract.status = mode === 'status' ? 'signed_by_artist' : 'pending';
      state.signatures = mode === 'signed' ? [{ id: 80, userId: 12, signerRole: 'artist' }] : [];
      await expect(setLegacyPerformanceFee({ bookingId: 9, actorUserId: 13, performanceFee: 20 })).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(state.booking.totalFee).toBe('10.00');
    }
  });
  it('sets unsigned zero fee on known nested snapshot and canonical booking, without changing reusable template', async () => {
    const result = await setLegacyPerformanceFee({ bookingId: 9, actorUserId: 13, performanceFee: 0 });
    expect(result.performanceFee).toBe(0);
    expect(state.booking.totalFee).toBe('0.00');
    expect(state.contract.contractData.formData.performance_fee).toBe('0.00');
    expect(state.template.templateData.formData.performance_fee).toBe('10.00');
  });
  it('rejects managed service mutation under marker lock even if caller is actual owner', async () => {
    state.workflow = { id: 90, bookingId: 9, policyVersion: 1, revision: 1, artistUserId: 12, bookerUserId: 13 };
    await expect(signLegacyRiderContract(signature())).rejects.toThrow('Use booking checklist');
    await expect(createLegacyRiderContract(9, 12)).rejects.toThrow('Use booking checklist');
    await expect(setLegacyPerformanceFee({ bookingId: 9, actorUserId: 13, performanceFee: 30 })).rejects.toThrow('Use booking checklist');
    expect(state.signatures).toHaveLength(0);
  });
});

describe('mounted rider router private legacy presentations', () => {
  it('renders signed stored data after template edits without fetching or overlaying current terms', async () => {
    await signLegacyRiderContract(signature());
    state.template.templateData.formData.notes = '<script>Changed live</script>';
    const result = await caller(13).getRiderPreview({ bookingId: 9 });
    expect(result.html).toContain('reconstructed known snapshot');
    expect(result.html).toContain('Original');
    expect(result.html).not.toContain('Changed live');
    expect(result.presentationKind).toBe('legacy_known_snapshot');
    expect(state.templateReads).toBe(0);
    const download = await caller(13).downloadPdf({ bookingId: 9 });
    expect(download.filename).toContain('reconstructed-known-snapshot.pdf');
    expect(Buffer.from(download.pdf, 'base64').subarray(0, 4).toString()).toBe('%PDF');
    expect(download.presentationKind).toBe('legacy_known_snapshot');
    const nilDownload = await caller(13).downloadNILContractPdf({ bookingId: 9 });
    expect(Buffer.from(nilDownload.pdf, 'base64').subarray(0, 4).toString()).toBe('%PDF');
    expect(state.templateReads).toBe(0);
  });
  it('denies outsider preview, download, getForBooking, NIL and revision access', async () => {
    for (const proc of ['getRiderPreview', 'downloadPdf', 'getForBooking', 'generateNILContract', 'downloadNILContractPdf', 'getRevisions'] as const) {
      await expect(caller(99)[proc]({ bookingId: 9 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    }
  });
  it('requires the other actual party to approve revision and guards signed pending proposals in mounted mutation', async () => {
    await expect(caller(13).approveRevision({ revisionId: 5 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await signLegacyRiderContract(signature());
    await expect(caller(12).approveRevision({ revisionId: 5 })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(state.revision.status).toBe('pending');
  });
  it('preserves countersign/fully-signed emails after commits without checkout or financial writes', async () => {
    await caller(12).sign({ bookingId: 9, signerName: 'Artist Legal', signatureData: 'Artist Legal', signatureType: 'typed' });
    expect(sendContractForSignature).toHaveBeenCalledWith(expect.objectContaining({ to: 'booker@example.test' }));
    await caller(13).sign({ bookingId: 9, signerName: 'Booker Legal', signatureData: 'Booker Legal', signatureType: 'typed' });
    expect(sendContractSigned).toHaveBeenCalledTimes(2);
    expect(state.booking.totalFee).toBe('10.00');
    expect(state.queries.some(q => /UPDATE bookings SET (totalFee|depositAmount)/.test(q.sql))).toBe(false);
  });
  it('preserves revision approval/rejection notifications only after guarded success', async () => {
    await caller(12).approveRevision({ revisionId: 5 });
    expect(notifyRiderRevisionApproved).toHaveBeenCalledWith(expect.objectContaining({ recipientUserId: 13 }));
    expect(sendRiderRevisionDecisionEmail).toHaveBeenCalledWith(expect.objectContaining({ decision: 'approved' }));
    state.revision.status = 'pending';
    await caller(12).rejectRevision({ revisionId: 5, reason: 'Please discuss' });
    expect(notifyRiderRevisionRejected).toHaveBeenCalledWith(expect.objectContaining({ reason: 'Please discuss' }));
    expect(sendRiderRevisionDecisionEmail).toHaveBeenCalledWith(expect.objectContaining({ decision: 'rejected' }));
  });
  it('preserves guarded revision proposal and notifications with escaped email labels', async () => {
    const result = await caller(13).proposeRevision({ bookingId: 9, changes: { notes: { oldValue: 'Original', newValue: 'Revised', label: '<script>label</script>' } } });
    expect(result.revisionId).toBe(5);
    expect(notifyRiderRevisionProposed).toHaveBeenCalledWith(expect.objectContaining({ recipientUserId: 12 }));
    expect(sendRiderRevisionProposedEmail).toHaveBeenCalledWith(expect.objectContaining({ changeLabels: ['&lt;script&gt;label&lt;/script&gt;'] }));
    expect(state.contract.contractData.formData.notes).toBe('Original');
  });
});
