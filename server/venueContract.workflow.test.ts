import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { TRPCError } from '@trpc/server';

const f = vi.hoisted(() => ({
  sql: null as any, schemaFailure: false, duringDiscovery: null as (() => void) | null,
  duringOwnerLock: null as (() => void) | null, active: 0,
  storage: vi.fn(), email: vi.fn(), signatureEmail: vi.fn(), signedEmail: vi.fn(), notify: vi.fn(),
  getDb: vi.fn(), getPool: vi.fn(), subscription: vi.fn(),
  rawCreate: vi.fn(), rawUpdate: vi.fn(), rawDelete: vi.fn(), rawSignature: vi.fn(),
}));
vi.mock('./db', () => ({
  getDb: f.getDb, getPool: f.getPool,
  getVenueContractById: vi.fn(async (id: number) => {
    if (f.active) throw new Error('Pool read inside canonical transaction');
    const value = f.sql.contracts.find((c: any) => c.id === id);
    const discovered = value ? { ...value } : undefined;
    f.duringDiscovery?.(); f.duringDiscovery = null;
    return discovered;
  }),
  getSubscriptionByUserId: f.subscription,
  getBookingById: vi.fn(async (id: number) => f.sql.bookings.find((b: any) => b.id === id)),
  getArtistProfileById: vi.fn(async (id: number) => f.sql.artists.find((a: any) => a.id === id)),
  getVenueProfileById: vi.fn(async (id: number) => f.sql.venues.find((v: any) => v.id === id)),
  getUserById: vi.fn(async (id: number) => f.sql.users.find((u: any) => u.id === id)),
  getVenueContractsByBookingId: vi.fn(async (id: number) => f.sql.contracts.filter((c: any) => c.bookingId === id)),
  getVenueContractSignatures: vi.fn(async (id: number) => f.sql.signatures.filter((s: any) => s.venueContractId === id)),
  createVenueContract: f.rawCreate, updateVenueContract: f.rawUpdate,
  deleteVenueContract: f.rawDelete, createVenueContractSignature: f.rawSignature,
}));
vi.mock('./services/bookingWorkflowSchemaService', () => ({
  ensureBookingWorkflowSchema: vi.fn(async () => { if (f.schemaFailure) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'WORKFLOW_UNAVAILABLE' }); }),
  bookingWorkflowUnavailable: () => new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'WORKFLOW_UNAVAILABLE' }),
}));
vi.mock('./services/scheduleSchemaService', () => ({ ensureScheduleSchema: vi.fn(async () => {}) }));
vi.mock('./services/bookingAgreementNilCaptureService', () => ({ captureBookingNilMetadataOnConnection: vi.fn(async () => ({})) }));
vi.mock('./storage', () => ({ storagePut: f.storage }));
vi.mock('./email', () => ({ sendEmail: f.email, sendContractForSignature: f.signatureEmail, sendContractSigned: f.signedEmail }));
vi.mock('./services/notificationService', () => ({
  notifyContractReadyToSign: f.notify, notifyContractFullySigned: f.notify, notifyVenueContractDeclined: f.notify,
}));
vi.mock('./_core/logger', () => ({ logger: { trpcCall: vi.fn(), trpcError: vi.fn() } }));

import { venueContractRouter } from './routers/venueContract';
import { encryptPrivateData, decryptPrivateData } from './services/privateDataEncryption';

