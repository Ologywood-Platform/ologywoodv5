import React from 'react';
import { renderToString } from 'react-dom/server';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OlogyLiveBroadcastViewer } from '../client/src/components/OlogyLiveBroadcastViewer';
import { getTwitchEmbedParents } from '../client/src/lib/twitchEmbedContext';

const channel = 'https://www.twitch.tv/fixture_channel';
const vod = 'https://www.twitch.tv/videos/123456789';
const props = { title: 'Fixture broadcast', provider: 'twitch' as const, watchUrl: channel, embedUrl: 'https://evil.test/iframe?parent=evil.test&autoplay=true' };
let root: ReactTestRenderer | undefined;
let actualWidth: number;
let observerCallback: (() => void) | undefined;
let observe: ReturnType<typeof vi.fn>;
let disconnect: ReturnType<typeof vi.fn>;
let listeners: Map<string, () => void>;
const nodeText = (node: ReactTestInstance): string => node.children.map(child => typeof child === 'string' ? child : nodeText(child)).join('');
const text = () => nodeText(root!.root);
const frames = () => root!.root.findAllByType('iframe');
const button = (label = 'Watch broadcast') => root!.root.findAllByType('button').find(n => nodeText(n).trim() === label)!;
const browser = (protocol = 'https:', hostname = 'preview.ologywood.test', ancestors: string[] = []) => {
  const windowMock = {
    location: { protocol, hostname, ancestorOrigins: ancestors },
    parent: {} as unknown,
    addEventListener: vi.fn((name, handler) => listeners.set(name, handler)),
    removeEventListener: vi.fn((name) => listeners.delete(name)),
  };
  windowMock.parent = windowMock;
  vi.stubGlobal('window', windowMock);
  return windowMock;
};
async function mount(p = props) {
  await act(async () => {
    root = create(<OlogyLiveBroadcastViewer {...p} />, {
      createNodeMock: element => (element.props as any)['data-twitch-player-wrapper'] !== undefined
        ? { getBoundingClientRect: () => ({ width: actualWidth }) } : null,
    });
  });
}
async function click(label = 'Watch broadcast') { await act(async () => button(label).props.onClick()); }
async function resize(width: number, viaWindow = false) {
  actualWidth = width;
  await act(async () => { if (viaWindow) listeners.get('resize')?.(); else observerCallback?.(); });
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  actualWidth = 640; listeners = new Map(); observe = vi.fn(); disconnect = vi.fn(); observerCallback = undefined;
  browser();
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { observerCallback = callback; }
    observe = observe;
    disconnect = disconnect;
  });
});
afterEach(async () => {
  await act(async () => root?.unmount()); root = undefined; vi.unstubAllGlobals(); vi.restoreAllMocks();
});

