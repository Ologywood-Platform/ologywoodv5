import React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { Router } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messagingHelpArticles } from '../shared/messagingHelp';
import { ologyLiveHelpArticles, OLOGY_LIVE_SUPPORT_GUIDANCE } from '../shared/ologyLiveHelp';

vi.mock('@/components/SiteHeader', () => ({ default: () => null }));
vi.mock('@/utils/seoMeta', () => ({ setMetaTags: vi.fn(), pageMetaTags: { help: {} } }));
vi.mock('./_core/llm', () => ({ invokeLLM: vi.fn() }));
import Help, { getRequestedHelpArticle, MESSAGING_NOTIFICATION_HELP } from '../client/src/pages/Help';
import { getCanonicalNavigationAnswer, MESSAGING_NOTIFICATION_GUIDANCE, PLATFORM_FEE_GUIDANCE } from './routers/aiChat';

let root: ReactTestRenderer | undefined;
const text = (node: ReactTestInstance): string => node.children.map(child => typeof child === 'string' ? child : text(child)).join('');
async function mount(path = '/help') {
  const location = memoryLocation({ path });
  await act(async () => {
    root = create(<Router hook={location.hook} searchHook={location.searchHook}><Help /></Router>);
  });
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1; });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal('document', { getElementById: vi.fn(() => null) });
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

describe('real Messaging and Ology Live Help integration', () => {
  it('preserves all six legacy Ology Live FAQ links and uses unique shared IDs', () => {
    const ids = ologyLiveHelpArticles.map(article => article.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (let i = 1; i <= 6; i++) expect(getRequestedHelpArticle(`?article=ology-live-${i}`)?.category).toBe('Ology Live');
    expect(ids).toEqual(expect.arrayContaining(['ology-live-watch', 'ology-live-ended-replay', 'ology-live-troubleshooting']));
    expect(getRequestedHelpArticle('?article=not-a-guide')).toBeUndefined();
    expect(getRequestedHelpArticle('?article=producer-specialties')?.category).toBe('Getting Started');
    expect(getRequestedHelpArticle('?article=edu-enrollment-guide')?.answer).toContain('not an account registration or eligibility approval');
  });
  it.each(ologyLiveHelpArticles)('opens and focuses the real $id FAQ from its deep link', async article => {
    expect(getRequestedHelpArticle(`?article=${article.id}`)).toEqual(article);
    await mount(`/help?article=${article.id}`);
    const entry = root!.root.findByProps({ id: article.id });
    expect(entry.findByType('button').props['aria-expanded']).toBe(true);
    expect(text(root!.root.findByProps({ id: `${article.id}-answer` }))).toBe(article.answer);
    expect(document.getElementById).toHaveBeenCalledWith(article.id);
  });
  it.each(messagingHelpArticles)('opens the real $id Messaging guide with existing notification coverage intact', async article => {
    await mount(`/help?article=${article.id}`);
    expect(root!.root.findByProps({ id: article.id }).findByType('button').props['aria-expanded']).toBe(true);
    const answer = text(root!.root.findByProps({ id: `${article.id}-answer` }));
    expect(answer).toContain(article.answer);
    if (article.id === 'messaging-inbox') expect(answer).toContain(MESSAGING_NOTIFICATION_HELP);
  });
  it.each(['ology-live-watch', 'ology-live-ended-replay', 'ology-live-troubleshooting', 'messaging-troubleshooting'])('finds $id through the actual Help search', async id => {
    const article = getRequestedHelpArticle(`?article=${id}`)!;
    expect(article).toBeDefined();
    await mount();
    await act(async () => root!.root.findByProps({ placeholder: 'Search help articles...' }).props.onChange({ target: { value: article.question.toLowerCase() } }));
    const entry = root!.root.findByProps({ id });
    await act(async () => entry.findByType('button').props.onClick());
    expect(text(root!.root.findByProps({ id: `${id}-answer` }))).toContain(article.answer);
  });
  it('finds Twitch viewing through real Help search and opens the phone-size and replay guidance', async () => {
    await mount();
    await act(async () => root!.root.findByProps({ placeholder: 'Search help articles...' }).props.onChange({ target: { value: 'Twitch' } }));
    for (const id of ['ology-live-2', 'ology-live-watch', 'ology-live-ended-replay', 'ology-live-troubleshooting']) {
      const entry = root!.root.findByProps({ id });
      await act(async () => entry.findByType('button').props.onClick());
      expect(text(root!.root.findByProps({ id: `${id}-answer` }))).toContain('Twitch');
    }
    expect(getRequestedHelpArticle('?article=ology-live-watch')?.answer).toContain('400 by 300 pixels');
    expect(getRequestedHelpArticle('?article=ology-live-ended-replay')?.answer).toContain('stable URL');
  });
});

describe('canonical Ology Live assistant guidance', () => {
  it.each([
    'What is Ology Live?',
    'How do I watch an OlogyLive broadcast without booking?',
    'Where do I host an Ology Live session?',
    'How do I mark my Ology Live broadcast ended?',
    'Help with Ology Live replay',
    'How do I watch Twitch in Ology Live on my phone?',
    'How do I offer a Twitch replay on Ology Live?',
  ])('answers %s from the shared feature guidance', message => {
    expect(getCanonicalNavigationAnswer(message)).toBe(OLOGY_LIVE_SUPPORT_GUIDANCE);
  });
  it('keeps guidance concise and financial, messaging and unrelated questions separate', () => {
    expect(OLOGY_LIVE_SUPPORT_GUIDANCE.split(/\s+/).length).toBeLessThanOrEqual(150);
    expect(getCanonicalNavigationAnswer('What is the Ology Live platform fee?')).toBe(PLATFORM_FEE_GUIDANCE);
    expect(getCanonicalNavigationAnswer('How much can I earn with Ology Live?')).not.toBe(OLOGY_LIVE_SUPPORT_GUIDANCE);
    expect(getCanonicalNavigationAnswer('How do message notifications work?')).toBe(MESSAGING_NOTIFICATION_GUIDANCE);
    expect(getCanonicalNavigationAnswer('How do I end a YouTube stream?')).toBeNull();
    expect(getCanonicalNavigationAnswer('Does Ology Live grant copyright ownership?')).not.toBe(OLOGY_LIVE_SUPPORT_GUIDANCE);
  });
});