class SqlMemory {
  bookings: any[] = [{ id: 9, artistId: 500, venueId: 800, bookingSource: 'venue_dashboard', status: 'pending', paymentStatus: 'unpaid',
    eventDate: '2026-12-01', eventDetails: 'Fixture event', totalFee: '100.00' }];
  artists = [{ id: 500, userId: 101, artistName: 'Artist' }];
  venues = [{ id: 800, userId: 202, organizationName: 'Venue' }, { id: 202, userId: 999, organizationName: 'Colliding outsider venue' }];
  users = [{ id: 101, name: 'Artist', email: 'artist@test.invalid' }, { id: 202, name: 'Booker', email: 'booker@test.invalid' },
    { id: 999, name: 'Outsider', email: 'outsider@test.invalid' }];
  contracts: any[] = [{ id: 70, bookingId: 9, artistId: 500, venueId: 800, title: 'Venue terms', description: null,
    contractType: 'platform_generated', contractData: { customTerms: 'Original terms' }, status: 'draft',
    expiresAt: null, viewedAt: null, sentAt: null, fileUrl: null, createdAt: new Date(), updatedAt: new Date() }];
  signatures: any[] = [];
  workflows: any[] = [];
  calls: Array<{ connection: number; transaction: boolean; sql: string; values: any[] }> = [];
  nextConnection = 0; seq = 80; failQuery = ''; failSignatureUpdate = false;
  gate = Promise.resolve();
  save() { return structuredClone({ bookings: this.bookings, contracts: this.contracts, signatures: this.signatures, workflows: this.workflows, seq: this.seq }); }
  restore(value: any) { Object.assign(this, value); }
  async getConnection() {
    if (f.active) throw new Error('Nested pool connection inside canonical transaction');
    return new FixtureConnection(this, ++this.nextConnection);
  }
}
class FixtureConnection {
  transaction = false; locked = false; saved: any; releaseLock: (() => void) | null = null;
  constructor(readonly db: SqlMemory, readonly id: number) {}
  async beginTransaction() { this.transaction = true; }
  async commit() { this.unlock(); }
  async rollback() { if (this.saved) this.db.restore(this.saved); this.unlock(); }
  release() { if (this.locked) throw new Error('Transaction released without commit or rollback'); }
  unlock() { if (this.locked) { f.active--; this.locked = false; this.releaseLock?.(); } this.transaction = false; }
  async execute(sql: string, values: any[] = []): Promise<any> {
    const q = sql.replace(/\s+/g, ' ').trim();
    this.db.calls.push({ connection: this.id, transaction: this.transaction, sql: q, values });
    if (this.db.failQuery && q.includes(this.db.failQuery)) throw new Error('Fixture SQL failure');
    if (q.startsWith('SET ')) return [{}, []];
    if (q.startsWith('SELECT id FROM users WHERE id IN')) {
      const prior = this.db.gate;
      this.db.gate = new Promise<void>(resolve => { this.releaseLock = resolve; });
      await prior;
      this.locked = true; f.active++;
      f.duringOwnerLock?.(); f.duringOwnerLock = null;
      this.saved = this.db.save();
      return [this.db.users.filter(u => values.includes(u.id)), []];
    }
    if (/^(INSERT|UPDATE|DELETE)/.test(q) && (!this.transaction || !this.locked)) throw new Error('Write outside canonical transaction');
    if (q.includes('FROM bookings WHERE id=')) return [this.db.bookings.filter(b => b.id === Number(values[0])).map(b => ({ ...b })), []];
    if (q.includes('FROM artist_profiles')) return [this.db.artists.filter(a => a.id === Number(values[0])), []];
    if (q.includes('FROM venue_profiles')) return [this.db.venues.filter(v => v.id === Number(values[0])), []];
    if (q.includes('FROM users WHERE id=')) return [this.db.users.filter(u => u.id === Number(values[0])), []];
    if (q.includes('FROM booking_workflows')) return [this.db.workflows.filter(w => w.bookingId === Number(values[0])).map(w => ({ ...w })), []];
    if (q.includes('SELECT c.* FROM venue_contracts')) {
      const actor = values[0];
      return [this.db.contracts.filter(c => {
        const b = this.db.bookings.find(b => b.id === c.bookingId);
        if (!b || c.artistId !== b.artistId || c.venueId !== b.venueId) return false;
        const artist = this.db.artists.find(a => a.id === b.artistId);
        const client = ['client_booking', 'client'].includes(b.bookingSource);
        const venue = client ? null : this.db.venues.find(v => v.id === b.venueId);
        return artist?.userId === actor || (client ? b.venueId === actor : venue?.userId === actor);
      }).map(c => ({ ...c })), []];
    }
    if (q.startsWith('SELECT') && q.includes('FROM venue_contracts WHERE id=')) return [this.db.contracts.filter(c => c.id === Number(values[0]) && c.bookingId === Number(values[1])).map(c => ({ ...c })), []];
    if (q.startsWith('SELECT') && q.includes('FROM venue_contract_signatures')) return [this.db.signatures.filter(s => s.venueContractId === Number(values[0])).map(s => ({ ...s })), []];
    if (q.startsWith('INSERT INTO venue_contracts')) {
      const keys = ['bookingId', 'venueId', 'artistId', 'title', 'description', 'contractType', 'contractData'];
      const row = { id: ++this.db.seq, ...Object.fromEntries(keys.map((key, i) => [key, values[i]])), status: 'draft', expiresAt: values[7], createdAt: new Date(), updatedAt: new Date() };
      this.db.contracts.push(row); return [{ insertId: row.id }, []];
    }
    if (q.startsWith('INSERT INTO venue_contract_signatures')) {
      const keys = ['venueContractId', 'userId', 'signerRole', 'signerName', 'ipAddress', 'signatureData'];
      const row = { id: ++this.db.seq, ...Object.fromEntries(keys.map((key, i) => [key, values[i]])), signedAt: new Date() };
      this.db.signatures.push(row); return [{ insertId: row.id }, []];
    }
    if (q.startsWith('UPDATE venue_contracts')) {
      if (this.db.failSignatureUpdate && this.db.signatures.length) throw new Error('Fixture status update failed');
      const keys = [...q.matchAll(/`(\w+)`=\?/g)].map(m => m[1]);
      const contract = this.db.contracts.find(c => c.id === values[keys.length] && c.bookingId === values[keys.length + 1]);
      if (!contract) return [{ affectedRows: 0 }, []];
      keys.forEach((key, i) => { contract[key] = values[i]; });
      contract.updatedAt = new Date(); return [{ affectedRows: 1 }, []];
    }
    if (q.startsWith('DELETE FROM venue_contract_signatures')) {
      this.db.signatures = this.db.signatures.filter(s => s.venueContractId !== Number(values[0])); return [{ affectedRows: 1 }, []];
    }
    if (q.startsWith('DELETE FROM venue_contracts')) {
      this.db.contracts = this.db.contracts.filter(c => !(c.id === Number(values[0]) && c.bookingId === Number(values[1]))); return [{ affectedRows: 1 }, []];
    }
    throw new Error(`Unmocked SQL: ${q}`);
  }
}
let sql: SqlMemory;
const createInput = { bookingId: 9, title: 'Fixture agreement', contractData: { customTerms: 'Terms' } };
const pdfInput = { venueContractId: 70, fileName: 'terms.pdf', mimeType: 'application/pdf' as const, fileData: Buffer.from('%PDF-1.7\nfixture').toString('base64') };
const signInput = { venueContractId: 70, signerName: 'Artist', signatureData: 'Artist', signatureType: 'typed' as const };
function caller(id = 202, role = 'venue') {
  return venueContractRouter.createCaller({ user: { id, role }, req: { headers: { origin: 'https://attacker.invalid', 'x-forwarded-for': '1'.repeat(70) }, socket: {} }, res: {} } as any);
}
function client(source = 'client_booking') { sql.bookings[0].bookingSource = source; sql.bookings[0].venueId = 202; sql.contracts[0].venueId = 202; }
function managed() { sql.workflows = [{ id: 1, bookingId: 9, policyVersion: 1, revision: 5, candidateVersionId: 24, effectiveVersionId: null, artistUserId: 101, bookerUserId: 202 }]; }
function noSideEffects() {
  expect(f.storage).not.toHaveBeenCalled(); expect(f.email).not.toHaveBeenCalled();
  expect(f.signatureEmail).not.toHaveBeenCalled(); expect(f.signedEmail).not.toHaveBeenCalled(); expect(f.notify).not.toHaveBeenCalled();
  expect(sql.calls.filter(c => /^(INSERT|UPDATE|DELETE)/.test(c.sql))).toEqual([]);
}
beforeEach(() => {
  vi.clearAllMocks(); f.active = 0; f.schemaFailure = false; f.duringDiscovery = null; f.duringOwnerLock = null;
  sql = new SqlMemory(); f.sql = sql;
  f.getDb.mockImplementation(async () => { if (f.active) throw new Error('getDb inside canonical transaction'); return {}; });
  f.getPool.mockImplementation(() => { if (f.active) throw new Error('getPool inside canonical transaction'); return sql; });
  f.subscription.mockImplementation(async () => { if (f.active) throw new Error('Subscription pool call inside canonical transaction'); return { tier: 'professional' }; });
  f.storage.mockImplementation(async () => { expect(f.active).toBe(1); return { url: 'https://fixture.invalid/terms.pdf' }; });
  // A different racing request may hold owner locks while post-commit notifications run.
  for (const fn of [f.email, f.signatureEmail, f.signedEmail, f.notify]) fn.mockResolvedValue(undefined);
  vi.stubEnv('DATABASE_URL', ''); vi.stubEnv('PRIVATE_DATA_ENCRYPTION_KEY', 'a'.repeat(64));
});
const commands = [
  ['create', () => caller().create(createInput)],
  ['uploadPdf', () => caller().uploadPdf(pdfInput)],
  ['send', () => caller().send({ venueContractId: 70 })],
  ['sign venue', () => caller().sign({ ...signInput, signerName: 'Booker', signatureData: 'Booker' })],
  ['sign artist', () => caller(101, 'artist').sign(signInput)],
  ['update', () => caller().update({ venueContractId: 70, title: 'Changed' })],
  ['delete', () => caller().delete({ venueContractId: 70 })],
  ['decline', () => caller(101, 'artist').decline({ venueContractId: 70 })],
  ['markViewed', () => caller(101, 'artist').markViewed({ venueContractId: 70 })],
] as const;

