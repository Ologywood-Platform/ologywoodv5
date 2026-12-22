import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TRPCError } from '@trpc/server';

const f = vi.hoisted(() => ({
  sql: null as any, artist: null as any, venue: null as any,
  createBooking: vi.fn(), updateBooking: vi.fn(), getBooking: vi.fn(),
  locks: vi.fn(), check: vi.fn(), scheduleGuard: vi.fn(), workflowGuard: vi.fn(),
  email: vi.fn(), notification: vi.fn(), legacyCancel: vi.fn(), rider: vi.fn(),
  reserveBudget: vi.fn(),
}));

// Keep the actual appRouter, bookingWorkflowRouter, schedule confirmation service,
// workflow service and frozen agreement builder. Replace persistence and delivery only.
// The actual performance-request budget policy runs against this durable transport boundary.
vi.mock('./services/securityOperationBudget', () => ({ reserveSecurityBudget: f.reserveBudget }));
vi.mock('./db', async original => ({
  ...await original<typeof import('./db')>(),
  getDb: vi.fn(async () => ({})), getPool: () => f.sql,
  getBookingById: f.getBooking, createBooking: f.createBooking, updateBooking: f.updateBooking,
  getArtistProfileByUserId: vi.fn(async (id: number) => id === 101 ? f.artist : undefined),
  getArtistProfileById: vi.fn(async (id: number) => id === 500 ? f.artist : undefined),
  getVenueProfileByUserId: vi.fn(async (id: number) => id === 202 ? f.venue : undefined),
  getVenueProfileById: vi.fn(async (id: number) => id === 800 ? f.venue : undefined),
  getUserById: vi.fn(async (id: number) => f.sql.users.find((u: any) => u.id === id)),
  isDateBlockedForVenue: vi.fn(async () => ({ blocked: false })),
}));
vi.mock('./services/scheduleSchemaService', () => ({ ensureScheduleSchema: f.scheduleGuard }));
vi.mock('./services/bookingWorkflowSchemaService', async original => ({
  ...await original<typeof import('./services/bookingWorkflowSchemaService')>(),
  ensureBookingWorkflowSchema: f.workflowGuard,
}));
vi.mock('./services/scheduleService', async original => ({
  ...await original<typeof import('./services/scheduleService')>(),
  withScheduleLock: f.locks, assertNoScheduleConflict: f.check,
}));
vi.mock('./services/bookingAgreementNilCaptureService', async original => ({
  ...await original<typeof import('./services/bookingAgreementNilCaptureService')>(),
  captureBookingNilMetadataOnConnection: vi.fn(async () => ({})),
}));
vi.mock('./services/privateDataEncryption', () => ({
  encryptPrivateData: (value: string) => 'enc:v1:' + Buffer.from(value).toString('base64'),
}));
vi.mock('./services/riderTemplateService', () => ({ getDefaultRiderForArtist: f.rider }));
vi.mock('./services/bookingCancellation', () => ({ cancelBooking: f.legacyCancel }));
vi.mock('./email', async original => ({
  ...await original<typeof import('./email')>(),
  sendPerformanceRequestEmail: f.email, sendBookingCancellationEmail: f.email,
}));
vi.mock('./services/emailService', async original => ({
  ...await original<typeof import('./services/emailService')>(), sendBookingConfirmationEmail: f.email,
}));
vi.mock('./services/notificationService', async original => ({
  ...await original<typeof import('./services/notificationService')>(),
  notifyBookingConfirmed: f.notification, notifyBookingCancelled: f.notification,
  notifyPerformanceRequest: f.notification,
}));
vi.mock('./_core/logger', () => ({ logger: { trpcCall: vi.fn(), trpcError: vi.fn() } }));

import { appRouter } from './routers';
import { confirmScheduledBooking } from './services/bookingScheduleService';
import { enrollNewBookingOnConnection } from './services/bookingWorkflowService';

