import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { createElement } from 'react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ count: 1, countError: false, loading: false, listError: false, items: [] as any[], mark: vi.fn(), all: vi.fn(), remove: vi.fn(), navigate: vi.fn(), retry: vi.fn(), options: {} as any }));
vi.mock('../client/src/lib/trpc', () => ({ trpc: {
  useUtils: () => ({ notifications: { unreadCount: { invalidate: vi.fn() }, list: { invalidate: vi.fn() } } }),
  notifications: {
    unreadCount: { useQuery: (_: unknown, options: any) => { f.options.count = options; return { data: f.count, isError: f.countError, refetch: f.retry }; } },
    list: { useQuery: (_: unknown, options: any) => { f.options.list = options; return { data: { items: f.items }, isPending: f.loading, isError: f.listError, refetch: f.retry }; } },
    markRead: { useMutation: () => ({ mutate: f.mark }) },
    markAllRead: { useMutation: () => ({ mutate: f.all, isPending: false }) },
    delete: { useMutation: () => ({ mutate: f.remove }) },
  },
} }));
vi.mock('wouter', () => ({ useLocation: () => ['/messages', f.navigate] }));
vi.mock('../client/src/hooks/useBrowserNotifications', () => ({ useNotificationWatcher: vi.fn() }));
import Bell from '../client/src/components/RealtimeNotifications';
let root: ReactTestRenderer;
const buttons = () => root.root.findAllByType('button');
const text = () => JSON.stringify(root.toJSON());
async function mount() { await act(async () => { root = create(createElement(Bell)); }); }
async function open() { await act(async () => { buttons()[0].props.onClick(); }); }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('document', new EventTarget());
  f.count = 1; f.countError = false; f.loading = false; f.listError = false; f.items = [];
  f.mark.mockReset(); f.all.mockReset(); f.remove.mockReset(); f.navigate.mockReset(); f.retry.mockReset();
});
afterEach(async () => { await act(async () => root?.unmount()); vi.unstubAllGlobals(); });
describe('mounted notification bell', () => {
  it('shows an accessible unread badge and foreground refresh policy', async () => {
    await mount();
    expect(buttons()[0].props['aria-label']).toBe('Notifications, 1 unread');
    expect(f.options.count.refetchInterval).toBe(15000);
    expect(f.options.count.refetchIntervalInBackground).toBe(false);
    expect(f.options.count.refetchOnWindowFocus).toBe('always');
    expect(f.options.list.enabled).toBe(false);
    await open(); expect(f.options.list.enabled).toBe(true);
    expect(buttons()[0].props['aria-expanded']).toBe(true);
  });
  it('caps only the visible count at 99+ while preserving the accessible count', async () => {
    f.count = 120; await mount(); expect(text()).toContain('99+');
    expect(buttons()[0].props['aria-label']).toContain('120 unread');
  });
  it('does not call an empty list success while loading or failed', async () => {
    f.loading = true; await mount(); await open();
    expect(text()).toContain('Loading notifications'); expect(text()).not.toContain('No notifications yet');
    f.loading = false; f.listError = true;
    await act(async () => root.update(createElement(Bell)));
    expect(text()).toContain('Could not load notifications'); expect(text()).not.toContain('No notifications yet');
    const retry = buttons().find(b => b.children.includes('Retry'))!;
    await act(async () => retry.props.onClick()); expect(f.retry).toHaveBeenCalled();
  });
  it('does not silently call a failed unread count zero notifications', async () => {
    f.countError = true; await mount();
    expect(buttons()[0].props['aria-label']).toContain('unable to check unread count');
    await open(); expect(text()).toContain('Unread count is temporarily unavailable');
  });
  it('opens a side-specific conversation and acknowledges only the notification', async () => {
    f.items = [{ id: 8, type: 'message', title: 'New message', message: 'Open your conversation', isRead: false, actionUrl: '/messages/thread/3?sideId=6', createdAt: new Date() }];
    await mount(); await open();
    const row = root.root.findAllByProps({ role: 'button' })[0];
    await act(async () => row.props.onClick());
    expect(f.mark).toHaveBeenCalledWith({ id: 8 });
    expect(f.navigate).toHaveBeenCalledWith('/messages/thread/3?sideId=6');
    expect(root.root.findAllByProps({ role: 'dialog' })).toHaveLength(0);
  });
  it('opening and closing never marks notifications or messages read', async () => {
    await mount(); await open();
    await act(async () => buttons().find(b => b.props['aria-label'] === 'Close notifications')!.props.onClick());
    expect(f.mark).not.toHaveBeenCalled(); expect(f.all).not.toHaveBeenCalled();
    expect(f.remove).not.toHaveBeenCalled();
  });
});
