import React, { useState } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { Router } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRODUCER_ROLE_OPTIONS, type ProducerRole } from '../shared/producerRoles';
import { TALENT_TYPE_OPTIONS } from '../shared/talentTypes';

const f = vi.hoisted(() => ({
  user: { id: 17, name: 'Fixture Creator', role: 'artist', emailVerified: true, email: 'creator@example.test' },
  profile: null as any,
  create: vi.fn(), update: vi.fn(), upload: vi.fn(), nilSave: vi.fn(), refetch: vi.fn(),
  createOptions: undefined as any,
  toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() },
}));
vi.mock('../client/src/lib/trpc', () => ({ trpc: {
  artist: {
    getMyProfile: { useQuery: () => ({ data: f.profile, isLoading: false, refetch: f.refetch }) },
    getCities: { useQuery: () => ({ data: [] }) },
    createProfile: { useMutation: (options: any) => {
      f.createOptions = options;
      return { mutate: f.create, isPending: false };
    } },
    updateProfile: { useMutation: () => ({ mutate: f.update, isPending: false }) },
    uploadProfilePhoto: { useMutation: () => ({ mutate: f.upload, mutateAsync: f.upload, isPending: false }) },
  },
  nilCompliance: { saveProfile: { useMutation: () => ({ mutateAsync: f.nilSave, isPending: false }) } },
} }));
vi.mock('../client/src/_core/hooks/useAuth', () => ({ useAuth: () => ({ user: f.user }) }));
vi.mock('sonner', () => ({ toast: f.toast }));
// Unrelated page wrappers only; form controls, LocationInput, selector and routing stay real.
vi.mock('../client/src/components/SiteHeader', () => ({ default: () => null }));
vi.mock('../client/src/components/PageBreadcrumb', () => ({ default: () => null }));
vi.mock('../client/src/components/TouringSection', () => ({ default: () => null }));
vi.mock('../client/src/components/TipQRCode', () => ({ TipQRPreview: () => null }));

import ArtistOnboarding from '../client/src/pages/ArtistOnboarding';
import ArtistEditProfile from '../client/src/pages/ArtistEditProfile';
import ProducerRoleSelector from '../client/src/components/ProducerRoleSelector';

const draftKey = 'ologywood.artist-onboarding.v2.17';
const roleValues = PRODUCER_ROLE_OPTIONS.map(option => option.value);
const basicDraft = {
  currentStep: 1, artistName: 'Fixture Creator', city: 'Atlanta', state: 'GA', country: 'US',
  creatorRightsAcknowledged: true, bio: 'Keep this biography.', genres: ['Jazz'],
  touringPartySize: '2', feeRangeMin: '100', websiteUrl: 'https://creator.example.test',
};
const profileFixture = {
  id: 27, userId: 17, artistName: 'Fixture Creator', talentType: 'artist',
  bio: 'Keep this biography.', genre: ['Jazz'], location: 'Atlanta, GA', city: 'Atlanta', state: 'GA',
  country: 'US', touringPartySize: 2, feeRangeMin: 100, websiteUrl: 'https://creator.example.test',
  sportCategory: 'Basketball', sportPosition: 'Guard', sportTeam: 'Fixture Team',
  athleteStats: [{ label: 'PPG', value: '12' }], athleteAchievements: [{ title: 'Fixture Award' }],
  socialLinks: { instagram: 'https://instagram.com/fixture' },
};
let root: ReactTestRenderer | undefined;
let location: ReturnType<typeof memoryLocation>;
let storage: Map<string, string>;
const text = () => JSON.stringify(root!.toJSON());
const nodeText = (node: ReactTestInstance): string => node.children.map(child =>
  typeof child === 'string' ? child : nodeText(child)).join('');
const button = (label: string) => root!.root.findAllByType('button').find(node => nodeText(node).trim() === label)!;
const categoryButton = (label: string) => root!.root.findAllByType('button').find(node =>
  nodeText(node).startsWith(label) && node.props.className?.includes('border-2'))!;
