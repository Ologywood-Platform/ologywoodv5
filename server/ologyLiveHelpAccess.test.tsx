import React, { useState } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { Router, Route } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { build } from 'esbuild';
import {
  ologyLiveHelpArticles, OLOGY_LIVE_HELP_PATH, OLOGY_LIVE_WATCH_HELP_PATH,
  OLOGY_LIVE_ENDED_HELP_PATH, OLOGY_LIVE_BOOKED_HELP_PATH,
  OLOGY_LIVE_TROUBLESHOOTING_HELP_PATH, OLOGY_LIVE_SUPPORT_GUIDANCE,
} from '../shared/ologyLiveHelp';

const f = vi.hoisted(() => ({
  experience: {} as any,
  queries: [] as { name: string; input: any; options?: any }[],
  mutate: vi.fn(), invalidate: vi.fn(),
}));
// Isolate only data transport, global navigation and dialog portal/focus transport.
// Actual pages, broadcast eligibility, native anchors and form controls stay real.
vi.mock('../client/src/lib/trpc', () => {
  const query = (name: string, data: () => any) => ({ useQuery: (input: any, options: any) => {
    f.queries.push({ name, input, options });
    return { data: data(), isLoading: false, isError: false, error: null, refetch: vi.fn() };
  } });
  const mutation = { useMutation: () => ({ mutate: f.mutate, reset: vi.fn(), isPending: false, error: null }) };
  return { trpc: {
    useUtils: () => ({ ologyLive: {
      invalidate: f.invalidate,
      getMyExperiences: { invalidate: f.invalidate },
      getMyBookingsAsTalent: { invalidate: f.invalidate },
    } }),
    ologyLive: {
      getMyExperiences: query('getMyExperiences', () => []),
      getMyBookingsAsTalent: query('getMyBookingsAsTalent', () => []),
      browseExperiences: query('browseExperiences', () => []),
      getExperienceById: query('getExperienceById', () => f.experience),
      getAvailableSlots: query('getAvailableSlots', () => []),
      createExperience: mutation, updateExperience: mutation, toggleActive: mutation,
      markBroadcastEnded: mutation, deleteExperience: mutation, confirmBooking: mutation,
      bookExperience: mutation,
    },
    ologyLivePhase2: {
      getMyFanSessions: query('getMyFanSessions', () => []), submitReview: mutation,
    },
  } };
});
vi.mock('../client/src/components/SiteHeader', () => ({ default: () => null, SiteHeader: () => null }));
vi.mock('../client/src/components/ui/dialog', async importOriginal => {
  const actual = await importOriginal<typeof import('../client/src/components/ui/dialog')>();
  const Shell = ({ children }: any) => <div>{children}</div>;
  return { ...actual, Dialog: Shell, DialogContent: Shell, DialogHeader: Shell, DialogFooter: Shell, DialogTitle: Shell, DialogDescription: Shell };
});
import Dashboard from '../client/src/pages/OlogyLiveDashboard';
import Experience from '../client/src/pages/OlogyLiveExperience';
import Browse from '../client/src/pages/OlogyLiveBrowse';
import MySessions from '../client/src/pages/OlogyLiveMySessions';
import { OlogyLiveEndBroadcastDialog } from '../client/src/components/OlogyLiveEndBroadcastDialog';
import { OlogyLiveHelpLink } from '../client/src/components/OlogyLiveHelpLink';

const fixture = {
  id: 7, title: 'Fixture public broadcast', description: 'Fixture only', duration: 30,
  price: '0.00', capacityType: 'broadcast', maxAttendees: 100, platform: 'youtube_live',
  publicBroadcastUrl: 'https://www.youtube.com/watch?v=AKT2wQMpC7c',
  linkSentAfterBooking: false, isActive: true, category: 'music', tags: [],
  broadcastEndedAt: null, broadcastReplayEnabled: false,
};
let root: ReactTestRenderer | undefined;
const nodeText = (node: ReactTestInstance): string => node.children.map(child =>
  typeof child === 'string' ? child : nodeText(child)).join('');
