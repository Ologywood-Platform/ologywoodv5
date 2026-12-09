import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
const harness=vi.hoisted(()=>({db:null as any,schemaFailure:false,conflict:false,locks:[] as number[][]}));
vi.mock('./db',()=>({getDb:vi.fn(async()=>({})),getPool:()=>harness.db}));
vi.mock('./services/bookingWorkflowSchemaService',()=>({ensureBookingWorkflowSchema:vi.fn(async()=>{if(harness.schemaFailure)throw new Error('WORKFLOW_UNAVAILABLE');}),bookingWorkflowUnavailable:()=>new Error('WORKFLOW_UNAVAILABLE')}));
vi.mock('./services/scheduleService',()=>({
  getBookingScheduleInterval:(booking:any)=>({date:booking.eventDate,startAt:booking.scheduleStartAt??1000,endAt:booking.scheduleEndAt??2000,timezone:'UTC',allDay:false,preparationMinutes:0,travelMinutes:0}),
  assertNoScheduleConflict:vi.fn(async()=>{if(harness.conflict)throw new Error('SCHEDULE_CONFLICT');}),
  withScheduleLock:vi.fn(async(ids:number[],callback:any)=>{harness.locks.push(ids);const saved=harness.db.save();try{return await callback(harness.db);}catch(e){harness.db.restore(saved);throw e;}}),
}));
vi.mock('./services/privateDataEncryption',()=>({encryptPrivateData:(v:string)=>'enc:v1:'+Buffer.from(v).toString('base64')}));
import {
  enrollNewBookingOnConnection,getBookingWorkflowSnapshot,approveBookingWorkflowPackage,signBookingWorkflowPackage,
  proposeBookingWorkflowPackage,assertBookingWorkflowReadyOnConnection,assertBookingWorkflowMutationOnConnection,
  recordVerifiedBookingPaymentOnConnection,getBookingWorkflowCheckout,confirmBookingWorkflow,completeBookingWorkflow,getBookingWorkflowPackage,
  refreshBookingWorkflowDocumentsOnConnection,
} from './services/bookingWorkflowService';
import { bookingWorkflowProposeSchema,bookingWorkflowSignSchema,bookingWorkflowApproveSchema,type VersionCommand,type VerifiedProviderReceipt } from '../shared/bookingWorkflow';
import { bookingReceiptFromRefund,commitVerifiedBookingReceipt } from './services/bookingWorkflowPaymentService';

