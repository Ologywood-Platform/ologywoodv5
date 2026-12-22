import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectLiveFanBooking } from './services/ologyLivePaidLinkPolicy';

const fixture = vi.hoisted(() => ({ sessions: [] as any[], mutations: vi.fn() }));
vi.mock('../client/src/lib/trpc', () => ({ trpc: { ologyLivePhase2: {
  getMyFanSessions: { useQuery: () => ({ data: fixture.sessions, isLoading: false, refetch: vi.fn() }) },
  submitReview: { useMutation: () => ({ mutate: fixture.mutations, isPending: false }) },
} } }));
vi.mock('../client/src/components/SiteHeader', () => ({ SiteHeader: () => null }));
import MySessions from '../client/src/pages/OlogyLiveMySessions';

let root: ReactTestRenderer | undefined;
const link = 'https://meeting.example.test/private-room';
function session(patch: Record<string, unknown> = {}) {
  return {
    id: 101, status: 'confirmed', paymentStatus: 'paid', scheduledAt: new Date(Date.now() + 60_000), amount: '25.00',
    joinLink: link, experienceTitle: 'Fixture session', talentName: 'Fixture host', experienceDuration: 30,
    experiencePlatform: 'zoom', experienceCategory: 'music', ...patch,
  };
}
beforeEach(() => { vi.clearAllMocks(); fixture.sessions = []; });
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; });

describe('actual My Sessions accepts server-withheld links', () => {
  it.each([
    { status: 'pending', paymentStatus: 'unpaid' },
    { status: 'pending', paymentStatus: 'paid' },
    { status: 'confirmed', paymentStatus: 'unpaid' },
    { status: 'cancelled', paymentStatus: 'paid' },
    { status: 'confirmed', paymentStatus: 'refunded' },
  ])('renders $status/$paymentStatus with a null link and no external join target', async patch => {
    fixture.sessions = [projectLiveFanBooking(session(patch))];
    expect(fixture.sessions[0].joinLink).toBeNull();
    await act(async () => { root = create(<MySessions />); });
    expect(root!.root.findAllByType('a').some(anchor => anchor.props.href === link)).toBe(false);
    expect(JSON.stringify(root!.toJSON())).toContain('Fixture session');
    expect(fixture.mutations).not.toHaveBeenCalled();
  });
  it('renders confirmed paid sessions awaiting a host-supplied link safely', async () => {
    fixture.sessions = [session({ joinLink: null })];
    await act(async () => { root = create(<MySessions />); });
    expect(root!.root.findAllByType('a').some(anchor => anchor.props.href === link)).toBe(false);
  });
  it('retains the native join target for entitled confirmed sessions within the existing client window', async () => {
    fixture.sessions = [projectLiveFanBooking(session())];
    await act(async () => { root = create(<MySessions />); });
    const anchor = root!.root.findAllByType('a').find(node => node.props.href === link);
    expect(anchor?.props).toMatchObject({ href: link, target: '_blank', rel: 'noopener noreferrer' });
    expect(fixture.mutations).not.toHaveBeenCalled();
  });
});
