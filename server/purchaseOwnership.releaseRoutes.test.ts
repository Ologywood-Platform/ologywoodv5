import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ byId: vi.fn(), bySession: vi.fn(), bySessionRelease: vi.fn(), list: vi.fn(),
  delivery: vi.fn(), hide: vi.fn(), restore: vi.fn(), increment: vi.fn(), authenticate: vi.fn(), storage: vi.fn(),
  retrieve: vi.fn(), commit: vi.fn(), release: vi.fn(), email: vi.fn(), capture: vi.fn() }));
vi.mock('./db', () => ({ getPurchaseById: m.byId, getPurchaseBySessionId: m.bySession,
  getPurchaseBySessionIdWithRelease: m.bySessionRelease, getUserPurchases: m.list,
  getReleaseDeliveryById: m.delivery, hidePurchaseFromLibrary: m.hide, restorePurchaseToLibrary: m.restore,
  incrementDownloadCount: m.increment, getReleaseById: m.release }));
vi.mock('./storage', () => ({ storageGet: m.storage }));
vi.mock('./email', () => ({ sendEmail: m.email }));
vi.mock('./_core/sdk', () => ({ sdk: { authenticateRequest: m.authenticate } }));
vi.mock('./_core/logger', () => ({ logger: { trpcCall: vi.fn(), trpcError: vi.fn() } }));
vi.mock('./services/pricingTierService', () => ({ hasFeatureAccess: vi.fn(), canCreateRelease: vi.fn(), getUserSubscription: vi.fn(), PRICING_TIERS: {} }));
vi.mock('./services/artistUpdateService', () => ({ sendArtistUpdate: vi.fn() }));
vi.mock('./services/stripeWebhookMode', () => ({ getDefaultStripeApiKey: () => 'sk_test_fixture',
  getStripeClientForWebhookMode: () => ({ checkout: { sessions: { retrieve: m.retrieve } } }) }));
vi.mock('./services/releasePurchaseFulfillmentService', () => ({ commitReleasePurchase: m.commit }));
vi.mock('./services/purchaseFulfillmentSafety', () => ({ captureCheckoutFanEmailBestEffort: m.capture }));
import { releaseRouter } from './routers/release';
import downloadRouter from './routes/releaseDownload';

const token = 'cs_test_privatefixture';
const guest = { id: 22, releaseId: 3, buyerUserId: null, buyerEmail: 'reader@example.test',
  stripeCheckoutSessionId: token, downloadCount: 0, maxDownloads: 5, purchasedAt: new Date('2026-01-01'),
  amountPaidCents: 200, release: { id: 3, title: 'Fixture track', audioFileKey: 'private/fixture.mp3' } };
const user = { id: 7, email: 'reader@example.test', emailVerified: false, role: 'user' };
const caller = (principal: any = user) => releaseRouter.createCaller({ user: principal, req: { headers: {} }, res: {} } as any);
const actions = ['getStreamUrl', 'hideFromLibrary', 'restoreToLibrary'] as const;
async function download(sessionToken?: unknown) {
  const route = (downloadRouter as any).stack.find((layer: any) => layer.route?.path === '/:purchaseId').route.stack[0].handle;
  const response: any = { status: vi.fn(), json: vi.fn() }; response.status.mockReturnValue(response);
  await route({ params: { purchaseId: '22' }, query: sessionToken === undefined ? {} : { session_id: sessionToken }, headers: {} }, response);
  return response;
}
beforeEach(() => {
  vi.resetAllMocks();
  m.byId.mockResolvedValue({ ...guest }); m.bySession.mockResolvedValue({ ...guest }); m.bySessionRelease.mockResolvedValue({ ...guest });
  m.list.mockResolvedValue([]); m.authenticate.mockResolvedValue(user);
  m.delivery.mockResolvedValue({ audioFileKey: 'private/fixture.mp3', title: 'Fixture track', fileFormat: 'mp3' });
  m.storage.mockResolvedValue({ url: 'https://storage.example.test/fixture' });
});