class SqlMemory {
  booking:any={id:9,artistId:500,venueId:800,bookingSource:'venue_dashboard',eventDate:'2026-12-01',scheduleStartAt:1000,scheduleEndAt:2000,scheduleTimezone:'UTC',scheduleAllDay:false,preparationMinutes:0,travelMinutes:0,status:'pending',totalFee:'100.00',depositAmount:null,guaranteeAmount:null,doorSplitArtistPercent:null,paymentTermsType:'flat_guarantee',eventDetails:'Concert',riderTemplateId:null,paymentStatus:'unpaid'};
  artist:any={id:500,userId:101,artistName:'Artist'};venue:any={id:800,userId:202,organizationName:'Booker'};
  users:any[]=[{id:101,name:'Artist',email:'a@test.invalid'},{id:202,name:'Booker',email:'b@test.invalid'},{id:800,name:'Colliding outsider'}];
  workflow:any=null;versions:any[]=[];consents:any[]=[];receipts:any[]=[];template:any=null;docs:any[]=[];contracts:any[]=[];venueSignatures:any[]=[];
  unavailableTable='';queries:string[]=[];seq=0;
  save(){return JSON.stringify({booking:this.booking,workflow:this.workflow,versions:this.versions,consents:this.consents,receipts:this.receipts,seq:this.seq});}
  restore(value:string){Object.assign(this,JSON.parse(value));}
  async getConnection(){return this;}
  release(){}
  async execute(sql:string,values:any[]=[]):Promise<any>{
    this.queries.push(sql);const q=sql.replace(/\s+/g,' ').trim();
    if(this.unavailableTable&&q.includes(this.unavailableTable))throw new Error('Missing table');
    if(q.startsWith('SET '))return [{},[]];
    if(q.includes('FROM artist_profiles'))return [[this.artist],[]];
    if(q.includes('FROM venue_profiles'))return [[this.venue],[]];
    if(q.includes('FROM users'))return [this.users.filter(u=>u.id===Number(values[0])),[]];
    if(q.includes('FROM bookings WHERE id='))return [[{...this.booking}],[]];
    if(q.includes('FROM booking_workflows'))return [this.workflow?[{...this.workflow}]:[],[]];
    if(q.startsWith('INSERT INTO booking_workflows')){this.workflow={id:++this.seq,bookingId:values[0],policyVersion:1,revision:1,artistUserId:values[1],bookerUserId:values[2],candidateVersionId:null,effectiveVersionId:null};return [{insertId:this.seq},[]];}
    if(q.startsWith('UPDATE booking_workflows')){
      if(q.includes('candidateVersionId=?,revision=revision+1')){this.workflow.candidateVersionId=values[0];this.workflow.revision++;}
      else if(q.includes('effectiveVersionId=candidateVersionId')){this.workflow.effectiveVersionId=this.workflow.candidateVersionId;this.workflow.revision++;}
      else if(q.includes('revision=revision+1'))this.workflow.revision++;
      else this.workflow.candidateVersionId=values[0];
      return [{affectedRows:1},[]];
    }
    if(q.includes('FROM rider_templates'))return [this.template?[this.template]:[],[]];
    if(q.includes('FROM booking_rider_document_links'))return [this.docs,[]];
    if(q.includes('FROM venue_contracts'))return [this.contracts,[]];
    if(q.includes('FROM venue_contract_signatures'))return [this.venueSignatures,[]];
    if(q.startsWith('INSERT INTO booking_agreement_versions')){
      const keys=['bookingId','versionNumber','parentVersionId','createdByUserId','requestId','changeReason','packageJson','packageHash','unsignedHtml','htmlSha256'];
      this.versions.push({id:++this.seq,...Object.fromEntries(keys.map((k,i)=>[k,values[i]])),createdAt:new Date()});return [{insertId:this.seq},[]];
    }
    if(q.includes('FROM booking_agreement_versions')){
      let list=this.versions;
      if(q.includes('WHERE id=? AND bookingId=?'))list=list.filter(v=>v.id===Number(values[0])&&v.bookingId===Number(values[1]));
      else if(q.includes('bookingId=? AND requestId=?'))list=list.filter(v=>v.bookingId===values[0]&&v.requestId===values[1]);
      else if(q.includes('bookingId=? AND id=?'))list=list.filter(v=>v.bookingId===values[0]&&v.id===values[1]);
      else list=list.filter(v=>v.bookingId===values[0]);return [list.map(v=>({...v})),[]];
    }
    if(q.startsWith('INSERT INTO booking_agreement_consents')){
      const keys=['bookingId','versionId','party','kind','actorUserId','packageHash','requestId','payloadHash','signatureType','signerName','signatureEncrypted','evidenceJson'];
      this.consents.push({id:++this.seq,...Object.fromEntries(keys.map((k,i)=>[k,values[i]])),createdAt:new Date()});return [{insertId:this.seq},[]];
    }
    if(q.includes('FROM booking_agreement_consents')){
      let list=this.consents.filter(c=>c.bookingId===values[0]);
      if(q.includes('actorUserId=?'))list=list.filter(c=>c.actorUserId===values[1]&&c.requestId===values[2]);else list=list.filter(c=>c.versionId===values[1]);
      return [list.map(c=>({...c})),[]];
    }
    if(q.startsWith('INSERT INTO booking_payment_receipts')){
      const keys=['bookingId','versionId','packageHash','accountModeKey','providerPaymentId','sessionId','payerUserId','amountMinor','currency','paymentType','kind','refundedMinor','reviewRequired','reviewReason','evidenceJson','observationHash'];
      this.receipts.push({id:++this.seq,provider:'stripe',...Object.fromEntries(keys.map((k,i)=>[k,values[i]])),createdAt:new Date()});return [{insertId:this.seq},[]];
    }
    if(q.includes('FROM booking_payment_receipts'))return [q.includes('provider=?')?this.receipts.filter(r=>r.provider===values[0]&&r.accountModeKey===values[1]&&r.providerPaymentId===values[2]):this.receipts.filter(r=>r.bookingId===values[0]),[]];
    if(q.startsWith('UPDATE bookings SET status=')){this.booking.status=q.includes("'confirmed'")?'confirmed':'completed';return [{affectedRows:1},[]];}
    if(q.startsWith('UPDATE bookings SET')){const keys=[...q.matchAll(/`(\w+)`=\?/g)].map(m=>m[1]);keys.forEach((key,i)=>this.booking[key]=values[i]);return [{affectedRows:1},[]];}
    if(q.includes('FROM contracts c'))return [[],[]];
    throw new Error('Unmocked SQL: '+q);
  }
}
let db:SqlMemory,request=0;
beforeEach(()=>{db=new SqlMemory();harness.db=db;harness.schemaFailure=false;harness.conflict=false;harness.locks=[];request=0;vi.stubEnv('STRIPE_SECRET_KEY','sk_test_fixture_only');});
async function enroll(){await enrollNewBookingOnConnection(db as any,db.booking);}
async function command(actor=101):Promise<VersionCommand>{const s=await getBookingWorkflowSnapshot(9,actor);return {bookingId:9,expectedRevision:s.revision!,versionId:s.candidate!.versionId,expectedHash:s.candidate!.hash,requestId:'request-'+(++request)};}
async function approve(actor:number){return approveBookingWorkflowPackage(actor,{...await command(actor),explicitPolicyConsent:true});}
async function sign(actor:number){return signBookingWorkflowPackage(actor,{...await command(actor),signatureType:'typed',signatureData:actor===101?'Artist':'Booker',signerName:actor===101?'Artist':'Booker',explicitTermsConsent:true,explicitAuthorityConsent:true});}
async function signed(){await approve(101);await approve(202);await sign(101);await sign(202);}
async function receipt(extra:Partial<VerifiedProviderReceipt>={}):Promise<VerifiedProviderReceipt>{const c=await command();return {providerPaymentId:'pi_ABC123',sessionId:'cs_123',mode:'test',accountId:'',bookingId:9,versionId:c.versionId,packageHash:c.expectedHash,payerUserId:202,amountMinor:2500,currency:'USD',paymentType:'deposit',kind:'payment',refundedMinor:0,...extra};}

