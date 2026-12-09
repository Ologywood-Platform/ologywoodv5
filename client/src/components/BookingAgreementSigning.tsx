import { useEffect, useRef, useState } from 'react';
import DOMPurify from 'dompurify';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SignaturePad } from '@/components/SignaturePad';
import { FileText, Shield, Download } from 'lucide-react';
import type { BookingWorkflowController, BookingPackagePresentation } from '@/hooks/useBookingWorkflow';
import type { BookingWorkflowTermsPatch } from '@shared/bookingWorkflow';

export interface BookingAgreementSigningProps { workflow: BookingWorkflowController; viewerUserId?: number }
const money = (minor: number | null | undefined) => minor == null ? '' : (minor / 100).toFixed(2);

function downloadHtml(presentation: BookingPackagePresentation) {
  const certificate = presentation.signatureCertificate ? `\n\nSignature certificate\n${JSON.stringify(presentation.signatureCertificate, null, 2)}` : '';
  // The certificate remains separate evidence; it is not part of the unsigned hash.
  // Server-generated, escaped HTML is integrity-checked by getPackage. Do not
  // reserialize the downloaded artifact: its exact bytes are the saved hash input.
  const blob = new Blob([presentation.html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `booking-${presentation.packageData.bookingId}-package-v${presentation.versionId}.html`;
  link.click();
  URL.revokeObjectURL(url);
  if (certificate) {
    const evidenceUrl = URL.createObjectURL(new Blob([certificate], { type: 'text/plain;charset=utf-8' }));
    const evidenceLink = document.createElement('a');
    evidenceLink.href = evidenceUrl;
    evidenceLink.download = `booking-${presentation.packageData.bookingId}-certificate-v${presentation.versionId}.txt`;
    evidenceLink.click();
    URL.revokeObjectURL(evidenceUrl);
  }
}

/** Basic engagements need no rider template. Approval and execution are distinct evidence. */
export function BookingAgreementSigning({ workflow, viewerUserId }: BookingAgreementSigningProps) {
  const { snapshot, packageQuery, pending } = workflow;
  const presentation = packageQuery.data as BookingPackagePresentation | undefined;
  const [reviewed, setReviewed] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [policyConsent, setPolicyConsent] = useState(false);
  const [termsConsent, setTermsConsent] = useState(false);
  const [authorityConsent, setAuthorityConsent] = useState(false);
  const [signerName, setSignerName] = useState('');
  const [drawn, setDrawn] = useState(false);
  const [signatureData, setSignatureData] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [totalFee, setTotalFee] = useState('');
  const [depositAmount, setDepositAmount] = useState('');
  const [noDeposit, setNoDeposit] = useState(false);
  const [paymentTermsType, setPaymentTermsType] = useState<'flat_guarantee' | 'door_split' | 'guarantee_vs_percentage'>('flat_guarantee');
  const [artistPercent, setArtistPercent] = useState('');
  const [guaranteeAmount, setGuaranteeAmount] = useState('');
  const [termsText, setTermsText] = useState('');
  const [changeReason, setChangeReason] = useState('');
  const [localError, setLocalError] = useState('');
  const [historyDownloading, setHistoryDownloading] = useState(false);
  const inFlight = useRef(false);
  const versionKey = `${viewerUserId ?? ''}:${snapshot?.candidate?.versionId ?? ''}:${snapshot?.candidate?.hash ?? ''}`;
  const [reviewKey, setReviewKey] = useState('');

  const resetConsent = () => { setReviewed(false); setShowPreview(false); setPolicyConsent(false); setTermsConsent(false); setAuthorityConsent(false); setSignerName(''); setSignatureData(null); setDrawn(false); setReviewKey(''); };
  useEffect(() => { resetConsent(); setEditing(false); setLocalError(''); }, [versionKey]);
  useEffect(() => {
    if (!presentation?.packageData) return;
    const financial = presentation.packageData.financial;
    setTotalFee(money(financial.totalMinor));
    setDepositAmount(money(presentation.packageData.policy.deposit.amountMinor));
    setNoDeposit(!presentation.packageData.policy.deposit.requiredBeforeConfirmation);
    setPaymentTermsType(financial.type);
    setArtistPercent(financial.artistPercent == null ? '' : String(financial.artistPercent));
    setGuaranteeAmount(money(financial.guaranteeMinor));
    setTermsText(''); setChangeReason('');
  }, [presentation?.versionId, presentation?.hash]);

  if (!snapshot || snapshot.mode !== 'managed') return null;
  const current = !!presentation && presentation.versionId === snapshot.candidate?.versionId && presentation.hash === snapshot.candidate?.hash;
  const reviewingCurrent = reviewed && reviewKey === versionKey && current;
  const privateAllowed = !!viewerUserId && snapshot.viewerCanInspect;
  const available = privateAllowed && current && !packageQuery.error && !packageQuery.isLoading && !packageQuery.isFetching && !workflow.isRefreshing && !workflow.error;
  const mutable = snapshot.bookingStatus === 'pending' && !!snapshot.viewerParty;
  const ownApproval = snapshot.requirements.find(row => row.key === `approval.${snapshot.viewerParty}`);
  const ownSignature = snapshot.requirements.find(row => row.key === `signature.${snapshot.viewerParty}`);
  const hasAction = (action: string) => snapshot.nextActions.some(row => row.action === action && (row.actor === snapshot.viewerParty || row.actor === 'both') && row.state === 'needed');
  const canApprove = mutable && hasAction('approve_package');
  const canSign = mutable && hasAction('sign_package');
  const busy = pending || inFlight.current;

  const act = async (operation: () => Promise<unknown>) => {
    if (inFlight.current || pending || !available) return;
    inFlight.current = true;
    setLocalError('');
    try { await operation(); } catch (error: any) {
      resetConsent();
      setLocalError(error?.data?.httpStatus === 409 || /stale|version/i.test(error?.message ?? '') ? 'The saved package changed. Review it again before retrying.' : error?.message || 'Could not save. Please try again.');
    } finally { inFlight.current = false; }
  };

  const propose = () => {
    const validMoney = (value: string) => /^(?:0|[1-9]\d{0,7})(?:\.\d{1,2})?$/.test(value);
    if (!validMoney(totalFee) || (!noDeposit && !validMoney(depositAmount)) || (paymentTermsType !== 'flat_guarantee' && (!/^\d{1,3}$/.test(artistPercent) || Number(artistPercent) > 100)) || (paymentTermsType === 'guarantee_vs_percentage' && !validMoney(guaranteeAmount)) || !changeReason.trim()) { setLocalError('Enter explicit amounts (zero is allowed), a percentage from 0 to 100, and a reason for the change.'); return; }
    const patch: BookingWorkflowTermsPatch = { totalFee, depositAmount: noDeposit ? '0' : depositAmount, paymentTermsType, doorSplitArtistPercent: paymentTermsType === 'flat_guarantee' ? null : Number(artistPercent), guaranteeAmount: paymentTermsType === 'guarantee_vs_percentage' ? guaranteeAmount : null, ...(termsText.trim() ? { eventDetails: termsText.trim() } : {}) };
    void act(() => workflow.propose(patch, changeReason.trim()));
  };

  return <Card id="booking-agreement" className="scroll-mt-6">
    <CardHeader><CardTitle className="flex items-center gap-2"><FileText className="h-5 w-5 text-purple-700" />Saved booking agreement</CardTitle><CardDescription>Review the exact saved terms and selected document versions before approval or signing. No rider template is required.</CardDescription></CardHeader>
    <CardContent className="space-y-5">
      {!privateAllowed ? <p role="alert">You are not authorized to review or sign this package.</p> : packageQuery.isLoading ? <p role="status">Loading saved package…</p> : packageQuery.error || !current ? <div role="alert" className="space-y-2"><p>The current saved package could not be checked. Approval and signing are disabled.</p><Button variant="outline" onClick={() => { resetConsent(); void packageQuery.refetch(); }}>Retry saved package</Button></div> : <>
        <p className="text-sm">Version {presentation.versionId} · <span className="font-mono break-all text-xs">{presentation.hash}</span></p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={!available || busy} onClick={() => { setShowPreview(true); setReviewed(true); setReviewKey(versionKey); }}>Review current package</Button>
          <Button variant="outline" disabled={!available || busy} onClick={() => downloadHtml(presentation)}><Download className="h-4 w-4 mr-2" />Download saved HTML</Button>
          {showPreview && <Button variant="outline" onClick={() => window.print()}>Print reviewed package</Button>}
        </div>
        {showPreview && <div className="space-y-3"><div className="rounded-lg border p-4 bg-white text-slate-900 max-h-[32rem] overflow-y-auto" aria-label="Frozen agreement terms" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(presentation.html, { FORBID_TAGS: ['iframe', 'object', 'embed'], FORBID_ATTR: ['src', 'srcset'] }) }} />
          {presentation.packageData.documents.length > 0 && <div><p className="text-sm font-semibold">Exact attachment versions in this package</p><ul className="space-y-2">{presentation.packageData.documents.map(doc => <li key={`${doc.documentId}:${doc.versionId}`} className="text-sm break-all">{doc.title} · Version {doc.versionId} · SHA-256 {doc.sha256}</li>)}</ul><p className="text-xs text-muted-foreground mt-2">Use the authorized document download controls below to inspect the linked PDFs. No remote PDF is loaded automatically.</p></div>}
        </div>}
        <div className="grid sm:grid-cols-2 gap-3 text-sm"><p>Your current-version approval: <strong>{ownApproval?.state === 'satisfied' ? 'Recorded' : ownApproval?.state === 'not_required' ? 'Not required' : 'Not recorded'}</strong></p><p>Your current-version signature: <strong>{ownSignature?.state === 'satisfied' ? 'Recorded' : ownSignature?.state === 'not_required' ? 'Not required' : 'Not recorded'}</strong></p></div>
        {mutable ? <>
          <div className="space-y-3 rounded-lg border p-4">
            <h3 className="font-semibold text-sm">Approve financial, rider and package policy terms</h3>
            <label className="flex items-start gap-3 text-sm"><input aria-label="Approve package policy consent" type="checkbox" checked={policyConsent} disabled={!available || !reviewingCurrent || !canApprove || busy} onChange={event => setPolicyConsent(event.target.checked)} className="mt-1 h-4 w-4 shrink-0" /><span>I approve this version’s financial terms, rider and selected documents, deposit policy, and fee policy. This approval is separate from my signature.</span></label>
            <Button disabled={!available || !reviewingCurrent || !policyConsent || !canApprove || busy} onClick={() => void act(() => workflow.approve())}>Approve current package</Button>
          </div>
          <div className="space-y-3 rounded-lg border p-4">
            <h3 className="font-semibold text-sm flex gap-2"><Shield className="h-4 w-4" />Sign this package version</h3>
            <label className="block text-sm" htmlFor={`legal-name-${snapshot.bookingId}`}>Full legal name</label><Input id={`legal-name-${snapshot.bookingId}`} aria-label="Full legal name" value={signerName} maxLength={255} disabled={!available || !reviewingCurrent || !canSign || busy} onChange={event => setSignerName(event.target.value)} />
            <p className="text-xs text-muted-foreground">Typing your legal name is your electronic signature. You can also draw a signature.</p>
            <Button size="sm" variant="outline" disabled={!available || !reviewingCurrent || !canSign || busy} onClick={() => { setDrawn(!drawn); setSignatureData(null); }}>{drawn ? 'Use typed legal name' : 'Use drawn signature'}</Button>
            {drawn && <SignaturePad key={versionKey} disabled={!available || !canSign || busy} onSignatureChange={(value, type) => { setSignatureData(type === 'drawn' ? value : null); if (type === 'typed') setLocalError('For a typed signature, use the full legal name field above. Choose Draw Signature in this pad to provide a drawn signature.'); }} />}
            <label className="flex items-start gap-3 text-sm"><input aria-label="Signature terms consent" type="checkbox" checked={termsConsent} disabled={!available || !reviewingCurrent || !canSign || busy} onChange={event => setTermsConsent(event.target.checked)} className="mt-1 h-4 w-4 shrink-0" /><span>I agree to the saved terms and intend to sign this exact package version electronically.</span></label>
            <label className="flex items-start gap-3 text-sm"><input aria-label="Signature authority consent" type="checkbox" checked={authorityConsent} disabled={!available || !reviewingCurrent || !canSign || busy} onChange={event => setAuthorityConsent(event.target.checked)} className="mt-1 h-4 w-4 shrink-0" /><span>I am authorized to sign for the {snapshot.viewerParty === 'artist' ? 'artist' : 'booker (venue or client)'} named in this package.</span></label>
            <Button disabled={!available || !reviewingCurrent || !canSign || !termsConsent || !authorityConsent || !signerName.trim() || (drawn && !signatureData) || busy} onClick={() => void act(() => workflow.sign({ signerName: signerName.trim(), signatureType: drawn ? 'drawn' : 'typed', signatureData: drawn ? signatureData! : signerName.trim(), explicitTermsConsent: true, explicitAuthorityConsent: true }))}>Sign current package</Button>
          </div>
          <Button variant="outline" disabled={!available || busy} onClick={() => setEditing(!editing)}>{editing ? 'Close terms proposal' : 'Propose new terms version'}</Button>
          {editing && <div className="space-y-3 rounded-lg border p-4"><p className="text-sm">Saving creates a new package version. Prior approvals and signatures remain historical and do not carry forward. The explicit financial fields below replace conflicting financial values in the attached rider for this version only. Both parties must review the resulting package.</p><div className="grid sm:grid-cols-2 gap-3">
            <label className="text-sm">Total fee (USD; zero allowed)<Input aria-label="Proposal total fee" value={totalFee} onChange={event => setTotalFee(event.target.value)} inputMode="decimal" disabled={busy} /></label>
            <label className="text-sm">Payment terms<select aria-label="Proposal payment terms" className="block w-full rounded-md border bg-background p-2 mt-1" value={paymentTermsType} disabled={busy} onChange={event => setPaymentTermsType(event.target.value as typeof paymentTermsType)}><option value="flat_guarantee">Flat guarantee</option><option value="door_split">Door split</option><option value="guarantee_vs_percentage">Guarantee vs. percentage</option></select></label>
            {paymentTermsType !== 'flat_guarantee' && <label className="text-sm">Artist percentage (0–100)<Input aria-label="Proposal artist percentage" inputMode="numeric" value={artistPercent} onChange={event => setArtistPercent(event.target.value)} disabled={busy} /></label>}
            {paymentTermsType === 'guarantee_vs_percentage' && <label className="text-sm">Minimum guarantee (USD)<Input aria-label="Proposal guarantee" value={guaranteeAmount} onChange={event => setGuaranteeAmount(event.target.value)} inputMode="decimal" disabled={busy} /></label>}
          </div><label className="flex gap-3 items-start text-sm"><input aria-label="Proposal no deposit" type="checkbox" checked={noDeposit} disabled={busy} onChange={event => setNoDeposit(event.target.checked)} className="mt-1" /><span>Explicitly no deposit required before confirmation</span></label>
          {!noDeposit && <label className="block text-sm">Deposit (USD; explicit zero allowed)<Input aria-label="Proposal deposit" value={depositAmount} onChange={event => setDepositAmount(event.target.value)} inputMode="decimal" disabled={busy} /></label>}
          <label className="block text-sm">Replacement engagement details (optional)<textarea aria-label="Proposal engagement details" className="block w-full rounded-md border bg-background p-2 mt-1" value={termsText} maxLength={20000} disabled={busy} onChange={event => setTermsText(event.target.value)} /></label>
          <label className="block text-sm">Reason for new version<Input aria-label="Proposal reason" value={changeReason} maxLength={1000} disabled={busy} onChange={event => setChangeReason(event.target.value)} /></label>
          <Button disabled={!available || busy || !changeReason.trim()} onClick={propose}>Save proposed package version</Button></div>}
        </> : <p className="rounded-lg bg-muted p-3 text-sm text-muted-foreground">This booking’s package is read-only. For changes, contact the other party in Communication. Amendments are not available yet.</p>}
        {presentation.signatureCertificate && <details className="rounded-lg border p-3"><summary className="cursor-pointer text-sm font-semibold">Signature certificate for this version</summary><pre className="whitespace-pre-wrap break-all text-xs mt-3">{JSON.stringify(presentation.signatureCertificate, null, 2)}</pre></details>}
        {presentation.versions && presentation.versions.length > 0 && <details className="rounded-lg border p-3"><summary className="cursor-pointer text-sm font-semibold">Package history — previous signatures are historical, not current consent</summary><ul className="space-y-2 mt-3 text-sm">{presentation.versions.map(version => <li key={version.id}>Version {version.versionNumber ?? version.id} {version.id === snapshot.candidate?.versionId ? '(current candidate)' : version.id === snapshot.effective?.versionId ? '(effective)' : '(historical; does not approve or sign the current version)'}{version.packageHash && <span className="block font-mono text-xs break-all">{version.packageHash}</span>}<Button variant="outline" size="sm" className="mt-1" disabled={historyDownloading || busy || !available} onClick={async () => { if (historyDownloading || busy) return; setHistoryDownloading(true); try { downloadHtml(await workflow.getHistoricalPackage(version.id)); } catch { setLocalError('Could not download this saved historical version. Please retry.'); } finally { setHistoryDownloading(false); } }}>Download saved version {version.versionNumber ?? version.id}</Button></li>)}</ul></details>}
      </>}
      {localError && <p role="alert" className="text-sm text-destructive">{localError}</p>}
      {pending && <p role="status" className="text-sm">Saving exact-version evidence…</p>}
    </CardContent>
  </Card>;
}

