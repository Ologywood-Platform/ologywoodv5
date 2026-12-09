import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { trpc } from '@/lib/trpc';
import type { BookingWorkflowSnapshot, BookingWorkflowTermsPatch, VersionCommand } from '@shared/bookingWorkflow';
import { toast } from 'sonner';

export interface BookingPackagePresentation {
  versionId: number;
  hash: string;
  html: string;
  packageData: import('@shared/bookingWorkflow').FrozenAgreementPackage;
  signatureCertificate?: unknown;
  versions?: Array<{ id: number; versionNumber?: number; packageHash?: string; createdAt?: string | Date; [key: string]: unknown }>;
  [key: string]: unknown;
}

/** Generated at the user event, never during render. No client actor or readiness fields. */
export function exactVersionCommand(snapshot: BookingWorkflowSnapshot): VersionCommand {
  if (snapshot.mode !== 'managed' || !snapshot.viewerParty || snapshot.revision == null || !snapshot.candidate) throw new Error('Reload the current package before continuing.');
  return { bookingId: snapshot.bookingId, expectedRevision: snapshot.revision, versionId: snapshot.candidate.versionId, expectedHash: snapshot.candidate.hash, requestId: crypto.randomUUID() };
}

export function useBookingWorkflow(bookingId: number, viewerUserId: number | undefined, onBookingChanged?: () => unknown) {
  const workflow = trpc.bookingWorkflow;
  const utils = trpc.useUtils();
  const queryClient = useQueryClient();
  const previousViewer = useRef(viewerUserId);
  const requestInFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const snapshotQuery = workflow.getSnapshot.useQuery({ bookingId }, { enabled: bookingId > 0 && !!viewerUserId, retry: false, staleTime: 0, gcTime: 0, refetchOnWindowFocus: true, refetchOnMount: 'always' });
  const snapshot = (viewerUserId && previousViewer.current === viewerUserId && !snapshotQuery.error ? snapshotQuery.data : undefined) as BookingWorkflowSnapshot | undefined;
  const packageQuery = workflow.getPackage.useQuery({ bookingId, versionId: snapshot?.candidate?.versionId }, { enabled: !!viewerUserId && snapshot?.mode === 'managed' && snapshot.viewerCanInspect && !!snapshot.candidate, retry: false, staleTime: 0, gcTime: 0, refetchOnWindowFocus: true });
  const approve = workflow.approvePackage.useMutation();
  const sign = workflow.signPackage.useMutation();
  const propose = workflow.proposePackage.useMutation();
  const confirm = workflow.confirm.useMutation();
  const complete = workflow.complete.useMutation();
  const checkout = workflow.createCheckout.useMutation();

  useEffect(() => {
    if (previousViewer.current !== viewerUserId) {
      const predicate = (query: { queryKey: readonly unknown[] }) => JSON.stringify(query.queryKey[0]).includes('bookingWorkflow');
      void queryClient.cancelQueries({ predicate });
      queryClient.removeQueries({ predicate });
      previousViewer.current = viewerUserId;
    }
  }, [viewerUserId, queryClient]);

  const refresh = useCallback(async () => {
    await Promise.all([
      utils.bookingWorkflow.invalidate(),
      utils.booking.getById.invalidate({ id: bookingId }),
      utils.payment.invalidate(),
    ]);
    await onBookingChanged?.();
  }, [bookingId, utils, onBookingChanged]);

  const run = async (mutation: any, extra: Record<string, unknown> = {}, success?: string) => {
    if (requestInFlight.current || pending || snapshotQuery.isFetching || !snapshot || snapshotQuery.error) return;
    const command = exactVersionCommand(snapshot);
    requestInFlight.current = true;
    setPending(true);
    try {
      const result = await mutation.mutateAsync({ ...command, ...extra });
      if (success) toast.success(success);
      await refresh();
      return result;
    } catch (error: any) {
      // No replay of consent/signatures against a refreshed version after a 409.
      const stale = error?.data?.httpStatus === 409 || error?.data?.code === 'CONFLICT' || /STALE_VERSION|stale|version changed/i.test(error?.message ?? '');
      toast.error(stale ? 'The package changed. Review the current version before trying again.' : error?.message || 'Could not save. Please retry.');
      await refresh();
      await snapshotQuery.refetch();
      throw error;
    } finally {
      requestInFlight.current = false;
      setPending(false);
    }
  };

  return {
    snapshot,
    isLoading: snapshotQuery.isLoading || !viewerUserId,
    isRefreshing: snapshotQuery.isFetching && !snapshotQuery.isLoading,
    error: snapshotQuery.error,
    pending,
    packageQuery,
    refresh,
    getHistoricalPackage: (versionId: number) => utils.bookingWorkflow.getPackage.fetch({ bookingId, versionId }) as Promise<BookingPackagePresentation>,
    retry: () => snapshotQuery.refetch(),
    approve: () => run(approve, { explicitPolicyConsent: true }, 'Package approval recorded.'),
    sign: (input: { signerName: string; signatureType: 'typed' | 'drawn'; signatureData: string; explicitTermsConsent: true; explicitAuthorityConsent: true }) => run(sign, input, 'Signature recorded for this package version.'),
    propose: (patch: BookingWorkflowTermsPatch, changeReason: string) => run(propose, { patch, changeReason }, 'New package version saved. Both parties must review again.'),
    confirm: () => snapshot?.canConfirm && snapshot.nextActions.some(row => row.action === 'confirm_booking' && row.actor === snapshot.viewerParty && row.state === 'needed') ? run(confirm, {}, 'Booking confirmed.') : Promise.resolve(undefined),
    complete: () => snapshot?.canComplete && snapshot.nextActions.some(row => row.action === 'complete_booking' && row.actor === snapshot.viewerParty && row.state === 'needed') ? run(complete, {}, 'Performance marked complete.') : Promise.resolve(undefined),
    checkout: (paymentType: 'deposit' | 'final') => run(checkout, { paymentType }),
  };
}

export type BookingWorkflowController = ReturnType<typeof useBookingWorkflow>;