class FictionalSql {
  booking: any = {
    id: 9, artistId: 500, venueId: 800, bookingSource: 'artist_request',
    eventDate: '2027-01-20', eventDetails: 'Fictional concert', status: 'pending', paymentStatus: 'unpaid',
    totalFee: '100.00', depositAmount: null, guaranteeAmount: null, doorSplitArtistPercent: null,
    paymentTermsType: 'flat_guarantee', riderTemplateId: null,
    scheduleStartAt: null, scheduleEndAt: null, scheduleTimezone: 'UTC', scheduleAllDay: true,
    preparationMinutes: 0, travelMinutes: 0,
  };
  users = [{ id: 101, name: 'Fictional artist', email: 'artist@test.invalid', emailVerified: true },
    { id: 202, name: 'Fictional booker', email: 'booker@test.invalid', emailVerified: true }];
  pendingRequests: any[] = [];
  workflow: any = null;
  versions: any[] = [];
  consents: any[] = [];
  calls: Array<[string, any[]]> = [];
  seq = 0;
  missingMarkerTable = false;
  save() { return JSON.stringify({ booking: this.booking, workflow: this.workflow, versions: this.versions, consents: this.consents, seq: this.seq }); }
  restore(saved: string) { Object.assign(this, JSON.parse(saved)); }
  async getConnection() { return this; }
  release() {}
  async execute(sql: string, values: any[] = []): Promise<any> {
    const q = sql.replace(/\s+/g, ' ').trim();
    this.calls.push([q, values]);
    if (q.startsWith('SET ')) return [{}, []];
    if (q.includes('FROM artist_profiles')) return [[f.artist], []];
    if (q.includes('FROM venue_profiles')) return [[f.venue], []];
    if (q.includes('FROM users')) return [this.users.filter(u => u.id === Number(values[0])), []];
    if (q.includes('FROM bookings WHERE id=')) return [[{ ...this.booking }], []];
    if (q.includes('FROM booking_workflows')) {
      if (this.missingMarkerTable) throw new Error('Fictional missing marker table');
      return [this.workflow ? [{ ...this.workflow }] : [], []];
    }
    if (q.startsWith('INSERT INTO booking_workflows')) {
      this.workflow = { id: ++this.seq, bookingId: values[0], policyVersion: 1, revision: 1,
        artistUserId: values[1], bookerUserId: values[2], candidateVersionId: null, effectiveVersionId: null };
      return [{ insertId: this.seq }, []];
    }
    if (q.startsWith('UPDATE booking_workflows')) {
      if (q.includes('effectiveVersionId=candidateVersionId')) {
        this.workflow.effectiveVersionId = this.workflow.candidateVersionId; this.workflow.revision++;
      } else if (q.includes('revision=revision+1')) this.workflow.revision++;
      else this.workflow.candidateVersionId = values[0];
      return [{ affectedRows: 1 }, []];
    }
    if (q.startsWith('INSERT INTO booking_agreement_versions')) {
      const keys = ['bookingId', 'versionNumber', 'parentVersionId', 'createdByUserId', 'requestId', 'changeReason', 'packageJson', 'packageHash', 'unsignedHtml', 'htmlSha256'];
      this.versions.push({ id: ++this.seq, ...Object.fromEntries(keys.map((k, i) => [k, values[i]])) });
      return [{ insertId: this.seq }, []];
    }
    if (q.includes('FROM booking_agreement_versions')) return [this.versions.filter(v => v.id === Number(values[0]) && v.bookingId === Number(values[1])), []];
    if (q.startsWith('INSERT INTO booking_agreement_consents')) {
      const keys = ['bookingId', 'versionId', 'party', 'kind', 'actorUserId', 'packageHash', 'requestId', 'payloadHash', 'signatureType', 'signerName', 'signatureEncrypted', 'evidenceJson'];
      this.consents.push({ id: ++this.seq, ...Object.fromEntries(keys.map((k, i) => [k, values[i]])) });
      return [{ insertId: this.seq }, []];
    }
    if (q.includes('FROM booking_agreement_consents')) {
      const list = q.includes('actorUserId=?') ? this.consents.filter(c => c.actorUserId === values[1] && c.requestId === values[2]) : this.consents.filter(c => c.versionId === values[1]);
      return [list.map(c => ({ ...c })), []];
    }
    if (q.includes('FROM booking_payment_receipts') || q.includes('FROM booking_rider_document_links') || q.includes('FROM venue_contracts')) return [[], []];
    if (q.startsWith("UPDATE bookings SET status='confirmed'")) {
      if (this.booking.status !== 'pending') return [{ affectedRows: 0 }, []];
      this.booking.status = 'confirmed'; return [{ affectedRows: 1 }, []];
    }
    if (q.startsWith("UPDATE bookings SET status='cancelled'")) {
      this.booking.status = 'cancelled'; return [{ affectedRows: 1 }, []];
    }
    if (q.includes('FROM availability')) return [[], []];
    if (q.startsWith('SELECT id FROM bookings WHERE artistId=? AND venueId=?') && q.includes("bookingSource='artist_request'") && q.includes("status='pending'") && q.includes('FOR UPDATE')) {
      return [this.pendingRequests.filter(row => row.artistId === values[0] && row.venueId === values[1] && row.bookingSource === 'artist_request' && row.status === 'pending' && new Date(row.eventDate) >= values[2] && new Date(row.eventDate) < values[3]).map(row => ({ id: row.id })), []];
    }
    if (q.includes('FROM bookings WHERE artistId=')) return [['confirmed', 'completed'].includes(this.booking.status) ? [{ id: 9 }] : [], []];
    if (q.startsWith('INSERT INTO availability') || q.startsWith('INSERT INTO notifications')) return [{ affectedRows: 1, insertId: ++this.seq }, []];
    throw new Error(`Unmocked fictional SQL: ${q}`);
  }
}