/** Frozen supplemental evidence, not a live-template preview or a second signing path. */
export function BookingWorkflowSupplementalAgreements({ workflow }: { workflow: BookingWorkflowController }) {
  const snapshot = workflow.snapshot;
  const presentation = workflow.packageQuery.data as BookingPackagePresentation | undefined;
  if (snapshot?.mode !== 'managed') return null;
  const checked = snapshot.viewerCanInspect && !workflow.error && !workflow.packageQuery.error && presentation?.versionId === snapshot.candidate?.versionId && presentation?.hash === snapshot.candidate?.hash;
  const pkg = checked ? presentation?.packageData : undefined;
  const metadata = pkg?.templateVersions;
  const venues = (pkg?.venueContracts ?? pkg?.venueAgreements ?? []) as Array<Record<string, unknown>>;
  const nilEvidence = { version: metadata?.nil ?? null, termsVersion: metadata?.nilTerms ?? null, complianceSnapshot: metadata?.complianceSnapshot ?? null, contract: pkg?.nilContract ?? null };
  return <div className="space-y-4">
    <Card><CardHeader><CardTitle className="text-lg">NIL engagement contract</CardTitle><CardDescription>Recorded athlete-specific terms and metadata from this saved package. Approval and signing use the shared package above.</CardDescription></CardHeader><CardContent>{!checked ? <p className="text-sm" role="status">The current saved NIL evidence is not available for review.</p> : metadata?.nil || metadata?.nilTerms || pkg?.nilContract ? <details><summary className="text-sm font-semibold cursor-pointer">Review frozen NIL evidence</summary><pre className="whitespace-pre-wrap break-all text-xs mt-3">{JSON.stringify(nilEvidence, null, 2)}</pre><a href="#booking-agreement" className="text-sm underline mt-3 inline-block">Review the full saved contract</a></details> : <p className="text-sm text-muted-foreground">No NIL contract or terms version is recorded in this package. Contact the other party if this is an athlete engagement.</p>}</CardContent></Card>
    <Card><CardHeader><CardTitle className="text-lg">Venue agreement</CardTitle><CardDescription>Read-only agreement snapshots and recorded evidence in this package. Prior venue signatures do not replace current package consent.</CardDescription></CardHeader><CardContent>{!checked ? <p className="text-sm" role="status">The current saved venue agreements are not available for review.</p> : venues.length ? <div className="space-y-3">{venues.map((venue, index) => <details key={String(venue.id ?? index)} className="rounded-lg border p-3"><summary className="text-sm font-semibold cursor-pointer">{String(venue.title ?? `Venue agreement ${index + 1}`)} · Recorded status: {String(venue.status ?? 'Not recorded')}</summary><pre className="whitespace-pre-wrap break-all text-xs mt-3">{JSON.stringify(venue, null, 2)}</pre></details>)}</div> : <p className="text-sm text-muted-foreground">No venue agreement is recorded in this saved package.</p>}</CardContent></Card>
  </div>;
}