describe('booking workflow actual service foundation',()=>{
  it('atomically enrolls new basic packages without a rider and requires two approvals/signatures',async()=>{await enroll();const s=await getBookingWorkflowSnapshot(9,101);expect(s.mode).toBe('managed');expect(s.requirements.filter(r=>r.key.startsWith('signature.'))).toHaveLength(2);expect(s.payment.depositSatisfied).toBe(true);expect(s.canConfirm).toBe(false);expect(db.workflow.effectiveVersionId).toBeNull();expect(harness.locks[0]).toEqual([101,202]);});
  it('leaves legacy markerless reads visibly unmanaged, without enrollment',async()=>{const s=await getBookingWorkflowSnapshot(9,101);expect(s.mode).toBe('legacy_unmanaged');expect(db.versions).toHaveLength(0);expect(await getBookingWorkflowCheckout(9,202,'deposit')).toBeNull();});
  it('blocks outsiders even when a user ID collides with a venue profile ID',async()=>{await enroll();await expect(getBookingWorkflowSnapshot(9,800)).rejects.toThrow('actual artist');await expect(approveBookingWorkflowPackage(800,{...await command(),explicitPolicyConsent:true})).rejects.toThrow('actual artist');});
  it('uses client user identity rather than a colliding venue profile',async()=>{db.booking.bookingSource='client_booking';db.booking.venueId=202;db.venue.userId=800;await enroll();expect((await getBookingWorkflowSnapshot(9,202)).viewerParty).toBe('booker');await expect(getBookingWorkflowSnapshot(9,800)).rejects.toThrow('actual artist');});
  it('requires two distinct principals for enrollment',async()=>{db.venue.userId=101;await expect(enroll()).rejects.toThrow('WORKFLOW_UNAVAILABLE');expect(db.workflow).toBeNull();});
  it('fails closed on schema failure and missing workflow tables without legacy fallthrough',async()=>{harness.schemaFailure=true;await expect(getBookingWorkflowSnapshot(9,101)).rejects.toThrow('WORKFLOW_UNAVAILABLE');harness.schemaFailure=false;db.unavailableTable='booking_workflows';await expect(enroll()).rejects.toThrow('WORKFLOW_UNAVAILABLE');expect(db.workflow).toBeNull();});
  it('captures unset fee but blocks approval until setTerms and permits explicit zero charity fee',async()=>{db.booking.totalFee=null;await enroll();await expect(approve(101)).rejects.toThrow('NOT_READY');const changed=await proposeBookingWorkflowPackage(101,{...await command(),patch:{totalFee:'0'},changeReason:'Charity'});expect(changed.blockerCodes).not.toContain('FEE_NOT_SET');await signed();expect((await getBookingWorkflowSnapshot(9,101)).canConfirm).toBe(true);expect(db.versions).toHaveLength(2);});
  it.each([null,'0.00'])('null/zero deposit %s means no required deposit or fifty-percent fallback',async(deposit)=>{db.booking.depositAmount=deposit;await enroll();await signed();expect((await getBookingWorkflowSnapshot(9,101)).canConfirm).toBe(true);await expect(getBookingWorkflowCheckout(9,202,'deposit',await command(202))).rejects.toThrow('NO_DEPOSIT_DUE');});
  it('requires approvals before signatures and both signatures before deposit checkout',async()=>{db.booking.depositAmount='25.00';await enroll();await expect(sign(101)).rejects.toThrow('Both parties must approve');await approve(101);await approve(202);await expect(getBookingWorkflowCheckout(9,202,'deposit',await command(202))).rejects.toThrow('Both approvals');await sign(101);await sign(202);const quote=await getBookingWorkflowCheckout(9,202,'deposit',await command(202));expect(quote?.amountMinor).toBe(2500);expect(quote?.metadata.bookingWorkflowHash).toBe(db.versions[0].packageHash);expect(quote?.metadata.userId).toBe('202');});
  it('preserves door percentage zero and guarantee-versus-percentage semantics',async()=>{db.booking.paymentTermsType='guarantee_vs_percentage';db.booking.doorSplitArtistPercent=0;db.booking.guaranteeAmount='80.00';await enroll();const p=JSON.parse(db.versions[0].packageJson);expect(p.financial.artistPercent).toBe(0);expect(p.financial.guaranteeMinor).toBe(8000);expect(p.termsText).toContain('higher of minimum guarantee');});
  it('rejects stale revision and stale hash and idempotently replays exact consent only',async()=>{await enroll();const first={...await command(),explicitPolicyConsent:true as const};await approveBookingWorkflowPackage(101,first);await approveBookingWorkflowPackage(101,first);expect(db.consents).toHaveLength(1);await expect(approveBookingWorkflowPackage(202,{...first,requestId:'different-request'})).rejects.toThrow('STALE_VERSION');const c=await command(202);await expect(approveBookingWorkflowPackage(202,{...c,expectedHash:'a'.repeat(64),explicitPolicyConsent:true})).rejects.toThrow('STALE_VERSION');await expect(approveBookingWorkflowPackage(101,{...first,expectedHash:'b'.repeat(64)})).rejects.toThrow('STALE_VERSION');});
  it('creates a linked fresh candidate after partial or full signatures while retaining old signed evidence',async()=>{db.booking.depositAmount='25.00';await enroll();await signed();const old=db.versions[0],oldConsents=JSON.stringify(db.consents);await proposeBookingWorkflowPackage(202,{...await command(202),patch:{totalFee:'120.00'},changeReason:'New fee'});expect(db.versions[1].parentVersionId).toBe(old.id);expect(db.versions[0]).toEqual(old);expect(JSON.stringify(db.consents)).toBe(oldConsents);expect((await getBookingWorkflowSnapshot(9,101)).requirements.find(r=>r.key==='approval.artist')?.state).toBe('needed');expect(db.workflow.effectiveVersionId).toBeNull();});
  it('does not reinterpret mutable rider template edits as signed package changes',async()=>{db.template={id:55,artistId:500,templateName:'Rider',templateData:{hospitality:'Original'},nilTermsVersion:'nil-v1',complianceSnapshot:{athlete:true}};db.booking.riderTemplateId=55;await enroll();const frozen=db.versions[0].packageHash;db.template.templateData.hospitality='Changed';await signed();const presentation=await getBookingWorkflowPackage(9,101);expect(presentation.hash).toBe(frozen);expect(presentation.html).toContain('Original');expect(presentation.html).not.toContain('Changed');expect(presentation.html).toContain('nil-v1');});
  it('records payment before approval for review without readiness or fallback to fully_paid fields',async()=>{db.booking.depositAmount='25.00';db.booking.paymentStatus='fully_paid';await enroll();await recordVerifiedBookingPaymentOnConnection(db as any,await receipt());expect(db.receipts[0].reviewRequired).toBe(true);await signed();const s=await getBookingWorkflowSnapshot(9,101);expect(s.payment.verifiedNetMinor).toBe(0);expect(s.canConfirm).toBe(false);});
  it('counts canonical PI identity once across session and PI receipts and never auto-confirms',async()=>{db.booking.depositAmount='25.00';await enroll();await signed();const r=await receipt();await recordVerifiedBookingPaymentOnConnection(db as any,r);await recordVerifiedBookingPaymentOnConnection(db as any,{...r,sessionId:''});expect(db.receipts).toHaveLength(1);expect((await getBookingWorkflowSnapshot(9,101)).payment.verifiedNetMinor).toBe(2500);expect(db.booking.status).toBe('pending');expect((await getBookingWorkflowSnapshot(9,101)).canConfirm).toBe(true);});
  it('retains stale/invalid package metadata and wrong payer/currency receipts for review',async()=>{db.booking.depositAmount='25.00';await enroll();await signed();for(const [i,extra] of [{versionId:0,packageHash:''},{payerUserId:800},{currency:'EUR'},{amountMinor:2000}].entries())await recordVerifiedBookingPaymentOnConnection(db as any,await receipt({...extra,providerPaymentId:'pi_X'+i}));expect(db.receipts).toHaveLength(4);expect(db.receipts.every(r=>r.reviewRequired)).toBe(true);expect((await getBookingWorkflowSnapshot(9,101)).payment.verifiedNetMinor).toBe(0);});
  it('records late cancelled receipts without activation',async()=>{db.booking.depositAmount='25.00';await enroll();await signed();db.booking.status='cancelled';await recordVerifiedBookingPaymentOnConnection(db as any,await receipt());expect(db.receipts[0].reviewRequired).toBe(true);expect(db.booking.status).toBe('cancelled');expect((await getBookingWorkflowSnapshot(9,101)).canConfirm).toBe(false);});
  it('subtracts MAX cumulative refund once and out-of-order success cannot restore readiness',async()=>{db.booking.depositAmount='25.00';await enroll();await signed();const r=await receipt();await recordVerifiedBookingPaymentOnConnection(db as any,r);await recordVerifiedBookingPaymentOnConnection(db as any,{...r,kind:'refund',refundedMinor:500});await recordVerifiedBookingPaymentOnConnection(db as any,{...r,kind:'refund',refundedMinor:1000});await recordVerifiedBookingPaymentOnConnection(db as any,{...r,kind:'refund',refundedMinor:500});await recordVerifiedBookingPaymentOnConnection(db as any,r);const s=await getBookingWorkflowSnapshot(9,101);expect(db.receipts).toHaveLength(3);expect(s.payment.verifiedNetMinor).toBe(1500);expect(s.payment.status).toBe('refunded');expect(s.canConfirm).toBe(false);});
  it('retains refund-before-success and full refunds never become ready',async()=>{db.booking.depositAmount='25.00';await enroll();await signed();const r=await receipt();await recordVerifiedBookingPaymentOnConnection(db as any,{...r,kind:'refund',refundedMinor:2500});await recordVerifiedBookingPaymentOnConnection(db as any,r);expect((await getBookingWorkflowSnapshot(9,101)).payment.verifiedNetMinor).toBe(0);await expect(assertBookingWorkflowReadyOnConnection(db as any,db.booking)).rejects.toThrow('NOT_READY');});
  it('blocks generic status/terms/payment bypasses and confirmed executed terms amendments',async()=>{await enroll();for(const patch of [{status:'completed'},{status:'confirmed'},{totalFee:'2.00'},{paymentStatus:'fully_paid'},{venueId:99}])await expect(assertBookingWorkflowMutationOnConnection(db as any,db.booking,patch)).rejects.toThrow('WORKFLOW_');await signed();await confirmBookingWorkflow(101,await command());const effective=db.workflow.effectiveVersionId;await expect(proposeBookingWorkflowPackage(101,{...await command(),patch:{totalFee:'2.00'},changeReason:'Change'})).rejects.toThrow('PACKAGE_IMMUTABLE');expect(db.workflow.effectiveVersionId).toBe(effective);});
  it('confirmation rolls effective selection back on fresh schedule conflict',async()=>{await enroll();await signed();harness.conflict=true;await expect(confirmBookingWorkflow(101,await command())).rejects.toThrow('SCHEDULE_CONFLICT');expect(db.booking.status).toBe('pending');expect(db.workflow.effectiveVersionId).toBeNull();});
  it('completes only a confirmed elapsed interval, independently from payment',async()=>{await enroll();await signed();await expect(completeBookingWorkflow(101,await command())).rejects.toThrow('NOT_READY');await confirmBookingWorkflow(101,await command());const result=await completeBookingWorkflow(101,await command());expect(result.bookingStatus).toBe('completed');expect(db.booking.paymentStatus).toBe('unpaid');});
  it('snapshot refuses tampered stored package/hash and frozen html bytes',async()=>{await enroll();db.versions[0].unsignedHtml+='tampered';await expect(getBookingWorkflowSnapshot(9,101)).rejects.toThrow('WORKFLOW_UNAVAILABLE');});
  it('refreshes new exact PDF dependencies in the trusted caller transaction without granting a manager consent',async()=>{await enroll();await signed();const old=db.versions[0],count=db.consents.length;db.docs=[{id:40,documentId:41,versionId:42,ownerUserId:101,sha256:'a'.repeat(64),storageKey:'private/rider/42',titleSnapshot:'Rider'}];await refreshBookingWorkflowDocumentsOnConnection(db as any,9,800,'rider-document-link-40');expect(db.versions).toHaveLength(2);expect(db.versions[1].parentVersionId).toBe(old.id);expect(db.consents).toHaveLength(count);expect(JSON.parse(db.versions[1].packageJson).documents[0].versionId).toBe(42);expect((await getBookingWorkflowSnapshot(9,101)).canConfirm).toBe(false);await refreshBookingWorkflowDocumentsOnConnection(db as any,9,800,'rider-document-link-40');expect(db.versions).toHaveLength(2);await expect(approveBookingWorkflowPackage(800,{...await command(),explicitPolicyConsent:true})).rejects.toThrow('actual artist');});
  it('refuses dependency refresh for an executed booking and does not change the effective package',async()=>{await enroll();await signed();await confirmBookingWorkflow(101,await command());const id=db.workflow.effectiveVersionId;await expect(refreshBookingWorkflowDocumentsOnConnection(db as any,9,101,'rider-document-link-40')).rejects.toThrow('PACKAGE_IMMUTABLE');expect(db.workflow.effectiveVersionId).toBe(id);expect(db.versions).toHaveLength(1);});
  it('counts only exact positive final balance on confirmed frozen packages, with no completion',async()=>{db.booking.depositAmount='25.00';await enroll();await signed();const deposit=await receipt();await recordVerifiedBookingPaymentOnConnection(db as any,deposit);await confirmBookingWorkflow(101,await command());const quote=await getBookingWorkflowCheckout(9,202,'final',await command(202));expect(quote?.amountMinor).toBe(7500);await recordVerifiedBookingPaymentOnConnection(db as any,await receipt({providerPaymentId:'pi_SMALL',paymentType:'final',amountMinor:5000}));expect(db.receipts[1].reviewRequired).toBe(true);await recordVerifiedBookingPaymentOnConnection(db as any,await receipt({providerPaymentId:'pi_FINAL',paymentType:'final',amountMinor:7500}));const s=await getBookingWorkflowSnapshot(9,101);expect(s.payment.verifiedNetMinor).toBe(10000);expect(s.payment.status).toBe('fully_paid');expect(s.bookingStatus).toBe('confirmed');});
  it('retains overpayments as review and never counts a second PI as another required deposit',async()=>{db.booking.depositAmount='25.00';await enroll();await signed();await recordVerifiedBookingPaymentOnConnection(db as any,await receipt());await recordVerifiedBookingPaymentOnConnection(db as any,await receipt({providerPaymentId:'pi_DUPPAY'}));expect(db.receipts[1].reviewReason).toBe('DEPOSIT_OVERPAYMENT_REVIEW');expect((await getBookingWorkflowSnapshot(9,101)).payment.verifiedNetMinor).toBe(2500);});
  it('new pending candidates cannot consume old approved-version deposits',async()=>{db.booking.depositAmount='25.00';await enroll();await signed();await recordVerifiedBookingPaymentOnConnection(db as any,await receipt());await proposeBookingWorkflowPackage(101,{...await command(),patch:{totalFee:'120.00'},changeReason:'New fee'});const s=await getBookingWorkflowSnapshot(9,101);expect(s.payment.verifiedNetMinor).toBe(0);expect(s.payment.reviewRequired).toBe(true);expect(s.canConfirm).toBe(false);});
  it('a missing encrypted signature payload is not valid signature evidence',async()=>{await enroll();await signed();db.consents.find(c=>c.kind==='signature').signatureEncrypted=null;expect((await getBookingWorkflowSnapshot(9,101)).canConfirm).toBe(false);});
  it('detects changed booking projections and enforces a future event interval before completion',async()=>{db.booking.scheduleEndAt=Date.now()+86400000;await enroll();await signed();await confirmBookingWorkflow(101,await command());await expect(completeBookingWorkflow(101,await command())).rejects.toThrow('elapsed');db.booking.totalFee='999.00';expect((await getBookingWorkflowSnapshot(9,101)).blockerCodes).toContain('BOOKING_PROJECTION_CHANGED');});
  it('trusted adapter mode/account review overrides disqualify test or wrong-account evidence',async()=>{db.booking.depositAmount='25.00';await enroll();await signed();await recordVerifiedBookingPaymentOnConnection(db as any,await receipt({reviewReason:'ACCOUNT_MODE_MISMATCH'}));expect(db.receipts[0].reviewReason).toBe('ACCOUNT_MODE_MISMATCH');expect(db.receipts[0].reviewRequired).toBe(true);expect((await getBookingWorkflowSnapshot(9,101)).payment.verifiedNetMinor).toBe(0);expect((await getBookingWorkflowSnapshot(9,101)).canConfirm).toBe(false);});
  it('freezes venue agreement signed evidence within native package consent without duplicate signing',async()=>{db.contracts=[{id:70,bookingId:9,title:'Venue terms',status:'fully_signed',contractData:{terms:'Exact old terms'}}];db.venueSignatures=[{id:71,venueContractId:70,userId:202,signerName:'Booker',signatureData:'old signature'}];await enroll();const frozen=JSON.parse(db.versions[0].packageJson);expect(frozen.venueContracts[0].signatures[0].id).toBe(71);await signed();expect((await getBookingWorkflowSnapshot(9,101)).canConfirm).toBe(true);});
  it('mode switches never let previously qualifying test evidence satisfy a live deposit',async()=>{db.booking.depositAmount='25.00';await enroll();await signed();await recordVerifiedBookingPaymentOnConnection(db as any,await receipt());expect((await getBookingWorkflowSnapshot(9,101)).canConfirm).toBe(true);vi.stubEnv('STRIPE_SECRET_KEY','sk_live_fixture_only');const s=await getBookingWorkflowSnapshot(9,101);expect(s.payment.verifiedNetMinor).toBe(0);expect(s.payment.reviewRequired).toBe(true);expect(s.canConfirm).toBe(false);});
  it('unconfigured payment mode grants no money readiness but does not block no-deposit confirmation',async()=>{vi.stubEnv('STRIPE_SECRET_KEY','');await enroll();await signed();expect((await getBookingWorkflowSnapshot(9,101)).canConfirm).toBe(true);});
  it.each(['door_split','guarantee_vs_percentage'])('approves and confirms a valid %s agreement without inventing a fixed total',async(type)=>{
    db.booking.totalFee=null;db.booking.paymentTermsType=type;db.booking.doorSplitArtistPercent=50;db.booking.guaranteeAmount=type==='guarantee_vs_percentage'?'80.00':null;
    await enroll();await signed();expect((await getBookingWorkflowSnapshot(9,101)).canConfirm).toBe(true);
    await confirmBookingWorkflow(101,await command());expect(db.booking.status).toBe('confirmed');
    await expect(getBookingWorkflowCheckout(9,202,'final',await command(202))).rejects.toThrow('Final balance');
  });
  it.each([{accountId:'acct_unrelated'},{mode:'live' as const},{packageHash:'b'.repeat(64)}])('retains unrelated refund evidence without poisoning valid current deposit: %j',async(extra)=>{
    db.booking.depositAmount='25.00';await enroll();await signed();const paid=await receipt();
    await recordVerifiedBookingPaymentOnConnection(db as any,paid);
    await recordVerifiedBookingPaymentOnConnection(db as any,{...paid,providerPaymentId:'pi_OTHER',kind:'refund',refundedMinor:2500,...extra});
    const current=await getBookingWorkflowSnapshot(9,101);expect(current.payment.verifiedNetMinor).toBe(2500);
    expect(current.payment.status).toBe('deposit_paid');expect(current.payment.reviewRequired).toBe(true);expect(current.canConfirm).toBe(true);
  });
});