describe('actual mounted Twitch viewer', () => {
  it('makes no provider request or iframe before a viewer click, with an accurate external fallback', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    await mount();
    expect(frames()).toHaveLength(0); expect(fetch).not.toHaveBeenCalled();
    expect(button()).toBeDefined(); expect(text()).toContain('Open on Twitch');
    expect(text()).toContain('shares browser information with Twitch');
    expect(text()).not.toContain('Open on YouTube'); expect(text()).not.toContain('currently live');
    const link = root!.root.findAllByType('a').find(n => n.props.href === channel)!;
    expect(link.props.target).toBe('_blank'); expect(link.props.rel).toBe('noopener noreferrer');
  });
  it.each([channel, vod])('constructs only the canonical official non-autoplay player for %s', async watchUrl => {
    browser('https:', 'preview.ologywood.test', ['https://app.manus.test', 'https://outer.test']);
    await mount({ ...props, watchUrl }); await click();
    const frame = frames()[0]; const url = new URL(frame.props.src);
    expect(url.origin).toBe('https://player.twitch.tv'); expect(url.searchParams.get('autoplay')).toBe('false');
    expect(url.searchParams.getAll('parent')).toEqual(['preview.ologywood.test', 'app.manus.test', 'outer.test']);
    expect(url.searchParams.get('channel')).toBe(watchUrl === channel ? 'fixture_channel' : null);
    expect(url.searchParams.get('video')).toBe(watchUrl === vod ? 'v123456789' : null);
    expect(frame.props.src).not.toContain('evil'); expect(frame.props.title).toContain('Twitch broadcast');
    expect(frame.props.allow).not.toContain('autoplay'); expect(frame.props.allowFullScreen).toBe(true);
    expect(frame.props.referrerPolicy).toBe('strict-origin-when-cross-origin');
    expect(frame.props.width).toBe(640); expect(frame.props.height).toBeGreaterThanOrEqual(300);
    expect(frame.props.style.width).toBe('100%'); expect(frame.props.style.minHeight).toBe(300);
    expect(frame.props.className).not.toMatch(/overflow|scale|absolute/);
    expect(root!.root.findByProps({ 'data-twitch-player-wrapper': true }).props.className).not.toMatch(/overflow|aspect|scale/);
  });
  it('uses measured wrapper width, not a wide browser viewport, and permits exactly 400x300', async () => {
    actualWidth = 399; (window as any).innerWidth = 1440;
    await mount(); expect(frames()).toHaveLength(0); expect(button()).toBeUndefined();
    expect(text()).toContain('Rotate your phone to landscape'); expect(text()).toContain('400 pixels');
    await resize(400); expect(button()).toBeDefined(); expect(frames()).toHaveLength(0);
    await click(); expect(frames()[0].props.width).toBe(400); expect(frames()[0].props.height).toBe(300);
  });
  it.each([0, 320, 375, 399, 399.9])('renders no iframe or overflow player below 400 actual pixels: %s', async width => {
    actualWidth = width; await mount(); expect(frames()).toHaveLength(0); expect(button()).toBeUndefined();
    expect(text()).toContain('Open on Twitch'); expect(text()).toContain('landscape');
  });
  it('keeps consent click-to-load when rotated wide, removes the iframe on narrow resize, and recovers wide', async () => {
    actualWidth = 320; await mount();
    await resize(700); expect(frames()).toHaveLength(0); await click(); expect(frames()).toHaveLength(1);
    await resize(375); expect(frames()).toHaveLength(0); expect(button()).toBeUndefined();
    await resize(500); expect(frames()).toHaveLength(1); expect(frames()[0].props.width).toBe(500);
    expect(observe).toHaveBeenCalledTimes(1);
  });
  it('falls back to actual wrapper measurement on window resize without ResizeObserver', async () => {
    vi.stubGlobal('ResizeObserver', undefined); actualWidth = 360; await mount();
    await resize(800, true); expect(frames()).toHaveLength(0); await click(); expect(frames()).toHaveLength(1);
    await resize(390, true); expect(frames()).toHaveLength(0);
    await act(async () => root!.unmount()); root = undefined; expect(listeners.size).toBe(0);
  });
  it('disconnects its observer and resize listener on unmount', async () => {
    await mount(); await act(async () => root!.unmount()); root = undefined;
    expect(disconnect).toHaveBeenCalledTimes(1); expect(listeners.size).toBe(0);
  });
  it.each(['http:', 'file:', 'about:'])('offers external-only playback for a non-HTTPS context: %s', async protocol => {
    browser(protocol); await mount(); expect(frames()).toHaveLength(0); expect(button()).toBeUndefined();
    expect(text()).toContain('requires a supported HTTPS browser context'); expect(text()).toContain('Open on Twitch');
  });
  it('strips host-supplied parent, autoplay and redirect query arguments from both player and external link', async () => {
    const watchUrl = `${channel}?parent=evil.test&autoplay=true&redirect=https://evil.test`;
    await mount({ ...props, watchUrl }); await click();
    expect(frames()[0].props.src).not.toContain('evil');
    expect(new URL(frames()[0].props.src).searchParams.get('autoplay')).toBe('false');
    expect(root!.root.findAllByType('a').some(n => n.props.href === channel)).toBe(true);
    expect(root!.root.findAllByType('a').some(n => n.props.href === watchUrl)).toBe(false);
  });
  it.each(['javascript:alert(1)', 'https://evil.test/fixture_channel', 'http://www.twitch.tv/fixture_channel', 'https://clips.twitch.tv/Clip'])('fails closed for unsafe Twitch watch links: %s', async watchUrl => {
    await mount({ ...props, watchUrl }); expect(frames()).toHaveLength(0); expect(button()).toBeUndefined();
    expect(root!.root.findAllByType('a').some(n => n.props.href === watchUrl)).toBe(false);
  });
  it('drops a prior loaded player immediately when the watch URL changes without an outer key', async () => {
    await mount(); await click(); expect(frames()).toHaveLength(1);
    await act(async () => root!.update(<OlogyLiveBroadcastViewer {...props} watchUrl={vod} />));
    expect(frames()).toHaveLength(0); expect(button()).toBeDefined(); await click();
    expect(new URL(frames()[0].props.src).searchParams.get('video')).toBe('v123456789');
  });
  it('drops the prior player and consent on provider change, preserving YouTube click/aspect behavior', async () => {
    await mount(); await click();
    const youtube = { title: props.title, watchUrl: 'https://www.youtube.com/watch?v=AKT2wQMpC7c', embedUrl: 'https://www.youtube-nocookie.com/embed/AKT2wQMpC7c?playsinline=1&autoplay=0' };
    await act(async () => root!.update(<OlogyLiveBroadcastViewer {...youtube} />));
    expect(frames()).toHaveLength(0); await click(); expect(frames()[0].props.src).toBe(youtube.embedUrl);
    expect(frames()[0].parent!.props.className).toContain('aspect-video'); expect(text()).toContain('Open on YouTube');
  });
  it('labels a stable ended video as Twitch replay without claiming it is available', async () => {
    await act(async () => {
      root = create(<OlogyLiveBroadcastViewer {...props} watchUrl={vod} ended />, {
        createNodeMock: element => (element.props as any)['data-twitch-player-wrapper'] !== undefined ? { getBoundingClientRect: () => ({ width: 640 }) } : null,
      });
    });
    expect(frames()).toHaveLength(0); await click('Watch replay');
    expect(frames()[0].props.title).toContain('Twitch replay'); expect(text()).toContain('recording may still be processing or unavailable');
  });
  it('renders and mounts safely without browser globals or layout, including SSR', async () => {
    vi.stubGlobal('window', undefined); vi.stubGlobal('document', undefined); vi.stubGlobal('ResizeObserver', undefined);
    const html = renderToString(<OlogyLiveBroadcastViewer {...props} />);
    expect(html).not.toContain('<iframe'); expect(html).toContain('Open on'); expect(html).toContain('Twitch');
    await mount(); expect(frames()).toHaveLength(0); expect(button()).toBeUndefined();
    expect(getTwitchEmbedParents()).toEqual([]);
  });
});

