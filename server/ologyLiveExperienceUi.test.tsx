import React, { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { Router, Route } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({
  experience: {} as any, slots: {} as any, queries: [] as any[],
  mutate: vi.fn(), onSuccess: undefined as any, onError: undefined as any,
}));
vi.mock('../client/src/lib/trpc', () => ({ trpc: { ologyLive: {
  getExperienceById: { useQuery: (input: any, options: any) => { f.queries.push({ input, options }); return f.experience; } },
  getAvailableSlots: { useQuery: (input: any, options: any) => { f.queries.push({ input, options }); return f.slots; } },
  bookExperience: { useMutation: (options: any) => {
    f.onSuccess = options.onSuccess; f.onError = options.onError;
    return { mutate: f.mutate, isPending: false };
  } },
} } }));
vi.mock('../client/src/components/SiteHeader', () => ({ SiteHeader: () => null }));
import OlogyLiveExperience from '../client/src/pages/OlogyLiveExperience';

const fixture = {
  id: 1, title: 'Fixture Live Experience', description: 'A live listening party.',
  duration: 60, price: '0.00', capacityType: 'small_group', maxAttendees: 10,
  platform: 'youtube', platformLink: null, linkSentAfterBooking: true,
  category: 'music', tags: ['Soul', 'Live'], isActive: true,
};
let root: ReactTestRenderer | undefined;
let location: ReturnType<typeof memoryLocation>;
const text = () => JSON.stringify(root!.toJSON());
const button = (label: string) => root!.root.findAllByType('button').find(n =>
  JSON.stringify(n.children.map(c => typeof c === 'string' ? c : c.props.children)).includes(label))!;
async function mount(path = '/ology-live/1') {
  location = memoryLocation({ path, record: true });
  await act(async () => {
    root = create(createElement(Router, { hook: location.hook },
      createElement(Route, { path: '/ology-live/:id', component: OlogyLiveExperience })));
  });
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  f.experience = { data: { ...fixture }, isLoading: false, isError: false, error: null, refetch: vi.fn() };
  f.slots = { data: [{ id: 2, startTime: '2030-01-01T20:00:00Z', endTime: '2030-01-01T21:00:00Z', scheduleTimezone: 'UTC', spotsTotal: 10, spotsTaken: 0 }], isLoading: false, isError: false, refetch: vi.fn() };
  f.queries = []; f.mutate.mockReset();
});
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; vi.unstubAllGlobals(); });

describe('Ology Live detail in the real application router', () => {
  it('opens the profile-linked numeric route and requests the correct experience', async () => {
    await mount();
    expect(text()).toContain(fixture.title);
    expect(f.queries[0]).toMatchObject({ input: { id: 1 }, options: { enabled: true } });
    expect(button('Book Free Session').props.disabled).toBe(true);
  });
  it('navigates back using the application router without a second router provider', async () => {
    await mount();
    await act(async () => button('Back to Ology Live').props.onClick());
    expect(location.history?.at(-1)).toBe('/ology-live');
    expect(root!.toJSON()).toBeNull();
  });
  it.each(['0', '-1', '1abc', 'no-event', '9007199254740992'])('rejects invalid ID %s without enabling event or slot queries', async id => {
    await mount(`/ology-live/${id}`);
    expect(text()).toContain('Experience not found');
    expect(f.queries.every(q => q.options.enabled === false)).toBe(true);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it('renders loading and missing-experience states inside the same router', async () => {
    f.experience = { ...f.experience, data: undefined, isLoading: true };
    await mount(); expect(text()).toContain('Loading experience');
    f.experience = { ...f.experience, isLoading: false };
    await act(async () => root!.update(createElement(Router, { hook: location.hook }, createElement(Route, { path: '/ology-live/:id', component: OlogyLiveExperience }))));
    expect(text()).toContain('Experience not found');
  });
  it('preserves time-slot selection, notes and the existing booking payload', async () => {
    await mount();
    const slot = root!.root.findAllByType('button').find(n => n.props.className?.includes('border-2'))!;
    await act(async () => slot.props.onClick());
    await act(async () => root!.root.findByType('textarea').props.onChange({ target: { value: 'Please play soul music.' } }));
    expect(button('Book Free Session').props.disabled).toBe(false);
    await act(async () => button('Book Free Session').props.onClick());
    expect(f.mutate).toHaveBeenCalledTimes(1);
    expect(f.mutate).toHaveBeenCalledWith({ experienceId: 1, slotId: 2, notes: 'Please play soul music.' });
    await act(async () => f.onSuccess({ checkoutUrl: null }));
    expect(text()).toContain('Booking Confirmed!');
  });
});