describe('refund evidence identity isolation',()=>{
  async function paid() {
    db.booking.depositAmount='25.00';await enroll();await signed();const payment=await receipt();
    await commitVerifiedBookingReceipt(payment);expect(db.booking.paymentStatus).toBe('deposit_paid');
    return payment;
  }
  function refundedCharge(payment:VerifiedProviderReceipt,metadata:Record<string,string|undefined>={}) {
    return {id:'ch_fixture_refund',payment_intent:payment.providerPaymentId,livemode:false,amount:payment.amountMinor,amount_refunded:2500,currency:'usd',
      metadata:{bookingId:'9',userId:'202',payerUserId:'202',bookingWorkflowVersionId:String(payment.versionId),bookingWorkflowHash:payment.packageHash,paymentType:'deposit',...metadata}} as any;
  }
  async function expectCurrentDeposit() {
    const current=await getBookingWorkflowSnapshot(9,101);
    expect(current.payment).toMatchObject({status:'deposit_paid',verifiedNetMinor:2500,depositSatisfied:true,reviewRequired:true});
    expect(current.canConfirm).toBe(true);expect(db.booking.paymentStatus).toBe('deposit_paid');expect(db.booking.status).toBe('pending');
  }
  it.each([{payerUserId:'999'}, {paymentType:'unknown'}])('parser-disqualified refund metadata cannot poison a valid deposit: %j',async metadata=>{
    const payment=await paid();const refund=bookingReceiptFromRefund(refundedCharge({...payment,providerPaymentId:'pi_UNRELATED'},metadata),'test');
    expect(refund.reviewReason).toBeTruthy();await commitVerifiedBookingReceipt(refund);
    expect(db.receipts[1].reviewRequired).toBe(true);await expectCurrentDeposit();
    await expect(getBookingWorkflowCheckout(9,202,'deposit',await command(202))).rejects.toThrow('NO_PAYMENT_DUE');
  });
  it.each([{versionId:1,packageHash:'b'.repeat(64)}, {payerUserId:800}, {amountMinor:3000}, {currency:'EUR'}, {paymentType:'final' as const}])('same-PI foreign money identity does not subtract accepted current funds: %j',async extra=>{
    const payment=await paid();await commitVerifiedBookingReceipt({...payment,...extra,kind:'refund',refundedMinor:2500});
    expect(db.receipts[1].reviewReason).toBe('PAYMENT_IDENTITY_MISMATCH');await expectCurrentDeposit();
  });
  it('a current review-only payment cannot bless an earlier stale refund in its group',async()=>{
    const payment=await paid(),foreign={...payment,providerPaymentId:'pi_STALE',versionId:1,packageHash:'b'.repeat(64)};
    await commitVerifiedBookingReceipt({...foreign,kind:'refund',refundedMinor:2500});
    expect(db.receipts[1].reviewReason).toBe('STALE_PACKAGE');await expectCurrentDeposit();
    await commitVerifiedBookingReceipt({...payment,providerPaymentId:'pi_STALE'});
    expect(db.receipts[2].reviewReason).toBe('DEPOSIT_OVERPAYMENT_REVIEW');await expectCurrentDeposit();
  });
  it('genuine current-identity refunds remain money evidence after cancellation',async()=>{
    const payment=await paid();db.booking.status='cancelled';
    await commitVerifiedBookingReceipt({...payment,kind:'refund',refundedMinor:2500});
    expect(db.receipts[1].reviewReason).toBe('PAYMENT_REFUNDED');
    const current=await getBookingWorkflowSnapshot(9,101);
    expect(current.payment).toMatchObject({status:'refunded',verifiedNetMinor:0,depositSatisfied:false});
    expect(current.canConfirm).toBe(false);expect(db.booking.status).toBe('cancelled');expect(db.booking.paymentStatus).toBe('refunded');
  });
  it.each([{amountMinor:3000}, {payerUserId:800}, {versionId:0,packageHash:'b'.repeat(64)}])('rejected earlier same-PI identity cannot disqualify a later genuine matching refund: %j',async extra=>{
    const payment=await paid();await commitVerifiedBookingReceipt({...payment,...extra,kind:'refund',refundedMinor:500});
    expect(db.receipts[1].reviewReason).toBe('PAYMENT_IDENTITY_MISMATCH');await expectCurrentDeposit();
    await commitVerifiedBookingReceipt(bookingReceiptFromRefund(refundedCharge(payment),'test'));
    expect(db.receipts[2].reviewReason).toBe('PAYMENT_REFUNDED');
    const current=await getBookingWorkflowSnapshot(9,101);
    expect(current.payment).toMatchObject({status:'refunded',verifiedNetMinor:0,depositSatisfied:false});expect(current.canConfirm).toBe(false);expect(db.booking.paymentStatus).toBe('refunded');
  });
  it.each([{amountMinor:3000}, {reviewReason:'PAYER_METADATA_MISMATCH'}, {reviewReason:'PAYMENT_TYPE_MISSING_OR_INVALID'}])('rejected full refund cannot deduplicate corrected genuine evidence: %j',async extra=>{
    const payment=await paid(),rejected={...payment,...extra,kind:'refund' as const,refundedMinor:2500};
    await commitVerifiedBookingReceipt(rejected);await commitVerifiedBookingReceipt(rejected);
    expect(db.receipts).toHaveLength(2);await expectCurrentDeposit();
    const original=JSON.stringify(db.receipts[1]),genuine={...payment,kind:'refund' as const,refundedMinor:2500};
    await commitVerifiedBookingReceipt(genuine);await commitVerifiedBookingReceipt(genuine);
    expect(db.receipts).toHaveLength(3);expect(JSON.stringify(db.receipts[1])).toBe(original);
    expect(db.receipts[2].observationHash).toMatch(/^[a-f0-9]{64}$/);expect(db.receipts[2].observationHash).not.toBe(db.receipts[1].observationHash);
    expect((await getBookingWorkflowSnapshot(9,101)).payment).toMatchObject({status:'refunded',verifiedNetMinor:0,depositSatisfied:false});expect(db.booking.paymentStatus).toBe('refunded');
  });
});