describe('trusted browser embedding domains', () => {
  it('deduplicates actual HTTPS ancestorOrigins and ignores malformed, credentialed or insecure values', () => {
    browser('https:', 'preview.test', ['https://preview.test', 'https://outer.test:8443', 'http://insecure.test', 'null', 'javascript:evil.test', 'https://user:pass@credentials.test', 'https://bad_name.test', 'https://outer.test:8443', 'https://path.test/not-an-origin', 'https://query.test/?parent=evil.test']);
    vi.stubGlobal('document', { referrer: 'https://ignored.test' });
    expect(getTwitchEmbedParents()).toEqual(['preview.test', 'outer.test']);
  });
  it('uses HTTPS document.referrer as the immediate iframe ancestor fallback when ancestorOrigins is absent', () => {
    const context = browser(); (context.location as any).ancestorOrigins = undefined; context.parent = {};
    vi.stubGlobal('document', { referrer: 'https://app.manus.test/path?q=secret' });
    expect(getTwitchEmbedParents()).toEqual(['preview.ologywood.test', 'app.manus.test']);
  });
  it('does not treat a top-level navigation referrer as an embedding parent', () => {
    browser(); vi.stubGlobal('document', { referrer: 'https://search.test/path' });
    expect(getTwitchEmbedParents()).toEqual(['preview.ologywood.test']);
  });
  it.each(['http://insecure.test', 'javascript:alert(1)', 'https://name:secret@evil.test', 'not-an-origin', 'https://bad_name.test'])('ignores unsafe enclosing referrers: %s', referrer => {
    const context = browser(); context.parent = {}; vi.stubGlobal('document', { referrer });
    expect(getTwitchEmbedParents()).toEqual(['preview.ologywood.test']);
  });
  it.each(['bad_name.test', 'name.test/path', 'name.test:443', '', '-bad.test'])('rejects invalid actual location hostnames: %s', hostname => {
    browser('https:', hostname); expect(getTwitchEmbedParents()).toEqual([]);
  });
  it('fails safely on inaccessible context getters', () => {
    const context = browser(); Object.defineProperty(context, 'location', { get: () => { throw new Error('Unavailable'); } });
    expect(getTwitchEmbedParents()).toEqual([]);
  });
});

describe('actual viewer context and measurement fallback wiring', () => {
  it('binds the HTTPS enclosing document referrer to the loaded player without using raw query values', async () => {
    const context = browser(); (context.location as any).ancestorOrigins = undefined; context.parent = {};
    vi.stubGlobal('document', { referrer: 'https://app.manus.test/preview?parent=evil.test' });
    await mount(); await click();
    expect(new URL(frames()[0].props.src).searchParams.getAll('parent')).toEqual(['preview.ologywood.test', 'app.manus.test']);
    expect(frames()[0].props.src).not.toContain('evil');
  });
  it('does not load an iframe when no wrapper can be measured despite a secure wide browser', async () => {
    (window as any).innerWidth = 1600;
    await act(async () => { root = create(<OlogyLiveBroadcastViewer {...props} />); });
    expect(frames()).toHaveLength(0); expect(button()).toBeUndefined(); expect(text()).toContain('landscape');
  });
});
