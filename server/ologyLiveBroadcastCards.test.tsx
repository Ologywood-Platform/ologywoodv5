import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({ data: [] as any[], queries: [] as any[] }));
// Only the data boundary and unrelated global header are isolated. Card UI,
// buttons, badges, and shared broadcast eligibility helpers are real.
vi.mock('../client/src/lib/trpc', () => ({ trpc: { ologyLive: {
  browseExperiences: { useQuery: (input: any) => {
    f.queries.push(input);
    return { data: f.data, isLoading: false };
  } },
} } }));
vi.mock('../client/src/components/SiteHeader', () => ({ default: () => null }));
import OlogyLiveBrowse from '../client/src/pages/OlogyLiveBrowse';
import { OlogyLiveProfileSection } from '../client/src/components/OlogyLiveProfileSection';

const watchUrl = 'https://www.youtube.com/watch?v=AKT2wQMpC7c';
const endedAt = '2026-12-17T20:00:00.000Z';
const fixture = {
  id: 41, talentId: 7, title: 'Public listening party', description: 'Soul music and conversation',
  duration: 60, price: '0.00', capacityType: 'broadcast', maxAttendees: 100,
  platform: 'youtube_live', publicBroadcastUrl: watchUrl, linkSentAfterBooking: false,
  category: 'music', tags: ['Soul'], coverImageUrl: null, isActive: true,
  totalBookings: 0, averageRating: null, createdAt: endedAt, updatedAt: endedAt,
  broadcastEndedAt: null, broadcastReplayEnabled: false,
};
let root: ReactTestRenderer | undefined;
function nodeText(node: ReactTestInstance): string {
  return node.children.map(child => typeof child === 'string' ? child : nodeText(child)).join('');
}
const text = () => nodeText(root!.root);
const eventLink = (id = fixture.id) => root!.root.findAllByType('a').find(node => node.props.href === `/ology-live/${id}`)!;
const badges = () => root!.root.findAllByType('span').filter(node => node.props['data-slot'] === 'badge').map(nodeText);
const button = (label: string) => root!.root.findAllByType('button').find(node => nodeText(node) === label)!;
function component(surface: 'browse' | 'profile', talentId = fixture.talentId) {
  return surface === 'browse' ? <OlogyLiveBrowse /> : <OlogyLiveProfileSection talentId={talentId} talentName="Fixture Talent" />;
}
async function mount(surface: 'browse' | 'profile') {
  await act(async () => { root = create(component(surface)); });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  f.data = [{ ...fixture }];
  f.queries = [];
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

for (const surface of ['browse', 'profile'] as const) {
  describe(`mounted ${surface} broadcast cards`, () => {
    it.each([true, 1])('labels eligible ended replay enabled=%s without changing its experience URL', async broadcastReplayEnabled => {
      f.data = [{ ...fixture, broadcastEndedAt: endedAt, broadcastReplayEnabled }];
      await mount(surface);
      expect(badges()).toContain('Ended');
      expect(badges()).toContain('Replay enabled');
      expect(nodeText(eventLink())).toContain('Watch replay');
      expect(text()).not.toContain('Replay available');
      expect(text()).not.toContain('Watch broadcast');
      expect(root!.root.findAllByType('a').every(node => !String(node.props.href).includes('youtube'))).toBe(true);
    });
    it.each([
      { broadcastReplayEnabled: false, publicBroadcastUrl: null },
      // Even a stale URL must fail closed when replay is not enabled.
      { broadcastReplayEnabled: false, publicBroadcastUrl: watchUrl },
      { broadcastReplayEnabled: 0, publicBroadcastUrl: watchUrl },
      { broadcastReplayEnabled: true, publicBroadcastUrl: null },
      { broadcastReplayEnabled: true, publicBroadcastUrl: 'https://evil.test/watch?v=AKT2wQMpC7c' },
      { broadcastReplayEnabled: true, publicBroadcastUrl: 'javascript:alert(1)' },
    ])('shows event details, not a replay promise or watch CTA, for ended no-public-replay: %j', async patch => {
      f.data = [{ ...fixture, broadcastEndedAt: endedAt, ...patch }];
      await mount(surface);
      expect(badges()).toContain('Ended');
      expect(badges()).not.toContain('Replay enabled');
      expect(nodeText(eventLink())).toContain('View event details');
      expect(text()).not.toMatch(/Watch (replay|broadcast)|Replay available/);
    });
    it('offers Watch broadcast for ongoing eligible free public broadcasts', async () => {
      await mount(surface);
      expect(nodeText(eventLink())).toContain('Watch broadcast');
      expect(badges()).not.toContain('Ended');
      expect(badges()).not.toContain('Replay enabled');
      expect(root!.root.findAllByType('iframe')).toHaveLength(0);
    });
    it.each([
      { price: '12.00' },
      { linkSentAfterBooking: true },
      { linkSentAfterBooking: null },
      { capacityType: 'one_on_one' },
      { capacityType: 'small_group' },
    ])('preserves booking access without public-watch CTA or replay badge: %j', async patch => {
      f.data = [{ ...fixture, broadcastEndedAt: endedAt, broadcastReplayEnabled: true, ...patch }];
      await mount(surface);
      expect(nodeText(eventLink())).toContain('View & Book');
      expect(text()).not.toMatch(/Watch (broadcast|replay)|Replay enabled/);
      expect(badges().includes('Ended')).toBe(patch.capacityType === undefined);
      expect(root!.root.findAllByType('a').every(node => !String(node.props.href).includes('youtube'))).toBe(true);
    });
    it.each([
      { price: '0bad' }, { isActive: false }, { platform: 'zoom' },
      { publicBroadcastUrl: null },
      { publicBroadcastUrl: undefined, platformLink: 'https://youtube.com/live/AKT2wQMpC7c' },
    ])('never derives a public-watch CTA from ineligible or raw access data: %j', async patch => {
      f.data = [{ ...fixture, ...patch }];
      await mount(surface);
      expect(nodeText(eventLink())).toContain('View & Book');
      expect(text()).not.toMatch(/Watch (broadcast|replay)|Replay enabled/);
    });
  });
}

describe('public card discovery and sharing stay unchanged', () => {
  it('keeps ended experiences visible and preserves browse search/category query behavior', async () => {
    f.data = [
      { ...fixture, broadcastEndedAt: endedAt, broadcastReplayEnabled: true },
      { ...fixture, id: 42, title: 'Gaming night', description: 'Public listening included', category: 'gaming' },
    ];
    await mount('browse');
    expect(f.queries[0]).toEqual({ category: undefined, limit: 50 });
    expect(eventLink()).toBeDefined();
    expect(eventLink(42)).toBeDefined();
    await act(async () => root!.root.findByType('input').props.onChange({ target: { value: 'pu' } }));
    expect(eventLink()).toBeDefined();
    expect(eventLink(42)).toBeUndefined();
    await act(async () => root!.root.findByType('input').props.onChange({ target: { value: 'public' } }));
    expect(eventLink(42)).toBeDefined();
    await act(async () => button('Music').props.onClick());
    expect(f.queries.at(-1)).toEqual({ category: 'music', limit: 50 });
    expect(root!.root.findByType('input').props.value).toBe('public');
  });
  it('preserves profile talentId filtering and browse pagination parameters', async () => {
    f.data = [
      { ...fixture, broadcastEndedAt: endedAt, broadcastReplayEnabled: true },
      { ...fixture, id: 42, talentId: 8, title: 'Other talent broadcast' },
    ];
    await mount('profile');
    expect(f.queries[0]).toEqual({ category: undefined, capacityType: undefined, limit: 4, offset: 0 });
    expect(eventLink()).toBeDefined();
    expect(eventLink(42)).toBeUndefined();
    expect(text()).not.toContain('Other talent broadcast');
    await act(async () => root!.update(component('profile', 8)));
    expect(eventLink()).toBeUndefined();
    expect(eventLink(42)).toBeDefined();
    expect(text()).toContain('Other talent broadcast');
  });
  it('omits the profile section when the current page has no matching talent', async () => {
    f.data = [{ ...fixture, talentId: 8 }];
    await mount('profile');
    expect(root!.toJSON()).toBeNull();
  });
  it('shares the same experience URL for an ended replay card', async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    const open = vi.fn();
    vi.stubGlobal('window', { location: { origin: 'https://www.ologywood.com' }, open });
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    f.data = [{ ...fixture, broadcastEndedAt: endedAt, broadcastReplayEnabled: true }];
    await mount('profile');
    const shareButton = () => root!.root.findAllByType('button').find(node => node.props.title === 'Share this experience')!;
    await act(async () => shareButton().props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() }));
    await act(async () => button('Copy Link').props.onClick());
    expect(writeText).toHaveBeenCalledWith('https://www.ologywood.com/ology-live/41');
    expect(text()).toContain('Link Copied!');
    await act(async () => { vi.advanceTimersByTime(1500); });
    expect(text()).not.toContain('Copy Link');
    await act(async () => shareButton().props.onClick({ preventDefault: vi.fn(), stopPropagation: vi.fn() }));
    await act(async () => button('Share on X').props.onClick());
    const url = new URL(open.mock.calls[0][0]);
    expect(url.searchParams.get('url')).toBe('https://www.ologywood.com/ology-live/41');
    expect(nodeText(eventLink())).toContain('Watch replay');
  });
});