const context = (id: number, role: string) => ({ user: { ...f.sql.users.find((user: any) => user.id === id), id, role }, req: { headers: {}, ip: '127.0.0.1' }, res: {} }) as any;
const artistCaller = () => appRouter.createCaller(context(101, 'artist'));
const bookerCaller = () => appRouter.createCaller(context(202, 'venue'));
let request = 0;
function command(extra: Record<string, any> = {}) {
  return { bookingId: 9, expectedRevision: f.sql.workflow.revision, versionId: f.sql.workflow.candidateVersionId,
    expectedHash: f.sql.versions[0].packageHash, requestId: 'fictional-request-' + (++request), ...extra };
}
async function ready() {
  await enrollNewBookingOnConnection(f.sql, f.sql.booking);
  const stale = command();
  for (const caller of [artistCaller(), bookerCaller()]) await caller.bookingWorkflow.approvePackage({ ...command(), explicitPolicyConsent: true });
  for (const [caller, name] of [[artistCaller(), 'Fictional artist'], [bookerCaller(), 'Fictional booker']] as const) {
    await caller.bookingWorkflow.signPackage({ ...command(), signatureType: 'typed', signatureData: name, signerName: name, explicitTermsConsent: true, explicitAuthorityConsent: true });
  }
  expect((await artistCaller().bookingWorkflow.getSnapshot({ bookingId: 9 })).canConfirm).toBe(true);
  return stale;
}
function clearEffects() {
  f.sql.calls = []; f.check.mockClear(); f.notification.mockClear(); f.email.mockClear(); f.updateBooking.mockClear(); f.legacyCancel.mockClear(); f.locks.mockClear();
}
async function expectNoWrites(saved: string) {
  // Flush fire-and-forget notification work before asserting the denial boundary.
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(f.sql.save()).toBe(saved);
  expect(f.sql.calls.filter(([q]: [string]) => /^(INSERT|UPDATE|DELETE)\b/.test(q))).toEqual([]);
  for (const edge of [f.check, f.notification, f.email, f.updateBooking, f.legacyCancel]) expect(edge).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks(); request = 0;
  f.artist = { id: 500, userId: 101, artistName: 'Fictional artist' };
  f.venue = { id: 800, userId: 202, organizationName: 'Fictional room', location: 'Fictional city' };
  f.sql = new FictionalSql();
  f.getBooking.mockImplementation(async () => ({ ...f.sql.booking }));
  f.scheduleGuard.mockResolvedValue(undefined); f.workflowGuard.mockResolvedValue(undefined);
  f.check.mockResolvedValue(undefined); f.rider.mockResolvedValue(null);
  f.reserveBudget.mockReset().mockResolvedValue(undefined);
  f.email.mockResolvedValue(undefined); f.notification.mockResolvedValue(undefined);
  f.locks.mockImplementation(async (_owners: number[], work: any) => {
    const saved = f.sql.save();
    try { return await work(f.sql); } catch (error) { f.sql.restore(saved); throw error; }
  });
  f.createBooking.mockImplementation(async (data: any) => {
    // Fictional database mirrors the persisted enum default, then uses actual enrollment.
    f.sql.booking = { ...f.sql.booking, ...data, paymentTermsType: data.paymentTermsType ?? 'flat_guarantee' };
    await enrollNewBookingOnConnection(f.sql, f.sql.booking);
    return { ...f.sql.booking };
  });
  f.legacyCancel.mockImplementation(async () => { f.sql.booking.status = 'cancelled'; return { success: true }; });
});

