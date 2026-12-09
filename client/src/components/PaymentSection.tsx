import { useEffect, useRef, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { AlertCircle, CheckCircle2, Clock, CreditCard, DollarSign, ArrowRight, Shield, Banknote, Edit2 } from 'lucide-react';
import { toast } from 'sonner';
import { trpc } from '@/lib/trpc';
import { StripeTestModeBanner } from '@/components/StripeTestModeBanner';
import type { BookingWorkflowController, BookingPackagePresentation } from '@/hooks/useBookingWorkflow';

interface PaymentSectionProps {
  bookingId: number;
  totalFee?: number;
  depositAmount?: number;
  paymentStatus?: string;
  isVenue: boolean;
  bookingStatus?: string;
  depositPaidAt?: string | null;
  finalPaidAt?: string | null;
  workflow?: BookingWorkflowController;
}

export default function PaymentSection(props: PaymentSectionProps) {
  if (props.workflow && props.workflow.snapshot?.mode !== 'legacy_unmanaged') return <ManagedPaymentSection workflow={props.workflow} />;
  return <LegacyPaymentSection {...props} />;
}

function ManagedPaymentSection({ workflow }: { workflow: BookingWorkflowController }) {
  const [processing, setProcessing] = useState(false);
  const inFlight = useRef(false);
  const snapshot = workflow.snapshot;
  const presentation = workflow.packageQuery.data as BookingPackagePresentation | undefined;
  const current = !!presentation && presentation.versionId === snapshot?.candidate?.versionId && presentation.hash === snapshot?.candidate?.hash;
  const available = snapshot?.mode === 'managed' && current && !workflow.error && !workflow.isLoading && !workflow.isRefreshing && !workflow.packageQuery.error && !workflow.packageQuery.isFetching;
  const deposit = current ? presentation.packageData.policy.deposit : undefined;
  const financial = current ? presentation.packageData.financial : undefined;
  const action = (name: 'pay_deposit' | 'pay_final') => available && snapshot?.viewerParty === 'booker' && snapshot.nextActions.some(row => row.action === name && row.actor === 'booker' && row.state === 'needed');
  const handleCheckout = async (paymentType: 'deposit' | 'final') => {
    if (inFlight.current || processing || workflow.pending || !action(paymentType === 'deposit' ? 'pay_deposit' : 'pay_final')) return;
    inFlight.current = true;
    setProcessing(true);
    try {
      const result = await workflow.checkout(paymentType);
      if (!result?.url) throw new Error('A secure checkout URL is not available. Reload the requirements before retrying.');
      window.location.assign(result.url);
    } catch (error: any) { toast.error(error?.message || 'Could not start checkout.'); }
    finally { inFlight.current = false; setProcessing(false); }
  };
  const dollars = (minor: number | null | undefined) => minor == null ? 'Not set' : `$${(minor / 100).toFixed(2)}`;
  const received = snapshot?.payment;
  return <Card>
    <CardHeader><CardTitle className="flex gap-2 items-center"><CreditCard className="h-5 w-5" />Payment</CardTitle><CardDescription>Saved package amounts and verified receipts. Payment does not confirm the booking or mark the performance complete.</CardDescription></CardHeader>
    <CardContent className="space-y-4">
      <StripeTestModeBanner />
      {!available ? <div role="status" className="space-y-2"><p className="text-sm">{workflow.isLoading || workflow.packageQuery.isLoading ? 'Loading saved payment terms…' : 'Saved payment terms are not currently verified. Checkout is disabled.'}</p><Button variant="outline" onClick={() => { void workflow.retry(); void workflow.packageQuery.refetch(); }}>Refresh payment requirements</Button></div> : <>
        <div className="grid sm:grid-cols-3 gap-3 text-sm"><div className="rounded-lg bg-muted p-3"><p className="text-muted-foreground">Saved total fee</p><p className="font-semibold">{dollars(financial?.totalMinor)}</p></div><div className="rounded-lg bg-muted p-3"><p className="text-muted-foreground">Agreed deposit</p><p className="font-semibold">{deposit?.requiredBeforeConfirmation ? dollars(deposit.amountMinor) : 'No deposit required'}</p></div><div className="rounded-lg bg-muted p-3"><p className="text-muted-foreground">Verified net receipts</p><p className="font-semibold">{dollars(received?.verifiedNetMinor)}</p></div></div>
        {financial?.totalMinor == null && (financial?.type === 'flat_guarantee' ? <p className="text-sm text-amber-800">The total fee is unset. Propose explicit financial terms in the saved agreement, then both parties must approve and sign.</p> : <p className="text-sm">Percentage-based compensation is saved. No fixed final balance is recorded, so final checkout is unavailable.</p>)}
        {!deposit?.requiredBeforeConfirmation && <p className="text-sm">This package explicitly requires no deposit before confirmation. No deposit checkout is needed.</p>}
        <div className="rounded-lg border p-3 space-y-2"><h3 className="text-sm font-semibold">Payment record</h3><p className="text-sm">{received?.status.replaceAll('_', ' ') ?? 'Unknown'}</p>{received?.reviewRequired && <p className="text-sm text-amber-800">A payment requires review. It has not been assumed to satisfy the current package.</p>}{received?.status === 'refunded' && <p className="text-sm">Refunded receipts do not count as paid requirements.</p>}{snapshot?.bookingStatus === 'cancelled' && <p className="text-sm">This booking is cancelled. Payment records remain visible; no checkout is available.</p>}</div>
        <details className="rounded-lg border p-3 text-sm"><summary className="cursor-pointer font-semibold">Saved payment model and fee policy</summary><p className="mt-2">{financial?.type.replaceAll('_', ' ')}</p>{financial?.artistPercent != null && <p>Artist percentage: {financial.artistPercent}%</p>}{financial?.guaranteeMinor != null && <p>Minimum guarantee: {dollars(financial.guaranteeMinor)}</p>}<pre className="whitespace-pre-wrap break-all text-xs mt-2">{JSON.stringify(financial?.feePolicy ?? {}, null, 2)}</pre></details>
      </>}
      {action('pay_deposit') && snapshot?.bookingStatus !== 'cancelled' && <Button className="w-full whitespace-normal h-auto min-h-10 py-2" disabled={processing || workflow.pending || !available} onClick={() => void handleCheckout('deposit')}>{processing ? 'Starting secure checkout…' : `Pay agreed deposit — ${dollars(deposit?.amountMinor)}`}</Button>}
      {action('pay_final') && snapshot?.bookingStatus !== 'cancelled' && <Button className="w-full whitespace-normal h-auto min-h-10 py-2" disabled={processing || workflow.pending || !available} onClick={() => void handleCheckout('final')}>{processing ? 'Starting secure checkout…' : 'Pay remaining agreed balance'}</Button>}
      {available && snapshot?.viewerParty !== 'booker' && <p className="text-sm text-muted-foreground">The booker (venue or client) is responsible for payment. Both parties can see verified payment evidence.</p>}
    </CardContent>
  </Card>;
}

function LegacyPaymentSection({
  bookingId,
  totalFee = 0,
  depositAmount,
  paymentStatus = 'unpaid',
  isVenue,
  bookingStatus = 'pending',
  depositPaidAt,
  finalPaidAt,
}: PaymentSectionProps) {
  const [isProcessing, setIsProcessing] = useState(false);
  const [showFeeOverride, setShowFeeOverride] = useState(false);
  const [overrideFee, setOverrideFee] = useState('');
  const [effectiveFee, setEffectiveFee] = useState(totalFee);
  useEffect(() => { setEffectiveFee(totalFee); setOverrideFee(''); setShowFeeOverride(false); }, [bookingId, totalFee]);

  // tRPC mutations for Stripe checkout
  const depositCheckout = trpc.payment.createDepositCheckout.useMutation();
  const fullPaymentCheckout = trpc.payment.createFullPaymentCheckout.useMutation();
  const setPerformanceFee = trpc.riderContract.setPerformanceFee.useMutation({
    onSuccess: (data) => {
      const newFee = parseFloat(overrideFee);
      setEffectiveFee(newFee);
      setShowFeeOverride(false);
      toast.success(`Performance fee set to $${newFee.toFixed(2)}`);
    },
    onError: (err) => {
      toast.error(err.message || 'Failed to set fee');
    },
  });

  // Calculate amounts
  const fee = effectiveFee || totalFee;
  const deposit = depositAmount ?? Math.round(fee / 2 * 100) / 100;
  const remaining = Math.max(0, Math.round((fee - (paymentStatus === 'fully_paid' ? fee : paymentStatus === 'deposit_paid' ? deposit : 0)) * 100) / 100);

  // Handle Stripe checkout redirect
  const handlePayment = async (paymentType: 'deposit' | 'final') => {
    if (fee <= 0) {
      toast.error('Performance fee must be set before making a payment. Please set the fee first.');
      return;
    }
    setIsProcessing(true);
    try {
      const mutation = paymentType === 'deposit' ? depositCheckout : fullPaymentCheckout;
      const result = await mutation.mutateAsync({ bookingId });

      if (result.url) {
        toast.info('Redirecting to secure payment page...');
        window.open(result.url, '_blank');
      } else {
        throw new Error('Failed to create checkout session');
      }
    } catch (error: any) {
      toast.error(error.message || 'Failed to create payment session');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleSetFee = () => {
    const feeValue = parseFloat(overrideFee);
    if (!feeValue || feeValue <= 0) {
      toast.error('Please enter a valid fee amount');
      return;
    }
    setPerformanceFee.mutate({ bookingId, performanceFee: feeValue });
  };

  // Payment status badge
  const getStatusBadge = () => {
    switch (paymentStatus) {
      case 'unpaid':
        return (
          <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200">
            <Clock className="h-3 w-3 mr-1" /> Awaiting Payment
          </Badge>
        );
      case 'deposit_paid':
        return (
          <Badge variant="outline" className="bg-blue-50 text-blue-700 border-blue-200">
            <CheckCircle2 className="h-3 w-3 mr-1" /> Deposit Paid
          </Badge>
        );
      case 'fully_paid':
        return (
          <Badge className="bg-green-600 text-white">
            <CheckCircle2 className="h-3 w-3 mr-1" /> Fully Paid
          </Badge>
        );
      case 'refunded':
        return (
          <Badge variant="outline" className="bg-red-50 text-red-700 border-red-200">
            <AlertCircle className="h-3 w-3 mr-1" /> Refunded
          </Badge>
        );
      default:
        return null;
    }
  };

  // Payment timeline steps
  const getTimelineSteps = () => {
    const steps = [
      {
        label: 'Booking Accepted',
        status: bookingStatus !== 'pending' ? 'complete' : 'current',
        detail: bookingStatus !== 'pending' ? 'Artist confirmed' : 'Awaiting artist response',
      },
      {
        label: depositAmount == null ? 'Legacy Deposit Estimate' : deposit === 0 ? 'No Deposit Required' : 'Agreed Deposit',
        amount: deposit,
        status: paymentStatus === 'deposit_paid' || paymentStatus === 'fully_paid' ? 'complete' :
                bookingStatus !== 'pending' && paymentStatus === 'unpaid' ? 'current' : 'upcoming',
        detail: depositPaidAt ? `Paid ${new Date(depositPaidAt).toLocaleDateString()}` :
                paymentStatus === 'unpaid' && bookingStatus !== 'pending' ? 'Ready to pay' : 'Pending',
      },
      {
        label: 'Remaining Balance',
        amount: remaining,
        status: paymentStatus === 'fully_paid' ? 'complete' :
                paymentStatus === 'deposit_paid' ? 'current' : 'upcoming',
        detail: finalPaidAt ? `Paid ${new Date(finalPaidAt).toLocaleDateString()}` :
                paymentStatus === 'deposit_paid' ? 'Ready to pay' : 'After deposit',
      },
      {
        label: 'Fully Paid',
        status: paymentStatus === 'fully_paid' ? 'complete' : 'upcoming',
        detail: paymentStatus === 'fully_paid' ? 'All payments received' : 'Awaiting payments',
      },
    ];
    return steps;
  };

  const steps = getTimelineSteps();

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <CreditCard className="h-5 w-5" />
              Payment
            </CardTitle>
            <CardDescription>
              {isVenue ? 'Make payments for this booking. Confirmation and performance completion are separate.' : 'Track payment status for this booking'}
            </CardDescription>
          </div>
          {getStatusBadge()}
        </div>
      </CardHeader>

      <CardContent className="space-y-6">
        <StripeTestModeBanner />

        {/* Fee Not Set Warning + Override */}
        {fee <= 0 && paymentStatus === 'unpaid' && (
          <div className="p-4 bg-amber-50 border border-amber-200 rounded-lg space-y-3">
            <div className="flex items-start gap-2">
              <AlertCircle className="h-4 w-4 text-amber-600 flex-shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-medium text-amber-800">Performance Fee Not Set</p>
                <p className="text-xs text-amber-700 mt-1">
                  The artist hasn't set a performance fee in their rider. {isVenue ? 'You can set the agreed fee below to enable payments.' : 'Please edit your rider and add a performance fee to enable payments.'}
                </p>
              </div>
            </div>
            {isVenue && !showFeeOverride && (
              <Button
                size="sm"
                variant="outline"
                className="gap-1.5"
                onClick={() => setShowFeeOverride(true)}
              >
                <Edit2 className="h-3.5 w-3.5" />
                Set Agreed Fee
              </Button>
            )}
            {isVenue && showFeeOverride && (
              <div className="flex gap-2 items-end">
                <div className="flex-1">
                  <label className="text-xs font-medium text-amber-800 mb-1 block">Performance Fee (USD)</label>
                  <Input
                    type="number"
                    min="1"
                    step="0.01"
                    placeholder="e.g., 500"
                    value={overrideFee}
                    onChange={(e) => setOverrideFee(e.target.value)}
                    className="h-9"
                  />
                </div>
                <Button
                  size="sm"
                  onClick={handleSetFee}
                  disabled={setPerformanceFee.isPending}
                  className="h-9"
                >
                  {setPerformanceFee.isPending ? 'Saving...' : 'Confirm Fee'}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setShowFeeOverride(false)}
                  className="h-9"
                >
                  Cancel
                </Button>
              </div>
            )}
          </div>
        )}

        {/* Payment Summary Cards */}
        <div className="grid grid-cols-3 gap-3">
          <div className="p-3 bg-gray-50 rounded-lg text-center">
            <div className="text-xs text-gray-500 mb-1">Total Fee</div>
            <div className="text-lg font-bold">${fee.toFixed(2)}</div>
          </div>
          <div className={`p-3 rounded-lg text-center ${paymentStatus === 'deposit_paid' || paymentStatus === 'fully_paid' ? 'bg-green-50' : 'bg-gray-50'}`}>
            <div className="text-xs text-gray-500 mb-1">{depositAmount == null ? 'Legacy deposit estimate' : 'Agreed deposit'}</div>
            <div className={`text-lg font-bold ${paymentStatus === 'deposit_paid' || paymentStatus === 'fully_paid' ? 'text-green-700' : ''}`}>
              ${deposit.toFixed(2)}
            </div>
            {(paymentStatus === 'deposit_paid' || paymentStatus === 'fully_paid') && (
              <CheckCircle2 className="h-3 w-3 text-green-600 mx-auto mt-1" />
            )}
          </div>
          <div className={`p-3 rounded-lg text-center ${paymentStatus === 'fully_paid' ? 'bg-green-50' : 'bg-gray-50'}`}>
            <div className="text-xs text-gray-500 mb-1">Remaining</div>
            <div className={`text-lg font-bold ${paymentStatus === 'fully_paid' ? 'text-green-700' : ''}`}>
              ${remaining.toFixed(2)}
            </div>
            {paymentStatus === 'fully_paid' && (
              <CheckCircle2 className="h-3 w-3 text-green-600 mx-auto mt-1" />
            )}
          </div>
        </div>

        <div className="flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50 p-3 text-xs text-blue-900">
          <Shield className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            <strong>Fee transparency:</strong> Ologywood's 1% technology marketplace service fee is deducted from the talent payout when Stripe Connect is used. Stripe processing charges are separate. If this is an athlete NIL booking, any representative or athlete-agent fee must be documented separately and is not charged by Ologywood.
          </p>
        </div>

        {/* Payment Timeline */}
        <div className="space-y-1">
          <h4 className="text-sm font-semibold mb-3">Payment Timeline</h4>
          <div className="space-y-0">
            {steps.map((step, i) => (
              <div key={i} className="flex items-start gap-3">
                {/* Timeline dot and line */}
                <div className="flex flex-col items-center">
                  <div className={`w-3 h-3 rounded-full mt-1 ${
                    step.status === 'complete' ? 'bg-green-500' :
                    step.status === 'current' ? 'bg-blue-500 ring-4 ring-blue-100' :
                    'bg-gray-200'
                  }`} />
                  {i < steps.length - 1 && (
                    <div className={`w-0.5 h-8 ${
                      step.status === 'complete' ? 'bg-green-300' : 'bg-gray-200'
                    }`} />
                  )}
                </div>
                {/* Step content */}
                <div className="pb-4 -mt-0.5">
                  <div className="flex items-center gap-2">
                    <span className={`text-sm font-medium ${
                      step.status === 'complete' ? 'text-green-700' :
                      step.status === 'current' ? 'text-blue-700' :
                      'text-gray-400'
                    }`}>
                      {step.label}
                    </span>
                    {step.amount !== undefined && (
                      <span className="text-xs text-gray-500">${step.amount.toFixed(2)}</span>
                    )}
                  </div>
                  <span className="text-xs text-gray-500">{step.detail}</span>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* VENUE: Payment Action Buttons */}
        {isVenue && bookingStatus !== 'cancelled' && paymentStatus !== 'refunded' && (
          <div className="space-y-3">
            {/* Pay Deposit Button */}
            {paymentStatus === 'unpaid' && bookingStatus !== 'pending' && fee > 0 && deposit > 0 && (
              <Button
                onClick={() => handlePayment('deposit')}
                disabled={isProcessing}
                className="w-full bg-gradient-to-r from-purple-600 to-blue-600 hover:from-purple-700 hover:to-blue-700 text-white"
                size="lg"
              >
                {isProcessing ? (
                  <span className="flex items-center gap-2">
                    <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    Processing...
                  </span>
                ) : (
                  <span className="flex items-center gap-2">
                    <Banknote className="h-5 w-5" />
                    Pay 50% Deposit — ${deposit.toFixed(2)}
                    <ArrowRight className="h-4 w-4" />
                  </span>
                )}
              </Button>
            )}

            {/* Pay Remaining Balance Button */}
            {paymentStatus === 'deposit_paid' && (
              <Button
                onClick={() => handlePayment('final')}
                disabled={isProcessing}
                className="w-full bg-gradient-to-r from-green-600 to-emerald-600 hover:from-green-700 hover:to-emerald-700 text-white"
                size="lg"
              >
                {isProcessing ? (
                  <span className="flex items-center gap-2">
                    <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    Processing...
                  </span>
                ) : (
                  <span className="flex items-center gap-2">
                    <Banknote className="h-5 w-5" />
                    Pay Remaining Balance — ${remaining.toFixed(2)}
                    <ArrowRight className="h-4 w-4" />
                  </span>
                )}
              </Button>
            )}

            {/* Waiting for artist to accept */}
            {paymentStatus === 'unpaid' && bookingStatus === 'pending' && (
              <div className="flex gap-2 p-3 bg-amber-50 rounded-lg text-sm text-amber-700">
                <Clock className="h-4 w-4 flex-shrink-0 mt-0.5" />
                <p>Waiting for the artist to accept your booking request before payment can be made.</p>
              </div>
            )}

            {/* Fully paid message */}
            {paymentStatus === 'fully_paid' && (
              <div className="flex gap-2 p-3 bg-green-50 rounded-lg text-sm text-green-700">
                <CheckCircle2 className="h-4 w-4 flex-shrink-0 mt-0.5" />
                <p>All payments have been completed for this booking. Thank you!</p>
              </div>
            )}
          </div>
        )}

        {/* ARTIST: Payment Status Messages */}
        {!isVenue && (
          <div className="space-y-3">
            {paymentStatus === 'unpaid' && bookingStatus === 'pending' && (
              <div className="flex gap-2 p-3 bg-amber-50 rounded-lg text-sm text-amber-700">
                <Clock className="h-4 w-4 flex-shrink-0 mt-0.5" />
                <p>Accept this booking to allow the venue to pay the deposit.</p>
              </div>
            )}

            {paymentStatus === 'unpaid' && bookingStatus !== 'pending' && fee > 0 && (
              <div className="flex gap-2 p-3 bg-blue-50 rounded-lg text-sm text-blue-700">
                <DollarSign className="h-4 w-4 flex-shrink-0 mt-0.5" />
                <p>Booking accepted. Waiting for the venue to pay the 50% deposit (${deposit.toFixed(2)}).</p>
              </div>
            )}

            {paymentStatus === 'deposit_paid' && (
              <div className="flex gap-2 p-3 bg-blue-50 rounded-lg text-sm text-blue-700">
                <CheckCircle2 className="h-4 w-4 flex-shrink-0 mt-0.5" />
                <div>
                  <p className="font-medium">Deposit received — ${deposit.toFixed(2)}</p>
                  <p className="mt-1">Remaining balance of ${remaining.toFixed(2)} is due before the event.</p>
                </div>
              </div>
            )}

            {paymentStatus === 'fully_paid' && (
              <div className="flex gap-2 p-3 bg-green-50 rounded-lg text-sm text-green-700">
                <CheckCircle2 className="h-4 w-4 flex-shrink-0 mt-0.5" />
                <div>
                  <p className="font-medium">Fully paid — ${fee.toFixed(2)}</p>
                  <p className="mt-1">All payments received. Funds will be deposited to your connected Stripe account.</p>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Security notice */}
        <div className="flex gap-2 p-3 bg-gray-50 rounded-lg text-xs text-gray-500">
          <Shield className="h-3 w-3 flex-shrink-0 mt-0.5" />
          <p>All payments are processed securely through Stripe. Funds are held safely and transferred to the artist's connected account.</p>
        </div>
      </CardContent>
    </Card>
  );
}