describe('managed venue agreement guards through actual router and canonical lock', () => {
  it.each(commands)('rejects managed %s before any signature/storage/email or write', async (_name, command) => {
    managed(); const before = sql.save();
    await expect(command()).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('WORKFLOW_MUTATION_REQUIRED') });
    expect(sql.save()).toEqual(before); noSideEffects();
    const locks = sql.calls.filter(c => c.transaction);
    const owner = locks.findIndex(c => c.sql.startsWith('SELECT id FROM users WHERE id IN'));
    const booking = locks.findIndex(c => c.sql.includes('FROM bookings') && c.sql.endsWith('FOR UPDATE'));
    const workflow = locks.findIndex(c => c.sql.includes('FROM booking_workflows') && c.sql.endsWith('FOR UPDATE'));
    expect(locks[owner].values).toEqual([101, 202]); expect(owner).toBeLessThan(booking); expect(booking).toBeLessThan(workflow);
    expect(new Set(locks.map(c => c.connection)).size).toBe(1);
    expect(sql.calls.some(c => c.sql.includes('FROM venue_contract_signatures'))).toBe(false);
  });
  it.each(['pending', 'confirmed', 'completed', 'cancelled'])('also blocks expired sign and view for managed %s bookings', async status => {
    managed(); sql.bookings[0].status = status; sql.contracts[0].expiresAt = new Date(0); sql.contracts[0].status = 'sent';
    await expect(caller(101, 'artist').sign(signInput)).rejects.toThrow('WORKFLOW_MUTATION_REQUIRED');
    await expect(caller(101, 'artist').markViewed({ venueContractId: 70 })).rejects.toThrow('WORKFLOW_MUTATION_REQUIRED');
    expect(sql.contracts[0].status).toBe('sent'); noSideEffects();
  });
  it('rechecks marker acquired under the lock instead of relying on discovery', async () => {
    f.duringOwnerLock = managed;
    await expect(caller().uploadPdf(pdfInput)).rejects.toThrow('WORKFLOW_MUTATION_REQUIRED'); noSideEffects();
  });
  it.each(['schema', 'table', 'corrupt marker', 'changed owners'])('fails closed on %s rather than invoking legacy side effects', async failure => {
    if (failure === 'schema') f.schemaFailure = true;
    if (failure === 'table') sql.failQuery = 'FROM booking_workflows';
    if (failure === 'corrupt marker') { managed(); sql.workflows[0].policyVersion = 99; }
    if (failure === 'changed owners') f.duringOwnerLock = () => { sql.venues[0].userId = 999; };
    await expect(caller().uploadPdf(pdfInput)).rejects.toThrow(); noSideEffects();
  });
});