const requiredRoute = { code: 'BAD_REQUEST', message: expect.stringContaining('bookingWorkflow.confirm') };

describe('actual retained confirmation routes reject managed packages', () => {
  it.each(['artist', 'booker'])('denies ready managed %s confirmation with stale legacy UI input before every side effect', async party => {
    const stale = await ready();
    expect(stale.expectedRevision).toBeLessThan(f.sql.workflow.revision);
    clearEffects(); const saved = f.sql.save();
    const result = party === 'artist' ? artistCaller().booking.updateStatus({ id: 9, status: 'confirmed' }) : bookerCaller().booking.venueRespond({ id: 9, status: 'confirmed' });
    await expect(result).rejects.toMatchObject(requiredRoute);
    await expectNoWrites(saved);
    expect(f.locks).toHaveBeenCalledWith([101, 202], expect.any(Function));
    const bookingLock = f.sql.calls.findIndex(([q]: [string]) => q.includes('FROM bookings') && q.includes('FOR UPDATE'));
    const markerLock = f.sql.calls.findIndex(([q]: [string]) => q.includes('FROM booking_workflows') && q.includes('FOR UPDATE'));
    expect(bookingLock).toBeGreaterThanOrEqual(0); expect(markerLock).toBeGreaterThan(bookingLock);
    expect(f.sql.calls.some(([q]: [string]) => q.includes('FROM booking_agreement_versions'))).toBe(false);
  });
  it.each(['artist', 'booker'])('does not return a misleading managed already-confirmed success for %s', async party => {
    await ready(); await artistCaller().bookingWorkflow.confirm(command()); clearEffects(); const saved = f.sql.save();
    await expect(party === 'artist' ? artistCaller().booking.updateStatus({ id: 9, status: 'confirmed' }) : bookerCaller().booking.venueRespond({ id: 9, status: 'confirmed' })).rejects.toMatchObject(requiredRoute);
    await expectNoWrites(saved);
  });
  it.each(['artist', 'booker'])('preserves markerless legacy %s confirmation, notifications and all-day reservation', async party => {
    await expect(party === 'artist' ? artistCaller().booking.updateStatus({ id: 9, status: 'confirmed' }) : bookerCaller().booking.venueRespond({ id: 9, status: 'confirmed' })).resolves.toEqual({ success: true });
    expect(f.sql.booking.status).toBe('confirmed'); expect(f.sql.workflow).toBeNull(); expect(f.sql.versions).toEqual([]);
    expect(f.notification).toHaveBeenCalledTimes(2);
    expect(f.email).toHaveBeenCalledTimes(party === 'artist' ? 2 : 1);
    expect(f.sql.calls.some(([q]: [string]) => q.startsWith('INSERT INTO availability'))).toBe(true);
    clearEffects(); const saved = f.sql.save();
    await expect(party === 'artist' ? artistCaller().booking.updateStatus({ id: 9, status: 'confirmed' }) : bookerCaller().booking.venueRespond({ id: 9, status: 'confirmed' })).resolves.toEqual({ success: true });
    await expectNoWrites(saved);
  });
  it.each(['artist', 'booker'])('preserves managed %s cancellation without automatic refund or payment downgrade', async party => {
    await ready(); f.sql.booking.paymentStatus = 'deposit_paid'; clearEffects();
    await expect(party === 'artist' ? artistCaller().booking.updateStatus({ id: 9, status: 'cancelled' }) : bookerCaller().booking.venueRespond({ id: 9, status: 'cancelled' })).resolves.toEqual({ success: true });
    expect(f.sql.booking.status).toBe('cancelled'); expect(f.sql.booking.paymentStatus).toBe('deposit_paid');
    expect(f.legacyCancel).not.toHaveBeenCalled();
    expect(f.sql.calls.filter(([q]: [string]) => q.startsWith('INSERT INTO notifications'))).toHaveLength(2);
    expect(f.sql.workflow.effectiveVersionId).toBeNull();
  });
});