const article = (id: string) => ologyLiveHelpArticles.find(item => item.id === id)!;
const guide = (path: string) => root!.root.findAllByType('a').find(node => node.props.href === path)!;
const button = (label: string) => root!.root.findAllByType('button').find(node => nodeText(node).trim() === label)!;
async function mount(component: React.ReactElement) {
  await act(async () => { root = create(component); });
}
async function mountExperience() {
  const location = memoryLocation({ path: '/ology-live/7', record: true });
  await mount(<Router hook={location.hook}><Route path="/ology-live/:id" component={Experience} /></Router>);
  return location;
}
function expectSafeGuide(path: string, label: string) {
  const link = guide(path);
  expect(link).toBeDefined();
  expect(link.type).toBe('a');
  expect(nodeText(link)).toBe(`${label} (opens in a new tab)`);
  expect(link.props.target).toBe('_blank');
  expect(link.props.rel).toBe('noopener noreferrer');
  expect(link.props.className).toContain('min-h-[44px]');
  expect(link.props.className).toContain('focus-visible:outline');
  expect(link.props.tabIndex).not.toBe(-1);
  for (const prop of ['onClick', 'onSubmit', 'type', 'role']) expect(link.props[prop]).toBeUndefined();
  expect(link.findAllByType('button')).toHaveLength(0);
  expect(ologyLiveHelpArticles.some(item => item.id === new URLSearchParams(path.split('?')[1]).get('article'))).toBe(true);
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  f.experience = { ...fixture };
  f.queries = [];
  f.mutate.mockReset(); f.invalidate.mockReset();
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

describe('shared Ology Live guide module', () => {
  it('preserves all six distinct legacy IDs as full accurate FAQs and adds the three specific guides', () => {
    const ids = ologyLiveHelpArticles.map(item => item.id);
    expect(ids).toEqual([
      'ology-live-1', 'ology-live-2', 'ology-live-3', 'ology-live-4', 'ology-live-5', 'ology-live-6',
      'ology-live-watch', 'ology-live-ended-replay', 'ology-live-troubleshooting',
    ]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const item of ologyLiveHelpArticles) {
      expect(item.category).toBe('Ology Live');
      expect(item.question.endsWith('?')).toBe(true);
      expect(item.answer.length).toBeGreaterThan(150);
    }
    expect(new Set(ologyLiveHelpArticles.map(item => item.answer)).size).toBe(ids.length);
  });
  it.each([
    [OLOGY_LIVE_HELP_PATH, 'ology-live-2'],
    [OLOGY_LIVE_WATCH_HELP_PATH, 'ology-live-watch'],
    [OLOGY_LIVE_ENDED_HELP_PATH, 'ology-live-ended-replay'],
    [OLOGY_LIVE_BOOKED_HELP_PATH, 'ology-live-3'],
    [OLOGY_LIVE_TROUBLESHOOTING_HELP_PATH, 'ology-live-troubleshooting'],
  ])('resolves the exported path %s to the intended module article without importing Help', (path, id) => {
    expect(path).toBe(`/help?article=${id}`);
    const requested = new URLSearchParams(path.split('?')[1]).get('article');
    expect(ologyLiveHelpArticles.find(item => item.id === requested)).toBe(article(id));
  });
  it('grounds public watching in eligibility, exact click controls, no booking and provider status', () => {
    const answer = article('ology-live-watch').answer;
    for (const text of [
      'active, free public YouTube broadcast', 'valid HTTPS video link', 'no after-booking link requirement',
      'Watch broadcast to load the player', 'YouTube’s player controls', 'Open on YouTube',
      'does not create a booking', 'reserve an attendee spot', 'require any available time slot',
      'does not require an OlogyWood booking or sign-in', 'YouTube may require sign-in',
      'does not certify that the host is currently live', 'Private, paid, small-group',
    ]) expect(answer).toContain(text);
    expect(article('ology-live-1').answer).toContain('platform-wide');
    expect(article('ology-live-1').answer).toContain('not an athlete-only');
  });
  it('documents Twitch public-only watching, account distinctions and compliant narrow-phone behavior', () => {
    const watch = article('ology-live-watch').answer;
    for (const phrase of ['400 by 300 pixels', 'no Twitch iframe is loaded', 'rotate your phone to landscape', 'Open on Twitch', 'autoplay is not enabled', 'not require OlogyWood to have a Twitch account']) {
      expect(watch).toContain(phrase);
    }
    expect(article('ology-live-2').answer).toContain('your own Twitch account to broadcast');
    expect(article('ology-live-2').answer).toContain('publicly available Twitch channel is not ticket-exclusive');
    expect(article('ology-live-6').answer).toContain('selecting Zoom does not add a Zoom meeting player');
    expect(article('ology-live-4').answer).toContain('Twitch chat is not added');
  });
  it('does not confuse a Twitch current channel with an ended-event recording', () => {
    const ended = article('ology-live-ended-replay').answer;
    for (const phrase of ['channel URL shows the current channel', 'replay option is disabled', 'Edit to replace Platform Link', 'https://www.twitch.tv/videos/', 'Turn replay off before', 'recordings can expire or be removed']) {
      expect(ended).toContain(phrase);
    }
    expect(article('ology-live-troubleshooting').answer).toContain('channel URL never becomes a recording');
    expect(OLOGY_LIVE_SUPPORT_GUIDANCE).toContain('never a channel replay');
  });
  it('explains explicit ending versus Pause, replay opt-in and all retained records without playback promises', () => {
    const answer = article('ology-live-ended-replay').answer;
    for (const text of [
      'end the stream on YouTube first', 'Mark broadcast ended', 'off by default',
      'recording is actually playable before', 'Mark ended', 'does not stop YouTube',
      'automatically detect', 'Processing, embedding and sign-in restrictions',
      'keeps its existing public experience link', 'Watch replay to load the player', 'Open on YouTube',
      'no player, playback link, booking form or available-slot query', 'Replay settings',
      'Save replay settings', 'Pause still hides', 'do not reset the first end marker',
      'new experience for your next broadcast', 'prevents new reservations and checkout',
      'bookings, payments, payment evidence, refunds, booked-participant links and provider settings unchanged',
    ]) expect(answer).toContain(text);
    expect(article('ology-live-troubleshooting').answer).toContain('not a playback guarantee');
  });
  it('avoids legacy price/duration and automatic email promises while retaining verified booked-session features', () => {
    const answers = ologyLiveHelpArticles.map(item => item.answer).join(' ');
    expect(answers).not.toMatch(/\$5|\$500|15-120|receive a confirmation email|automatically (sends?|emails?|invites?)/i);
    expect(article('ology-live-3').answer).toContain('confirmed session with a stored join link');
    expect(article('ology-live-3').answer).toContain('do not assume an email or invitation was sent');
    expect(article('ology-live-4').answer).toContain('five questions per booking');
    expect(article('ology-live-4').answer).toContain('between 5 and 500 characters');
    expect(article('ology-live-5').answer).toContain('do not change fees, payment rules, permissions or content rights');
  });
  it('keeps assistant guidance at no more than 150 words with the actual guide paths', () => {
    expect(OLOGY_LIVE_SUPPORT_GUIDANCE.trim().split(/\s+/).length).toBeLessThanOrEqual(150);
    for (const path of [OLOGY_LIVE_HELP_PATH, OLOGY_LIVE_WATCH_HELP_PATH, OLOGY_LIVE_ENDED_HELP_PATH]) {
      expect(OLOGY_LIVE_SUPPORT_GUIDANCE).toContain(path);
    }
    for (const text of ['platform-wide', 'No booking', 'Open on YouTube', 'opt-in/off by default', 'Playback is not guaranteed', 'bookings and payments remain']) {
      expect(OLOGY_LIVE_SUPPORT_GUIDANCE).toContain(text);
    }
  });
  it('tree-shakes all FAQ and assistant text from constant-only browser imports', async () => {
    const result = await build({
      stdin: {
        contents: 'import { OLOGY_LIVE_HELP_PATH, OLOGY_LIVE_WATCH_HELP_PATH, OLOGY_LIVE_ENDED_HELP_PATH } from "./shared/ologyLiveHelp"; console.log(OLOGY_LIVE_HELP_PATH, OLOGY_LIVE_WATCH_HELP_PATH, OLOGY_LIVE_ENDED_HELP_PATH);',
        resolveDir: process.cwd(), sourcefile: 'ology-help-import-boundary.ts',
      },
      bundle: true, write: false, platform: 'browser', format: 'esm', minify: true,
    });
    const output = result.outputFiles[0].text;
    for (const path of [OLOGY_LIVE_HELP_PATH, OLOGY_LIVE_WATCH_HELP_PATH, OLOGY_LIVE_ENDED_HELP_PATH]) {
      expect(output).toContain(path);
    }
    for (const item of ologyLiveHelpArticles) expect(output).not.toContain(item.question);
    expect(output).not.toContain('Ology Live is platform-wide');
    expect(output).not.toContain('ology-live-troubleshooting');
    expect(output.length).toBeLessThan(300);
  });
});

describe('actual rendered Ology Live guide access', () => {
  it('adds safe host guide links without changing data calls or opening/submitting the form', async () => {
    await mount(<Dashboard />);
    expectSafeGuide(OLOGY_LIVE_HELP_PATH, 'Hosting guide');
    expectSafeGuide(OLOGY_LIVE_ENDED_HELP_PATH, 'Ended & replay guide');
    expect(root!.root.findAllByType('form')).toHaveLength(0);
    expect(f.queries.map(query => query.name)).toEqual(['getMyExperiences', 'getMyBookingsAsTalent']);
    expect(f.mutate).not.toHaveBeenCalled(); expect(f.invalidate).not.toHaveBeenCalled();
  });
  it('keeps host form values and handlers untouched when guides are available', async () => {
    await mount(<Dashboard />);
    await act(async () => button('New Experience').props.onClick());
    await act(async () => root!.root.findByProps({ id: 'title' }).props.onChange({ target: { value: 'Unsaved host draft' } }));
    expectSafeGuide(OLOGY_LIVE_HELP_PATH, 'Hosting guide');
    expect(root!.root.findByProps({ id: 'title' }).props.value).toBe('Unsaved host draft');
    expect(root!.root.findByType('form').findAllByType('a')).toHaveLength(0);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it('adds safe browse guides without changing the query, filters or generating a player', async () => {
    await mount(<Browse />);
    expectSafeGuide(OLOGY_LIVE_WATCH_HELP_PATH, 'Watching guide');
    expectSafeGuide(OLOGY_LIVE_ENDED_HELP_PATH, 'Ended & replay guide');
    expect(f.queries).toEqual([{ name: 'browseExperiences', input: { category: undefined, limit: 50 }, options: undefined }]);
    expect(root!.root.findByType('input').props.value).toBe('');
    expect(root!.root.findAllByType('iframe')).toHaveLength(0);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it('adds safe viewer guides without navigation, slot access, booking or loading YouTube', async () => {
    const location = await mountExperience();
    expectSafeGuide(OLOGY_LIVE_WATCH_HELP_PATH, 'Watching guide');
    expectSafeGuide(OLOGY_LIVE_ENDED_HELP_PATH, 'Ended & replay guide');
    expectSafeGuide(OLOGY_LIVE_BOOKED_HELP_PATH, 'Booked-session guide');
    expect(location.history?.at(-1)).toBe('/ology-live/7');
    expect(f.queries.find(query => query.name === 'getAvailableSlots')?.options.enabled).toBe(false);
    expect(root!.root.findAllByType('iframe')).toHaveLength(0);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it.each([false, true])('keeps ended replay=%s guides available without changing the ended gate', async broadcastReplayEnabled => {
    f.experience = { ...fixture, broadcastEndedAt: '2026-12-17T20:00:00Z', broadcastReplayEnabled };
    await mountExperience();
    expectSafeGuide(OLOGY_LIVE_ENDED_HELP_PATH, 'Ended & replay guide');
    expect(f.queries.find(query => query.name === 'getAvailableSlots')?.options.enabled).toBe(false);
    expect(root!.root.findAllByType('iframe')).toHaveLength(0);
    expect(root!.root.findAllByType('textarea')).toHaveLength(0);
    if (!broadcastReplayEnabled) {
      expect(nodeText(root!.root)).toContain('This broadcast has ended');
      expect(root!.root.findAllByType('a').some(link => String(link.props.href).includes('youtube.com'))).toBe(false);
    } else expect(button('Watch replay')).toBeDefined();
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it('does not bypass private booked-access gates or change an unsent viewer note', async () => {
    f.experience = { ...fixture, price: '20.00', capacityType: 'small_group', linkSentAfterBooking: true, publicBroadcastUrl: null };
    await mountExperience();
    await act(async () => root!.root.findByType('textarea').props.onChange({ target: { value: 'Unsaved booking note' } }));
    expectSafeGuide(OLOGY_LIVE_BOOKED_HELP_PATH, 'Booked-session guide');
    expect(root!.root.findByType('textarea').props.value).toBe('Unsaved booking note');
    expect(f.queries.find(query => query.name === 'getAvailableSlots')?.options.enabled).toBe(true);
    expect(root!.root.findAllByType('iframe')).toHaveLength(0);
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it('adds the safe booked-session guide to actual My Sessions without changing its query or actions', async () => {
    await mount(<MySessions />);
    expectSafeGuide(OLOGY_LIVE_BOOKED_HELP_PATH, 'Booked-session guide');
    expect(f.queries).toEqual([{ name: 'getMyFanSessions', input: { status: 'upcoming' }, options: undefined }]);
    expect(nodeText(root!.root)).toContain('No upcoming sessions found');
    expect(f.mutate).not.toHaveBeenCalled();
  });
  it.each([false, true])('keeps the end dialog replay choice intact with pending=%s and a native guide', async pending => {
    const save = vi.fn(), cancel = vi.fn();
    await mount(<OlogyLiveEndBroadcastDialog experience={{ id: 7, title: fixture.title }} pending={pending} onSave={save} onCancel={cancel} />);
    expectSafeGuide(OLOGY_LIVE_ENDED_HELP_PATH, 'Ended & replay guide');
    const checkbox = root!.root.findByProps({ type: 'checkbox' });
    expect(checkbox.props.checked).toBe(false);
    expect(checkbox.props.disabled).toBe(pending);
    expect(save).not.toHaveBeenCalled(); expect(cancel).not.toHaveBeenCalled();
  });
  it('uses the same native non-submitting anchor safely inside an unsaved form', async () => {
    const submit = vi.fn();
    function Draft() {
      const [value, setValue] = useState('Draft');
      return <form onSubmit={submit}>
        <input value={value} onChange={event => setValue(event.target.value)} />
        <OlogyLiveHelpLink href={OLOGY_LIVE_HELP_PATH}>Hosting guide</OlogyLiveHelpLink>
      </form>;
    }
    await mount(<Draft />);
    await act(async () => root!.root.findByType('input').props.onChange({ target: { value: 'Unsaved changes' } }));
    expectSafeGuide(OLOGY_LIVE_HELP_PATH, 'Hosting guide');
    expect(root!.root.findByType('input').props.value).toBe('Unsaved changes');
    expect(root!.root.findAllByType('button')).toHaveLength(0);
    expect(submit).not.toHaveBeenCalled(); expect(f.mutate).not.toHaveBeenCalled();
  });
});
