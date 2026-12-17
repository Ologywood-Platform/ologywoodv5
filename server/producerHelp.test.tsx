import React, { useState } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { Router } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRODUCER_ROLE_OPTIONS, type ProducerRole } from '../shared/producerRoles';
import { PRODUCER_SPECIALTIES_HELP_PATH, producerHelpArticles } from '../shared/producerHelp';

// Keep the Help page, FAQ lookup/search, selector and routing real.
vi.mock('@/components/SiteHeader', () => ({ default: () => null }));
vi.mock('@/utils/seoMeta', () => ({ setMetaTags: vi.fn(), pageMetaTags: { help: {} } }));

import Help, { getRequestedHelpArticle } from '../client/src/pages/Help';
import ProducerRoleSelector from '../client/src/components/ProducerRoleSelector';

let root: ReactTestRenderer | undefined;
const roleValues = PRODUCER_ROLE_OPTIONS.map(option => option.value);
const answer = () => getRequestedHelpArticle('?article=producer-specialties')!.answer;
const nodeText = (node: ReactTestInstance): string => node.children.map(child =>
  typeof child === 'string' ? child : nodeText(child)).join('');
const roleInput = (role: ProducerRole) => root!.root.findAllByType('input').find(node =>
  node.props.type === 'checkbox' && node.props.value === role)!;