describe('exported unversioned schedule service cannot bypass the managed boundary', () => {
  it.each([['artist', 101, 'pending'], ['venue', 202, 'pending'], ['artist', 101, 'confirmed'], ['venue', 202, 'confirmed']] as const)('rejects %s actor %s on ready managed %s before projection or writes', async (party, actor, status) => {
    await ready(); if (status === 'confirmed') await artistCaller().bookingWorkflow.confirm(command());
    clearEffects(); const saved = f.sql.save();
    await expect(confirmScheduledBooking(9, actor, party)).rejects.toMatchObject(requiredRoute);
    await expectNoWrites(saved);
  });
  it.each(['missing', 'corrupt'])('fails closed on %s workflow membership instead of legacy fallback', async failure => {
    if (failure === 'missing') f.sql.missingMarkerTable = true;
    else f.sql.workflow = { id: 1, bookingId: 9, policyVersion: 99, revision: 1 };
    const saved = f.sql.save();
    await expect(confirmScheduledBooking(9, 101, 'artist')).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
    await expectNoWrites(saved);
  });
  it('preserves actual-party authorization on markerless service callers', async () => {
    const saved = f.sql.save();
    await expect(confirmScheduledBooking(9, 202, 'artist')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expectNoWrites(saved);
  });
});

describe('canonical artist exact-version confirmation remains the sole managed command', () => {
  it('rejects booker authority, stale revision/version/hash and missing request ID, then confirms the exact artist CAS', async () => {
    const stale = await ready(); clearEffects(); const saved = f.sql.save();
    await expect(bookerCaller().bookingWorkflow.confirm(command())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    for (const input of [stale, command({ versionId: 999 }), command({ expectedHash: 'a'.repeat(64) })]) {
      await expect(artistCaller().bookingWorkflow.confirm(input)).rejects.toMatchObject({ code: 'CONFLICT' });
    }
    const { requestId: _request, ...missingRequest } = command();
    await expect(artistCaller().bookingWorkflow.confirm(missingRequest as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expectNoWrites(saved); clearEffects();
    const exact = command();
    await expect(artistCaller().bookingWorkflow.confirm(exact)).resolves.toMatchObject({ bookingStatus: 'confirmed', effective: { versionId: exact.versionId, hash: exact.expectedHash } });
    expect(f.sql.booking.status).toBe('confirmed'); expect(f.sql.workflow.effectiveVersionId).toBe(exact.versionId);
    expect(f.sql.calls.some(([q]: [string]) => q.startsWith('INSERT INTO availability'))).toBe(true);
  });
});

const performanceInput = { venueId: 800, eventName: 'Fictional performance', eventDate: '2027-01-20', eventTime: '20:00', message: 'Fictional request' };
describe('actual requestToPerform persists the selected frozen compensation model', () => {
  it('rejects an unverified account before budget, persistence, schedule or delivery', async () => {
    f.sql.users[0].emailVerified = false;
    const saved = f.sql.save();
    await expect(artistCaller().booking.requestToPerform(performanceInput)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(f.reserveBudget).not.toHaveBeenCalled();
    expect(f.createBooking).not.toHaveBeenCalled();
    expect(f.scheduleGuard).not.toHaveBeenCalled();
    await expectNoWrites(saved);
  });
  it.each(['TOO_MANY_REQUESTS', 'SERVICE_UNAVAILABLE'] as const)('fails closed on %s from the durable budget before persistence, schedule or delivery', async code => {
    f.reserveBudget.mockRejectedValueOnce(new TRPCError({ code }));
    const saved = f.sql.save();
    await expect(artistCaller().booking.requestToPerform(performanceInput)).rejects.toMatchObject({ code });
    expect(f.reserveBudget).toHaveBeenCalledWith({ operation: 'email-request:account:15m', subjectId: 'account:101', limit: 5, windowSeconds: 900 });
    expect(f.createBooking).not.toHaveBeenCalled();
    expect(f.scheduleGuard).not.toHaveBeenCalled();
    await expectNoWrites(saved);
  });
  it('retains notes and proposed event counts in both the booking and frozen package', async () => {
    const message = 'Original request notes\n\nProposed event arrangements (artist review required):\nPerformers and crew for this event: 3\nExpected audience size: 200';
    await artistCaller().booking.requestToPerform({ ...performanceInput, message });
    const details = performanceInput.eventName + '\n\n' + message;
    expect(f.reserveBudget).toHaveBeenCalledWith({ operation: 'email-request:account:15m', subjectId: 'account:101', limit: 5, windowSeconds: 900 });
    expect(f.reserveBudget).toHaveBeenCalledWith({ operation: 'performance-request:recipient:5m', subjectId: 'account:202', limit: 1, windowSeconds: 300 });
    expect(f.reserveBudget.mock.invocationCallOrder.at(-1)!).toBeLessThan(f.createBooking.mock.invocationCallOrder[0]);
    expect(f.email).toHaveBeenCalledWith(expect.objectContaining({ venueEmail: 'booker@test.invalid' }));
    expect(f.createBooking).toHaveBeenCalledWith(expect.objectContaining({ eventDetails: details }));
    expect(f.sql.booking.eventDetails).toBe(details);
    const pkg = JSON.parse(f.sql.versions[0].packageJson);
    expect(pkg.termsText).toContain(details);
    expect(pkg.termsHtml).toContain('Performers and crew for this event: 3');
    expect(pkg.termsHtml).toContain('Expected audience size: 200');
    expect(f.sql.consents).toEqual([]);
    expect(f.sql.booking.status).toBe('pending');
  });
  it('accepts the exact combined event-detail limit without truncating notes', async () => {
    const message = 'x'.repeat(10_000 - performanceInput.eventName.length - 2);
    await artistCaller().booking.requestToPerform({ ...performanceInput, message });
    expect(f.sql.booking.eventDetails).toHaveLength(10_000);
    expect(f.sql.booking.eventDetails).toBe(performanceInput.eventName + '\n\n' + message);
  });
  it('rejects oversized combined event names and messages before persistence or delivery', async () => {
    const saved = f.sql.save();
    await expect(artistCaller().booking.requestToPerform({ ...performanceInput, message: 'x'.repeat(10_000) })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.createBooking).not.toHaveBeenCalled();
    expect(f.reserveBudget).not.toHaveBeenCalled();
    expect(f.scheduleGuard).not.toHaveBeenCalled();
    expect(f.email).not.toHaveBeenCalled();
    await expectNoWrites(saved);
  });
  it.each(['door_split', 'guarantee_vs_percentage', 'flat_guarantee'] as const)('persists selected %s without database default override or invented financial terms', async paymentTermsType => {
    await expect(artistCaller().booking.requestToPerform({ ...performanceInput, paymentTermsType })).resolves.toEqual({ success: true, bookingId: 9 });
    expect(f.createBooking).toHaveBeenCalledWith(expect.objectContaining({ paymentTermsType, totalFee: null, status: 'pending', bookingSource: 'artist_request' }));
    expect(f.sql.booking.paymentTermsType).toBe(paymentTermsType);
    const pkg = JSON.parse(f.sql.versions[0].packageJson);
    expect(pkg.financial).toMatchObject({ type: paymentTermsType, totalMinor: null, guaranteeMinor: null, artistPercent: null, depositMinor: null });
    expect(pkg.approvalBlockers).toContain(paymentTermsType === 'flat_guarantee' ? 'financial.total_missing' : 'financial.artist_percent_missing');
    if (paymentTermsType === 'guarantee_vs_percentage') expect(pkg.approvalBlockers).toContain('financial.guarantee_missing');
    expect((await artistCaller().bookingWorkflow.getSnapshot({ bookingId: 9 })).canConfirm).toBe(false);
    await expect(artistCaller().bookingWorkflow.approvePackage({ ...command(), explicitPolicyConsent: true })).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('NOT_READY') });
    expect(f.sql.consents).toEqual([]); expect(f.sql.booking.status).toBe('pending');
    expect(f.email).toHaveBeenCalledWith(expect.objectContaining({ paymentTermsType }));
  });
  it.each(['door_split', 'guarantee_vs_percentage'] as const)('preserves explicit zero proposed fee for %s without inferring percentage or guarantee', async paymentTermsType => {
    await artistCaller().booking.requestToPerform({ ...performanceInput, paymentTermsType, proposedFee: 0 });
    expect(f.sql.booking.totalFee).toBe('0');
    expect(JSON.parse(f.sql.versions[0].packageJson).financial).toMatchObject({ type: paymentTermsType, totalMinor: 0, artistPercent: null, guaranteeMinor: null });
  });
  it('preserves the existing flat-guarantee default when no model was selected', async () => {
    await artistCaller().booking.requestToPerform({ ...performanceInput, proposedFee: 125.25 });
    expect(f.sql.booking.totalFee).toBe('125.25');
    expect(JSON.parse(f.sql.versions[0].packageJson).financial).toMatchObject({ type: 'flat_guarantee', totalMinor: 12525 });
  });
  it('retains the existing sub-cent input behavior but canonical financial validation blocks consent', async () => {
    await artistCaller().booking.requestToPerform({ ...performanceInput, proposedFee: 1.001 });
    const pkg = JSON.parse(f.sql.versions[0].packageJson);
    expect(f.sql.booking.totalFee).toBe('1.001');
    expect(pkg.approvalBlockers).toContain('financial.totalFee.invalid');
    expect(pkg.financial.totalMinor).toBeNull();
    await expect(artistCaller().bookingWorkflow.approvePackage({ ...command(), explicitPolicyConsent: true })).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('NOT_READY') });
    expect(f.sql.consents).toEqual([]); expect(f.sql.booking.status).toBe('pending');
  });
  it.each([{ paymentTermsType: 'unknown' }, { proposedFee: -1 }])('rejects invalid input %j before persistence or delivery', async invalid => {
    const saved = f.sql.save();
    await expect(artistCaller().booking.requestToPerform({ ...performanceInput, ...invalid } as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.reserveBudget).not.toHaveBeenCalled();
    expect(f.createBooking).not.toHaveBeenCalled(); expect(f.scheduleGuard).not.toHaveBeenCalled(); await expectNoWrites(saved);
  });
});
