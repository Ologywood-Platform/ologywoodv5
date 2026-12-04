import { useState } from 'react';
import { trpc } from '@/lib/trpc';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '../../../server/routers';

type Quote = inferRouterOutputs<AppRouter>['subscription']['planChange']['preview'];
const money = (cents: number) => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(cents / 100);
export function BillingPlanChange({ onChanged }: { onChanged: () => void }) {
  const [plan, setPlan] = useState<'starter'|'professional'|'enterprise'>('enterprise');
  const [interval, setInterval] = useState<'month'|'year'>('month');
  const [timing, setTiming] = useState<'auto'|'renewal'>('auto');
  const [quote, setQuote] = useState<Quote | null>(null);
  const [key, setKey] = useState('');
  const [message, setMessage] = useState('');
  const [paymentUrl, setPaymentUrl] = useState<string | null>(null);
  const utils = trpc.useUtils();
  const status = trpc.subscription.planChange.status.useQuery(undefined, { retry: false, refetchOnWindowFocus: false });
  const preview = trpc.subscription.planChange.preview.useMutation({
    onSuccess: q => { setKey(crypto.randomUUID()); setQuote(q); setMessage(''); },
    onError: error => setMessage(error.message),
  });
  const confirm = trpc.subscription.planChange.confirm.useMutation({
    onSuccess: result => {
      setMessage(result.message); setPaymentUrl(result.paymentUrl); setQuote(null);
      void utils.subscription.invalidate(); onChanged();
    },
    onError: error => { setMessage(error.message); void status.refetch(); },
  });
  const pending = !!status.data && !['applied','expired'].includes(status.data.state);
  const busy = preview.isPending || confirm.isPending || status.isLoading || pending;
  const displayedUrl = paymentUrl ?? status.data?.paymentUrl;
  return <section className="rounded-lg border p-4 space-y-3" aria-label="Billing owner plan change">
    <h4 className="font-semibold text-sm">Review a plan change</h4>
    <p className="text-xs text-muted-foreground">Only your own billing can be changed here. Enterprise includes 3 total seats (owner + 2 teammates), billed as one bundle. Downgrades and billing-interval switches take effect at renewal without proration.</p>
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
      <label className="text-xs">Plan<select className="block w-full border rounded p-2 bg-background" value={plan} disabled={busy} onChange={e => setPlan(e.target.value as typeof plan)}>
        <option value="starter">Starter — $9/mo or $90/yr</option><option value="professional">Professional — $29/mo or $290/yr</option><option value="enterprise">Enterprise — $79/mo or $790/yr</option>
      </select></label>
      <label className="text-xs">Billing interval<select className="block w-full border rounded p-2 bg-background" value={interval} disabled={busy} onChange={e => setInterval(e.target.value as typeof interval)}><option value="month">Monthly</option><option value="year">Yearly</option></select></label>
      <label className="text-xs">When<select className="block w-full border rounded p-2 bg-background" value={timing} disabled={busy} onChange={e => setTiming(e.target.value as typeof timing)}><option value="auto">Upgrade now when supported</option><option value="renewal">At renewal</option></select></label>
    </div>
    <Button size="sm" disabled={busy} onClick={() => preview.mutate({ plan, interval, timing })}>{preview.isPending ? 'Preparing quote…' : 'Preview exact change'}</Button>
    {status.error && <p className="text-xs text-amber-800" role="status">{status.error.message}</p>}
    {(message || status.data?.message) && <p className="text-sm" role="status">{message || status.data?.message}</p>}
    {displayedUrl && <a className="text-sm underline" href={displayedUrl} target="_blank" rel="noopener noreferrer">Complete payment securely on Stripe</a>}
    {pending && <Button size="sm" variant="outline" onClick={() => { void status.refetch(); onChanged(); }}>Refresh change status</Button>}
    <Dialog open={!!quote} onOpenChange={open => { if (!open && !confirm.isPending) setQuote(null); }}>
      <DialogContent><DialogHeader><DialogTitle>Confirm {quote?.plan} {quote?.interval === 'year' ? 'yearly' : 'monthly'}</DialogTitle><DialogDescription>This preview expires after five minutes or at renewal, whichever comes first. Nothing is charged until you confirm.</DialogDescription></DialogHeader>
        {quote && <div className="space-y-3 text-sm">
          <dl className="space-y-2">
            <div className="flex justify-between font-semibold"><dt>Estimated amount due now</dt><dd>{money(quote.amounts.amountDue)}</dd></div>
            {quote.amounts.lines.map((line,index) => <div key={index} className="flex justify-between"><dt>{line.label}</dt><dd>{money(line.amount)}</dd></div>)}
            <div className="flex justify-between"><dt>Proration total</dt><dd>{money(quote.amounts.proration)}</dd></div>
            <div className="flex justify-between"><dt>Taxes</dt><dd>{money(quote.amounts.tax)}</dd></div>
            <div className="flex justify-between"><dt>Discounts already included</dt><dd>{money(quote.amounts.discount)}</dd></div>
            <div className="flex justify-between"><dt>Starting account balance</dt><dd>{money(quote.amounts.startingBalance)}</dd></div>
            <div className="flex justify-between"><dt>New recurring base price</dt><dd>{money(quote.recurringAmount)}/{quote.interval}</dd></div>
            <div><dt className="font-medium">Effective date</dt><dd>{new Date(quote.effectiveAt).toLocaleString()}</dd></div>
            <div><dt className="font-medium">Current renewal boundary</dt><dd>{new Date(quote.renewalAt).toLocaleString()}</dd></div>
          </dl>
          <p className="text-xs text-muted-foreground">{quote.timing === 'renewal' ? 'No charge now. Your existing plan remains through the stated boundary. Future invoices may include taxes or account balances.' : 'The existing subscription item is replaced, not a second subscription. New access is available only after payment and provider verification. Authentication or payment failure leaves the new plan inactive.'}</p>
          <p className="text-xs text-muted-foreground">Existing staff access and grants do not reactivate automatically after a downgrade and later upgrade. Existing notes remain read-only for their authorized owner.</p>
          {message && <p role="alert">{message}</p>}
          <Button disabled={confirm.isPending || Date.now() >= quote.expiresAt} onClick={() => confirm.mutate({ quoteId: quote.quoteId, fingerprint: quote.fingerprint, idempotencyKey: key })}>{confirm.isPending ? 'Confirming…' : quote.timing === 'renewal' ? 'Confirm change at renewal — $0 now' : `Confirm change — ${money(quote.amounts.amountDue)} estimated now`}</Button>
        </div>}
      </DialogContent>
    </Dialog>
  </section>;
}
