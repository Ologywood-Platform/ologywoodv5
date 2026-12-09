import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import mysql, { type Pool, type PoolConnection, type RowDataPacket } from 'mysql2/promise';
import { BOOKING_WORKFLOW_DDL, ensureBookingWorkflowSchema } from './services/bookingWorkflowSchemaService';
import {
  approveBookingWorkflowPackage,
  assertBookingWorkflowMutationOnConnection,
  completeBookingWorkflow,
  confirmBookingWorkflow,
  enrollNewBookingOnConnection,
  getBookingWorkflowCheckout,
  getBookingWorkflowSnapshot,
  proposeBookingWorkflowPackage,
  recordVerifiedBookingPaymentOnConnection,
  signBookingWorkflowPackage,
  withBookingWorkflowLock,
} from './services/bookingWorkflowService';
import { withScheduleLock } from './services/scheduleService';
import { attachRiderDocumentToBooking } from './services/bookingRiderDocumentService';
import { bookingReceiptFromRefund,commitVerifiedBookingReceipt } from './services/bookingWorkflowPaymentService';

const isolated = vi.hoisted(() => ({ pool: null as Pool | null }));
vi.mock('./db', () => ({
  getDb: async () => ({}),
  getPool: () => isolated.pool,
}));

const optIn = process.env.BOOKING_WORKFLOW_SQL_TEST_OPT_IN === '1';
const rawUrl = process.env.BOOKING_WORKFLOW_SQL_TEST_URL ?? '';
const suite = optIn ? describe : describe.skip;
const now = new Date('2026-12-01T00:00:00Z');
const hash = 'a'.repeat(64);
const goodPayment = (bookingId: number, versionId: number, packageHash: string, amountMinor: number, paymentType: 'deposit' | 'final' = 'deposit', extra: Record<string, unknown> = {}) => ({
  providerPaymentId: `pi_${bookingId}${paymentType}`,
  sessionId: `cs_${bookingId}${paymentType}`,
  mode: 'test' as const, accountId: '', bookingId, versionId, packageHash,
  payerUserId: 2, amountMinor, currency: 'USD', paymentType, ...extra,
});

async function rows(sql: string, values: unknown[] = []) {
  const [result] = await isolated.pool!.query<RowDataPacket[]>(sql, values);
  return result as RowDataPacket[];
}
async function run(sql: string, values: unknown[] = []) { await isolated.pool!.execute(sql, values); }
async function tx<T>(work: (conn: PoolConnection) => Promise<T>) {
  const conn = await isolated.pool!.getConnection();
  try { await conn.beginTransaction(); const value = await work(conn); await conn.commit(); return value; }
  catch (error) { await conn.rollback(); throw error; } finally { conn.release(); }
}