describe('workflow RPC request boundaries',()=>{
  const cas={bookingId:9,expectedRevision:1,versionId:2,expectedHash:createHash('sha256').update('x').digest('hex'),requestId:'request-123'};
  it('rejects arbitrary status, actor, documents and signature-policy changes in proposals',()=>{for(const patch of [{status:'completed'},{actorUserId:202},{documents:[]},{signatures:'optional'},{scheduleStartAt:9}])expect(bookingWorkflowProposeSchema.safeParse({...cas,patch,changeReason:'test'}).success).toBe(false);});
  it('requires explicit approval and signature consent and valid CAS',()=>{expect(bookingWorkflowApproveSchema.safeParse({...cas,explicitPolicyConsent:false}).success).toBe(false);expect(bookingWorkflowSignSchema.safeParse({...cas,signatureType:'typed',signatureData:'A',signerName:'A',explicitTermsConsent:false}).success).toBe(false);expect(bookingWorkflowApproveSchema.safeParse({...cas,expectedRevision:0,explicitPolicyConsent:true}).success).toBe(false);});
  it('requires explicit authority consent as well as exact package terms',()=>{const sign={...cas,signatureType:'typed',signatureData:'A',signerName:'A',explicitTermsConsent:true};expect(bookingWorkflowSignSchema.safeParse(sign).success).toBe(false);expect(bookingWorkflowSignSchema.safeParse({...sign,explicitAuthorityConsent:false}).success).toBe(false);expect(bookingWorkflowSignSchema.safeParse({...sign,explicitAuthorityConsent:true}).success).toBe(true);});
});