describe('legacy actual owners, race safety and preserved standalone features', () => {
  it.each(['client_booking', 'client'])('uses actual user authority for %s, not colliding venue profile', async source => {
    client(source);
    await expect(caller(999).create(createInput)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(caller(999).send({ venueContractId: 70 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(caller(999).sign(signInput)).rejects.toMatchObject({ code: 'FORBIDDEN' }); noSideEffects();
    const created = await caller(202, 'client').create(createInput); expect(created.venueId).toBe(202);
    const signed = await caller(202, 'client').sign({ ...signInput, signerName: 'Booker', signatureData: 'Booker' });
    expect(signed.signerRole).toBe('venue');
    await caller(202, 'client').send({ venueContractId: 70 });
    const complete = await caller(101, 'artist').sign(signInput); expect(complete.contractStatus).toBe('fully_signed');
    expect(sql.workflows).toEqual([]);
    expect(f.signedEmail.mock.calls.map(([value]) => value.to)).toEqual(['artist@test.invalid', 'booker@test.invalid']);
    expect(f.signatureEmail.mock.calls.every(([value]) => value.contractUrl.includes('/booking/9') && !value.contractUrl.includes('attacker'))).toBe(true);
  });
  it.each(commands)('rejects wrong actual owner for legacy %s even if role is admin', async (name) => {
    const admin = caller(999, 'admin');
    const invoke: Record<string, () => Promise<any>> = {
      create: () => admin.create(createInput), uploadPdf: () => admin.uploadPdf(pdfInput), send: () => admin.send({ venueContractId: 70 }),
      'sign venue': () => admin.sign(signInput), 'sign artist': () => admin.sign(signInput), update: () => admin.update({ venueContractId: 70, title: 'Changed' }),
      delete: () => admin.delete({ venueContractId: 70 }), decline: () => admin.decline({ venueContractId: 70 }), markViewed: () => admin.markViewed({ venueContractId: 70 }),
    };
    await expect(invoke[name]()).rejects.toMatchObject({ code: 'FORBIDDEN' }); noSideEffects();
  });
  it.each(['create', 'uploadPdf', 'send', 'update', 'delete'])('only the booker may %s; having a venue profile does not change artist authority', async name => {
    sql.venues.push({ id: 300, userId: 101, organizationName: 'Artist also owns another venue' });
    const artist = caller(101, 'venue');
    const invoke: Record<string, () => Promise<any>> = { create: () => artist.create(createInput), uploadPdf: () => artist.uploadPdf(pdfInput),
      send: () => artist.send({ venueContractId: 70 }), update: () => artist.update({ venueContractId: 70, title: 'Changed' }), delete: () => artist.delete({ venueContractId: 70 }) };
    await expect(invoke[name]()).rejects.toMatchObject({ code: 'FORBIDDEN' }); noSideEffects();
  });
  it.each(['decline', 'markViewed'])('only actual artist may %s', async name => {
    sql.contracts[0].status = 'sent';
    await expect(caller()[name]({ venueContractId: 70 })).rejects.toMatchObject({ code: 'FORBIDDEN' }); noSideEffects();
  });
  it.each(['free', 'starter'])('keeps %s tier creation restricted', async tier => {
    f.subscription.mockResolvedValue({ tier }); await expect(caller().create(createInput)).rejects.toThrow('Professional'); noSideEffects();
  });
  it('preserves professional default-generated creation and JSON/date return shape', async () => {
    const contract = await caller().create({ ...createInput, expiresAt: '2027-01-01T00:00:00Z' });
    expect(contract).toMatchObject({ artistId: 500, venueId: 800, contractType: 'platform_generated', contractData: { customTerms: 'Terms' }, status: 'draft' });
    expect(contract.expiresAt).toBeInstanceOf(Date); expect(sql.workflows).toEqual([]); expect(f.active).toBe(0);
  });
  it('keeps PDF upload, editing, sending, viewing and decline on one guarded connection per command', async () => {
    await caller().uploadPdf(pdfInput);
    expect(sql.contracts[0].fileUrl).toBe('https://fixture.invalid/terms.pdf');
    expect(f.storage.mock.calls[0][0]).toMatch(/^venue-contracts\/800\/terms\.pdf-[a-f0-9]{16}$/);
    await caller().update({ venueContractId: 70, title: 'Updated', description: null, contractData: { customTerms: 'Replacement' }, expiresAt: null });
    await caller().send({ venueContractId: 70 });
    await caller(101, 'artist').markViewed({ venueContractId: 70 }); expect(sql.contracts[0].status).toBe('viewed');
    await caller(101, 'artist').decline({ venueContractId: 70 }); expect(sql.contracts[0].status).toBe('declined');
    expect(f.email.mock.calls[0][0].to).toBe('booker@test.invalid'); expect(f.email.mock.calls[0][0].html).toContain('/booking/9');
    expect(sql.calls.filter(c => /^(INSERT|UPDATE|DELETE)/.test(c.sql)).every(c => c.transaction)).toBe(true);
    expect(f.rawUpdate).not.toHaveBeenCalled(); expect(f.rawSignature).not.toHaveBeenCalled(); expect(f.rawCreate).not.toHaveBeenCalled(); expect(f.rawDelete).not.toHaveBeenCalled();
  });
  it('preserves expiry decline without signature or notification and commits before router rejection', async () => {
    sql.contracts[0].status = 'sent'; sql.contracts[0].expiresAt = new Date(0);
    await expect(caller(101, 'artist').sign(signInput)).rejects.toThrow('expired');
    expect(sql.contracts[0].status).toBe('declined'); expect(sql.signatures).toEqual([]); expect(f.notify).not.toHaveBeenCalled(); expect(f.active).toBe(0);
  });
  it('atomically rolls encrypted signature back if status update fails', async () => {
    sql.contracts[0].status = 'sent'; sql.failSignatureUpdate = true;
    await expect(caller(101, 'artist').sign(signInput)).rejects.toThrow('status update failed');
    expect(sql.signatures).toEqual([]); expect(sql.contracts[0].status).toBe('sent'); expect(f.notify).not.toHaveBeenCalled(); expect(f.active).toBe(0);
  });
  it('encrypts retained signature data at rest and bounds IP address', async () => {
    await caller().sign({ ...signInput, signerName: 'Booker', signatureData: 'Booker' });
    const signature = sql.signatures[0]; expect(signature.signatureData).toMatch(/^enc:v1:/); expect(signature.signatureData).not.toContain('Booker');
    expect(decryptPrivateData(signature.signatureData)).toBe('Booker'); expect(signature.ipAddress).toHaveLength(45);
  });
  it('serializes duplicate signer requests and stores only one encrypted signature', async () => {
    sql.contracts[0].status = 'sent';
    const responses = await Promise.allSettled([caller(101, 'artist').sign(signInput), caller(101, 'artist').sign(signInput)]);
    expect(responses.filter(r => r.status === 'fulfilled')).toHaveLength(1); expect(sql.signatures).toHaveLength(1); expect(f.active).toBe(0);
  });
  it('does not let historical wrong-user evidence manufacture a fully-signed status', async () => {
    sql.contracts[0].status = 'signed_by_venue';
    sql.signatures = [{ id: 1, venueContractId: 70, userId: 999, signerRole: 'venue', signatureData: encryptPrivateData('Outsider') }];
    const signed = await caller(101, 'artist').sign(signInput); expect(signed.contractStatus).toBe('signed_by_artist'); expect(f.signedEmail).not.toHaveBeenCalled();
  });
  it.each(['artistId', 'venueId', 'bookingId'])('revalidates contract %s after discovery', async field => {
    f.duringDiscovery = () => { sql.contracts[0][field] = 1234; };
    await expect(caller().uploadPdf(pdfInput)).rejects.toThrow(); noSideEffects();
  });
  it('does not read a stale draft status before performing upload storage', async () => {
    f.duringDiscovery = () => { sql.contracts[0].status = 'fully_signed'; };
    await expect(caller().uploadPdf(pdfInput)).rejects.toThrow('draft'); noSideEffects();
  });
  it('deletes draft signatures and contract together and rejects deletion of sent contracts', async () => {
    sql.signatures = [{ id: 1, venueContractId: 70, userId: 202 }];
    await caller().delete({ venueContractId: 70 }); expect(sql.contracts).toEqual([]); expect(sql.signatures).toEqual([]);
    sql.contracts = [{ id: 71, bookingId: 9, venueId: 800, artistId: 500, status: 'sent' }];
    await expect(caller().delete({ venueContractId: 71 })).rejects.toThrow('draft');
  });
});

describe('venue read APIs and existing input security', () => {
  it.each(['client_booking', 'client'])('blocks client collision reads for %s and allows the actual booker without a venue profile', async source => {
    client(source);
    await expect(caller(999).getForBooking({ bookingId: 9 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await caller(999).getMyContracts()).toEqual([]);
    const contracts = await caller(202, 'client').getForBooking({ bookingId: 9 }); expect(contracts).toHaveLength(1); expect(contracts[0].venueName).toBe('Booker');
    const list = await caller(202, 'client').getMyContracts(); expect(list).toHaveLength(1); expect(list[0].venueName).toBe('Booker'); expect(list[0]).not.toHaveProperty('contractData');
    const query = sql.calls.find(c => c.sql.includes('SELECT c.*'))!.sql;
    expect(query).toContain("COALESCE(b.bookingSource,'') NOT IN ('client_booking','client')");
  });
  it('keeps managed reads available without giving write access or counting wrong-user signatures', async () => {
    managed(); sql.contracts[0].status = 'fully_signed'; sql.signatures = [{ id: 1, venueContractId: 70, userId: 999, signerRole: 'venue' }];
    const contracts = await caller().getForBooking({ bookingId: 9 }); expect(contracts[0].venueSigned).toBe(false);
    expect(await caller().getMyContracts()).toHaveLength(1); noSideEffects();
  });
  it('keeps explicit admin booking reads but not a cross-owner my-contract dashboard', async () => {
    expect(await caller(999, 'admin').getForBooking({ bookingId: 9 })).toHaveLength(1);
    expect(await caller(999, 'admin').getMyContracts()).toEqual([]);
  });
  it('filters mismatched historic contract tuple before exposing file URLs, title or signatures', async () => {
    sql.contracts[0].artistId = 1234; sql.contracts[0].fileUrl = 'https://private.invalid';
    expect(await caller().getForBooking({ bookingId: 9 })).toEqual([]); expect(await caller().getMyContracts()).toEqual([]);
  });
  it.each([
    { venueContractId: 0 }, { venueContractId: 70, actorUserId: 202 }, { venueContractId: Number.MAX_SAFE_INTEGER + 1 },
  ])('rejects unsafe or extra mutation fields before DB and side effects: %j', async input => {
    await expect(caller().send(input as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' }); noSideEffects(); expect(sql.calls).toEqual([]);
  });
  it('rejects unknown contract fields, clauses and overlong titles before writes', async () => {
    for (const input of [{ ...createInput, title: 'x'.repeat(256) }, { ...createInput, contractData: { injected: 'bad' } },
      { ...createInput, contractData: { clauses: Array.from({ length: 31 }, () => ({ label: 'Clause', text: 'Terms' })) } }]) {
      await expect(caller().create(input as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
    noSideEffects(); expect(sql.calls).toEqual([]);
  });
  it('rejects invalid PDF bytes/path/mime and malformed drawn signatures before side effects', async () => {
    for (const input of [{ ...pdfInput, fileName: '../terms.pdf' }, { ...pdfInput, mimeType: 'image/png' }, { ...pdfInput, fileData: Buffer.from('not a PDF').toString('base64') }]) {
      await expect(caller().uploadPdf(input as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
    await expect(caller(101, 'artist').sign({ ...signInput, signatureType: 'drawn', signatureData: 'data:image/png;base64,!' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    noSideEffects();
  });
  it('retains prior source-level security boundaries without raw writers, nested transactions or plural booking URLs', () => {
    const router = readFileSync(new URL('./routers/venueContract.ts', import.meta.url), 'utf8');
    const service = readFileSync(new URL('./services/legacyVenueContractService.ts', import.meta.url), 'utf8');
    expect(router).not.toMatch(/db\.(?:createVenueContract|updateVenueContract|deleteVenueContract|createVenueContractSignature)\(/);
    expect(router).not.toContain('/bookings/'); expect(service).toContain('withBookingWorkflowLock');
    expect(service).not.toMatch(/\.(?:beginTransaction|commit|rollback)\(/);
  });
});