const roleInput = (role: ProducerRole) => root!.root.findAllByType('input').find(node =>
  node.props.type === 'checkbox' && node.props.value === role)!;
const selectedRoles = () => roleValues.filter(role => roleInput(role).props.checked);
const savedDraft = () => JSON.parse(storage.get(draftKey)!);
async function click(node: ReactTestInstance) {
  expect(node).toBeDefined();
  await act(async () => node.props.onClick({ defaultPrevented: false }));
}
async function select(role: ProducerRole, checked: boolean) {
  await act(async () => roleInput(role).props.onChange({ target: { checked } }));
}
async function mount(component: React.ReactElement, path = '/onboarding/artist') {
  location = memoryLocation({ path, record: true });
  await act(async () => { root = create(<Router hook={location.hook}>{component}</Router>); });
}
async function unmount() {
  await act(async () => root?.unmount());
  root = undefined;
}
beforeEach(() => {
  vi.clearAllMocks();
  f.profile = null;
  f.createOptions = undefined;
  storage = new Map();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  vi.stubGlobal('window', {
    setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout,
    innerWidth: 375, innerHeight: 812,
  });
  vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
});
afterEach(async () => { await unmount(); vi.unstubAllGlobals(); });

describe('shared mounted ProducerRoleSelector', () => {
  it('uses labeled native checkboxes and an optional explained group, selects all three and clears all', async () => {
    const changes = vi.fn();
    function Harness() {
      const [roles, setRoles] = useState<ProducerRole[]>([]);
      return <ProducerRoleSelector value={roles} onChange={next => { changes(next); setRoles(next); }} />;
    }
    await mount(<Harness />);
    expect(selectedRoles()).toEqual([]);
    const fieldset = root!.root.findByType('fieldset');
    expect(nodeText(root!.root.findByType('legend'))).toBe('Producer specialties (optional)');
    expect(root!.root.findByProps({ id: fieldset.props['aria-describedby'] }).type).toBe('p');
    for (const option of PRODUCER_ROLE_OPTIONS) {
      const input = roleInput(option.value);
      const label = root!.root.findByProps({ htmlFor: input.props.id });
      expect(nodeText(label)).toBe(option.label);
      expect(label.props.className).toContain('min-h-11');
      await select(option.value, true);
    }
    expect(selectedRoles()).toEqual(roleValues);
    expect(changes).toHaveBeenLastCalledWith(roleValues);
    for (const role of roleValues) await select(role, false);
    expect(selectedRoles()).toEqual([]);
    expect(changes).toHaveBeenLastCalledWith([]);
  });
});

