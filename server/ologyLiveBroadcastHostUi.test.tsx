import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({
  experiences: [] as any[], invalidate: vi.fn(),
  mark: { mutate: vi.fn(), reset: vi.fn(), isPending: false, error: null as any },
  markOptions: null as any,
  toggle: vi.fn(),
}));
vi.mock('../client/src/lib/trpc', () => ({ trpc: {
  useUtils: () => ({ ologyLive: { invalidate: f.invalidate, getMyExperiences: { invalidate: f.invalidate }, getMyBookingsAsTalent: { invalidate: f.invalidate } } }),
  ologyLive: {
    getMyExperiences: { useQuery: () => ({ data: f.experiences, isLoading: false }) },
    getMyBookingsAsTalent: { useQuery: () => ({ data: [], isError: false }) },
    markBroadcastEnded: { useMutation: (options: any) => { f.markOptions = options; return f.mark; } },
    createExperience: { useMutation: () => ({ mutate: vi.fn() }) },
    updateExperience: { useMutation: () => ({ mutate: vi.fn() }) },
    toggleActive: { useMutation: () => ({ mutate: f.toggle }) },
    deleteExperience: { useMutation: () => ({ mutate: vi.fn() }) },
    confirmBooking: { useMutation: () => ({ mutate: vi.fn() }) },
  },
} }));
vi.mock('../client/src/components/SiteHeader', () => ({ SiteHeader: () => null }));
// Isolate only portal/focus transport; exercise actual dashboard and dialog state/controls.
vi.mock('../client/src/components/ui/dialog', () => {
  const Shell = ({ children }: any) => <div>{children}</div>;
  return { Dialog: Shell, DialogContent: Shell, DialogHeader: Shell, DialogFooter: Shell, DialogTitle: Shell, DialogDescription: Shell };
});
import Dashboard from '../client/src/pages/OlogyLiveDashboard';

const fixture = {
  id: 1, talentId: 7, title: 'Host broadcast', description: 'A free listening party', duration: 15,
  price: '0.00', capacityType: 'broadcast', maxAttendees: 100, platform: 'youtube_live',
  platformLink: 'https://youtube.com/live/AKT2wQMpC7c', linkSentAfterBooking: false,
  isActive: true, category: 'music', tags: [], broadcastEndedAt: null, broadcastReplayEnabled: false,
};
let root: ReactTestRenderer | undefined;
const text = () => JSON.stringify(root!.toJSON());
const button = (label: string) => root!.root.findAllByType('button').find(n => JSON.stringify(n.children.map(c => typeof c === 'string' ? c : c.props.children)).includes(label))!;
async function mount() { await act(async () => { root = create(<Dashboard />); }); }
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  f.experiences = [{ ...fixture }]; f.invalidate.mockReset(); f.toggle.mockReset();
  f.mark = { mutate: vi.fn(), reset: vi.fn(), isPending: false, error: null };
});
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; vi.unstubAllGlobals(); });

describe('host-controlled broadcast ending', () => {
  it('opens confirmation without mutation and defaults public replay off', async () => {
    await mount(); await act(async () => button('Mark broadcast ended').props.onClick());
    expect(f.mark.mutate).not.toHaveBeenCalled();
    expect(text()).toContain('End your stream on YouTube first');
    const checkbox = root!.root.findByProps({ type: 'checkbox' }); expect(checkbox.props.checked).toBe(false);
    await act(async () => button('Mark ended').props.onClick());
    expect(f.mark.mutate).toHaveBeenCalledWith({ id: 1, replayEnabled: false });
    expect(f.toggle).not.toHaveBeenCalled();
  });
  it('requires explicit checkbox selection to offer replay', async () => {
    await mount(); await act(async () => button('Mark broadcast ended').props.onClick());
    await act(async () => root!.root.findByProps({ type: 'checkbox' }).props.onChange({ target: { checked: true } }));
    await act(async () => button('Mark ended').props.onClick());
    expect(f.mark.mutate).toHaveBeenCalledWith({ id: 1, replayEnabled: true });
  });
  it('cancel closes the dialog without ending or pausing the event', async () => {
    await mount(); await act(async () => button('Mark broadcast ended').props.onClick());
    await act(async () => button('Cancel').props.onClick());
    expect(text()).not.toContain('Offer a public replay');
    expect(f.mark.mutate).not.toHaveBeenCalled(); expect(f.toggle).not.toHaveBeenCalled();
  });
  it('successful save closes the dialog and invalidates all Ology Live views', async () => {
    await mount(); await act(async () => button('Mark broadcast ended').props.onClick());
    await act(async () => f.markOptions.onSuccess());
    expect(text()).not.toContain('Offer a public replay'); expect(f.invalidate).toHaveBeenCalledTimes(1);
  });
  it('retains replay choice on a visible save error for retry', async () => {
    f.mark.error = { message: 'Could not save. Please retry.' };
    await mount(); await act(async () => button('Mark broadcast ended').props.onClick());
    await act(async () => root!.root.findByProps({ type: 'checkbox' }).props.onChange({ target: { checked: true } }));
    expect(root!.root.findByProps({ role: 'alert' }).children.join('')).toContain('Could not save');
    expect(root!.root.findByProps({ type: 'checkbox' }).props.checked).toBe(true);
    expect(button('Mark ended').props.disabled).toBe(false);
  });
  it('disables replay selection, save, and cancel while saving', async () => {
    f.mark.isPending = true; await mount(); await act(async () => button('Mark broadcast ended').props.onClick());
    expect(root!.root.findByProps({ type: 'checkbox' }).props.disabled).toBe(true);
    expect(button('Saving').props.disabled).toBe(true); expect(button('Cancel').props.disabled).toBe(true);
  });
  it('keeps ended and paused distinct and opens existing replay settings', async () => {
    f.experiences = [{ ...fixture, isActive: false, broadcastEndedAt: '2026-12-17T21:20:00Z', broadcastReplayEnabled: true }];
    await mount(); expect(text()).toContain('Ended'); expect(text()).toContain('Paused'); expect(text()).toContain('Activate');
    await act(async () => button('Replay settings').props.onClick());
    expect(root!.root.findByProps({ type: 'checkbox' }).props.checked).toBe(true);
    await act(async () => root!.root.findByProps({ type: 'checkbox' }).props.onChange({ target: { checked: false } }));
    await act(async () => button('Save replay settings').props.onClick());
    expect(f.mark.mutate).toHaveBeenCalledWith({ id: 1, replayEnabled: false }); expect(f.toggle).not.toHaveBeenCalled();
  });
  it.each([{ price: '29.00' }, { linkSentAfterBooking: true }, { capacityType: 'small_group' }, { platformLink: 'https://evil.test/video' }])('does not expose ending controls for ineligible offerings: %j', async patch => {
    f.experiences = [{ ...fixture, ...patch }]; await mount();
    expect(text()).not.toContain('Mark broadcast ended'); expect(text()).toContain('Pause');
    expect(f.mark.mutate).not.toHaveBeenCalled();
  });
});
