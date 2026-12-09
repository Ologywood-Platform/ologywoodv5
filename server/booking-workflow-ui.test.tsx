import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { BookingWorkflowSnapshot } from '../shared/bookingWorkflow';
import type { BookingWorkflowController } from '../client/src/hooks/useBookingWorkflow';

const mocks = vi.hoisted(() => ({ snapshotQuery: {} as any, packageQuery: {} as any, mutations: {} as any, invalidate: vi.fn(), cancel: vi.fn(), remove: vi.fn(), assign: vi.fn(), utils: {} as any }));
vi.mock('@/lib/trpc', () => ({ trpc: {
  useUtils: () => mocks.utils,
  bookingWorkflow: Object.fromEntries(['getSnapshot', 'getPackage', 'approvePackage', 'signPackage', 'proposePackage', 'confirm', 'complete', 'createCheckout'].map(name => [name, name.startsWith('get') ? { useQuery: () => name === 'getSnapshot' ? mocks.snapshotQuery : mocks.packageQuery } : { useMutation: () => mocks.mutations[name] }])),
} }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ cancelQueries: mocks.cancel, removeQueries: mocks.remove }) }));
vi.mock('dompurify', () => ({ default: { sanitize: (html: string) => html } }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock('@/components/SignaturePad', () => ({ SignaturePad: () => <div>Drawn signature pad</div> }));
vi.mock('@/components/StripeTestModeBanner', () => ({ StripeTestModeBanner: () => null }));
import { BookingWorkflowChecklist } from '../client/src/components/BookingWorkflowChecklist';
import { BookingAgreementSigning } from '../client/src/components/BookingAgreementSigning';
import PaymentSection from '../client/src/components/PaymentSection';
import { exactVersionCommand, useBookingWorkflow } from '../client/src/hooks/useBookingWorkflow';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let mounted: ReactTestRenderer[] = [];
const hash = 'a'.repeat(64);
const row = (key: string, actor: 'artist' | 'booker' | 'both', action: any, state: any = 'needed') => ({ key, actor, action, state, required: true, label: key });
function snapshot(party: 'artist' | 'booker' | null = 'booker'): BookingWorkflowSnapshot {
  return { bookingId: 42, mode: 'managed', bookingStatus: 'pending', revision: 5, viewerParty: party, viewerCanInspect: !!party, candidate: { versionId: 12, hash, parentVersionId: 11 }, effective: null, requirements: [row('approval.artist', 'artist', 'approve_package', 'satisfied'), row('approval.booker', 'booker', 'approve_package'), row('signature.artist', 'artist', 'sign_package', 'waiting'), row('signature.booker', 'booker', 'sign_package', 'waiting'), row('deposit.received', 'booker', null, 'not_required')], nextActions: [row('approval.booker', 'booker', 'approve_package')], canConfirm: false, canComplete: false, blockerCodes: [], payment: { status: 'unpaid', verifiedNetMinor: 0, depositSatisfied: true, reviewRequired: false } };
}
function presentation(s = snapshot()) { return { versionId: s.candidate!.versionId, hash: s.candidate!.hash, html: '<h2>Frozen basic engagement terms</h2>', packageData: { bookingId: 42, financial: { type: 'flat_guarantee', totalMinor: 0, artistPercent: 0, guaranteeMinor: 0, feePolicy: {} }, policy: { deposit: { requiredBeforeConfirmation: false, amountMinor: 0 } }, documents: [] }, signatureCertificate: { consents: [{ versionId: 11, party: 'booker', kind: 'signature' }] }, versions: [{ id: 11, versionNumber: 1, packageHash: 'b'.repeat(64) }, { id: 12, versionNumber: 2, packageHash: hash }] }; }
function controller(s = snapshot()): BookingWorkflowController {
  return { snapshot: s, isLoading: false, isRefreshing: false, error: null, pending: false, packageQuery: { data: presentation(s), isLoading: false, isFetching: false, error: null, refetch: vi.fn() }, retry: vi.fn(), refresh: vi.fn(), approve: vi.fn().mockResolvedValue({}), sign: vi.fn().mockResolvedValue({}), propose: vi.fn().mockResolvedValue({}), confirm: vi.fn().mockResolvedValue({}), complete: vi.fn().mockResolvedValue({}), checkout: vi.fn().mockResolvedValue({ url: 'https://checkout.invalid/session' }), getHistoricalPackage: vi.fn() } as any;
}
async function mount(node: React.ReactNode) { let view!: ReactTestRenderer; await act(async () => { view = create(node); }); mounted.push(view); return view; }
const text = (view: ReactTestRenderer) => JSON.stringify(view.toJSON());
const nodeText = (node: any): string => typeof node === 'string' ? node : (node.children ?? []).map(nodeText).join('');
const button = (view: ReactTestRenderer, label: string) => view.root.findAllByType('button').find(node => nodeText(node).includes(label))!;
async function click(view: ReactTestRenderer, label: string) { await act(async () => { button(view, label).props.onClick(); }); }
async function check(view: ReactTestRenderer, label: string, value = true) { await act(async () => view.root.findByProps({ 'aria-label': label }).props.onChange({ target: { checked: value, value } })); }

beforeEach(() => {
  vi.clearAllMocks();
  mocks.utils = { bookingWorkflow: { invalidate: mocks.invalidate, getPackage: { fetch: vi.fn() } }, booking: { getById: { invalidate: mocks.invalidate } }, payment: { invalidate: mocks.invalidate } };
  mocks.snapshotQuery = { data: snapshot(), isLoading: false, isFetching: false, error: null, refetch: vi.fn().mockResolvedValue({}) };
  mocks.packageQuery = { data: presentation(), isLoading: false, isFetching: false, error: null, refetch: vi.fn().mockResolvedValue({}) };
  for (const name of ['approvePackage', 'signPackage', 'proposePackage', 'confirm', 'complete', 'createCheckout']) mocks.mutations[name] = { mutateAsync: vi.fn().mockResolvedValue({}), isPending: false };
  (globalThis as any).window = { location: { assign: mocks.assign }, print: vi.fn() };
});
afterEach(async () => { await act(async () => { mounted.forEach(view => view.unmount()); mounted = []; }); });

describe('mounted shared workflow checklist', () => {
  it('shows loading with disabled confirmation; no invented ready state', async () => {
    const view = await mount(<BookingWorkflowChecklist isLoading onRetry={vi.fn()} onConfirm={vi.fn()} onComplete={vi.fn()} />);
    expect(text(view)).toContain('Loading booking requirements'); expect(button(view, 'Confirm booking').props.disabled).toBe(true);
  });
  it('shows fetch error, disables confirmation and performs actual retry', async () => {
    const retry = vi.fn(); const view = await mount(<BookingWorkflowChecklist snapshot={snapshot()} error={{ message: 'network' }} onRetry={retry} onConfirm={vi.fn()} onComplete={vi.fn()} />);
    expect(button(view, 'Confirm booking').props.disabled).toBe(true); await click(view, 'Retry requirements'); expect(retry).toHaveBeenCalledOnce();
  });
  it('keeps markerless legacy visible without managed consent inference', async () => {
    const s = { ...snapshot(), mode: 'legacy_unmanaged' as const, requirements: [], nextActions: [] }; const view = await mount(<BookingWorkflowChecklist snapshot={s} onRetry={vi.fn()} onConfirm={vi.fn()} onComplete={vi.fn()} />);
    expect(text(view)).toContain('Existing booking — legacy confirmation rules'); expect(view.root.findAllByType('button')).toHaveLength(0);
  });
  it('renders all server requirements with party ownership, not payment progress', async () => {
    const s = snapshot(); const view = await mount(<BookingWorkflowChecklist snapshot={s} onRetry={vi.fn()} onConfirm={vi.fn()} onComplete={vi.fn()} />);
    expect(view.root.findAllByType('li')).toHaveLength(s.requirements.length); expect(text(view)).toContain('Not required'); expect(text(view)).toContain('Booker (venue or client)'); expect(text(view)).not.toContain('%');
  });
  it('only enables confirmation for owner server next action even if readiness flag is true', async () => {
    const s = { ...snapshot(), canConfirm: true, nextActions: [row('confirmation', 'artist', 'confirm_booking')] }; const confirm = vi.fn(); const view = await mount(<BookingWorkflowChecklist snapshot={s} onRetry={vi.fn()} onConfirm={confirm} onComplete={vi.fn()} />);
    expect(button(view, 'Confirm booking').props.disabled).toBe(true);
    await act(async () => view.update(<BookingWorkflowChecklist snapshot={{ ...s, viewerParty: 'artist' }} onRetry={vi.fn()} onConfirm={confirm} onComplete={vi.fn()} />));
    expect(button(view, 'Confirm booking').props.disabled).toBe(false); expect(confirm).not.toHaveBeenCalled(); await click(view, 'Confirm booking'); expect(confirm).toHaveBeenCalledOnce();
  });
});

describe('mounted template-free agreement', () => {
  it('supports no rider template, requires current review and distinct explicit approval', async () => {
    const w = controller(); const view = await mount(<BookingAgreementSigning workflow={w} viewerUserId={7} />);
    expect(text(view)).toContain('No rider template is required'); expect(button(view, 'Approve current package').props.disabled).toBe(true);
    await click(view, 'Review current package'); expect(text(view)).toContain('Frozen basic engagement terms'); await check(view, 'Approve package policy consent');
    expect(button(view, 'Approve current package').props.disabled).toBe(false); await click(view, 'Approve current package'); expect(w.approve).toHaveBeenCalledOnce(); expect(w.sign).not.toHaveBeenCalled();
  });
  it('requires name, terms and authority and sends typed signature only after approvals', async () => {
    const s = snapshot(); s.nextActions = [row('signature.booker', 'booker', 'sign_package')]; const w = controller(s); const view = await mount(<BookingAgreementSigning workflow={w} viewerUserId={7} />);
    await click(view, 'Review current package'); await act(async () => view.root.findByProps({ 'aria-label': 'Full legal name' }).props.onChange({ target: { value: 'Legal Person' } }));
    await check(view, 'Signature terms consent'); expect(button(view, 'Sign current package').props.disabled).toBe(true); await check(view, 'Signature authority consent'); await click(view, 'Sign current package');
    expect(w.sign).toHaveBeenCalledWith({ signerName: 'Legal Person', signatureType: 'typed', signatureData: 'Legal Person', explicitTermsConsent: true, explicitAuthorityConsent: true });
  });
  it('resets name, both signature consents, approval and review on version change', async () => {
    const s = snapshot(); s.nextActions = [row('signature.booker', 'booker', 'sign_package')]; const w = controller(s); const view = await mount(<BookingAgreementSigning workflow={w} viewerUserId={7} />);
    await click(view, 'Review current package'); await act(async () => view.root.findByProps({ 'aria-label': 'Full legal name' }).props.onChange({ target: { value: 'Old Signature' } })); await check(view, 'Signature terms consent'); await check(view, 'Signature authority consent');
    const next = { ...s, candidate: { ...s.candidate!, versionId: 13, hash: 'c'.repeat(64) } }; const updated = controller(next); await act(async () => view.update(<BookingAgreementSigning workflow={updated} viewerUserId={7} />));
    expect(view.root.findByProps({ 'aria-label': 'Full legal name' }).props.value).toBe(''); expect(view.root.findByProps({ 'aria-label': 'Signature terms consent' }).props.checked).toBe(false); expect(view.root.findByProps({ 'aria-label': 'Signature authority consent' }).props.checked).toBe(false); expect(button(view, 'Sign current package').props.disabled).toBe(true);
  });
  it('denies outsider and never derives current signature from history/certificate', async () => {
    const w = controller(); const view = await mount(<BookingAgreementSigning workflow={w} viewerUserId={7} />);
    expect(text(view)).toContain('historical, not current consent'); expect(text(view)).toContain('Not recorded');
    await act(async () => view.update(<BookingAgreementSigning workflow={controller(snapshot(null))} viewerUserId={8} />));
    expect(text(view)).toContain('not authorized'); expect(text(view)).not.toContain('Frozen basic engagement terms'); expect(view.root.findAllByType('input')).toHaveLength(0);
  });
  it('does not duplicate approval while promise is pending and resets consent after stale rejection', async () => {
    let reject!: (error: unknown) => void; const w = controller(); (w.approve as any).mockImplementation(() => new Promise((_, fail) => reject = fail)); const view = await mount(<BookingAgreementSigning workflow={w} viewerUserId={7} />);
    await click(view, 'Review current package'); await check(view, 'Approve package policy consent'); await act(async () => { button(view, 'Approve current package').props.onClick(); button(view, 'Approve current package').props.onClick(); }); expect(w.approve).toHaveBeenCalledOnce();
    await act(async () => reject({ message: 'STALE_VERSION', data: { httpStatus: 409 } })); expect(button(view, 'Approve current package').props.disabled).toBe(true); expect(view.root.findByProps({ 'aria-label': 'Approve package policy consent' }).props.checked).toBe(false);
  });
  it('proposes explicit zero total, no-deposit and zero percentage without old consent reuse', async () => {
    const w = controller(); const view = await mount(<BookingAgreementSigning workflow={w} viewerUserId={7} />); await click(view, 'Propose new terms version');
    await act(async () => view.root.findByProps({ 'aria-label': 'Proposal payment terms' }).props.onChange({ target: { value: 'door_split' } }));
    await act(async () => view.root.findByProps({ 'aria-label': 'Proposal reason' }).props.onChange({ target: { value: 'Zero fee engagement' } })); await click(view, 'Save proposed package version');
    expect(w.propose).toHaveBeenCalledWith({ totalFee: '0.00', depositAmount: '0', paymentTermsType: 'door_split', doorSplitArtistPercent: 0, guaranteeAmount: null }, 'Zero fee engagement');
  });
  it('keeps confirmed package read-only without fake amendment controls', async () => {
    const w = controller({ ...snapshot(), bookingStatus: 'confirmed' }); const view = await mount(<BookingAgreementSigning workflow={w} viewerUserId={7} />); expect(text(view)).toContain('read-only'); expect(view.root.findAllByType('input')).toHaveLength(0); expect(text(view)).not.toContain('Propose new terms version');
  });
});

describe('mounted managed payment', () => {
  it('respects explicit zero/no-deposit instead of a fifty-percent fallback', async () => {
    const view = await mount(<PaymentSection bookingId={42} isVenue totalFee={1000} depositAmount={0} workflow={controller()} />);
    expect(text(view)).toContain('No deposit required'); expect(text(view)).toContain('$0.00'); expect(text(view)).not.toContain('50%'); expect(text(view)).not.toContain('Pay agreed deposit'); expect(text(view)).not.toContain('Set Agreed Fee');
  });
  it.each(['door_split','guarantee_vs_percentage'])('shows saved %s compensation without falsely requiring a fixed fee', async type => {
    const w=controller();w.packageQuery.data.packageData.financial={...w.packageQuery.data.packageData.financial,type,totalMinor:null,artistPercent:50};
    const view=await mount(<PaymentSection bookingId={42} isVenue workflow={w} />);
    expect(text(view)).toContain('Percentage-based compensation is saved');expect(text(view)).toContain('final checkout is unavailable');
    expect(text(view)).not.toContain('Propose explicit financial terms');expect(text(view)).not.toContain('Pay remaining agreed balance');
  });
  it('allows booker deposit checkout while pending only on server action; same-tab redirect', async () => {
    const w = controller(); w.snapshot!.nextActions = [row('deposit.received', 'booker', 'pay_deposit')]; w.packageQuery.data.packageData.policy.deposit = { amountMinor: 2500, requiredBeforeConfirmation: true }; const view = await mount(<PaymentSection bookingId={42} isVenue={false} bookingStatus="pending" workflow={w} />);
    await click(view, 'Pay agreed deposit'); expect(w.checkout).toHaveBeenCalledWith('deposit'); expect(mocks.assign).toHaveBeenCalledWith('https://checkout.invalid/session');
  });
  it('blocks duplicate pending payment, artist payment, unknown payment and cancelled paid checkmarks', async () => {
    const w = controller(); w.snapshot!.nextActions = [row('deposit.received', 'booker', 'pay_deposit')]; w.packageQuery.data.packageData.policy.deposit = { amountMinor: 100, requiredBeforeConfirmation: true }; (w.checkout as any).mockReturnValue(new Promise(() => {})); const view = await mount(<PaymentSection bookingId={42} isVenue workflow={w} />);
    await act(async () => { button(view, 'Pay agreed deposit').props.onClick(); button(view, 'Pay agreed deposit').props.onClick(); }); expect(w.checkout).toHaveBeenCalledOnce();
    await act(async () => view.update(<PaymentSection bookingId={42} isVenue workflow={controller(snapshot('artist'))} />)); expect(text(view)).not.toContain('Pay agreed deposit');
    const cancelled = controller({ ...snapshot(), bookingStatus: 'cancelled', payment: { ...snapshot().payment, status: 'refunded' } }); await act(async () => view.update(<PaymentSection bookingId={42} isVenue workflow={cancelled} />)); expect(text(view)).toContain('refunded'); expect(text(view)).not.toContain('Deposit Paid');
  });
});

describe('mounted workflow hook exact-version transport', () => {
  let latest: BookingWorkflowController;
  function Harness({ viewer = 7 }: { viewer?: number }) { latest = useBookingWorkflow(42, viewer); return <div>{latest.snapshot?.viewerParty ?? 'unknown'}</div>; }
  it('sends full CAS payload with request ID generated at click and distinct approval consent', async () => {
    await mount(<Harness />); expect(mocks.mutations.approvePackage.mutateAsync).not.toHaveBeenCalled(); await act(async () => { await latest.approve(); });
    expect(mocks.mutations.approvePackage.mutateAsync).toHaveBeenCalledWith({ bookingId: 42, expectedRevision: 5, versionId: 12, expectedHash: hash, requestId: expect.stringMatching(/^[a-f0-9-]{36}$/), explicitPolicyConsent: true }); expect(mocks.invalidate).toHaveBeenCalled();
  });
  it('prevents duplicate transport and refetches on 409 without automatic consent retry', async () => {
    let reject!: (error: unknown) => void; mocks.mutations.signPackage.mutateAsync.mockReturnValue(new Promise((_, fail) => reject = fail)); await mount(<Harness />); let first!: Promise<unknown>;
    await act(async () => { first = latest.sign({ signerName: 'Name', signatureData: 'Name', signatureType: 'typed', explicitTermsConsent: true, explicitAuthorityConsent: true }).catch(() => {}); void latest.sign({ signerName: 'Name', signatureData: 'Name', signatureType: 'typed', explicitTermsConsent: true, explicitAuthorityConsent: true }); });
    expect(mocks.mutations.signPackage.mutateAsync).toHaveBeenCalledOnce(); await act(async () => { reject({ message: 'STALE_VERSION', data: { httpStatus: 409 } }); await first; }); expect(mocks.snapshotQuery.refetch).toHaveBeenCalledOnce(); expect(mocks.mutations.signPackage.mutateAsync).toHaveBeenCalledOnce();
  });
  it('clears private queries on viewer identity change and errors do not expose stale snapshot', async () => {
    const view = await mount(<Harness />); await act(async () => view.update(<Harness viewer={8} />)); expect(mocks.cancel).toHaveBeenCalled(); expect(mocks.remove).toHaveBeenCalled();
    mocks.snapshotQuery.error = { message: 'FORBIDDEN' }; await act(async () => view.update(<Harness viewer={8} />)); expect(text(view)).toContain('unknown'); expect(latest.snapshot).toBeUndefined();
  });
  it('rejects unmanaged or outsider exact commands', () => { expect(() => exactVersionCommand(snapshot(null))).toThrow(); expect(() => exactVersionCommand({ ...snapshot(), mode: 'legacy_unmanaged' })).toThrow(); });
});
