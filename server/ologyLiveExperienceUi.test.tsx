import React from 'react';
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
    root = create(<Router hook={location.hook}><Route path="/ology-live/:id" component={OlogyLiveExperience} /></Router>);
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
    await act(async () => root!.update(<Router hook={location.hook}><Route path="/ology-live/:id" component={OlogyLiveExperience} /></Router>));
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

const publicBroadcast = {
  ...fixture, capacityType: 'broadcast', platform: 'youtube_live', linkSentAfterBooking: false,
  publicBroadcastUrl: 'https://www.youtube.com/watch?v=AKT2wQMpC7c',
};
describe('public broadcast watching versus restricted session booking', () => {
  it('shows Watch broadcast without requiring or creating a booking or querying slots', async () => {
    f.experience.data = { ...publicBroadcast }; f.slots.data = [];
    await mount();
    expect(text()).toContain('Watch this broadcast');
    expect(text()).toContain('You do not need to book a time slot to watch');
    expect(text()).not.toContain('Book This Experience');
    expect(root!.root.findAllByType('iframe')).toHaveLength(0);
    expect(f.queries[1].options.enabled).toBe(false);
    const link = root!.root.findAllByType('a').find(n => n.props.href === publicBroadcast.publicBroadcastUrl)!;
    expect(link.props.target).toBe('_blank'); expect(link.props.rel).toBe('noopener noreferrer');
    await act(async () => button('Watch broadcast').props.onClick());
    const frame = root!.root.findByType('iframe');
    expect(frame.props.src).toBe('https://www.youtube-nocookie.com/embed/AKT2wQMpC7c?playsinline=1&autoplay=0');
    expect(frame.props.title).toContain(fixture.title);
    expect(frame.props.referrerPolicy).toBe('strict-origin-when-cross-origin');
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it.each([
    { price: '10.00' }, { price: '0bad' }, { linkSentAfterBooking: true }, { linkSentAfterBooking: null },
    { capacityType: 'small_group' }, { capacityType: 'one_on_one' }, { isActive: false },
    { platform: 'zoom' }, { publicBroadcastUrl: null }, { publicBroadcastUrl: 'javascript:alert(1)' },
    { publicBroadcastUrl: 'https://evil.test/watch?v=AKT2wQMpC7c' },
    { publicBroadcastUrl: undefined, platformLink: 'https://youtube.com/live/AKT2wQMpC7c' },
  ])('retains booking UI and no public viewer for restricted or malformed data: %j', async patch => {
    f.experience.data = { ...publicBroadcast, ...patch };
    await mount();
    expect(text()).not.toContain('Watch this broadcast'); expect(text()).toContain('Book This Experience');
    expect(root!.root.findAllByType('iframe')).toHaveLength(0);
    expect(f.queries[1].options.enabled).toBe(true);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it('directs a successfully booked attendee to protected My Sessions instead of exposing raw links', async () => {
    f.experience.data = { ...fixture, platformLink: 'https://private.test/secret' };
    await mount();
    await act(async () => f.onSuccess({ checkoutUrl: null }));
    expect(text()).not.toContain('private.test');
    await act(async () => button('My Sessions').props.onClick());
    expect(location.history?.at(-1)).toBe('/ology-live/my-sessions');
  });
});

describe('ended broadcast lifecycle on the real detail page', () => {
  const endedAt = '2026-12-17T21:20:00.000Z';
  it.each([false, undefined, null, 'true'])('ended with unapproved replay %s has no player, link, booking form or slot query', async broadcastReplayEnabled => {
    f.experience.data = { ...publicBroadcast, broadcastEndedAt: endedAt, broadcastReplayEnabled };
    await mount();
    expect(text()).toContain('This broadcast has ended');
    expect(text()).not.toContain('Book This Experience');
    expect(text()).not.toContain('Watch broadcast');
    expect(root!.root.findAllByType('iframe')).toHaveLength(0);
    expect(root!.root.findAllByType('a').some(n => n.props.href?.includes('youtube'))).toBe(false);
    expect(f.queries[1].options.enabled).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it('offers a click-loaded replay with provider fallback and no booking', async () => {
    f.experience.data = { ...publicBroadcast, broadcastEndedAt: endedAt, broadcastReplayEnabled: true };
    await mount();
    expect(text()).toContain('Watch the replay');
    expect(text()).toContain('This broadcast has ended');
    expect(text()).not.toContain('Book This Experience');
    expect(root!.root.findAllByType('iframe')).toHaveLength(0);
    await act(async () => button('Watch replay').props.onClick());
    expect(root!.root.findByType('iframe').props.title).toContain('YouTube replay');
    expect(root!.root.findAllByType('a').some(n => n.props.href === publicBroadcast.publicBroadcastUrl)).toBe(true);
    expect(f.queries[1].options.enabled).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it.each([{ publicBroadcastUrl: null }, { publicBroadcastUrl: 'https://evil.test/watch?v=AKT2wQMpC7c' }, { price: '10.00' }, { linkSentAfterBooking: true }])('ended replay fails closed for inaccessible data: %j', async patch => {
    f.experience.data = { ...publicBroadcast, broadcastEndedAt: endedAt, broadcastReplayEnabled: true, ...patch };
    await mount();
    expect(text()).toContain('This broadcast has ended');
    expect(text()).not.toContain('Book This Experience');
    expect(root!.root.findAllByType('iframe')).toHaveLength(0);
    expect(f.queries[1].options.enabled).toBe(false);
  });
  it('removes a loaded broadcast player when a refresh reports ended without replay', async () => {
    f.experience.data = { ...publicBroadcast }; await mount();
    await act(async () => button('Watch broadcast').props.onClick());
    expect(root!.root.findAllByType('iframe')).toHaveLength(1);
    f.experience.data = { ...publicBroadcast, broadcastEndedAt: endedAt, broadcastReplayEnabled: false };
    await act(async () => root!.update(<Router hook={location.hook}><Route path="/ology-live/:id" component={OlogyLiveExperience} /></Router>));
    expect(root!.root.findAllByType('iframe')).toHaveLength(0);
    expect(text()).toContain('This broadcast has ended');
    expect(f.queries.at(-1).options.enabled).toBe(false);
    expect(f.mutate).not.toHaveBeenCalled();
  });
});

describe('Twitch viewing on the actual experience route', () => {
  const twitch = { ...publicBroadcast, platform: 'twitch', publicBroadcastUrl: 'https://www.twitch.tv/fixture_channel' };
  it.each(['https://www.twitch.tv/fixture_channel', 'https://www.twitch.tv/videos/123456789'])('offers public click-loaded Twitch watching with no slot request or booking mutation: %s', async publicBroadcastUrl => {
    f.experience.data = { ...twitch, publicBroadcastUrl }; f.slots.data = [];
    vi.stubGlobal('window', { location: { protocol: 'https:', hostname: 'www.ologywood.test' }, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    location = memoryLocation({ path: '/ology-live/1', record: true });
    await act(async () => {
      root = create(<Router hook={location.hook}><Route path="/ology-live/:id" component={OlogyLiveExperience} /></Router>, {
        createNodeMock: element => (element.props as any)['data-twitch-player-wrapper'] !== undefined ? { getBoundingClientRect: () => ({ width: 640 }) } : null,
      });
    });
    expect(text()).toContain('Open on'); expect(text()).toContain('Twitch'); expect(text()).not.toContain('Book This Experience');
    expect(root!.root.findAllByType('iframe')).toHaveLength(0); expect(f.queries[1].options.enabled).toBe(false);
    await act(async () => button('Watch broadcast').props.onClick());
    const frame = root!.root.findByType('iframe'); const url = new URL(frame.props.src);
    expect(url.origin).toBe('https://player.twitch.tv'); expect(url.searchParams.getAll('parent')).toEqual(['www.ologywood.test']);
    expect(url.searchParams.get('autoplay')).toBe('false'); expect(frame.props.width).toBe(640); expect(frame.props.height).toBeGreaterThanOrEqual(300);
    expect(frame.props.title).toContain('Twitch broadcast'); expect(f.mutate).not.toHaveBeenCalled();
  });
  it('offers narrow/browserless public external fallback instead of booking or iframe', async () => {
    f.experience.data = { ...twitch }; await mount(); expect(text()).toContain('Twitch'); expect(text()).not.toContain('Book This Experience');
    expect(root!.root.findAllByType('iframe')).toHaveLength(0); expect(f.queries[1].options.enabled).toBe(false); expect(f.mutate).not.toHaveBeenCalled();
  });
  it.each([
    { price: '12.00' }, { price: '0bad' }, { linkSentAfterBooking: true }, { linkSentAfterBooking: null },
    { capacityType: 'small_group' }, { capacityType: 'one_on_one' }, { isActive: false },
    { publicBroadcastUrl: null }, { publicBroadcastUrl: 'https://clips.twitch.tv/Clip' },
    { publicBroadcastUrl: 'https://evil.test/fixture_channel' },
    { publicBroadcastUrl: undefined, platformLink: 'https://www.twitch.tv/fixture_channel' },
  ])('keeps restricted/invalid Twitch experiences in the existing booking flow: %j', async patch => {
    f.experience.data = { ...twitch, ...patch }; await mount(); expect(text()).toContain('Book This Experience'); expect(text()).not.toContain('Watch this broadcast');
    expect(root!.root.findAllByType('iframe')).toHaveLength(0); expect(f.queries[1].options.enabled).toBe(true); expect(f.mutate).not.toHaveBeenCalled();
    expect(root!.root.findAllByType('a').some(n => n.props.href?.includes('twitch'))).toBe(false);
  });
  it.each([false, true, 1, undefined])('ended channel never exposes current channel as historical replay: %s', async broadcastReplayEnabled => {
    f.experience.data = { ...twitch, broadcastEndedAt: '2026-12-17T21:20:00Z', broadcastReplayEnabled }; await mount();
    expect(text()).toContain('This broadcast has ended'); expect(text()).not.toContain('Book This Experience'); expect(text()).not.toContain('Watch the replay');
    expect(root!.root.findAllByType('iframe')).toHaveLength(0); expect(root!.root.findAllByType('a').some(n => n.props.href?.includes('twitch'))).toBe(false);
    expect(f.queries[1].options.enabled).toBe(false); expect(f.mutate).not.toHaveBeenCalled();
  });
  it.each([true, 1])('ended stable video offers only explicitly enabled replay: %s', async broadcastReplayEnabled => {
    f.experience.data = { ...twitch, publicBroadcastUrl: 'https://www.twitch.tv/videos/123456789', broadcastEndedAt: '2026-12-17T21:20:00Z', broadcastReplayEnabled };
    await mount(); expect(text()).toContain('Watch the replay'); expect(text()).not.toContain('Book This Experience');
    expect(root!.root.findAllByType('iframe')).toHaveLength(0); expect(f.queries[1].options.enabled).toBe(false); expect(f.mutate).not.toHaveBeenCalled();
    expect(root!.root.findAllByType('a').some(n => n.props.href === 'https://www.twitch.tv/videos/123456789')).toBe(true);
  });
  it('stable ended video keeps opt-in off by default and exposes no playback URL', async () => {
    f.experience.data = { ...twitch, publicBroadcastUrl: 'https://www.twitch.tv/videos/123456789', broadcastEndedAt: '2026-12-17T21:20:00Z' }; await mount();
    expect(text()).toContain('This broadcast has ended'); expect(root!.root.findAllByType('a').some(n => n.props.href?.includes('twitch'))).toBe(false);
    expect(f.queries[1].options.enabled).toBe(false); expect(f.mutate).not.toHaveBeenCalled();
  });
});