const selectedRoles = () => roleValues.filter(role => roleInput(role).props.checked);
const guideLink = () => root!.root.findByType('a');
async function mount(component: React.ReactElement, path = '/help') {
  const location = memoryLocation({ path });
  await act(async () => {
    root = create(<Router hook={location.hook} searchHook={location.searchHook}>{component}</Router>);
  });
}
async function select(role: ProducerRole, checked: boolean) {
  await act(async () => roleInput(role).props.onChange({ target: { checked } }));
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal('document', { getElementById: vi.fn(() => null) });
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

describe('producer specialties help article', () => {
  it('registers exactly one Getting Started article in the real FAQ lookup', () => {
    expect(producerHelpArticles).toHaveLength(1);
    expect(getRequestedHelpArticle('?article=producer-specialties')).toEqual(producerHelpArticles[0]);
    expect(getRequestedHelpArticle('?article=producer-specialties')?.category).toBe('Getting Started');
    expect(PRODUCER_SPECIALTIES_HELP_PATH).toBe('/help?article=producer-specialties');
  });

  it('keeps unknown or missing requests safe and existing FAQs available', () => {
    expect(getRequestedHelpArticle('?article=not-a-real-guide')).toBeUndefined();
    expect(getRequestedHelpArticle('')).toBeUndefined();
    expect(getRequestedHelpArticle('?article=')).toBeUndefined();
    expect(getRequestedHelpArticle('?article=getting-started-1')?.question).toBe('How do I create an account?');
    expect(getRequestedHelpArticle('?article=booking-pricing-and-lineup')?.question)
      .toBe('How do booking estimates, offers and performers or crew work?');
    expect(getRequestedHelpArticle('?article=edu-enrollment-guide')?.answer)
      .toContain('not an account registration or eligibility approval');
  });

  it('explains owner opt-in, multiple or empty selections and unchanged creator metadata', () => {
    for (const text of [
      'Dashboard → Edit Profile → Producer specialties (optional)', 'then choose Save Changes',
      'one, multiple, all three, or none', 'existing profile', 'do not need an extra account',
      'All creator profile types are eligible', 'profile type and genres unchanged',
      'uncheck all three and choose Save Changes', 'empty selection ([])',
      'Existing creators remain unassigned until the profile owner chooses and saves',
    ]) expect(answer()).toContain(text);
    for (const option of PRODUCER_ROLE_OPTIONS) expect(answer()).toContain(option.label);
  });

  it('distinguishes the local onboarding draft, explicit saving and public badges', () => {
    for (const text of [
      'local autosaved draft on this browser', 'not a saved public profile',
      'Complete Setup submits the new profile', 'Save Changes saves edits to an existing profile',
      'readable badges on the public profile and Browse cards',
      'new tab so your current form draft stays open', 'does not save or submit the form',
    ]) expect(answer()).toContain(text);
  });

  it('documents combined discovery filters and readable search without permission or rights claims', () => {
    for (const text of [
      'singular Producer specialty filter selects one specialty at a time',
      'combines with the talent category and other active filters', 'does not replace them',
      'All producer specialties', 'Clear producer specialty filter', 'remove only that filter',
      'Reset or Clear All clears the combined search and filters', 'returns results to page 1',
      'Browse text search and header search can match the readable specialty labels',
      'not permission roles, verification, or a grant of royalties or rights',
    ]) expect(answer()).toContain(text);
  });

  it('opens the real rendered FAQ answer from the article query parameter', async () => {
    await mount(<Help />, PRODUCER_SPECIALTIES_HELP_PATH);
    const article = root!.root.findByProps({ id: 'producer-specialties' });
    const toggle = article.findByType('button');
    expect(toggle.props['aria-expanded']).toBe(true);
    expect(toggle.props['aria-controls']).toBe('producer-specialties-answer');
    expect(nodeText(root!.root.findByProps({ id: 'producer-specialties-answer' }))).toBe(answer());
    expect(document.getElementById).toHaveBeenCalledWith('producer-specialties');
  });

  it.each(PRODUCER_ROLE_OPTIONS)('is findable by the readable $label through actual Help search', async option => {
    await mount(<Help />);
    const search = root!.root.findByProps({ placeholder: 'Search help articles...' });
    await act(async () => search.props.onChange({ target: { value: option.label.toLowerCase() } }));
    const article = root!.root.findByProps({ id: 'producer-specialties' });
    expect(nodeText(article)).toContain(producerHelpArticles[0].question);
    await act(async () => article.findByType('button').props.onClick());
    expect(nodeText(root!.root.findByProps({ id: 'producer-specialties-answer' }))).toContain(option.label);
  });
});

describe('rendered producer selector support link', () => {
  it('uses a labeled draft-safe native anchor with keyboard focus and a minimum 44px target', async () => {
    await mount(<ProducerRoleSelector value={[]} onChange={vi.fn()} />);
    const link = guideLink();
    expect(link.type).toBe('a');
    expect(nodeText(link)).toBe('How producer specialties work');
    expect(link.props.href).toBe(PRODUCER_SPECIALTIES_HELP_PATH);
    expect(link.props.target).toBe('_blank');
    expect(link.props.rel).toBe('noopener noreferrer');
    expect(link.props.className).toContain('min-h-[44px]');
    expect(link.props.className).toContain('focus-visible:outline');
    expect(link.props.tabIndex).not.toBe(-1);
    expect(link.props.role).toBeUndefined();
    expect(link.props.type).toBeUndefined();
    expect(root!.root.findByType('fieldset').findByType('a')).toBe(link);
  });

  it('keeps real checkbox callback values through selection and clearing without any submit control', async () => {
    const changes = vi.fn();
    const submit = vi.fn();
    function Harness() {
      const [roles, setRoles] = useState<ProducerRole[]>([]);
      return <form onSubmit={submit}>
        <ProducerRoleSelector value={roles} onChange={next => { changes(next); setRoles(next); }} />
      </form>;
    }
    await mount(<Harness />);
    expect(selectedRoles()).toEqual([]);
    expect(changes).not.toHaveBeenCalled();
    expect(guideLink().props.onClick).toBeUndefined();
    expect(guideLink().props.onSubmit).toBeUndefined();
    expect(root!.root.findAllByType('button')).toHaveLength(0);
    for (let index = 0; index < roleValues.length; index++) {
      await select(roleValues[index], true);
      expect(changes).toHaveBeenLastCalledWith(roleValues.slice(0, index + 1));
      expect(selectedRoles()).toEqual(roleValues.slice(0, index + 1));
    }
    expect(guideLink().props.target).toBe('_blank');
    for (const role of roleValues) await select(role, false);
    expect(changes).toHaveBeenLastCalledWith([]);
    expect(selectedRoles()).toEqual([]);
    expect(changes).toHaveBeenCalledTimes(roleValues.length * 2);
    expect(submit).not.toHaveBeenCalled();
    expect(guideLink().props.href).toBe(PRODUCER_SPECIALTIES_HELP_PATH);
  });
});
