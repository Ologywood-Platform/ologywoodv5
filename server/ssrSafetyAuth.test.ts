import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({
  privacy: { locked: false, viewerId: 7 as number | null },
  query: { data: { id: 7, name: 'Public fixture viewer' } as any, isLoading: false, isError: false, error: null as any, refetch: vi.fn() },
  mutation: { isPending: false, error: null as any, mutateAsync: vi.fn() },
  utils: { auth: { me: { setData: vi.fn(), invalidate: vi.fn() } } },
  client: {}, clear: vi.fn(), audio: vi.fn(),
}));
vi.mock('../client/src/lib/trpc', () => ({ trpc: {
  useUtils: () => fixture.utils,
  auth: { me: { useQuery: () => fixture.query }, logout: { useMutation: () => fixture.mutation } },
} }));
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => fixture.client }));
vi.mock('../client/src/lib/messaging/privacy', () => ({ usePrivacySession: () => fixture.privacy, clearPrivateSession: (...args: unknown[]) => fixture.clear(...args) }));
vi.mock('../client/src/lib/audioSession', () => ({ requestAudioCleanup: () => fixture.audio() }));
import { useAuth } from '../client/src/_core/hooks/useAuth';
let root: ReactTestRenderer | undefined;
let auth: ReturnType<typeof useAuth>;
let set: ReturnType<typeof vi.fn>, remove: ReturnType<typeof vi.fn>;
function Probe() {
  auth = useAuth();
  return createElement('span', null, `${auth.user?.id ?? 'anonymous'}:${auth.isAuthenticated}`);
}
beforeEach(() => {
  vi.clearAllMocks();
  fixture.privacy = { locked: false, viewerId: 7 };
  fixture.query.data = { id: 7, name: 'Public fixture viewer' };
  fixture.query.isLoading = false; fixture.query.isError = false; fixture.query.error = null;
  fixture.mutation.isPending = false; fixture.mutation.error = null;
  fixture.mutation.mutateAsync.mockResolvedValue(undefined);
  set = vi.fn(); remove = vi.fn();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount()); root = undefined;
  vi.unstubAllGlobals();
});
describe('useAuth SSR and private-session persistence', () => {
  it('does not access localStorage during server render or equivalent first render', () => {
    vi.stubGlobal('localStorage', undefined);
    const server = renderToStaticMarkup(createElement(Probe));
    vi.stubGlobal('localStorage', { setItem: set, removeItem: remove });
    expect(renderToStaticMarkup(createElement(Probe))).toBe(server);
    expect(set).not.toHaveBeenCalled(); expect(remove).not.toHaveBeenCalled();
  });
  it('persists only the privacy-approved viewer after mount and clears on lock/mismatch', async () => {
    vi.stubGlobal('localStorage', { setItem: set, removeItem: remove });
    await act(async () => { root = create(createElement(Probe)); });
    expect(set).toHaveBeenCalledWith('manus-runtime-user-info', JSON.stringify(fixture.query.data));
    set.mockClear();
    fixture.privacy = { locked: true, viewerId: 7 };
    await act(async () => root!.update(createElement(Probe)));
    expect(auth.user).toBeNull(); expect(auth.isAuthenticated).toBe(false);
    expect(remove).toHaveBeenCalledWith('manus-runtime-user-info'); expect(set).not.toHaveBeenCalled();
    fixture.privacy = { locked: false, viewerId: 8 };
    await act(async () => root!.update(createElement(Probe)));
    expect(auth.user).toBeNull(); expect(set).not.toHaveBeenCalled();
    fixture.query.data = { id: 8 };
    await act(async () => root!.update(createElement(Probe)));
    expect(auth.user?.id).toBe(8);
    expect(set).toHaveBeenCalledWith('manus-runtime-user-info', '{"id":8}');
  });
  it('keeps logout private-cache purge before mutation and again in finally', async () => {
    vi.stubGlobal('localStorage', { setItem: set, removeItem: remove });
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => { await auth.logout(); });
    expect(fixture.clear).toHaveBeenCalledTimes(2);
    expect(fixture.clear.mock.invocationCallOrder[0]).toBeLessThan(fixture.mutation.mutateAsync.mock.invocationCallOrder[0]);
    expect(fixture.audio).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledWith('manus-runtime-user-info');
    expect(fixture.utils.auth.me.setData).toHaveBeenCalledWith(undefined, null);
    expect(fixture.utils.auth.me.invalidate).toHaveBeenCalled();
  });
  it('continues exposing query loading/errors when storage is blocked', async () => {
    fixture.query.error = new Error('controlled network error'); fixture.query.isLoading = true;
    vi.stubGlobal('localStorage', { setItem: () => { throw Error('denied'); }, removeItem: () => { throw Error('denied'); } });
    await act(async () => { root = create(createElement(Probe)); });
    expect(auth.loading).toBe(true); expect(auth.error).toBe(fixture.query.error);
  });
});
