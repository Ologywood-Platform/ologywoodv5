import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
const mocks = vi.hoisted(() => ({ booking: {} as any, workflow: {} as any, user: { id: 7, role: 'artist' }, status: vi.fn(), verify: vi.fn(), refetch: vi.fn(), info: vi.fn(), success: vi.fn(), history: vi.fn(), preview: vi.fn(), scroll: vi.fn() }));
vi.mock('@/_core/hooks/useAuth', () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock('wouter', () => ({ useParams: () => ({ id: '42' }), useLocation: () => ['/booking/42', vi.fn()] }));
vi.mock('@/hooks/useBookingWorkflow', () => ({ useBookingWorkflow: () => mocks.workflow }));
vi.mock('@/lib/trpc', () => ({ trpc: {
  booking: { getById: { useQuery: () => ({ data: mocks.booking, isLoading: false, refetch: mocks.refetch }) }, updateStatus: { useMutation: () => ({ mutate: mocks.status, isPending: false }) } },
  payment: { verifyPayment: { useMutation: () => ({ mutateAsync: mocks.verify }) } },
  riderContract: { getRiderPreview: { useQuery: (...args: any[]) => { mocks.preview(...args); return { data: null }; } } },
  review: { getByBooking: { useQuery: () => ({}) } }, venueReview: { getByBooking: { useQuery: () => ({}) } }, artistReview: { getByBooking: { useQuery: () => ({}) } },
} }));
vi.mock('sonner', () => ({ toast: { info: mocks.info, success: mocks.success, error: vi.fn() } }));
vi.mock('@/components/BookingMessages', () => ({ default: () => <div>Messages</div> }));
vi.mock('@/components/PaymentSection', () => ({ default: () => <div>Payments</div> }));
vi.mock('@/components/TestModeBadge', () => ({ default: () => null }));
vi.mock('@/components/RiderContractSigning', () => ({ RiderContractSigning: () => <div>Legacy signing</div> }));
vi.mock('@/components/RiderAttach', () => ({ RiderAttach: () => <div>Legacy rider attach</div> }));
vi.mock('@/components/RiderRevisionPanel', () => ({ RiderRevisionPanel: () => <div>Legacy revision</div> }));
vi.mock('@/components/NILContractViewer', () => ({ NILContractViewer: () => <div>Legacy NIL</div> }));
vi.mock('@/components/VenueContractSection', () => ({ VenueContractSection: () => <div>Legacy venue contract</div> }));
vi.mock('@/components/BookingRiderDocuments', () => ({ BookingRiderDocuments: () => <div>Documents</div> }));
vi.mock('@/components/BookingAgreementSigning', () => ({ BookingAgreementSigning: () => <div>Managed saved agreement</div>, BookingWorkflowSupplementalAgreements: () => <div>Frozen NIL and venue evidence</div> }));
vi.mock('@/components/ReviewForm', () => ({ ReviewForm: () => null }));
vi.mock('@/components/VenueReviewForm', () => ({ VenueReviewForm: () => null }));
vi.mock('@/components/ArtistReviewForm', () => ({ default: () => null }));
vi.mock('@/components/SkeletonLoader', () => ({ BookingDetailSkeleton: () => null }));
vi.mock('@/components/PageBreadcrumb', () => ({ default: () => null }));
vi.mock('@/components/ReportIssueDialog', () => ({ default: () => null }));
vi.mock('@/components/SiteHeader', () => ({ SiteHeader: () => null }));
import BookingDetail from '../client/src/pages/BookingDetail';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let view: ReactTestRenderer;
const nodeText = (node: any): string => typeof node === 'string' ? node : (node.children ?? []).map(nodeText).join('');
beforeEach(() => {
  vi.clearAllMocks();
  mocks.booking = { id: 42, bookingRole: 'artist', status: 'pending', eventDate: new Date('2026-12-09'), totalFee: '0', riderTemplateId: 23, venueName: 'Venue', artistId: 2, venueId: 3 };
  mocks.workflow = { snapshot: { mode: 'managed', bookingStatus: 'pending', viewerParty: 'artist', viewerCanInspect: true, candidate: { versionId: 12, hash: 'a'.repeat(64) }, effective: null, requirements: [], nextActions: [], blockerCodes: [], canConfirm: false, canComplete: false }, isLoading: false, isRefreshing: false, error: null, pending: false, retry: vi.fn(), refresh: vi.fn(), confirm: vi.fn(), complete: vi.fn() };
  mocks.verify.mockResolvedValue({ updated: true, status: 'deposit_paid' });
  (globalThis as any).window = { location: { search: '' }, addEventListener: vi.fn(), removeEventListener: vi.fn(), history: { replaceState: mocks.history }, confirm: vi.fn(() => true) };
  (globalThis as any).document = { getElementById: () => ({ scrollIntoView: mocks.scroll }) };
});
afterEach(async () => { await act(async () => view?.unmount()); });
async function mount() { await act(async () => { view = create(<BookingDetail />); }); return view; }

describe('mounted booking detail workflow integration', () => {
  it('mounts checklist beside overview and five real anchor sections, no legacy confirm/signing shortcuts', async () => {
    await mount();
    for (const id of ['booking-overview', 'booking-schedule', 'booking-financials', 'booking-documents', 'booking-communication', 'booking-requirements']) expect(view.root.findAllByProps({ id }).length).toBeGreaterThan(0);
    expect(view.root.findAllByProps({ 'aria-label': 'Booking sections' })[0].findAllByType('a')).toHaveLength(5);
    const body = JSON.stringify(view.toJSON()); expect(body).not.toContain('Legacy signing'); expect(body).not.toContain('Legacy revision'); expect(mocks.preview).toHaveBeenCalledWith({ bookingId: 42 }, { enabled: false });
    const review = view.root.findAllByType('button').find(node => nodeText(node) === 'Review booking requirements')!;
    await act(async () => review.props.onClick()); expect(mocks.scroll).toHaveBeenCalledOnce(); expect(mocks.status).not.toHaveBeenCalled(); expect(mocks.workflow.confirm).not.toHaveBeenCalled();
  });
  it('preserves explicit legacy confirmation route and visible legacy label', async () => {
    mocks.workflow.snapshot.mode = 'legacy_unmanaged'; await mount(); expect(JSON.stringify(view.toJSON())).toContain('Existing booking — legacy confirmation rules');
    const confirm = view.root.findAllByType('button').find(node => nodeText(node) === 'Confirm Booking')!;
    await act(async () => confirm.props.onClick()); expect(mocks.status).toHaveBeenCalledWith({ id: 42, status: 'confirmed' });
  });
  it('passes real checkout session ID and refreshes workflow without auto-confirm', async () => {
    window.location.search = '?payment=success&session_id=cs_123'; await mount(); expect(mocks.verify).toHaveBeenCalledWith({ bookingId: 42, sessionId: 'cs_123' }); expect(mocks.workflow.refresh).toHaveBeenCalled(); expect(mocks.status).not.toHaveBeenCalled(); expect(mocks.workflow.confirm).not.toHaveBeenCalled();
  });
  it('shows review-needed payment rather than paid or booking-ready success', async () => {
    window.location.search = '?payment=success&session_id=cs_review'; mocks.verify.mockResolvedValue({ updated: true, status: 'unpaid', reviewRequired: true }); await mount(); expect(mocks.info).toHaveBeenCalledWith('Payment recorded — review needed.'); expect(mocks.success).not.toHaveBeenCalled(); expect(mocks.workflow.refresh).toHaveBeenCalled();
  });
});
