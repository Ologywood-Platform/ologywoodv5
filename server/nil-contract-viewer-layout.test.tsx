import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

const fixture = vi.hoisted(() => ({
  existingContract: null as any,
  generate: vi.fn(),
  download: vi.fn(),
  sign: vi.fn(),
}));
vi.mock('@/lib/trpc', () => ({ trpc: { riderContract: {
  generateNILContract: { useQuery: (...args: any[]) => { fixture.generate(...args); return { data: null, isLoading: false }; } },
  getForBooking: { useQuery: () => ({ data: fixture.existingContract }) },
  downloadNILContractPdf: { useMutation: () => ({ mutateAsync: fixture.download }) },
  sign: { useMutation: () => ({ mutateAsync: fixture.sign }) },
} } }));
vi.mock('dompurify', () => ({ default: { sanitize: (html: string) => html } }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/SignaturePad', () => ({ SignaturePad: () => <div>Fixture signature pad</div> }));
import { NILContractViewer } from '../client/src/components/NILContractViewer';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let view: ReactTestRenderer | undefined;
const nodeText = (node: any): string => typeof node === 'string' ? node : (node.children ?? []).map(nodeText).join('');
const classes = (node: any) => new Set((node.props.className ?? '').split(/\s+/));
const parentDiv = (node: any) => {
  let parent = node.parent;
  while (parent && parent.type !== 'div') parent = parent.parent;
  return parent;
};

beforeEach(() => {
  vi.clearAllMocks();
  fixture.existingContract = null;
});
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
});

// react-test-renderer checks the permanent responsive utility contract; the
// fixture-only Chromium harness measures real 390px and 1280px layout widths.
describe('mounted NIL contract responsive header', () => {
  it.each([
    [[], 'Pending Signatures'],
    [[{ role: 'artist', signedAt: '2026-12-01T00:00:00Z' }], 'Signed by Talent'],
    [[{ role: 'venue', signedAt: '2026-12-01T00:00:00Z' }], 'Signed by Booker'],
    [[{ role: 'artist', signedAt: '2026-12-01T00:00:00Z' }, { role: 'venue', signedAt: '2026-12-01T00:00:00Z' }], 'Fully Executed'],
  ])('stacks the title and wraps badges for %s without hiding either label', async (signatures, label) => {
    fixture.existingContract = { signatures };
    await act(async () => { view = create(<NILContractViewer bookingId={999901} currentUserRole="venue" />); });
    const header = view!.root.findAllByType('div').find(node => node.props['data-slot'] === 'card-header')!;
    const title = header.findAllByType('div').find(node => node.props['data-slot'] === 'card-title')!;
    const titleGroup = parentDiv(title);
    const row = parentDiv(titleGroup);
    const badges = header.findAllByType('span').filter(node => node.props['data-slot'] === 'badge');
    expect(badges).toHaveLength(2);
    expect(nodeText(title)).toBe('NIL Engagement Contract');
    expect(badges.map(nodeText)).toEqual([label, 'Readiness Template']);
    for (const utility of ['flex', 'flex-col', 'sm:flex-row', 'items-start', 'justify-between', 'min-w-0', 'gap-3']) {
      expect(classes(row).has(utility), `header must include ${utility}`).toBe(true);
    }
    expect(classes(titleGroup).has('min-w-0')).toBe(true);
    expect(classes(titleGroup).has('flex-1')).toBe(true);
    const badgeGroup = parentDiv(badges[0]);
    expect(parentDiv(badges[1])).toBe(badgeGroup);
    for (const utility of ['flex', 'flex-wrap', 'min-w-0', 'max-w-full', 'items-center', 'gap-2', 'sm:justify-end']) {
      expect(classes(badgeGroup).has(utility), `badge group must include ${utility}`).toBe(true);
    }
    for (const node of [row, titleGroup, title, badgeGroup]) {
      expect(classes(node).has('overflow-hidden')).toBe(false);
      expect(classes(node).has('truncate')).toBe(false);
    }
    expect(fixture.generate).toHaveBeenCalledWith({ bookingId: 999901 }, { enabled: false });
    expect(fixture.download).not.toHaveBeenCalled();
    expect(fixture.sign).not.toHaveBeenCalled();
  });
});
