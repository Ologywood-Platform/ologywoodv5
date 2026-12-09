import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { CheckCircle2, Clock, AlertCircle, ListChecks } from 'lucide-react';
import type { BookingWorkflowSnapshot } from '@shared/bookingWorkflow';

export interface BookingWorkflowChecklistProps {
  snapshot?: BookingWorkflowSnapshot;
  isLoading?: boolean;
  isRefreshing?: boolean;
  error?: { message?: string } | null;
  pending?: boolean;
  onRetry: () => void;
  onConfirm: () => void;
  onComplete: () => void;
}

const stateLabels = { needed: 'Needed', waiting: 'Waiting', satisfied: 'Satisfied', not_required: 'Not required', blocked: 'Blocked' };
const partyLabel = (party: string) => party === 'booker' ? 'Booker (venue or client)' : party === 'artist' ? 'Artist' : party === 'both' ? 'Both parties' : 'System';
const actionTarget = (action: string) => action === 'pay_deposit' || action === 'pay_final' || action === 'review_payment' ? '#booking-financials' : '#booking-agreement';

/** The server's requirements are the only readiness model. Payment is not booking progress. */
export function BookingWorkflowChecklist({ snapshot, isLoading, isRefreshing, error, pending, onRetry, onConfirm, onComplete }: BookingWorkflowChecklistProps) {
  const unavailable = isLoading || !!error || !snapshot || snapshot.mode === 'unavailable';
  const actionable = !unavailable && !isRefreshing && !!snapshot?.viewerParty;
  const ownsAction = (action: string) => snapshot?.nextActions.some(row => row.action === action && row.state === 'needed' && (row.actor === snapshot.viewerParty || row.actor === 'both'));
  return <Card id="booking-requirements" className="scroll-mt-6 border-purple-200" aria-busy={!!isLoading || !!isRefreshing}>
    <CardHeader>
      <CardTitle className="flex items-center gap-2"><ListChecks className="h-5 w-5 text-purple-700" />Booking requirements</CardTitle>
      <CardDescription>Both parties see the same saved package and requirements. Confirmation is a separate action.</CardDescription>
    </CardHeader>
    <CardContent className="space-y-4">
      {isLoading ? <p role="status">Loading booking requirements…</p> : error ? <div role="alert" className="space-y-2"><p>Booking requirements could not be loaded. Actions are disabled until they can be checked.</p><Button variant="outline" onClick={onRetry}>Retry requirements</Button></div> : !snapshot || snapshot.mode === 'unavailable' ? <div role="alert" className="space-y-2"><p>Booking requirements are unavailable. No readiness has been assumed.</p><Button variant="outline" onClick={onRetry}>Retry requirements</Button></div> : snapshot.mode === 'legacy_unmanaged' ? <p className="rounded-lg bg-muted p-3 text-sm text-muted-foreground">Existing booking — legacy confirmation rules</p> : <>
        <div className="flex flex-wrap gap-2 text-sm">
          <Badge variant="outline">{snapshot.viewerParty ? `Your party: ${partyLabel(snapshot.viewerParty)}` : 'Read-only inspection'}</Badge>
          {snapshot.candidate && <Badge variant="outline">Current package v{snapshot.candidate.versionId}</Badge>}
          {snapshot.effective && <Badge variant="outline">Effective package v{snapshot.effective.versionId}</Badge>}
          {isRefreshing && <span role="status">Refreshing requirements…</span>}
        </div>
        {snapshot.candidate && <p className="text-xs text-muted-foreground break-all">Package hash: {snapshot.candidate.hash}</p>}
        <ul className="space-y-2" aria-label="All booking requirements">
          {snapshot.requirements.map(row => <li key={row.key} className="rounded-lg border p-3 flex items-start gap-3">
            {row.state === 'satisfied' ? <CheckCircle2 aria-hidden="true" className="h-4 w-4 mt-1 shrink-0 text-green-700" /> : row.state === 'blocked' ? <AlertCircle aria-hidden="true" className="h-4 w-4 mt-1 shrink-0 text-amber-700" /> : <Clock aria-hidden="true" className="h-4 w-4 mt-1 shrink-0 text-muted-foreground" />}
            <div className="min-w-0 flex-1"><p className="text-sm font-medium">{row.label}</p><p className="text-xs text-muted-foreground">{partyLabel(row.actor)} · {row.required ? 'Required' : 'Optional'}{row.reasonCode ? ` · ${row.reasonCode.replaceAll('_', ' ')}` : ''}</p></div>
            <span className="text-xs font-medium shrink-0">{stateLabels[row.state]}</span>
          </li>)}
        </ul>
        {snapshot.nextActions.length > 0 && <div className="space-y-2"><p className="text-sm font-semibold">Your next actions</p><div className="flex flex-wrap gap-2">{snapshot.nextActions.filter(row => row.action && row.action !== 'confirm_booking' && row.action !== 'complete_booking').map(row => <Button key={row.key} variant="outline" size="sm" asChild disabled={!actionable || pending}><a aria-disabled={!actionable || pending} href={actionTarget(row.action!)} onClick={event => { if (!actionable || pending) event.preventDefault(); }}>{row.label}</a></Button>)}</div></div>}
        {snapshot.blockerCodes.length > 0 && <p className="text-sm text-amber-800">{snapshot.blockerCodes.map(code => code.replaceAll('_', ' ')).join(' · ')}</p>}
      </>}
      {snapshot?.mode !== 'legacy_unmanaged' && <div className="flex flex-wrap gap-3">
        <Button onClick={onConfirm} disabled={!actionable || pending || !snapshot?.canConfirm || !ownsAction('confirm_booking')}>{pending ? 'Saving…' : 'Confirm booking'}</Button>
        {snapshot?.bookingStatus === 'confirmed' && <Button variant="outline" onClick={onComplete} disabled={!actionable || pending || !snapshot.canComplete || !ownsAction('complete_booking')}>Mark performance complete</Button>}
      </div>}
    </CardContent>
  </Card>;
}