for (const surface of ['browse', 'profile'] as const) {
  describe(`mounted ${surface} Twitch cards`, () => {
    const twitch = { ...fixture, platform: 'twitch', publicBroadcastUrl: 'https://www.twitch.tv/fixture_channel' };
    it.each(['https://www.twitch.tv/fixture_channel', 'https://www.twitch.tv/videos/123456789'])('offers a public watch route without provider iframe or raw access link: %s', async publicBroadcastUrl => {
      f.data = [{ ...twitch, publicBroadcastUrl, platformLink: 'https://private.test/secret' }];
      await mount(surface);
      expect(nodeText(eventLink())).toContain('Watch broadcast');
      expect(root!.root.findAllByType('iframe')).toHaveLength(0);
      expect(root!.root.findAllByType('a').some(node => /twitch|private\.test/.test(String(node.props.href)))).toBe(false);
    });
    it.each([true, 1, false, undefined])('does not promise channel replay for any stored flag: %s', async broadcastReplayEnabled => {
      f.data = [{ ...twitch, broadcastEndedAt: endedAt, broadcastReplayEnabled }]; await mount(surface);
      expect(nodeText(eventLink())).toContain('View event details'); expect(badges()).toContain('Ended');
      expect(badges()).not.toContain('Replay enabled'); expect(text()).not.toMatch(/Watch (replay|broadcast)/);
    });
    it.each([true, 1])('offers an explicitly enabled stable video replay: %s', async broadcastReplayEnabled => {
      f.data = [{ ...twitch, publicBroadcastUrl: 'https://www.twitch.tv/videos/123456789', broadcastEndedAt: endedAt, broadcastReplayEnabled }];
      await mount(surface); expect(nodeText(eventLink())).toContain('Watch replay'); expect(badges()).toContain('Replay enabled');
    });
    it('keeps an ended stable VOD opted out by default', async () => {
      f.data = [{ ...twitch, publicBroadcastUrl: 'https://www.twitch.tv/videos/123456789', broadcastEndedAt: endedAt }];
      await mount(surface); expect(nodeText(eventLink())).toContain('View event details'); expect(badges()).not.toContain('Replay enabled');
    });
    it.each([
      { price: '12.00' }, { price: '0bad' }, { linkSentAfterBooking: true }, { linkSentAfterBooking: null },
      { capacityType: 'one_on_one' }, { capacityType: 'small_group' }, { isActive: false },
      { publicBroadcastUrl: null }, { publicBroadcastUrl: 'https://clips.twitch.tv/Clip' },
      { publicBroadcastUrl: 'https://evil.test/fixture_channel' },
      { publicBroadcastUrl: undefined, platformLink: 'https://www.twitch.tv/fixture_channel' },
    ])('preserves booking CTA for restricted or invalid Twitch input: %j', async patch => {
      f.data = [{ ...twitch, ...patch }]; await mount(surface);
      expect(nodeText(eventLink())).toContain('View & Book'); expect(text()).not.toMatch(/Watch (replay|broadcast)|Replay enabled/);
      expect(root!.root.findAllByType('iframe')).toHaveLength(0);
    });
  });
}