describe('mounted onboarding producer specialties', () => {
  it('keeps all three specialties and existing fields through every creator category, draft resume and creation', async () => {
    storage.set(draftKey, JSON.stringify(basicDraft));
    await mount(<ArtistOnboarding />);
    for (const role of roleValues) await select(role, true);
    for (const category of TALENT_TYPE_OPTIONS) {
      await click(categoryButton(category.label));
      expect(selectedRoles()).toEqual(roleValues);
      expect(savedDraft()).toMatchObject({ producerRoles: roleValues, genres: ['Jazz'], bio: basicDraft.bio });
    }
    await click(categoryButton('Music Artist'));
    await unmount();
    await mount(<ArtistOnboarding />);
    expect(selectedRoles()).toEqual(roleValues);
    expect(text()).toContain('Welcome back — resume your setup');
    await click(button('Continue setup'));
    await click(button('Next'));
    expect(text()).toContain('Performance Details');
    await click(button('Next'));
    expect(text()).toContain('Connect Your Socials');
    await click(button('Complete Setup'));
    expect(f.create).toHaveBeenCalledTimes(1);
    expect(f.create).toHaveBeenCalledWith(expect.objectContaining({
      producerRoles: roleValues, talentType: 'artist', artistName: basicDraft.artistName,
      bio: basicDraft.bio, genre: ['Jazz'], city: 'Atlanta', state: 'GA',
      touringPartySize: 2, feeRangeMin: 100, websiteUrl: basicDraft.websiteUrl,
    }));
    expect(f.upload).not.toHaveBeenCalled();
    expect(f.nilSave).not.toHaveBeenCalled();
    await act(async () => f.createOptions.onSuccess());
    expect(storage.has(draftKey)).toBe(false);
    expect(location.history?.at(-1)).toBe('/dashboard');
  });

  it('autosaves explicit clearing and submits [] after returning from later steps', async () => {
    storage.set(draftKey, JSON.stringify({ ...basicDraft, producerRoles: roleValues }));
    await mount(<ArtistOnboarding />);
    await click(button('Next'));
    await click(button('Back'));
    for (const role of roleValues) await select(role, false);
    expect(savedDraft().producerRoles).toEqual([]);
    await unmount();
    await mount(<ArtistOnboarding />);
    expect(selectedRoles()).toEqual([]);
    await click(button('Next'));
    await click(button('Next'));
    await click(button('Complete Setup'));
    expect(f.create).toHaveBeenCalledWith(expect.objectContaining({ producerRoles: [], genre: ['Jazz'] }));
  });

  it.each([
    { label: 'missing legacy field', value: undefined, expected: [] },
    { label: 'null legacy field', value: null, expected: [] },
    { label: 'malformed string', value: 'not-json', expected: [] },
    { label: 'object', value: { music_producer: true }, expected: [] },
    { label: 'duplicate and unknown values', value: ['video_content_producer', 'unknown', null, 'music_producer', 'music_producer'], expected: ['music_producer', 'video_content_producer'] },
    { label: 'serialized array', value: '["film_tv_producer","invalid"]', expected: ['film_tv_producer'] },
  ])('safely restores and submits normalized $label draft input', async ({ value, expected }) => {
    storage.set(draftKey, JSON.stringify({ ...basicDraft, producerRoles: value }));
    await mount(<ArtistOnboarding />);
    expect(selectedRoles()).toEqual(expected);
    expect(savedDraft().producerRoles).toEqual(expected);
    await click(button('Next'));
    await click(button('Next'));
    await click(button('Complete Setup'));
    expect(f.create).toHaveBeenCalledWith(expect.objectContaining({ producerRoles: expected }));
  });

  it('recognizes a specialty-only draft as resumable progress', async () => {
    storage.set(draftKey, JSON.stringify({ producerRoles: ['film_tv_producer'] }));
    await mount(<ArtistOnboarding />);
    expect(text()).toContain('Welcome back — resume your setup');
    expect(selectedRoles()).toEqual(['film_tv_producer']);
  });

  it('starts with no specialties and does not bypass existing required-field or Bill of Rights validation', async () => {
    await mount(<ArtistOnboarding />);
    expect(selectedRoles()).toEqual([]);
    expect(savedDraft().producerRoles).toEqual([]);
    await select('music_producer', true);
    await click(button('Next'));
    expect(f.toast.error).toHaveBeenLastCalledWith('Please enter your artist name');
    await act(async () => root!.root.findByProps({ id: 'artistName', value: '' }).props.onChange({ target: { value: 'Fixture Creator' } }));
    await click(button('Next'));
    expect(f.toast.error).toHaveBeenLastCalledWith('Please enter your city and state — this helps venues find local talent');
    await act(async () => root!.root.findByProps({ role: 'combobox' }).props.onChange({ target: { value: 'Atlanta' } }));
    await act(async () => root!.root.findAllByType('select')[0].props.onChange({ target: { value: 'GA' } }));
    await click(button('Next'));
    expect(f.toast.error).toHaveBeenLastCalledWith('Please acknowledge the Creator Bill of Rights to continue');
    expect(f.create).not.toHaveBeenCalled();
    expect(selectedRoles()).toEqual(['music_producer']);
  });

  it('does not treat producer specialties as the required genre selection', async () => {
    storage.set(draftKey, JSON.stringify({ ...basicDraft, genres: [], producerRoles: roleValues }));
    await mount(<ArtistOnboarding />);
    await click(button('Next'));
    await click(button('Next'));
    expect(f.toast.error).toHaveBeenLastCalledWith('Please select at least one genre');
    expect(text()).toContain('Performance Details');
    expect(f.create).not.toHaveBeenCalled();
    await click(button('Back'));
    expect(selectedRoles()).toEqual(roleValues);
  });

  it('preserves athlete step validation and specialty selections on back navigation', async () => {
    storage.set(draftKey, JSON.stringify({ ...basicDraft, talentType: 'athlete', producerRoles: ['film_tv_producer'] }));
    await mount(<ArtistOnboarding />);
    await click(button('Next'));
    expect(text()).toContain('Athlete Details');
    expect(text()).toContain('Private NIL readiness profile');
    await click(button('Next'));
    expect(f.toast.error).toHaveBeenLastCalledWith('Please select your sport');
    await click(button('Back'));
    expect(selectedRoles()).toEqual(['film_tv_producer']);
    expect(f.nilSave).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
  });
});