suite('actual isolated booking workflow SQL (no providers)', () => {
  beforeAll(async () => {
    if (process.env.DATABASE_URL || process.env.DOTENV_CONFIG_PATH) throw new Error('SQL fixture refuses DATABASE_URL/.env');
    if (!/^mysql:\/\/[^:]+:[^@]+@127\.0\.0\.1(?::\d+)?\/ologywood_booking_workflow_test_[a-zA-Z0-9_]+$/.test(rawUrl)) throw new Error('SQL fixture requires an exact loopback test URL');
    const url = new URL(rawUrl);
    if (url.hostname !== '127.0.0.1' || !/^ologywood_booking_workflow_test_[a-zA-Z0-9_]+$/.test(url.pathname.slice(1)) || url.username !== 'booking_workflow_test') throw new Error('SQL fixture URL guard failed');
    isolated.pool = mysql.createPool({ uri: rawUrl, connectionLimit: 8, multipleStatements: false } as any);
    if ((await rows('SHOW TABLES')).length) throw new Error('SQL fixture schema must be empty; refusing to modify existing data');
    const ddl = [
      `CREATE TABLE users (id INT PRIMARY KEY,email VARCHAR(320),emailVerified BOOLEAN NOT NULL DEFAULT TRUE,name VARCHAR(100),role VARCHAR(20) NOT NULL DEFAULT 'user',createdAt DATETIME NOT NULL) ENGINE=InnoDB`,
      `CREATE TABLE artist_profiles (id INT PRIMARY KEY,userId INT NOT NULL,artistName VARCHAR(255) NOT NULL) ENGINE=InnoDB`,
      `CREATE TABLE venue_profiles (id INT PRIMARY KEY,userId INT NOT NULL,organizationName VARCHAR(255) NOT NULL,location VARCHAR(255)) ENGINE=InnoDB`,
      `CREATE TABLE rider_templates (id INT PRIMARY KEY,artistId INT,templateName VARCHAR(255),templateData JSON,templateType VARCHAR(50),isDefault BOOLEAN) ENGINE=InnoDB`,
      `CREATE TABLE bookings (id INT AUTO_INCREMENT PRIMARY KEY,venueId INT NOT NULL,artistId INT NOT NULL,eventDate DATETIME NOT NULL,eventTime VARCHAR(5),scheduleStartAt BIGINT NULL,scheduleEndAt BIGINT NULL,scheduleTimezone VARCHAR(100) NULL,scheduleAllDay BOOLEAN NULL,preparationMinutes INT NOT NULL DEFAULT 0,travelMinutes INT NOT NULL DEFAULT 0,eventDetails TEXT,status VARCHAR(20) NOT NULL DEFAULT 'pending',totalFee DECIMAL(10,2),depositAmount DECIMAL(10,2),depositPaidAt DATETIME NULL,paymentStatus VARCHAR(20) NOT NULL DEFAULT 'unpaid',stripePaymentIntentId VARCHAR(255),stripeDepositPaymentIntentId VARCHAR(255),stripeFinalPaymentIntentId VARCHAR(255),stripeRefundId VARCHAR(255),finalPaidAt DATETIME NULL,bookingType VARCHAR(50),eventType VARCHAR(50),bookingSource VARCHAR(30),venueName VARCHAR(255),venueAddress TEXT,clientName VARCHAR(255),clientEmail VARCHAR(320),clientPhone VARCHAR(20),paymentTermsType VARCHAR(30),doorSplitArtistPercent INT,guaranteeAmount DECIMAL(10,2),riderTemplateId INT,updatedAt DATETIME NOT NULL) ENGINE=InnoDB`,
      `CREATE TABLE availability (id INT AUTO_INCREMENT PRIMARY KEY,artistId INT NOT NULL,date VARCHAR(10) NOT NULL,status VARCHAR(20) NOT NULL) ENGINE=InnoDB`,
      `CREATE TABLE venue_blocked_dates (id INT AUTO_INCREMENT PRIMARY KEY,venueId INT NOT NULL,date VARCHAR(10) NOT NULL) ENGINE=InnoDB`,
      `CREATE TABLE venue_recurring_blocks (id INT AUTO_INCREMENT PRIMARY KEY,venueId INT NOT NULL,dayOfWeek INT NOT NULL,isActive BOOLEAN NOT NULL DEFAULT TRUE) ENGINE=InnoDB`,
      `CREATE TABLE ology_live_experiences (id INT PRIMARY KEY,title VARCHAR(255),category VARCHAR(100),isActive BOOLEAN NOT NULL DEFAULT TRUE) ENGINE=InnoDB`,
      `CREATE TABLE ology_live_bookings (id INT AUTO_INCREMENT PRIMARY KEY,experienceId INT NOT NULL,talentId INT NOT NULL,fanId INT NOT NULL,scheduledAt DATETIME NOT NULL,duration INT NOT NULL DEFAULT 60,status VARCHAR(20) NOT NULL,paymentStatus VARCHAR(20) NOT NULL) ENGINE=InnoDB`,
      `CREATE TABLE venue_contracts (id INT AUTO_INCREMENT PRIMARY KEY,bookingId INT NOT NULL,venueId INT NOT NULL,artistId INT NOT NULL,title VARCHAR(255) NOT NULL,description TEXT,contractType VARCHAR(30) NOT NULL,status VARCHAR(30) NOT NULL,contractData JSON,fileUrl TEXT) ENGINE=InnoDB`,
      `CREATE TABLE venue_contract_signatures (id INT AUTO_INCREMENT PRIMARY KEY,venueContractId INT NOT NULL,userId INT NOT NULL,signerRole VARCHAR(20),signerName VARCHAR(255),signatureData TEXT NOT NULL) ENGINE=InnoDB`,
      `CREATE TABLE rider_document_versions (id INT AUTO_INCREMENT PRIMARY KEY,documentId INT NOT NULL,ownerUserId INT NOT NULL,versionNumber INT NOT NULL,fileName VARCHAR(255) NOT NULL,storageKey VARCHAR(1024) NOT NULL,byteSize INT NOT NULL,pageCount INT NOT NULL,sha256 VARCHAR(64) NOT NULL) ENGINE=InnoDB`,
      `CREATE TABLE booking_rider_document_links (id INT AUTO_INCREMENT PRIMARY KEY,bookingId INT NOT NULL,documentId INT NOT NULL,versionId INT NOT NULL,titleSnapshot VARCHAR(255) NOT NULL,attachedByUserId INT NOT NULL) ENGINE=InnoDB`,
      `CREATE TABLE contracts (id INT AUTO_INCREMENT PRIMARY KEY,bookingId INT NOT NULL,status VARCHAR(40)) ENGINE=InnoDB`,
      `CREATE TABLE signatures (id INT AUTO_INCREMENT PRIMARY KEY,contractId INT NOT NULL) ENGINE=InnoDB`,
      `CREATE TABLE artist_earnings (id INT AUTO_INCREMENT PRIMARY KEY,artistId INT NOT NULL,bookingId INT NOT NULL UNIQUE,grossAmount DECIMAL(10,2) NOT NULL,platformFee DECIMAL(10,2) NOT NULL,netAmount DECIMAL(10,2) NOT NULL,status VARCHAR(20) NOT NULL) ENGINE=InnoDB`,
      ...BOOKING_WORKFLOW_DDL,
    ];
    for (const statement of ddl) await run(statement);
    // Attachment-only additions to this disposable schema. No application migration runs here.
    for (const statement of [
      `ALTER TABLE users ADD COLUMN openId VARCHAR(64) NULL`,
      `CREATE TABLE artist_team_members (id INT AUTO_INCREMENT PRIMARY KEY,artistProfileId INT NOT NULL,userId INT NOT NULL,teamRole VARCHAR(30) NOT NULL,permissions JSON) ENGINE=InnoDB`,
      `CREATE TABLE user_subscriptions (id INT AUTO_INCREMENT PRIMARY KEY,userId INT NOT NULL UNIQUE,tier VARCHAR(30) NOT NULL,status VARCHAR(30) NOT NULL,trialEndsAt DATETIME NULL) ENGINE=InnoDB`,
      `CREATE TABLE complimentary_access_grants (userId INT PRIMARY KEY,tier VARCHAR(30) NOT NULL,status VARCHAR(30) NOT NULL,expiresAt DATETIME NULL,reason VARCHAR(500) NOT NULL,grantedByUserId INT NOT NULL,grantedAt DATETIME NOT NULL,revision INT NOT NULL,revokedAt DATETIME NULL,updatedAt DATETIME NOT NULL) ENGINE=InnoDB`,
      `CREATE TABLE rider_documents (id INT AUTO_INCREMENT PRIMARY KEY,ownerUserId INT NOT NULL,title VARCHAR(255) NOT NULL,currentVersionId INT NULL,revision INT NOT NULL DEFAULT 1,isDefault BOOLEAN NOT NULL DEFAULT FALSE,archivedAt DATETIME NULL,createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) ENGINE=InnoDB`,
      `ALTER TABLE rider_document_versions ADD COLUMN createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, ADD UNIQUE KEY uniq_rider_document_versions_document_number (documentId,versionNumber)`,
      `ALTER TABLE booking_rider_document_links ADD COLUMN attachedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, ADD UNIQUE KEY uniq_booking_rider_document_link_version (bookingId,versionId)`,
    ]) await run(statement);
    process.env.PRIVATE_DATA_ENCRYPTION_KEY = '11'.repeat(32);
    process.env.STRIPE_SECRET_KEY = 'sk_test_fixture_only';
    await ensureBookingWorkflowSchema(isolated.pool);
    console.log(`ISOLATED_SQL engine=${(await rows('SELECT VERSION() version'))[0]!.version} schemaPrefix=${url.pathname.slice(1)} providerCalls=0`);
  }, 30000);

  afterAll(async () => { await isolated.pool?.end(); isolated.pool = null; });

  beforeEach(async () => {
    for (const table of (await rows('SHOW TABLES')).map(r => String(Object.values(r)[0]))) await run(`TRUNCATE TABLE \`${table}\``);
    await run("INSERT INTO users (id,email,emailVerified,name,role,createdAt) VALUES (1,'artist@test.invalid',1,'Artist','artist',?), (2,'booker@test.invalid',1,'Booker','venue',?), (9,'admin@test.invalid',1,'Admin','admin',?), (10,'outsider@test.invalid',1,'Outsider','artist',?)", [now, now, now, now]);
    await run("INSERT INTO artist_profiles (id,userId,artistName) VALUES (11,1,'Fixture Artist')");
    await run("INSERT INTO venue_profiles (id,userId,organizationName,location) VALUES (22,2,'Fixture Venue','Atlanta')");
    await run("INSERT INTO rider_templates (id,artistId,templateName,templateData,templateType,isDefault) VALUES (33,11,'Fixture rider','{}','custom',1)");
  });

  async function createBooking(overrides: Record<string, unknown> = {}) {
    return withScheduleLock([1, 2], async conn => {
      const data = { venueId: 22, artistId: 11, eventDate: now, eventTime: '20:00', eventDetails: 'Fixture event', status: 'pending', totalFee: '100.00', depositAmount: '25.00', paymentStatus: 'unpaid', bookingSource: 'venue_dashboard', bookingType: 'performance', paymentTermsType: 'flat_guarantee', riderTemplateId: 33, updatedAt: now, ...overrides };
      const [result] = await conn.execute(`INSERT INTO bookings (${Object.keys(data).join(',')}) VALUES (${Object.keys(data).map(() => '?').join(',')})`, Object.values(data));
      const [booking] = await conn.execute('SELECT * FROM bookings WHERE id=?', [(result as any).insertId]);
      await enrollNewBookingOnConnection(conn, (booking as any[])[0]);
      return (booking as any[])[0];
    });
  }
  async function command(bookingId: number) {
    const snap = await getBookingWorkflowSnapshot(bookingId, 1);
    return { bookingId, expectedRevision: snap.revision!, versionId: snap.candidate!.versionId, expectedHash: snap.candidate!.hash, requestId: randomUUID() };
  }
  async function approveAndSign(bookingId: number) {
    let c = await command(bookingId);
    await approveBookingWorkflowPackage(1, { ...c, requestId: `approve-a-${bookingId}`, explicitPolicyConsent: true });
    c = await command(bookingId);
    await approveBookingWorkflowPackage(2, { ...c, requestId: `approve-b-${bookingId}`, explicitPolicyConsent: true });
    c = await command(bookingId);
    await signBookingWorkflowPackage(1, { ...c, requestId: `sign-a-${bookingId}`, signatureType: 'typed', signatureData: 'Artist', signerName: 'Artist', explicitTermsConsent: true, explicitAuthorityConsent: true });
    c = await command(bookingId);
    await signBookingWorkflowPackage(2, { ...c, requestId: `sign-b-${bookingId}`, signatureType: 'typed', signatureData: 'Booker', signerName: 'Booker', explicitTermsConsent: true, explicitAuthorityConsent: true });
    return command(bookingId);
  }
  async function receipt(bookingId: number, c: Awaited<ReturnType<typeof command>>, amount = 2500, extra: Record<string, unknown> = {}) {
    return withBookingWorkflowLock(bookingId, 2, async conn => recordVerifiedBookingPaymentOnConnection(conn, goodPayment(bookingId, c.versionId, c.expectedHash, amount, 'deposit', extra) as any));
  }

  it('enrolls atomically and rolls back marker/version with booking creation', async () => {
    await expect(withScheduleLock([1, 2], async conn => { await conn.execute("INSERT INTO bookings (venueId,artistId,eventDate,status,totalFee,depositAmount,paymentStatus,updatedAt) VALUES (22,11,?,'pending',100,25,'unpaid',?)", [now, now]); const [b] = await conn.execute('SELECT * FROM bookings ORDER BY id DESC LIMIT 1'); await enrollNewBookingOnConnection(conn, (b as any[])[0]); throw new Error('after insert'); })).rejects.toThrow('after insert');
    expect((await rows('SELECT COUNT(*) n FROM bookings'))[0]!.n).toBe(0);
    expect((await rows('SELECT COUNT(*) n FROM booking_workflows'))[0]!.n).toBe(0);
  });

  it('uses actual client booker identity and rejects profile-ID collision plus outsider/admin access', async () => {
    const booking = await createBooking({ bookingSource: 'client_booking', venueId: 2, clientName: 'Booker' });
    expect((await rows('SELECT artistUserId,bookerUserId FROM booking_workflows'))[0]).toMatchObject({ artistUserId: 1, bookerUserId: 2 });
    await expect(getBookingWorkflowSnapshot(booking.id, 10)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(getBookingWorkflowSnapshot(booking.id, 9)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('requires both actual owners for approvals and signatures on the same exact hash', async () => {
    const booking = await createBooking();
    const c = await command(booking.id);
    await expect(approveBookingWorkflowPackage(10, { ...c, requestId: 'outsider-approval', explicitPolicyConsent: true })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(signBookingWorkflowPackage(1, { ...c, requestId: 'early-signature', signatureType: 'typed', signatureData: 'Artist', signerName: 'Artist', explicitTermsConsent: true, explicitAuthorityConsent: true })).rejects.toMatchObject({ code: 'CONFLICT' });
    await approveBookingWorkflowPackage(1, { ...c, requestId: 'owner-approval-a', explicitPolicyConsent: true });
    const changed = await command(booking.id);
    await expect(approveBookingWorkflowPackage(2, { ...changed, expectedHash: 'b'.repeat(64), requestId: 'wrong-hash', explicitPolicyConsent: true })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('accepts zero percentages and max guarantee financial model, with no deposit when zero', async () => {
    const booking = await createBooking({ totalFee: '0.00', depositAmount: '0.00', guaranteeAmount: '10.00', paymentTermsType: 'guarantee_vs_percentage', doorSplitArtistPercent: 0 });
    const snap = await getBookingWorkflowSnapshot(booking.id, 1);
    expect(snap.blockerCodes).not.toContain('FEE_NOT_SET');
    expect(snap.payment.depositSatisfied).toBe(true);
    const c = await approveAndSign(booking.id);
    await expect(getBookingWorkflowCheckout(booking.id, 2, 'deposit', c)).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('enforces stale CAS and idempotent approval replay', async () => {
    const booking = await createBooking(); const c = await command(booking.id);
    const approval = { ...c, requestId: 'idempotent-approval', explicitPolicyConsent: true };
    const first = await approveBookingWorkflowPackage(1, approval);
    expect(await approveBookingWorkflowPackage(1, approval)).toMatchObject({ revision: first.revision });
    await expect(approveBookingWorkflowPackage(2, { ...c, requestId: 'stale-approval', explicitPolicyConsent: true })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('fails closed on unsigned HTML or package hash corruption', async () => {
    const booking = await createBooking();
    await run("UPDATE booking_agreement_versions SET unsignedHtml='corrupt' WHERE bookingId=?", [booking.id]);
    await expect(getBookingWorkflowSnapshot(booking.id, 1)).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
  });

  it('requires verified positive deposit evidence and ignores paymentStatus booleans', async () => {
    const booking = await createBooking(); const c = await approveAndSign(booking.id);
    await run("UPDATE bookings SET paymentStatus='deposit_paid' WHERE id=?", [booking.id]);
    expect((await getBookingWorkflowSnapshot(booking.id, 1)).canConfirm).toBe(false);
    expect((await receipt(booking.id, c, 2500)).reviewRequired).toBe(false);
    expect((await getBookingWorkflowSnapshot(booking.id, 1)).payment.depositSatisfied).toBe(true);
  });

  it('never confirms until readiness and final availability is only on confirmed effective version', async () => {
    const booking = await createBooking(); const c = await approveAndSign(booking.id);
    await expect(confirmBookingWorkflow(1, c)).rejects.toMatchObject({ code: 'CONFLICT' });
    await receipt(booking.id, c, 2500);
    const confirmed = await confirmBookingWorkflow(1, await command(booking.id));
    expect(confirmed.bookingStatus).toBe('confirmed');
    expect(await getBookingWorkflowCheckout(booking.id, 2, 'final', await command(booking.id))).toMatchObject({ amountMinor: 7500 });
  });

  it('retains refund-before-success and repeated cumulative observations without restoring money', async () => {
    const booking = await createBooking(); const c = await approveAndSign(booking.id);
    const full = { kind: 'refund', refundedMinor: 2500 };
    expect((await receipt(booking.id, c, 2500, full)).reviewRequired).toBe(true);
    await receipt(booking.id, c, 2500);
    await receipt(booking.id, c, 2500, { kind: 'refund', refundedMinor: 500 });
    await receipt(booking.id, c, 2500, full);
    await receipt(booking.id, c, 2500);
    const snap = await getBookingWorkflowSnapshot(booking.id, 1);
    expect(snap.payment).toMatchObject({ status: 'refunded', verifiedNetMinor: 0 });
    expect(snap.canConfirm).toBe(false);
    expect((await rows('SELECT COUNT(*) n FROM booking_payment_receipts WHERE bookingId=?', [booking.id]))[0]!.n).toBe(3);
  });

  it('rejects payment identity/mode shortcuts as review evidence and preserves receipt rows', async () => {
    const booking = await createBooking(); const c = await approveAndSign(booking.id);
    const result = await receipt(booking.id, c, 2500, { reviewReason: 'wrong expected account/mode' });
    expect(result.reviewRequired).toBe(true);
    expect((await getBookingWorkflowSnapshot(booking.id, 1)).canConfirm).toBe(false);
    expect((await rows('SELECT reviewReason FROM booking_payment_receipts WHERE bookingId=?', [booking.id]))[0]!.reviewReason).toBe('wrong expected account/mode');
  });

  it.each(['door_split','guarantee_vs_percentage'])('executes valid %s consent with null fixed total and no invented balance', async type => {
    const booking=await createBooking({ totalFee:null, depositAmount:null, paymentTermsType:type, doorSplitArtistPercent:50, guaranteeAmount:type==='guarantee_vs_percentage'?'80.00':null });
    await approveAndSign(booking.id);expect((await getBookingWorkflowSnapshot(booking.id,1)).canConfirm).toBe(true);
    await confirmBookingWorkflow(1,await command(booking.id));
    await expect(getBookingWorkflowCheckout(booking.id,2,'final',await command(booking.id))).rejects.toMatchObject({code:'CONFLICT'});
  });
  it.each([{accountId:'acct_unrelated'},{mode:'live'},{packageHash:'b'.repeat(64)}])('does not let unrelated refund context %j poison a paid current deposit', async extra => {
    const booking=await createBooking();const c=await approveAndSign(booking.id);await receipt(booking.id,c);
    await receipt(booking.id,c,2500,{providerPaymentId:'pi_unrelated',kind:'refund',refundedMinor:2500,...extra});
    expect((await getBookingWorkflowSnapshot(booking.id,1)).payment).toMatchObject({status:'deposit_paid',verifiedNetMinor:2500,depositSatisfied:true,reviewRequired:true});
    expect((await getBookingWorkflowSnapshot(booking.id,1)).canConfirm).toBe(true);
  });
  it.each([{payerUserId:'999'}, {paymentType:'unknown'}])('keeps parser-disqualified refund metadata %j review-only without poisoning current money',async metadata=>{
    const booking=await createBooking(),c=await approveAndSign(booking.id),payment=goodPayment(booking.id,c.versionId,c.expectedHash,2500);
    await commitVerifiedBookingReceipt(payment);
    const refund=bookingReceiptFromRefund({id:'ch_sql_refund',payment_intent:'pi_UnrelatedSQL',livemode:false,amount:2500,amount_refunded:2500,currency:'usd',
      metadata:{bookingId:String(booking.id),userId:'2',payerUserId:'2',bookingWorkflowVersionId:String(c.versionId),bookingWorkflowHash:c.expectedHash,paymentType:'deposit',...metadata}} as any,'test');
    expect(refund.reviewReason).toBeTruthy();await commitVerifiedBookingReceipt(refund);
    const current=await getBookingWorkflowSnapshot(booking.id,1);
    expect(current.payment).toMatchObject({status:'deposit_paid',verifiedNetMinor:2500,depositSatisfied:true,reviewRequired:true});expect(current.canConfirm).toBe(true);
    expect((await rows('SELECT paymentStatus,status FROM bookings WHERE id=?',[booking.id]))[0]).toMatchObject({paymentStatus:'deposit_paid',status:'pending'});
  });
  it.each([{versionId:0,packageHash:'b'.repeat(64)}, {payerUserId:10}, {amountMinor:3000}, {currency:'EUR'}, {paymentType:'final'}])('does not subtract same-PI foreign money identity %j from accepted funds',async extra=>{
    const booking=await createBooking(),c=await approveAndSign(booking.id),payment=goodPayment(booking.id,c.versionId,c.expectedHash,2500);
    await commitVerifiedBookingReceipt(payment);await commitVerifiedBookingReceipt({...payment,...extra,kind:'refund',refundedMinor:2500} as any);
    expect((await rows('SELECT reviewReason FROM booking_payment_receipts WHERE bookingId=? AND kind=?',[booking.id,'refund']))[0]!.reviewReason).toBe('PAYMENT_IDENTITY_MISMATCH');
    const current=await getBookingWorkflowSnapshot(booking.id,1);
    expect(current.payment).toMatchObject({status:'deposit_paid',verifiedNetMinor:2500,depositSatisfied:true,reviewRequired:true});expect(current.canConfirm).toBe(true);
  });
  it('never lets a current review-only payment make a stale refund current',async()=>{
    const booking=await createBooking(),c=await approveAndSign(booking.id),payment=goodPayment(booking.id,c.versionId,c.expectedHash,2500);
    await commitVerifiedBookingReceipt(payment);
    await commitVerifiedBookingReceipt({...payment,providerPaymentId:'pi_StaleSQL',versionId:0,packageHash:'b'.repeat(64),kind:'refund',refundedMinor:2500});
    expect((await rows('SELECT reviewReason FROM booking_payment_receipts WHERE kind=?',['refund']))[0]!.reviewReason).toBe('STALE_PACKAGE');
    await commitVerifiedBookingReceipt({...payment,providerPaymentId:'pi_StaleSQL'});
    const current=await getBookingWorkflowSnapshot(booking.id,1);
    expect(current.payment).toMatchObject({status:'deposit_paid',verifiedNetMinor:2500,depositSatisfied:true,reviewRequired:true});expect(current.canConfirm).toBe(true);
    expect((await rows('SELECT paymentStatus FROM bookings WHERE id=?',[booking.id]))[0]!.paymentStatus).toBe('deposit_paid');
  });
  it('retains genuine current money refunds after booking cancellation',async()=>{
    const booking=await createBooking(),c=await approveAndSign(booking.id),payment=goodPayment(booking.id,c.versionId,c.expectedHash,2500);
    await commitVerifiedBookingReceipt(payment);await run("UPDATE bookings SET status='cancelled' WHERE id=?",[booking.id]);
    await commitVerifiedBookingReceipt({...payment,kind:'refund',refundedMinor:2500});
    const current=await getBookingWorkflowSnapshot(booking.id,1);
    expect(current.payment).toMatchObject({status:'refunded',verifiedNetMinor:0,depositSatisfied:false});expect(current.canConfirm).toBe(false);
    expect((await rows('SELECT paymentStatus,status FROM bookings WHERE id=?',[booking.id]))[0]).toMatchObject({paymentStatus:'refunded',status:'cancelled'});
  });
  it.each([{amountMinor:3000}, {payerUserId:10}, {versionId:0,packageHash:'b'.repeat(64)}])('accepts a genuine matching refund after a rejected same-PI predecessor %j',async extra=>{
    const booking=await createBooking(),c=await approveAndSign(booking.id),payment=goodPayment(booking.id,c.versionId,c.expectedHash,2500);
    await commitVerifiedBookingReceipt(payment);await commitVerifiedBookingReceipt({...payment,...extra,kind:'refund',refundedMinor:500});
    expect((await getBookingWorkflowSnapshot(booking.id,1)).payment.status).toBe('deposit_paid');
    await commitVerifiedBookingReceipt({...payment,kind:'refund',refundedMinor:2500});
    const current=await getBookingWorkflowSnapshot(booking.id,1);
    expect(current.payment).toMatchObject({status:'refunded',verifiedNetMinor:0,depositSatisfied:false});expect(current.canConfirm).toBe(false);
    expect((await rows('SELECT paymentStatus FROM bookings WHERE id=?',[booking.id]))[0]!.paymentStatus).toBe('refunded');
  });
  it.each([{amountMinor:3000}, {reviewReason:'PAYER_METADATA_MISMATCH'}, {reviewReason:'PAYMENT_TYPE_MISSING_OR_INVALID'}])('retains rejected full-refund evidence %j and appends corrected genuine evidence once',async extra=>{
    const booking=await createBooking(),c=await approveAndSign(booking.id),payment=goodPayment(booking.id,c.versionId,c.expectedHash,2500);
    await commitVerifiedBookingReceipt(payment);const rejected={...payment,...extra,kind:'refund' as const,refundedMinor:2500};
    await commitVerifiedBookingReceipt(rejected);await commitVerifiedBookingReceipt(rejected);
    const original=(await rows('SELECT * FROM booking_payment_receipts WHERE bookingId=? AND kind=?',[booking.id,'refund']))[0]!;
    expect((await getBookingWorkflowSnapshot(booking.id,1)).payment.status).toBe('deposit_paid');
    const genuine={...payment,kind:'refund' as const,refundedMinor:2500};await commitVerifiedBookingReceipt(genuine);await commitVerifiedBookingReceipt(genuine);
    const refunds=await rows('SELECT * FROM booking_payment_receipts WHERE bookingId=? AND kind=? ORDER BY id',[booking.id,'refund']);
    expect(refunds).toHaveLength(2);expect(refunds[0]).toEqual(original);expect(refunds[1]!.observationHash).toMatch(/^[a-f0-9]{64}$/);expect(refunds[1]!.observationHash).not.toBe(original.observationHash);
    const current=await getBookingWorkflowSnapshot(booking.id,1);
    expect(current.payment).toMatchObject({status:'refunded',verifiedNetMinor:0,depositSatisfied:false});expect(current.canConfirm).toBe(false);
    expect((await rows('SELECT paymentStatus FROM bookings WHERE id=?',[booking.id]))[0]!.paymentStatus).toBe('refunded');
  });
  it('projects full accepted money into earnings once, atomically, without reading a live fee', async () => {
    const booking=await createBooking();let c=await approveAndSign(booking.id);
    await commitVerifiedBookingReceipt(goodPayment(booking.id,c.versionId,c.expectedHash,2500));
    expect((await rows('SELECT * FROM artist_earnings')).length).toBe(0);
    await confirmBookingWorkflow(1,await command(booking.id));c=await command(booking.id);
    const final=goodPayment(booking.id,c.versionId,c.expectedHash,7500,'final');
    await commitVerifiedBookingReceipt(final);await commitVerifiedBookingReceipt(final);
    const earnings=await rows('SELECT * FROM artist_earnings');expect(earnings).toHaveLength(1);
    expect(earnings[0]).toMatchObject({artistId:11,bookingId:booking.id,grossAmount:'100.00',platformFee:'1.00',netAmount:'99.00',status:'pending'});
    expect((await rows('SELECT status FROM bookings WHERE id=?',[booking.id]))[0]!.status).toBe('confirmed');
  });

  it('keeps markerless legacy bookings unmanaged and does not rewrite history', async () => {
    const [result] = await isolated.pool!.execute("INSERT INTO bookings (venueId,artistId,eventDate,status,totalFee,paymentStatus,updatedAt) VALUES (22,11,?,'pending',100,'deposit_paid',?)", [now, now]);
    const id = (result as any).insertId;
    const snap = await getBookingWorkflowSnapshot(id, 1);
    expect(snap.mode).toBe('legacy_unmanaged');
    expect(await rows('SELECT COUNT(*) n FROM booking_workflows WHERE bookingId=?', [id])).toEqual([{ n: 0 }]);
  });

  it('completes only a confirmed booking after its frozen event interval elapsed', async () => {
    const booking = await createBooking(); const c = await approveAndSign(booking.id); await receipt(booking.id, c, 2500);
    const confirmed = await confirmBookingWorkflow(1, await command(booking.id));
    await expect(completeBookingWorkflow(1, await command(booking.id))).resolves.toMatchObject({ bookingStatus: 'completed' });
    const other = await createBooking(); const otherC = await approveAndSign(other.id);
    await expect(completeBookingWorkflow(1, otherC)).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('serializes simultaneous proposals with one CAS winner and retains prior approvals', async () => {
    const booking = await createBooking({ depositAmount: '0.00', riderTemplateId: null });
    const a = await command(booking.id);
    await approveBookingWorkflowPackage(1, { ...a, explicitPolicyConsent: true });
    const c = await command(booking.id);
    const results = await Promise.allSettled([1,2].map(actor => proposeBookingWorkflowPackage(actor, { ...c, requestId: randomUUID(), patch: { eventDetails: `Proposal ${actor}` }, changeReason: 'Concurrent new terms' })));
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect((await rows('SELECT COUNT(*) n FROM booking_agreement_versions'))[0].n).toBe(2);
    expect((await rows('SELECT COUNT(*) n FROM booking_agreement_consents'))[0].n).toBe(1);
    const snap = await getBookingWorkflowSnapshot(booking.id, 1);
    expect(snap.canConfirm).toBe(false);
    expect(snap.requirements.find(r => r.key === 'approval.artist')?.state).not.toBe('satisfied');
  });

  it('serializes signing against a new proposal without carrying the old signature forward', async () => {
    const booking = await createBooking({ depositAmount: '0.00' });
    let c = await command(booking.id);
    await approveBookingWorkflowPackage(1, { ...c, explicitPolicyConsent: true });
    c = await command(booking.id);
    await approveBookingWorkflowPackage(2, { ...c, explicitPolicyConsent: true });
    c = await command(booking.id);
    const results = await Promise.allSettled([
      signBookingWorkflowPackage(1, { ...c, requestId: randomUUID(), signatureType:'typed', signatureData:'Artist', signerName:'Artist', explicitTermsConsent:true, explicitAuthorityConsent:true }),
      proposeBookingWorkflowPackage(2, { ...c, requestId:randomUUID(), patch:{eventDetails:'Different engagement'}, changeReason:'New terms race' }),
    ]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    const snap = await getBookingWorkflowSnapshot(booking.id,1);
    expect(snap.canConfirm).toBe(false);
    const [version] = await rows('SELECT id FROM booking_agreement_versions WHERE bookingId=? ORDER BY versionNumber DESC LIMIT 1',[booking.id]);
    if(version.id !== c.versionId) expect(snap.requirements.find(r=>r.key==='signature.artist')?.state).not.toBe('satisfied');
  });

  it('serializes confirmation against proposal and never changes an executed package', async () => {
    const booking = await createBooking({depositAmount:'0.00',riderTemplateId:null});
    const c = await approveAndSign(booking.id);
    const results = await Promise.allSettled([
      confirmBookingWorkflow(1,{...c,requestId:randomUUID()}),
      proposeBookingWorkflowPackage(2,{...c,requestId:randomUUID(),patch:{eventDetails:'Revised terms'},changeReason:'Concurrent proposal'}),
    ]);
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    const snap=await getBookingWorkflowSnapshot(booking.id,1);
    if(snap.bookingStatus==='confirmed') {
      expect(snap.effective?.versionId).toBe(c.versionId);
      await expect(proposeBookingWorkflowPackage(2,{...(await command(booking.id)),patch:{eventDetails:'Too late'},changeReason:'Cannot amend executed'})).rejects.toMatchObject({code:'CONFLICT'});
    } else {
      expect(snap.bookingStatus).toBe('pending');expect(snap.effective).toBeNull();expect(snap.canConfirm).toBe(false);
    }
  });

  it('keeps a paid old version separate from a concurrent newly proposed version', async () => {
    const booking=await createBooking();const c=await approveAndSign(booking.id);
    await Promise.all([
      receipt(booking.id,c,2500),
      proposeBookingWorkflowPackage(2,{...c,requestId:randomUUID(),patch:{eventDetails:'Changed event'},changeReason:'Payment arrived during change'}),
    ]);
    const snap=await getBookingWorkflowSnapshot(booking.id,1);
    expect(snap.bookingStatus).toBe('pending');expect(snap.candidate?.versionId).not.toBe(c.versionId);
    expect(snap.payment.verifiedNetMinor).toBe(0);expect(snap.canConfirm).toBe(false);
    expect((await rows('SELECT versionId FROM booking_payment_receipts'))[0].versionId).toBe(c.versionId);
  });

  it('confirms a free template-free engagement without inventing a deposit', async () => {
    const booking=await createBooking({totalFee:'0.00',depositAmount:null,riderTemplateId:null});
    const c=await approveAndSign(booking.id);
    expect((await getBookingWorkflowSnapshot(booking.id,1)).canConfirm).toBe(true);
    expect((await confirmBookingWorkflow(1,c)).bookingStatus).toBe('confirmed');
    expect((await rows('SELECT COUNT(*) n FROM booking_payment_receipts'))[0].n).toBe(0);
  });

  it('applies the managed mutation firewall without changing terms or payment projections', async () => {
    const booking = await createBooking();
    await withBookingWorkflowLock(booking.id, 1, async conn => {
      await expect(assertBookingWorkflowMutationOnConnection(conn, booking, { totalFee: '999.00' })).rejects.toMatchObject({ code: 'CONFLICT' });
      await expect(assertBookingWorkflowMutationOnConnection(conn, booking, { paymentStatus: 'fully_paid' })).rejects.toMatchObject({ code: 'CONFLICT' });
    });
    expect((await rows('SELECT totalFee,paymentStatus FROM bookings WHERE id=?', [booking.id]))[0]).toMatchObject({ totalFee: '100.00', paymentStatus: 'unpaid' });
  });

  describe('PDF attachment on the actual caller SQL connection', () => {
    beforeEach(async () => {
      await run("INSERT INTO user_subscriptions (userId,tier,status) VALUES (1,'starter','active')");
    });

    async function createPdf() {
      await run("INSERT INTO rider_documents (id,ownerUserId,title,currentVersionId,revision) VALUES (50,1,'Fixture technical PDF',501,1)");
      await run("INSERT INTO rider_document_versions (id,documentId,ownerUserId,versionNumber,fileName,storageKey,byteSize,pageCount,sha256) VALUES (501,50,1,1,'technical-v1.pdf','fixture/private/technical-v1.pdf',123,1,?)", [hash]);
      return { documentId: 50, expectedRevision: 1 };
    }

    async function replacePdf() {
      await run("INSERT INTO rider_document_versions (id,documentId,ownerUserId,versionNumber,fileName,storageKey,byteSize,pageCount,sha256) VALUES (502,50,1,2,'technical-v2.pdf','fixture/private/technical-v2.pdf',456,2,?)", ['b'.repeat(64)]);
      await run('UPDATE rider_documents SET currentVersionId=502,revision=2 WHERE id=50');
      return { documentId: 50, expectedRevision: 2 };
    }

    async function attachPdf(bookingId: number, document: { documentId: number; expectedRevision: number }) {
      const conn = await isolated.pool!.getConnection();
      // The service itself owns BEGIN/COMMIT/ROLLBACK; never nest tx()/workflow locks.
      try { return await attachRiderDocumentToBooking(conn, 1, { bookingId, ...document }); }
      finally { conn.release(); }
    }

    it('makes a pending replacement PDF a new unsigned candidate while retaining old PDF links and exact old consent', async () => {
      const booking = await createBooking({ depositAmount: '0.00', riderTemplateId: null });
      await attachPdf(booking.id, await createPdf());
      const old = await approveAndSign(booking.id);
      const before = await getBookingWorkflowSnapshot(booking.id, 1);
      expect(before.canConfirm).toBe(true);
      const oldVersion = await rows('SELECT * FROM booking_agreement_versions WHERE id=?', [old.versionId]);
      const oldConsents = await rows('SELECT * FROM booking_agreement_consents WHERE bookingId=? ORDER BY id', [booking.id]);
      const oldLinks = await rows('SELECT * FROM booking_rider_document_links WHERE bookingId=? ORDER BY id', [booking.id]);
      expect(oldConsents).toHaveLength(4);
      expect(oldConsents.filter(row => row.kind === 'signature')).toHaveLength(2);

      const attached = await attachPdf(booking.id, await replacePdf());
      expect(attached).toMatchObject({ documentId: 50, versionId: 502, versionNumber: 2, fileName: 'technical-v2.pdf' });
      const after = await getBookingWorkflowSnapshot(booking.id, 1);
      expect(after.bookingStatus).toBe('pending');
      expect(after.revision).toBe(before.revision! + 1);
      expect(after.candidate?.versionId).not.toBe(old.versionId);
      expect(after.candidate?.hash).not.toBe(old.expectedHash);
      expect(after.candidate?.parentVersionId).toBe(old.versionId);
      expect(after.effective).toBeNull();
      expect(after.canConfirm).toBe(false);
      expect(after.requirements.filter(row => row.key.startsWith('approval.')).map(row => row.state)).toEqual(['needed', 'needed']);
      expect(after.requirements.filter(row => row.key.startsWith('signature.')).map(row => row.state)).toEqual(['waiting', 'waiting']);
      expect(await rows('SELECT * FROM booking_agreement_consents WHERE bookingId=? ORDER BY id', [booking.id])).toEqual(oldConsents);
      expect(oldConsents.every(row => row.versionId === old.versionId && row.packageHash === old.expectedHash)).toBe(true);
      expect((await rows('SELECT COUNT(*) n FROM booking_agreement_consents WHERE versionId=?', [after.candidate!.versionId]))[0].n).toBe(0);
      expect(await rows('SELECT * FROM booking_agreement_versions WHERE id=?', [old.versionId])).toEqual(oldVersion);
      const links = await rows('SELECT * FROM booking_rider_document_links WHERE bookingId=? ORDER BY id', [booking.id]);
      expect(links).toHaveLength(2);
      expect(links[0]).toEqual(oldLinks[0]);
      expect(links.map(row => row.versionId)).toEqual([501, 502]);
      const [candidate] = await rows('SELECT * FROM booking_agreement_versions WHERE id=?', [after.candidate!.versionId]);
      const pkg = typeof candidate.packageJson === 'string' ? JSON.parse(candidate.packageJson) : candidate.packageJson;
      expect(candidate).toMatchObject({ versionNumber: 3, parentVersionId: old.versionId, createdByUserId: 1, requestId: `rider-document-link-${attached.id}` });
      expect(pkg.documents).toEqual(expect.arrayContaining([
        expect.objectContaining({ documentId: 50, versionId: 501, sha256: hash, storageKey: 'fixture/private/technical-v1.pdf' }),
        expect.objectContaining({ documentId: 50, versionId: 502, sha256: 'b'.repeat(64), storageKey: 'fixture/private/technical-v2.pdf' }),
      ]));
      expect(candidate.unsignedHtml).toContain('technical-v2.pdf');
      expect((await rows('SELECT COUNT(*) n FROM booking_agreement_versions WHERE bookingId=?', [booking.id]))[0].n).toBe(3);
      expect((await rows('SELECT COUNT(*) n FROM booking_payment_receipts WHERE bookingId=?', [booking.id]))[0].n).toBe(0);
    });

    it('replays the same PDF link without adding an agreement version or advancing the workflow revision', async () => {
      const booking = await createBooking();
      const document = await createPdf();
      const first = await attachPdf(booking.id, document);
      const workflowBefore = await rows('SELECT * FROM booking_workflows WHERE bookingId=?', [booking.id]);
      const versionsBefore = await rows('SELECT * FROM booking_agreement_versions WHERE bookingId=? ORDER BY id', [booking.id]);
      expect(versionsBefore).toHaveLength(2);
      expect(await attachPdf(booking.id, document)).toEqual(first);
      expect(await rows('SELECT * FROM booking_workflows WHERE bookingId=?', [booking.id])).toEqual(workflowBefore);
      expect(await rows('SELECT * FROM booking_agreement_versions WHERE bookingId=? ORDER BY id', [booking.id])).toEqual(versionsBefore);
      expect((await rows('SELECT COUNT(*) n FROM booking_rider_document_links WHERE bookingId=?', [booking.id]))[0].n).toBe(1);
    });

    it.each(['confirmed', 'completed', 'cancelled'])('rejects a new PDF on a %s package without changing executed agreement evidence', async status => {
      const booking = await createBooking({ depositAmount: '0.00', riderTemplateId: null });
      await attachPdf(booking.id, await createPdf());
      const old = await approveAndSign(booking.id);
      if (status === 'cancelled') await run("UPDATE bookings SET status='cancelled' WHERE id=?", [booking.id]);
      else {
        await confirmBookingWorkflow(1, old);
        if (status === 'completed') await completeBookingWorkflow(1, await command(booking.id));
      }
      const replacement = await replacePdf();
      const workflowBefore = await rows('SELECT * FROM booking_workflows WHERE bookingId=?', [booking.id]);
      const versionsBefore = await rows('SELECT * FROM booking_agreement_versions WHERE bookingId=? ORDER BY id', [booking.id]);
      const consentsBefore = await rows('SELECT * FROM booking_agreement_consents WHERE bookingId=? ORDER BY id', [booking.id]);
      const linksBefore = await rows('SELECT * FROM booking_rider_document_links WHERE bookingId=? ORDER BY id', [booking.id]);
      await expect(attachPdf(booking.id, replacement)).rejects.toMatchObject({ code: 'CONFLICT' });
      expect(await rows('SELECT * FROM booking_workflows WHERE bookingId=?', [booking.id])).toEqual(workflowBefore);
      expect(await rows('SELECT * FROM booking_agreement_versions WHERE bookingId=? ORDER BY id', [booking.id])).toEqual(versionsBefore);
      expect(await rows('SELECT * FROM booking_agreement_consents WHERE bookingId=? ORDER BY id', [booking.id])).toEqual(consentsBefore);
      expect(await rows('SELECT * FROM booking_rider_document_links WHERE bookingId=? ORDER BY id', [booking.id])).toEqual(linksBefore);
      const snap = await getBookingWorkflowSnapshot(booking.id, 1);
      expect(snap.bookingStatus).toBe(status);
      expect(snap.candidate?.versionId).toBe(old.versionId);
      expect(snap.effective?.versionId ?? null).toBe(status === 'cancelled' ? null : old.versionId);
      expect((await rows('SELECT COUNT(*) n FROM booking_rider_document_links WHERE bookingId=? AND versionId=502', [booking.id]))[0].n).toBe(0);
    });

    it('actually rolls back a new PDF link when candidate refresh rejects corrupt saved HTML', async () => {
      const booking = await createBooking();
      const document = await createPdf();
      const before = await command(booking.id);
      await run("UPDATE booking_agreement_versions SET unsignedHtml='injected corrupt HTML' WHERE id=?", [before.versionId]);
      const workflowBefore = await rows('SELECT * FROM booking_workflows WHERE bookingId=?', [booking.id]);
      const versionsBefore = await rows('SELECT * FROM booking_agreement_versions WHERE bookingId=? ORDER BY id', [booking.id]);
      await expect(attachPdf(booking.id, document)).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
      expect((await rows('SELECT COUNT(*) n FROM booking_rider_document_links WHERE bookingId=?', [booking.id]))[0].n).toBe(0);
      expect(await rows('SELECT * FROM booking_workflows WHERE bookingId=?', [booking.id])).toEqual(workflowBefore);
      expect(await rows('SELECT * FROM booking_agreement_versions WHERE bookingId=? ORDER BY id', [booking.id])).toEqual(versionsBefore);
      expect((await rows('SELECT COUNT(*) n FROM booking_agreement_consents WHERE bookingId=?', [booking.id]))[0].n).toBe(0);
    });
  });
});