describe('actual release router ownership boundaries', () => {
  it.each(actions)('rejects unverified guest-email %s before media or library writes', async action => {
    await expect(caller()[action]({ purchaseId: 22 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(m.storage).not.toHaveBeenCalled(); expect(m.hide).not.toHaveBeenCalled(); expect(m.restore).not.toHaveBeenCalled();
  });
  it.each(actions)('allows verified matching guest-email %s without claiming a buyer ID', async action => {
    await expect(caller({ ...user, emailVerified: true })[action]({ purchaseId: 22 })).resolves.toBeDefined();
    if (action === 'getStreamUrl') expect(m.storage).toHaveBeenCalledWith('private/fixture.mp3');
    if (action === 'hideFromLibrary') expect(m.hide).toHaveBeenCalledWith(22);
    if (action === 'restoreToLibrary') expect(m.restore).toHaveBeenCalledWith(22);
    expect(m.commit).not.toHaveBeenCalled();
  });
  it.each(actions)('rejects another buyer ID despite verified matching email for %s', async action => {
    m.byId.mockResolvedValue({ ...guest, buyerUserId: 8 });
    await expect(caller({ ...user, emailVerified: true })[action]({ purchaseId: 22 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(m.storage).not.toHaveBeenCalled(); expect(m.hide).not.toHaveBeenCalled(); expect(m.restore).not.toHaveBeenCalled();
  });
  it.each(actions)('preserves immutable buyer ID with changed unverified mailbox for %s', async action => {
    m.byId.mockResolvedValue({ ...guest, buyerUserId: 7, buyerEmail: 'old@example.test' });
    await expect(caller({ ...user, email: 'changed@example.test' })[action]({ purchaseId: 22 })).resolves.toBeDefined();
  });
  it.each(['myPurchases', 'myLibrary'] as const)('passes current verification to repository for %s', async action => {
    await caller()[action]();
    expect(m.list).toHaveBeenLastCalledWith(7, 'reader@example.test', false);
    await caller({ ...user, emailVerified: true })[action]();
    expect(m.list).toHaveBeenLastCalledWith(7, 'reader@example.test', true);
  });
  it.each(actions)('requires authentication for %s', async action => {
    await expect(caller(null)[action]({ purchaseId: 22 })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(m.byId).not.toHaveBeenCalled();
  });
  it('does not disclose bound receipts through purchaseBySession even with matching verified email', async () => {
    m.bySessionRelease.mockResolvedValue({ ...guest, buyerUserId: 8 });
    expect(await caller({ ...user, emailVerified: true }).purchaseBySession({ sessionId: token })).toBeNull();
    expect(m.storage).not.toHaveBeenCalled();
  });
  it('preserves exact guest session capability anonymously and under an unrelated login', async () => {
    for (const principal of [null, { ...user, email: 'unrelated@example.test' }]) {
      expect(await caller(principal).purchaseBySession({ sessionId: token })).toMatchObject({ id: 22, isGuestPurchase: true });
    }
  });
  it('does not accept a mismatched guest session returned by persistence', async () => {
    m.bySessionRelease.mockResolvedValue({ ...guest, stripeCheckoutSessionId: 'cs_test_otherfixture' });
    expect(await caller().purchaseBySession({ sessionId: token })).toBeNull();
  });
  it('does not disclose an existing account receipt via verifyPurchase on matching email', async () => {
    m.bySession.mockResolvedValue({ ...guest, buyerUserId: 8 });
    expect(await caller({ ...user, emailVerified: true }).verifyPurchase({ sessionId: token })).toEqual({ status: 'not_found', purchaseId: null });
    expect(m.retrieve).not.toHaveBeenCalled(); expect(m.commit).not.toHaveBeenCalled();
  });
  it('preserves immutable owner verifyPurchase and purchaseBySession without mailbox verification', async () => {
    const receipt = { ...guest, buyerUserId: 7, buyerEmail: 'old@example.test' };
    m.bySession.mockResolvedValue(receipt); m.bySessionRelease.mockResolvedValue(receipt);
    expect(await caller().verifyPurchase({ sessionId: token })).toEqual({ status: 'already_exists', purchaseId: 22 });
    expect(await caller().purchaseBySession({ sessionId: token })).toMatchObject({ id: 22, isGuestPurchase: false });
  });
  it.each(['double-check', 'commit-race'])('rechecks immutable ownership at %s fulfillment race', async point => {
    const bound = { ...guest, buyerUserId: 8 };
    m.bySession.mockResolvedValueOnce(null).mockResolvedValueOnce(point === 'double-check' ? bound : null);
    m.retrieve.mockResolvedValue({ id: token, mode: 'payment', payment_status: 'paid', payment_intent: 'pi_fixture',
      amount_total: 200, currency: 'usd', metadata: { type: 'release_purchase', releaseId: '3', artistId: '4' } });
    m.release.mockResolvedValue({ id: 3, artistId: 4, status: 'published', priceInCents: 200, currency: 'usd' });
    m.commit.mockResolvedValue({ created: false, purchase: bound });
    expect(await caller({ ...user, emailVerified: true }).verifyPurchase({ sessionId: token })).toEqual({ status: 'not_found', purchaseId: null });
    expect(m.email).not.toHaveBeenCalled(); expect(m.capture).not.toHaveBeenCalled();
  });
});

describe('actual REST music download ownership boundaries', () => {
  it('rejects unverified guest-email access before storage or counter write', async () => {
    expect((await download()).status).toHaveBeenCalledWith(403);
    expect(m.storage).not.toHaveBeenCalled(); expect(m.increment).not.toHaveBeenCalled();
  });
  it('allows verified unbound mailbox fallback', async () => {
    m.authenticate.mockResolvedValue({ ...user, emailVerified: true });
    expect((await download()).json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
    expect(m.increment).toHaveBeenCalledWith(22);
  });
  it('preserves the immutable owner with an unverified changed mailbox', async () => {
    m.byId.mockResolvedValue({ ...guest, buyerUserId: 7, buyerEmail: 'old@example.test' });
    expect((await download()).json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  });
  it('never lets verified email or checkout session override another bound buyer', async () => {
    m.byId.mockResolvedValue({ ...guest, buyerUserId: 8 }); m.authenticate.mockResolvedValue({ ...user, emailVerified: true });
    expect((await download(token)).status).toHaveBeenCalledWith(403);
    expect(m.storage).not.toHaveBeenCalled(); expect(m.increment).not.toHaveBeenCalled();
  });
  it.each([undefined, 'cs_test_wrongfixture', ['cs_test_privatefixture']])('rejects invalid or absent guest capability %s', async sessionToken => {
    m.authenticate.mockRejectedValue(new Error('unauthenticated'));
    expect((await download(sessionToken)).status).toHaveBeenCalledWith(403);
    expect(m.storage).not.toHaveBeenCalled();
  });
  it('preserves anonymous genuine guest capability access', async () => {
    m.authenticate.mockRejectedValue(new Error('unauthenticated'));
    expect((await download(token)).json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
  });
});