describe('mounted edit profile producer specialties', () => {
  it('initializes all specialties, keeps unrelated fields across every category, and explicitly saves clearing', async () => {
    f.profile = { ...profileFixture, producerRoles: roleValues };
    await mount(<ArtistEditProfile />, '/profile/edit');
    expect(selectedRoles()).toEqual(roleValues);
    for (const category of TALENT_TYPE_OPTIONS) {
      await click(categoryButton(category.label));
      expect(selectedRoles()).toEqual(roleValues);
    }
    await click(categoryButton('Music Artist'));
    for (const role of roleValues) await select(role, false);
    await click(button('Save Changes'));
    expect(f.update).toHaveBeenCalledWith(expect.objectContaining({
      producerRoles: [], talentType: 'artist', bio: profileFixture.bio, genre: ['Jazz'],
      sportCategory: 'Basketball', sportPosition: 'Guard', sportTeam: 'Fixture Team',
      athleteStats: profileFixture.athleteStats, athleteAchievements: profileFixture.athleteAchievements,
      touringPartySize: 2, feeRangeMin: 100, websiteUrl: profileFixture.websiteUrl,
      socialLinks: expect.objectContaining({ instagram: profileFixture.socialLinks.instagram }),
    }));
    for (const role of roleValues) await select(role, true);
    await click(button('Save Changes'));
    expect(f.update).toHaveBeenLastCalledWith(expect.objectContaining({ producerRoles: roleValues }));
    expect(f.upload).not.toHaveBeenCalled();
  });

  it.each([
    { label: 'missing legacy field', value: undefined, expected: [] },
    { label: 'null legacy field', value: null, expected: [] },
    { label: 'malformed string', value: 'not-json', expected: [] },
    { label: 'object', value: { music_producer: true }, expected: [] },
    { label: 'duplicate and unknown values', value: ['video_content_producer', 'unknown', null, 'music_producer', 'music_producer'], expected: ['music_producer', 'video_content_producer'] },
    { label: 'serialized array', value: '["film_tv_producer","invalid"]', expected: ['film_tv_producer'] },
  ])('safely initializes and saves normalized $label profile input', async ({ value, expected }) => {
    f.profile = { ...profileFixture, producerRoles: value };
    await mount(<ArtistEditProfile />, '/profile/edit');
    expect(selectedRoles()).toEqual(expected);
    await click(button('Save Changes'));
    expect(f.update).toHaveBeenCalledWith(expect.objectContaining({ producerRoles: expected, artistName: profileFixture.artistName }));
  });

  it('keeps profile-name validation when specialties are selected', async () => {
    f.profile = { ...profileFixture, producerRoles: ['music_producer'] };
    await mount(<ArtistEditProfile />, '/profile/edit');
    await act(async () => root!.root.findAllByType('input').find(node => node.props.id === 'artistName')!.props.onChange({ target: { value: ' ' } }));
    await click(button('Save Changes'));
    expect(f.toast.error).toHaveBeenLastCalledWith('Artist name is required');
    expect(f.update).not.toHaveBeenCalled();
  });
});
