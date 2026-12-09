import { createHash } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import { getDb, getPool } from '../db';
import { ensureBookingWorkflowSchema, bookingWorkflowUnavailable } from './bookingWorkflowSchemaService';
import { withScheduleLock, getBookingScheduleInterval, assertNoScheduleConflict, type ScheduleConnection } from './scheduleService';
import { encryptPrivateData } from './privateDataEncryption';
import { buildFrozenAgreementPackage, canonicalAgreementJson, hashAgreementPackage } from './bookingAgreementService';
import { captureBookingNilMetadataOnConnection } from './bookingAgreementNilCaptureService';
import { getDefaultStripeApiKey } from './stripeWebhookMode';
import {
  bookingWorkflowVersionCommandSchema, bookingWorkflowProposeSchema, bookingWorkflowApproveSchema, bookingWorkflowSignSchema,
  type BookingWorkflowSnapshot, type FrozenAgreementPackage, type VersionCommand, type Party,
  type RequirementRow, type VerifiedProviderReceipt, type BookingWorkflowCheckout,
} from '../../shared/bookingWorkflow';

type Row = Record<string, any>;
export interface BookingWorkflowLockContext {
  booking: Row; workflow: Row | null; artist: Row; booker: Row; party: Party; ownerIds: number[];
}
const fail = (code: 'CONFLICT'|'FORBIDDEN'|'BAD_REQUEST'|'NOT_FOUND', message: string): never => { throw new TRPCError({code,message}); };
const stale = (): never => fail('CONFLICT','STALE_VERSION: This booking package changed. Refresh before continuing.');
const forbidden = (): never => fail('FORBIDDEN','Only the actual artist and booker may access this booking workflow.');
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const parsed = (value: any): any => typeof value === 'string' ? JSON.parse(value) : value;
const positiveId = (value: any) => Number.isSafeInteger(Number(value)) && Number(value)>0;
async function rows(conn: ScheduleConnection, sql: string, values: any[] = []): Promise<Row[]> {
  try { const [result] = await conn.execute(sql,values); if (!Array.isArray(result)) throw bookingWorkflowUnavailable(); return result; }
  catch (error) { if (error instanceof TRPCError) throw error; throw bookingWorkflowUnavailable(); }
}
async function execute(conn: ScheduleConnection, sql: string, values: any[] = []): Promise<any> {
  try { const [result] = await conn.execute(sql,values); return result; }
  catch { throw bookingWorkflowUnavailable(); }
}
async function pool() { await getDb(); const value=getPool(); if(!value) throw bookingWorkflowUnavailable(); return value; }
async function readConnection<T>(callback:(conn:ScheduleConnection)=>Promise<T>):Promise<T> {
  const connection=await (await pool()).getConnection();
  try { await connection.execute("SET time_zone = '+00:00'"); return await callback(connection); }
  finally { connection.release(); }
}
async function bookingRow(conn:ScheduleConnection,id:number,lock=false) {
  const [booking]=await rows(conn,`SELECT *, DATE_FORMAT(eventDate,'%Y-%m-%d') AS eventDate FROM bookings WHERE id=?${lock?' FOR UPDATE':''}`,[id]);
  if(!booking) fail('NOT_FOUND','Booking not found.'); return booking;
}
/** Profile IDs never confer user authority; clients use venueId as a user ID only for explicit client sources. */
export async function resolveBookingWorkflowOwnersOnConnection(conn:ScheduleConnection,booking:Row):Promise<{artist:Row;booker:Row;ownerIds:number[]}> {
  const [profile]=await rows(conn,'SELECT * FROM artist_profiles WHERE id=?',[booking.artistId]);
  if(!profile || !positiveId(profile.userId)) throw bookingWorkflowUnavailable();
  const [artistUser]=await rows(conn,'SELECT * FROM users WHERE id=?',[profile.userId]);
  let other:Row|undefined;
  if(['client_booking','client'].includes(booking.bookingSource)) {
    const [user]=await rows(conn,'SELECT * FROM users WHERE id=?',[booking.venueId]);
    if(user) other={...user,id:null,userId:Number(user.id),legalName:user.name||booking.clientName||''};
  } else {
    const [venue]=await rows(conn,'SELECT * FROM venue_profiles WHERE id=?',[booking.venueId]);
    if(venue && positiveId(venue.userId)) {
      const [user]=await rows(conn,'SELECT * FROM users WHERE id=?',[venue.userId]);
      if(user) other={...user,...venue,userId:Number(venue.userId),legalName:user.name||venue.organizationName||''};
    }
  }
  if(!artistUser || !other || Number(profile.userId)===Number(other.userId)) throw bookingWorkflowUnavailable();
  return {artist:{...artistUser,...profile,userId:Number(profile.userId),legalName:artistUser.name||profile.artistName||''},booker:other,
    ownerIds:[Number(profile.userId),Number(other.userId)].sort((a,b)=>a-b)};
}
function actorParty(owners:{artist:Row;booker:Row},actor:number):Party {
  if(Number(owners.artist.userId)===actor) return 'artist'; if(Number(owners.booker.userId)===actor) return 'booker'; return forbidden();
}
export async function getBookingWorkflowOnConnection(conn:ScheduleConnection,bookingId:number):Promise<Row|null> {
  const [workflow]=await rows(conn,'SELECT * FROM booking_workflows WHERE bookingId=? FOR UPDATE',[bookingId]);
  if(workflow && (Number(workflow.policyVersion)!==1 || !positiveId(workflow.revision))) throw bookingWorkflowUnavailable();
  return workflow??null;
}
export const getWorkflowOnConnection = getBookingWorkflowOnConnection;
function validateOwners(workflow:Row|null,owners:{artist:Row;booker:Row}) {
  if(workflow && (Number(workflow.artistUserId)!==Number(owners.artist.userId)||Number(workflow.bookerUserId)!==Number(owners.booker.userId))) throw bookingWorkflowUnavailable();
}
/** Discover first; canonical user locks → booking lock → workflow lock. No nested transaction. */
export async function withBookingWorkflowLock<T>(bookingId:number,actorId:number,callback:(conn:ScheduleConnection,context:BookingWorkflowLockContext)=>Promise<T>):Promise<T> {
  if(!positiveId(bookingId)||!positiveId(actorId)) forbidden();
  const initial=await readConnection(async conn=>{const booking=await bookingRow(conn,bookingId);const owners=await resolveBookingWorkflowOwnersOnConnection(conn,booking);actorParty(owners,actorId);return {booking,owners};});
  await ensureBookingWorkflowSchema(await pool());
  return withScheduleLock(initial.owners.ownerIds,async conn=>{
    const booking=await bookingRow(conn,bookingId,true);
    const owners=await resolveBookingWorkflowOwnersOnConnection(conn,booking);
    if(Number(booking.artistId)!==Number(initial.booking.artistId)||Number(booking.venueId)!==Number(initial.booking.venueId)||booking.bookingSource!==initial.booking.bookingSource
      || owners.ownerIds.join(',')!==initial.owners.ownerIds.join(',')) stale();
    const party=actorParty(owners,actorId),workflow=await getBookingWorkflowOnConnection(conn,bookingId); validateOwners(workflow,owners);
    return callback(conn,{booking,workflow,...owners,party});
  });
}
function decimalMinor(value:any):number|null {
  if(value===null||value===undefined) return null;
  const text=String(value); if(!/^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/.test(text)) return null;
  const minor=Math.round(Number(text)*100);return Number.isSafeInteger(minor)?minor:null;
}
/** Frozen projection checks booking fields, not mutable templates or legacy payment booleans. */
function projection(booking:Row,artist:Row,booker:Row):Row {
  return {artistId:Number(booking.artistId),venueId:Number(booking.venueId),bookingSource:booking.bookingSource??null,
    artistUserId:Number(artist.userId),bookerUserId:Number(booker.userId),totalMinor:decimalMinor(booking.totalFee),depositMinor:decimalMinor(booking.depositAmount),
    guaranteeMinor:decimalMinor(booking.guaranteeAmount),artistPercent:booking.doorSplitArtistPercent==null?null:Number(booking.doorSplitArtistPercent),
    paymentTermsType:booking.paymentTermsType??'flat_guarantee',eventDetails:booking.eventDetails??null,
    schedule:getBookingScheduleInterval(booking,booking.scheduleTimezone||'UTC')};
}
async function capture(conn:ScheduleConnection,booking:Row,artist:Row,booker:Row) {
  let riderTemplate:Row|null=null;
  if(booking.riderTemplateId!=null) {
    const [template]=await rows(conn,'SELECT * FROM rider_templates WHERE id=? FOR UPDATE',[booking.riderTemplateId]);
    if(!template || Number(template.artistId)!==Number(booking.artistId)) throw bookingWorkflowUnavailable(); riderTemplate=template;
  }
  const documents=await rows(conn,`SELECT l.*, v.storageKey, v.sha256, v.byteSize, v.pageCount, v.fileName, v.ownerUserId, v.versionNumber
    FROM booking_rider_document_links l JOIN rider_document_versions v ON v.id=l.versionId AND v.documentId=l.documentId
    WHERE l.bookingId=? ORDER BY l.id FOR UPDATE`,[booking.id]);
  const links=await rows(conn,'SELECT id FROM booking_rider_document_links WHERE bookingId=? ORDER BY id',[booking.id]);
  if(links.length!==documents.length) throw bookingWorkflowUnavailable();
  if(documents.some(d=>Number(d.ownerUserId)!==Number(artist.userId)||!/^[a-f0-9]{64}$/i.test(d.sha256)||!d.storageKey)) throw bookingWorkflowUnavailable();
  const venueContracts=await rows(conn,'SELECT * FROM venue_contracts WHERE bookingId=? ORDER BY id FOR UPDATE',[booking.id]);
  for(const agreement of venueContracts) agreement.signatures=await rows(conn,'SELECT * FROM venue_contract_signatures WHERE venueContractId=? ORDER BY id FOR UPDATE',[agreement.id]);
  const agreementNilMetadata=await captureBookingNilMetadataOnConnection(conn,artist);
  const built=buildFrozenAgreementPackage({booking,artist:{...artist,agreementNilMetadata},booker,riderTemplate,documents,venueContracts});
  built.packageData.bookingProjection=projection(booking,artist,booker);
  built.packageData.unsignedArtifact={format:'html',sha256:sha(built.html)};
  built.hash=hashAgreementPackage(built.packageData);
  return built;
}
async function insertVersion(conn:ScheduleConnection,booking:Row,built:ReturnType<typeof buildFrozenAgreementPackage>,actorId:number,parentId:number|null,number:number,requestId:string,reason:string):Promise<number> {
  const result=await execute(conn,`INSERT INTO booking_agreement_versions (bookingId,versionNumber,parentVersionId,createdByUserId,requestId,changeReason,packageJson,packageHash,unsignedHtml,htmlSha256)
    VALUES (?,?,?,?,?,?,?,?,?,?)`,[booking.id,number,parentId,actorId,requestId,reason,canonicalAgreementJson(built.packageData),built.hash,built.html,sha(built.html)]);
  if(!positiveId(result.insertId)) throw bookingWorkflowUnavailable();return Number(result.insertId);
}
/** Caller already holds sorted owner locks and inserts this marker/candidate in the booking creation transaction. */
export async function enrollNewBookingOnConnection(conn:ScheduleConnection,booking:Row):Promise<void> {
  if(!positiveId(booking.id)||booking.status!=='pending') fail('BAD_REQUEST','New workflow enrollment requires a pending booking.');
  const owners=await resolveBookingWorkflowOwnersOnConnection(conn,booking);
  if(await getBookingWorkflowOnConnection(conn,Number(booking.id))) fail('CONFLICT','This booking is already enrolled.');
  await execute(conn,'INSERT INTO booking_workflows (bookingId,policyVersion,revision,artistUserId,bookerUserId) VALUES (?,1,1,?,?)',[booking.id,owners.artist.userId,owners.booker.userId]);
  const built=await capture(conn,booking,owners.artist,owners.booker);
  const id=await insertVersion(conn,booking,built,Number(owners.booker.userId),null,1,`enroll:${booking.id}`,'Initial booking package');
  await execute(conn,'UPDATE booking_workflows SET candidateVersionId=? WHERE bookingId=?',[id,booking.id]);
}
interface State {version:Row;pkg:FrozenAgreementPackage;consents:Row[];receipts:Row[];projectionMatches:boolean;blockers:string[];}
async function loadState(conn:ScheduleConnection,booking:Row,workflow:Row,owners:{artist:Row;booker:Row}):Promise<State> {
  const [version]=await rows(conn,'SELECT * FROM booking_agreement_versions WHERE id=? AND bookingId=?',[workflow.candidateVersionId,booking.id]);
  if(!version) throw bookingWorkflowUnavailable();
  if(workflow.effectiveVersionId!=null&&Number(workflow.effectiveVersionId)!==Number(version.id)) throw bookingWorkflowUnavailable();
  if(['confirmed','completed'].includes(booking.status)&&Number(workflow.effectiveVersionId)!==Number(version.id)) throw bookingWorkflowUnavailable();
  let pkg:FrozenAgreementPackage;try{pkg=parsed(version.packageJson);}catch{throw bookingWorkflowUnavailable();}
  if(!pkg||pkg.schemaVersion!==1||Number(pkg.bookingId)!==Number(booking.id)||hashAgreementPackage(pkg)!==version.packageHash||sha(version.unsignedHtml)!==version.htmlSha256
    || pkg.termsHtml!==version.unsignedHtml||pkg.unsignedArtifact?.sha256!==version.htmlSha256) throw bookingWorkflowUnavailable();
  const consents=await rows(conn,'SELECT * FROM booking_agreement_consents WHERE bookingId=? AND versionId=? ORDER BY id',[booking.id,version.id]);
  const receipts=await rows(conn,'SELECT * FROM booking_payment_receipts WHERE bookingId=? ORDER BY id',[booking.id]);
  const projectionMatches=canonicalAgreementJson(pkg.bookingProjection)===canonicalAgreementJson(projection(booking,owners.artist,owners.booker));
  const blockers=[...(pkg.approvalBlockers??[])];
  if(!projectionMatches)blockers.push('BOOKING_PROJECTION_CHANGED');
  if(pkg.financial.type==='flat_guarantee'&&pkg.financial.totalMinor==null)blockers.push('FEE_NOT_SET');
  if(pkg.policy.signatures!=='required'||pkg.policy.version!==1)blockers.push('INVALID_SIGNATURE_POLICY');
  if(pkg.parties.artist.userId!==Number(owners.artist.userId)||pkg.parties.booker.userId!==Number(owners.booker.userId))blockers.push('PARTY_CHANGED');
  if(pkg.financial.currency!=='USD'||pkg.policy.deposit.currency!=='USD')blockers.push('CURRENCY_INVALID');
  if(pkg.policy.deposit.requiredBeforeConfirmation!==((pkg.financial.depositMinor??0)>0)||pkg.policy.deposit.amountMinor!==pkg.financial.depositMinor)blockers.push('DEPOSIT_POLICY_INVALID');
  if(pkg.financial.depositMinor!=null&&pkg.financial.totalMinor!=null&&pkg.financial.depositMinor>pkg.financial.totalMinor)blockers.push('DEPOSIT_EXCEEDS_FEE');
  return {version,pkg,consents,receipts,projectionMatches,blockers:[...new Set(blockers)]};
}
function consent(state:State,party:Party,kind:'approval'|'signature'):Row|undefined {
  return state.consents.find(row=>row.party===party&&row.kind===kind&&row.packageHash===state.version.packageHash&&Number(row.actorUserId)===state.pkg.parties[party].userId
    &&(kind!=='signature'||(Boolean(row.signerName)&&['typed','drawn'].includes(row.signatureType)&&typeof row.signatureEncrypted==='string'&&row.signatureEncrypted.startsWith('enc:v1:'))));
}
function consentReady(state:State) {return (['artist','booker'] as Party[]).every(p=>consent(state,p,'approval')&&consent(state,p,'signature'));}
function expectedPaymentAccountModeKey():string|null {
  try {const key=getDefaultStripeApiKey();return key.startsWith('sk_live_')?'live:platform':key.startsWith('sk_test_')?'test:platform':null;}
  catch {return null;}
}
/** Cumulative refund evidence can precede success; repeated/late observations never restore money. */
function paymentProjection(state:State):BookingWorkflowSnapshot['payment'] {
  const expectedAccount=expectedPaymentAccountModeKey();
  const groups=new Map<string,Row[]>();
  for(const receipt of state.receipts) {const key=`${receipt.provider}:${receipt.accountModeKey}:${receipt.providerPaymentId}`;const list=groups.get(key)??[];list.push(receipt);groups.set(key,list);}
  let net=0,refundSeen=false,review=false;
  for(const records of groups.values()) {
    const currentIdentity=(r:Row)=>expectedAccount!=null&&r.provider==='stripe'&&r.accountModeKey===expectedAccount
      &&Number(r.bookingId)===Number(state.version.bookingId)&&Number(r.versionId)===Number(state.version.id)&&r.packageHash===state.version.packageHash
      &&Number(r.payerUserId)===state.pkg.parties.booker.userId&&r.currency==='USD';
    const incoming=records.find(r=>currentIdentity(r)&&r.kind==='payment'&&!r.reviewRequired&&!r.reviewReason);
    // PAYMENT_REFUNDED denotes genuine refund evidence, not an identity/parser rejection.
    // Each refund must qualify itself; a current review-only payment cannot bless a foreign refund.
    const refunds=records.filter(r=>currentIdentity(r)&&(!r.reviewRequired&&!r.reviewReason||r.reviewReason==='PAYMENT_REFUNDED')
      &&(!incoming||Number(r.amountMinor)===Number(incoming.amountMinor)&&r.paymentType===incoming.paymentType));
    const refunded=Math.max(0,...refunds.map(r=>Number(r.refundedMinor)||0));
    review=review||records.some(r=>Boolean(r.reviewRequired)||expectedAccount==null||r.accountModeKey!==expectedAccount||Number(r.versionId)!==Number(state.version.id)||r.packageHash!==state.version.packageHash);
    if(incoming)net+=Math.max(0,Number(incoming.amountMinor)-refunded);
    // Genuine current-identity refund-before-success still blocks readiness.
    if(refunded>0)refundSeen=true;
  }
  const required=state.pkg.policy.deposit.requiredBeforeConfirmation,deposit=state.pkg.policy.deposit.amountMinor??0;
  const depositSatisfied=!refundSeen&&(!required||net>=deposit);
  const total=state.pkg.financial.totalMinor;
  const status:BookingWorkflowSnapshot['payment']['status']=refundSeen?'refunded':net>0&&total!=null&&net>=total?'fully_paid':net>0&&(!required||net>=deposit)?'deposit_paid':'unpaid';
  return {status,verifiedNetMinor:net,depositSatisfied,reviewRequired:review};
}
function requirement(key:string,actor:RequirementRow['actor'],action:RequirementRow['action'],state:RequirementRow['state'],label:string,required=true,reasonCode?:string,evidenceIds?:number[]):RequirementRow {
  return {key,actor,action,state,label,required,...(reasonCode?{reasonCode}:{}),...(evidenceIds?{evidenceIds}:{})};
}
function snapshot(booking:Row,workflow:Row|null,party:Party,state?:State):BookingWorkflowSnapshot {
  const empty:BookingWorkflowSnapshot={bookingId:Number(booking.id),bookingStatus:booking.status,mode:workflow?'managed':'legacy_unmanaged',revision:workflow?Number(workflow.revision):null,
    viewerParty:party,viewerCanInspect:true,candidate:null,effective:null,requirements:[],nextActions:[],canConfirm:false,canComplete:false,blockerCodes:[],
    payment:{status:booking.paymentStatus,verifiedNetMinor:0,depositSatisfied:false,reviewRequired:false}};
  if(!workflow||!state) {empty.requirements=[requirement('legacy.unmanaged','system',null,'not_required','Legacy — readiness unmanaged',false,'LEGACY_UNMANAGED')];empty.blockerCodes=['LEGACY_UNMANAGED'];return empty;}
  const {pkg,version}=state,payment=paymentProjection(state),active=booking.status==='pending',valid=state.blockers.length===0;
  const requirements:RequirementRow[]=[requirement('package.available','both','review_package',valid?'satisfied':'blocked','Review the frozen booking package',true,state.blockers[0])];
  for(const p of ['artist','booker'] as Party[]) {
    const approval=consent(state,p,'approval'),signature=consent(state,p,'signature');
    requirements.push(requirement(`approval.${p}`,p,'approve_package',approval?'satisfied':!active||!valid?'blocked':'needed',`${p==='artist'?'Artist':'Booker'} approval`,true,!valid?state.blockers[0]:undefined,approval?[Number(approval.id)]:undefined));
    requirements.push(requirement(`signature.${p}`,p,'sign_package',signature?'satisfied':!active||!valid?'blocked':(['artist','booker'] as Party[]).every(p=>consent(state,p,'approval'))?'needed':'waiting',`${p==='artist'?'Artist':'Booker'} e-signature`,true,undefined,signature?[Number(signature.id)]:undefined));
  }
  for(const doc of pkg.policy.documents) {
    const present=doc.versionIds.every(id=>pkg.documents.some(d=>d.versionId===id&&/^[a-f0-9]{64}$/i.test(d.sha256)&&Boolean(d.storageKey||d.storageRef)));
    requirements.push(requirement(`document.${doc.key}`,'both','review_package',!doc.required?'not_required':present?'satisfied':'blocked','Frozen agreement attachment',doc.required,present?undefined:'DOCUMENT_EVIDENCE_MISSING'));
  }
  const depositRequired=pkg.policy.deposit.requiredBeforeConfirmation;
  requirements.push(requirement('deposit.received','booker',depositRequired?'pay_deposit':null,!depositRequired?'not_required':payment.depositSatisfied?'satisfied':payment.status==='refunded'?'blocked':consentReady(state)&&active?'needed':'waiting',depositRequired?'Verified agreed deposit':'No deposit required',depositRequired,payment.status==='refunded'?'PAYMENT_REFUNDED':undefined));
  if(payment.reviewRequired)requirements.push(requirement('payment.review','both','review_payment','blocked','Payment evidence requires review',false,'PAYMENT_REVIEW_REQUIRED'));
  const ready=valid&&consentReady(state)&&payment.depositSatisfied&&requirements.every(r=>!r.required||r.state==='satisfied');
  const canConfirm=active&&ready;
  const elapsed=Number(pkg.schedule.endAt)<=Date.now();
  const canComplete=valid&&booking.status==='confirmed'&&elapsed&&party==='artist'&&Number(workflow.effectiveVersionId)===Number(version.id);
  requirements.push(requirement('confirmation','artist','confirm_booking',['confirmed','completed'].includes(booking.status)?'satisfied':booking.status==='cancelled'?'blocked':canConfirm?'needed':'waiting','Booking confirmation',true));
  if(booking.status==='confirmed')requirements.push(requirement('completion','artist','complete_booking',elapsed?'needed':'waiting','Mark performed event complete',false,elapsed?undefined:'EVENT_NOT_ELAPSED'));
  if(booking.status==='confirmed'&&consentReady(state)&&pkg.financial.totalMinor!=null&&pkg.financial.totalMinor>payment.verifiedNetMinor&&payment.status!=='refunded')requirements.push(requirement('payment.final','booker','pay_final','needed','Pay remaining agreed balance',false));
  const blockers=[...state.blockers,...requirements.filter(r=>r.required&&['blocked','waiting','needed'].includes(r.state)&&r.key!=='confirmation').map(r=>r.reasonCode||r.key.toUpperCase().replaceAll('.','_'))];
  if(booking.status==='cancelled')blockers.push('BOOKING_CANCELLED');
  return {...empty,candidate:{versionId:Number(version.id),hash:version.packageHash,parentVersionId:version.parentVersionId==null?null:Number(version.parentVersionId)},
    effective:workflow.effectiveVersionId?{versionId:Number(workflow.effectiveVersionId),hash:version.packageHash}:null,
    requirements:requirements.map(r=>({...r,versionId:Number(version.id)})),nextActions:requirements.filter(r=>r.state==='needed'&&(r.actor===party||r.actor==='both')).map(r=>({...r,versionId:Number(version.id)})),
    canConfirm:canConfirm&&party==='artist',canComplete,blockerCodes:[...new Set(blockers)],payment};
}
export async function getBookingWorkflowSnapshot(bookingId:number,actorId:number):Promise<BookingWorkflowSnapshot> {
  return withBookingWorkflowLock(bookingId,actorId,async(conn,context)=>{
    const state=context.workflow?await loadState(conn,context.booking,context.workflow,context):undefined;
    return snapshot(context.booking,context.workflow,context.party,state);
  });
}
function managed(context:BookingWorkflowLockContext):Row {if(!context.workflow) return fail('CONFLICT','LEGACY_UNMANAGED: This legacy booking is not enrolled.');return context.workflow;}
function assertCAS(workflow:Row,state:State,input:VersionCommand) {
  if(Number(workflow.revision)!==input.expectedRevision||Number(workflow.candidateVersionId)!==input.versionId||Number(state.version.id)!==input.versionId||state.version.packageHash!==input.expectedHash) stale();
}
async function bump(conn:ScheduleConnection,workflow:Row):Promise<void> {
  const result=await execute(conn,'UPDATE booking_workflows SET revision=revision+1 WHERE id=? AND revision=?',[workflow.id,workflow.revision]);
  if(result.affectedRows!==1) stale();workflow.revision=Number(workflow.revision)+1;
}
function pending(booking:Row) {if(booking.status!=='pending')fail('CONFLICT','PACKAGE_IMMUTABLE: Only pending packages may change. Confirmed amendments are not implemented.');}
export async function proposeBookingWorkflowPackage(actorId:number,input:Parameters<typeof bookingWorkflowProposeSchema.parse>[0]):Promise<BookingWorkflowSnapshot> {
  const command=bookingWorkflowProposeSchema.parse(input);
  return withBookingWorkflowLock(command.bookingId,actorId,async(conn,context)=>{
    pending(context.booking);const workflow=managed(context),state=await loadState(conn,context.booking,workflow,context);assertCAS(workflow,state,command);
    const prior=await rows(conn,'SELECT id FROM booking_agreement_versions WHERE bookingId=? AND requestId=?',[command.bookingId,command.requestId]);if(prior.length)stale();
    if(Object.keys(command.patch).every(key=>canonicalAgreementJson(command.patch[key as keyof typeof command.patch])===canonicalAgreementJson(context.booking[key])))fail('BAD_REQUEST','The proposal must change recorded terms.');
    const patched={...context.booking,...command.patch,financialOverrides:{...(state.pkg.financial.overrides as Row??{}),...Object.fromEntries(Object.keys(command.patch).map(key=>[key,true]))}};
    const built=await capture(conn,patched,context.artist,context.booker);built.packageData.financialOverrides=patched.financialOverrides;built.hash=hashAgreementPackage(built.packageData);
    const id=await insertVersion(conn,patched,built,actorId,Number(state.version.id),Number(state.version.versionNumber)+1,command.requestId,command.changeReason);
    const keys=Object.keys(command.patch);const bookingUpdate=await execute(conn,`UPDATE bookings SET ${keys.map(k=>'`'+k+'`=?').join(',')} WHERE id=? AND status='pending'`,[...keys.map(k=>command.patch[k as keyof typeof command.patch]??null),command.bookingId]);
    if(bookingUpdate.affectedRows!==1)stale();
    const result=await execute(conn,'UPDATE booking_workflows SET candidateVersionId=?,revision=revision+1 WHERE id=? AND revision=?',[id,workflow.id,workflow.revision]);if(result.affectedRows!==1)stale();
    const nextWorkflow={...workflow,candidateVersionId:id,revision:Number(workflow.revision)+1};return snapshot(patched,nextWorkflow,context.party,await loadState(conn,patched,nextWorkflow,context));
  });
}
export const proposePackage = proposeBookingWorkflowPackage;
/** Internal attachment adapter: caller already authorized owner/manageRiders and acquired owner→booking→workflow locks. */
export async function refreshBookingWorkflowDocumentsOnConnection(conn:ScheduleConnection,bookingId:number,actorUserId:number,requestId:string):Promise<void> {
  if(!positiveId(bookingId)||!positiveId(actorUserId)||typeof requestId!=='string'||requestId.length<8||requestId.length>100)fail('BAD_REQUEST','Invalid document refresh command.');
  const booking=await bookingRow(conn,bookingId,true),workflow=await getBookingWorkflowOnConnection(conn,bookingId);
  if(!workflow)return;pending(booking);
  const owners=await resolveBookingWorkflowOwnersOnConnection(conn,booking);validateOwners(workflow,owners);
  const [prior]=await rows(conn,'SELECT id FROM booking_agreement_versions WHERE bookingId=? AND requestId=?',[bookingId,requestId]);
  if(prior)return;
  const state=await loadState(conn,booking,workflow,owners);
  const built=await capture(conn,{...booking,financialOverrides:state.pkg.financial.overrides??{}},owners.artist,owners.booker);
  const versionId=await insertVersion(conn,booking,built,actorUserId,Number(state.version.id),Number(state.version.versionNumber)+1,requestId,'Attached exact rider PDF version');
  const updated=await execute(conn,'UPDATE booking_workflows SET candidateVersionId=?,revision=revision+1 WHERE id=? AND revision=?',[versionId,workflow.id,workflow.revision]);
  if(updated.affectedRows!==1)stale();
}
interface Evidence {ipAddress?:string;userAgent?:string;}
async function consentCommand(actorId:number,input:any,kind:'approval'|'signature',evidence:Evidence):Promise<BookingWorkflowSnapshot> {
  const command=kind==='approval'?bookingWorkflowApproveSchema.parse(input):bookingWorkflowSignSchema.parse(input);
  const payloadHash=sha(canonicalAgreementJson({kind,command}));
  return withBookingWorkflowLock(command.bookingId,actorId,async(conn,context)=>{
    pending(context.booking);const workflow=managed(context),state=await loadState(conn,context.booking,workflow,context);
    const [existingRequest]=await rows(conn,'SELECT * FROM booking_agreement_consents WHERE bookingId=? AND actorUserId=? AND requestId=?',[command.bookingId,actorId,command.requestId]);
    if(existingRequest) {
      if(existingRequest.payloadHash!==payloadHash||Number(existingRequest.versionId)!==command.versionId||existingRequest.packageHash!==command.expectedHash)stale();
      if(Number(workflow.candidateVersionId)!==command.versionId||state.version.packageHash!==command.expectedHash)stale();
      return snapshot(context.booking,workflow,context.party,state);
    }
    assertCAS(workflow,state,command);
    if(state.blockers.length)fail('CONFLICT',`NOT_READY: ${state.blockers.join(', ')}`);
    if(kind==='signature'&&!(['artist','booker'] as Party[]).every(p=>consent(state,p,'approval')))fail('CONFLICT','NOT_READY: Both parties must approve this exact package before signing.');
    if(consent(state,context.party,kind))fail('CONFLICT','CONSENT_EXISTS: Consent is immutable; refresh this package.');
    let encrypted:string|null=null,signatureType:string|null=null,signerName:string|null=null;
    if(kind==='signature') {
      const sign=command as ReturnType<typeof bookingWorkflowSignSchema.parse>;signatureType=sign.signatureType;signerName=sign.signerName;
      if(sign.signatureType==='drawn'&&!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(sign.signatureData))fail('BAD_REQUEST','A drawn signature must be a PNG data image.');
      if(sign.signatureType==='typed'&&sign.signatureData.trim()!==sign.signerName)fail('BAD_REQUEST','Typed signature must match the signer name.');
      try {encrypted=encryptPrivateData(JSON.stringify({signatureData:sign.signatureData,signatureType,signerName,explicitTermsConsent:true,explicitAuthorityConsent:true}));}catch{throw bookingWorkflowUnavailable();}
    }
    await execute(conn,`INSERT INTO booking_agreement_consents (bookingId,versionId,party,kind,actorUserId,packageHash,requestId,payloadHash,signatureType,signerName,signatureEncrypted,evidenceJson)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,[command.bookingId,command.versionId,context.party,kind,actorId,command.expectedHash,command.requestId,payloadHash,signatureType,signerName,encrypted,JSON.stringify({explicitConsent:true,...(kind==='signature'?{explicitTermsConsent:true,explicitAuthorityConsent:true}:{}),ipAddress:evidence.ipAddress?.slice(0,45)??null,userAgent:evidence.userAgent?.slice(0,512)??null})]);
    await bump(conn,workflow);return snapshot(context.booking,workflow,context.party,await loadState(conn,context.booking,workflow,context));
  });
}
export async function approveBookingWorkflowPackage(actorId:number,input:any,evidence:Evidence={}):Promise<BookingWorkflowSnapshot>{return consentCommand(actorId,input,'approval',evidence);}
export async function signBookingWorkflowPackage(actorId:number,input:any,evidence:Evidence={}):Promise<BookingWorkflowSnapshot>{return consentCommand(actorId,input,'signature',evidence);}
export const approvePackage=approveBookingWorkflowPackage;
export const signPackage=signBookingWorkflowPackage;
/** One readiness rule, called immediately before confirmation under caller's owner→booking locks. Selects effective only in this transaction. */
export async function assertBookingWorkflowReadyOnConnection(conn:ScheduleConnection,booking:Row):Promise<{managed:boolean}> {
  const workflow=await getBookingWorkflowOnConnection(conn,Number(booking.id));if(!workflow)return {managed:false};
  const owners=await resolveBookingWorkflowOwnersOnConnection(conn,booking);validateOwners(workflow,owners);
  if(booking.status!=='pending')fail('CONFLICT','NOT_READY: Only a pending booking can be confirmed.');
  const state=await loadState(conn,booking,workflow,owners),result=snapshot(booking,workflow,'artist',state);
  if(!result.canConfirm)fail('CONFLICT',`NOT_READY: ${result.blockerCodes.join(', ')}`);
  const updated=await execute(conn,'UPDATE booking_workflows SET effectiveVersionId=candidateVersionId,revision=revision+1 WHERE id=? AND revision=? AND candidateVersionId=?',[workflow.id,workflow.revision,state.version.id]);
  if(updated.affectedRows!==1)stale();return {managed:true};
}
export async function confirmBookingWorkflow(actorId:number,input:VersionCommand):Promise<BookingWorkflowSnapshot> {
  const command=bookingWorkflowVersionCommandSchema.parse(input);
  return withBookingWorkflowLock(command.bookingId,actorId,async(conn,context)=>{
    if(context.party!=='artist')forbidden();const workflow=managed(context),state=await loadState(conn,context.booking,workflow,context);assertCAS(workflow,state,command);
    await assertBookingWorkflowReadyOnConnection(conn,context.booking);
    const interval=getBookingScheduleInterval(context.booking,context.booking.scheduleTimezone||'UTC');await assertNoScheduleConflict(conn,context.ownerIds,interval,{bookingId:command.bookingId});
    const result=await execute(conn,"UPDATE bookings SET status='confirmed' WHERE id=? AND status='pending'",[command.bookingId]);if(result.affectedRows!==1)stale();
    if(interval.allDay) {const {reconcileBookingDayAvailability}=await import('./bookingScheduleService');await reconcileBookingDayAvailability(conn,Number(context.booking.artistId),context.booking.eventDate);}
    const next={...context.booking,status:'confirmed'},nextWorkflow={...workflow,effectiveVersionId:workflow.candidateVersionId,revision:Number(workflow.revision)+1};
    return snapshot(next,nextWorkflow,context.party,await loadState(conn,next,nextWorkflow,context));
  });
}
export async function completeBookingWorkflow(actorId:number,input:VersionCommand):Promise<BookingWorkflowSnapshot> {
  const command=bookingWorkflowVersionCommandSchema.parse(input);
  return withBookingWorkflowLock(command.bookingId,actorId,async(conn,context)=>{
    if(context.party!=='artist')forbidden();const workflow=managed(context),state=await loadState(conn,context.booking,workflow,context);assertCAS(workflow,state,command);
    if(state.blockers.length||context.booking.status!=='confirmed'||Number(workflow.effectiveVersionId)!==command.versionId||Number(state.pkg.schedule.endAt)>Date.now())fail('CONFLICT','NOT_READY: Completion requires a valid confirmed booking and an elapsed event interval.');
    const result=await execute(conn,"UPDATE bookings SET status='completed' WHERE id=? AND status='confirmed'",[command.bookingId]);if(result.affectedRows!==1)stale();await bump(conn,workflow);
    return snapshot({...context.booking,status:'completed'},workflow,context.party,state);
  });
}
const controlledTerms=new Set(['totalFee','depositAmount','guaranteeAmount','paymentTermsType','doorSplitArtistPercent','eventDetails','eventDate','eventTime','scheduleStartAt','scheduleEndAt','scheduleTimezone','scheduleAllDay','preparationMinutes','travelMinutes','riderTemplateId','riderStatus','riderAcknowledgedAt','riderAcknowledgedBy','artistId','venueId','bookingSource','bookingType','eventType','venueName','venueAddress','clientName','clientEmail','clientPhone','counterOfferAmount','counterOfferMessage','counterOfferAt','counterOfferBy','doorRevenue','attendance','settlementAmount','settlementNotes','settledAt']);
const paymentFields=new Set(['paymentStatus','depositPaidAt','finalPaidAt','stripePaymentIntentId','stripeDepositPaymentIntentId','stripeFinalPaymentIntentId','stripeRefundId']);
/** Generic mutation firewall. Dedicated consent/payment/status services issue their own bounded SQL instead. */
export async function assertBookingWorkflowMutationOnConnection(conn:ScheduleConnection,booking:Row,patch:Row):Promise<void> {
  const workflow=await getBookingWorkflowOnConnection(conn,Number(booking.id));
  const changes=Object.keys(patch).filter(key=>patch[key]!==undefined&&String(patch[key])!==String(booking[key]));
  if(!workflow) {
    if(changes.some(key=>controlledTerms.has(key))) {
      const signed=await rows(conn,`SELECT c.id FROM contracts c WHERE c.bookingId=? AND (c.status IN ('signed_by_artist','signed_by_venue','fully_signed') OR EXISTS(SELECT 1 FROM signatures s WHERE s.contractId=c.id)) LIMIT 1`,[booking.id]);
      if(signed.length)fail('CONFLICT','LEGACY_SIGNED_IMMUTABLE: Historical signed booking terms cannot be rewritten.');
    }
    return;
  }
  if(changes.some(key=>controlledTerms.has(key)||paymentFields.has(key)))fail('CONFLICT','WORKFLOW_MUTATION_REQUIRED: Use the booking workflow for managed terms and verified payment adapters for money.');
  if(changes.includes('status')&&patch.status!==booking.status)fail('CONFLICT','WORKFLOW_STATUS_REQUIRED: Use dedicated confirmation, completion, or cancellation.');
}
function receiptValid(receipt:VerifiedProviderReceipt) {
  if(!['test','live'].includes(receipt.mode)||typeof receipt.accountId!=='string'||receipt.accountId.length>240||!/^pi_[A-Za-z0-9]+$/.test(receipt.providerPaymentId)
    ||typeof receipt.sessionId!=='string'||receipt.sessionId.length>255||!positiveId(receipt.bookingId)||!Number.isSafeInteger(receipt.versionId)||receipt.versionId<0||!positiveId(receipt.payerUserId)
    ||typeof receipt.packageHash!=='string'||receipt.packageHash.length>64||!Number.isSafeInteger(receipt.amountMinor)||receipt.amountMinor<=0
    ||!Number.isSafeInteger(receipt.refundedMinor??0)||(receipt.refundedMinor??0)<0||(receipt.refundedMinor??0)>receipt.amountMinor
    ||!['deposit','final'].includes(receipt.paymentType)||!['payment','refund'].includes(receipt.kind??'payment')||typeof receipt.currency!=='string'||receipt.currency.length>8) fail('BAD_REQUEST','Invalid verified payment evidence.');
}
export async function recordVerifiedBookingPaymentOnConnection(conn:ScheduleConnection,receipt:VerifiedProviderReceipt):Promise<{reviewRequired:boolean;paymentStatus:string;accepted:boolean;verifiedNetMinor:number}> {
  receiptValid(receipt);const kind=receipt.kind??'payment',refundedMinor=receipt.refundedMinor??0,accountModeKey=`${receipt.mode}:${receipt.accountId||'platform'}`;
  const booking=await bookingRow(conn,receipt.bookingId,true),workflow=await getBookingWorkflowOnConnection(conn,receipt.bookingId);
  const owners=await resolveBookingWorkflowOwnersOnConnection(conn,booking);validateOwners(workflow,owners);
  const state=workflow?await loadState(conn,booking,workflow,owners):null;
  let reason:string|null=!workflow?'LEGACY_UNMANAGED':booking.status==='cancelled'&&kind==='payment'?'BOOKING_CANCELLED':null;
  if(state) {
    if(Number(state.version.id)!==receipt.versionId||state.version.packageHash!==receipt.packageHash||!/^[a-f0-9]{64}$/.test(receipt.packageHash))reason='STALE_PACKAGE';
    else if(receipt.payerUserId!==state.pkg.parties.booker.userId||receipt.currency.toUpperCase()!=='USD')reason='PAYER_OR_CURRENCY_MISMATCH';
    else if(!consentReady(state)||state.blockers.length)reason='PACKAGE_NOT_APPROVED_AND_SIGNED';
    else if(kind==='payment'&&receipt.paymentType==='deposit'&&(!state.pkg.policy.deposit.requiredBeforeConfirmation||receipt.amountMinor!==(state.pkg.policy.deposit.amountMinor??0)))reason='DEPOSIT_AMOUNT_MISMATCH';
    else if(kind==='payment'&&receipt.paymentType==='final'&&(booking.status!=='confirmed'||state.pkg.financial.totalMinor==null||receipt.amountMinor>state.pkg.financial.totalMinor))reason='FINAL_PAYMENT_REVIEW';
    if(!reason&&(refundedMinor>0||kind==='refund'))reason='PAYMENT_REFUNDED';
  }
  const prior=await rows(conn,'SELECT * FROM booking_payment_receipts WHERE provider=? AND accountModeKey=? AND providerPaymentId=? ORDER BY id',['stripe',accountModeKey,receipt.providerPaymentId]);
  const authoritative=prior.filter(r=>!r.reviewRequired&&!r.reviewReason||r.reviewReason==='PAYMENT_REFUNDED');
  if(authoritative.some(r=>Number(r.bookingId)!==receipt.bookingId||Number(r.versionId)!==receipt.versionId||r.packageHash!==receipt.packageHash||Number(r.payerUserId)!==receipt.payerUserId||Number(r.amountMinor)!==receipt.amountMinor||r.currency!==receipt.currency.toUpperCase()||r.paymentType!==receipt.paymentType))reason='PAYMENT_IDENTITY_MISMATCH';
  // Fingerprint original normalized identity and adapter validation, not the mutable booking-state decision.
  // Exact rejected retries remain rejected; corrected provider metadata appends a distinct immutable observation.
  const observationHash=sha(canonicalAgreementJson({bookingId:receipt.bookingId,versionId:receipt.versionId,packageHash:receipt.packageHash,
    payerUserId:receipt.payerUserId,amountMinor:receipt.amountMinor,currency:receipt.currency.toUpperCase(),paymentType:receipt.paymentType,
    kind,refundedMinor,adapterReviewReason:receipt.reviewReason??null}));
  const existing=prior.find(r=>r.observationHash===observationHash);
  if(!existing&&state&&kind==='payment'&&!reason) {
    const payment=paymentProjection(state),balance=Number(state.pkg.financial.totalMinor)-payment.verifiedNetMinor;
    if(receipt.paymentType==='deposit'&&payment.verifiedNetMinor+receipt.amountMinor>(state.pkg.policy.deposit.amountMinor??0))reason='DEPOSIT_OVERPAYMENT_REVIEW';
    if(receipt.paymentType==='final'&&receipt.amountMinor!==balance)reason='FINAL_BALANCE_MISMATCH';
  }
  if(accountModeKey!==expectedPaymentAccountModeKey())reason='ACCOUNT_MODE_MISMATCH';
  if(receipt.reviewReason)reason=String(receipt.reviewReason).slice(0,255);
  if(!existing)await execute(conn,`INSERT INTO booking_payment_receipts (bookingId,versionId,packageHash,provider,accountModeKey,providerPaymentId,sessionId,payerUserId,amountMinor,currency,paymentType,kind,refundedMinor,reviewRequired,reviewReason,evidenceJson,observationHash)
    VALUES (?,?,?,'stripe',?,?,?,?,?,?,?,?,?,?,?,?,?)`,[receipt.bookingId,receipt.versionId,receipt.packageHash,accountModeKey,receipt.providerPaymentId,receipt.sessionId,receipt.payerUserId,receipt.amountMinor,receipt.currency.toUpperCase(),receipt.paymentType,kind,refundedMinor,Boolean(reason),reason,JSON.stringify({...(receipt.evidence??{}),mode:receipt.mode,accountId:receipt.accountId,verifiedProviderEvidence:true}),observationHash]);
  if(!workflow||!state)return {reviewRequired:true,paymentStatus:booking.paymentStatus,accepted:false,verifiedNetMinor:0};
  const current=await loadState(conn,booking,workflow,owners),payment=paymentProjection(current);
  return {reviewRequired:payment.reviewRequired||Boolean(reason),paymentStatus:payment.status,
    accepted:!reason&&(!existing||!existing.reviewRequired),verifiedNetMinor:payment.verifiedNetMinor};
}
export async function getBookingWorkflowCheckout(bookingId:number,actorId:number,paymentType:'deposit'|'final',expected?:VersionCommand):Promise<BookingWorkflowCheckout|null> {
  if(expected)bookingWorkflowVersionCommandSchema.parse(expected);
  if(!['deposit','final'].includes(paymentType))fail('BAD_REQUEST','Unsupported payment type.');
  return withBookingWorkflowLock(bookingId,actorId,async(conn,context)=>{
    if(!context.workflow)return null;if(context.party!=='booker')forbidden();
    const state=await loadState(conn,context.booking,context.workflow,context);if(expected) {if(expected.bookingId!==bookingId)stale();assertCAS(context.workflow,state,expected);}
    if(state.blockers.length||!consentReady(state))fail('CONFLICT','NOT_READY: Both approvals and e-signatures are required before checkout.');
    const payment=paymentProjection(state);if(payment.status==='refunded')fail('CONFLICT','PAYMENT_REFUNDED: Payment review is required.');
    let amount:number;
    if(paymentType==='deposit') {
      if(context.booking.status!=='pending'||!state.pkg.policy.deposit.requiredBeforeConfirmation)fail('CONFLICT','NO_DEPOSIT_DUE: No required pending deposit is available.');
      amount=(state.pkg.policy.deposit.amountMinor??0)-payment.verifiedNetMinor;
    } else {
      if(context.booking.status!=='confirmed'||Number(context.workflow.effectiveVersionId)!==Number(state.version.id)||state.pkg.financial.totalMinor==null)fail('CONFLICT','NOT_READY: Final balance is available only on the executed confirmed package.');
      amount=Number(state.pkg.financial.totalMinor)-payment.verifiedNetMinor;
    }
    if(!Number.isSafeInteger(amount)||amount<=0)fail('CONFLICT','NO_PAYMENT_DUE: There is no positive agreed balance.');
    const revision=Number(context.workflow.revision),versionId=Number(state.version.id),hash=state.version.packageHash,payerUserId=Number(context.booker.userId);
    return {versionId,hash,amountMinor:amount,payerUserId,revision,artistUserId:Number(context.artist.userId),metadata:{
      bookingId:String(bookingId),bookingWorkflowVersionId:String(versionId),bookingWorkflowHash:hash,bookingWorkflowRevision:String(revision),
      userId:String(payerUserId),payerUserId:String(payerUserId),paymentType,workflowPolicyVersion:'1',
    }};
  });
}
export async function getBookingWorkflowPackage(bookingId:number,actorId:number,versionId?:number) {
  return withBookingWorkflowLock(bookingId,actorId,async(conn,context)=>{
    const workflow=managed(context),versions=await rows(conn,'SELECT id,versionNumber,parentVersionId,packageHash,htmlSha256,changeReason,createdByUserId,createdAt FROM booking_agreement_versions WHERE bookingId=? ORDER BY versionNumber',[bookingId]);
    const selected=versionId??Number(workflow.candidateVersionId),[version]=await rows(conn,'SELECT * FROM booking_agreement_versions WHERE bookingId=? AND id=?',[bookingId,selected]);if(!version)fail('NOT_FOUND','Agreement version not found.');
    const pkg=parsed(version.packageJson) as FrozenAgreementPackage;
    if(hashAgreementPackage(pkg)!==version.packageHash||sha(version.unsignedHtml)!==version.htmlSha256)throw bookingWorkflowUnavailable();
    const certificate=await rows(conn,'SELECT id,versionId,party,kind,actorUserId,packageHash,signatureType,signerName,createdAt FROM booking_agreement_consents WHERE bookingId=? AND versionId=? ORDER BY id',[bookingId,selected]);
    // Private storage keys remain server-side; clients obtain attachments through the existing authorized download service.
    const publicPackage=JSON.parse(JSON.stringify(pkg));for(const document of publicPackage.documents??[]){delete document.storageKey;delete document.storageRef;}
    delete publicPackage.unsignedPdf;
    return {html:version.unsignedHtml,hash:version.packageHash,htmlSha256:version.htmlSha256,versionId:selected,packageData:publicPackage,
      metadata:{bookingId,versionNumber:Number(version.versionNumber),parentVersionId:version.parentVersionId,createdAt:version.createdAt,artifactFormat:'html'},
      signatureCertificate:{packageHash:version.packageHash,htmlSha256:version.htmlSha256,consents:certificate},
      versions:versions.map(row=>({...row,id:Number(row.id),versionNumber:Number(row.versionNumber),packageHash:String(row.packageHash)}))};
  });
}
