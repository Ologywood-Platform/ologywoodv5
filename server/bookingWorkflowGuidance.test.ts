import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { getCanonicalNavigationAnswer, BOOKING_WORKFLOW_GUIDANCE, BOOKING_TIMING_GUIDANCE, WORKSPACE_SCHEDULE_GUIDANCE, RIDER_UPLOAD_GUIDANCE, CREATOR_SHOP_PURCHASE_GUIDANCE } from './routers/aiChat';
const help = readFileSync(new URL('../client/src/pages/Help.tsx', import.meta.url), 'utf8');
describe('shared booking lifecycle guidance', () => {
  it.each([
    'Why can I not confirm my booking?',
    'How do I sign a rider agreement?',
    'Can I approve the new booking version?',
    'Does a booking deposit complete the event?',
    'My booking payment was refunded',
    'Where is the booking checklist?',
    'Can I counteroffer the contract terms?',
    'How do I cancel my booking?',
  ])('routes the actual lifecycle question: %s', message => {
    expect(getCanonicalNavigationAnswer(message)).toBe(BOOKING_WORKFLOW_GUIDANCE);
  });
  it('explains exact version consent, explicit deposit and separate confirmation', () => {
    expect(BOOKING_WORKFLOW_GUIDANCE).toContain('Both actual parties');
    expect(BOOKING_WORKFLOW_GUIDANCE).toContain('version');
    expect(BOOKING_WORKFLOW_GUIDANCE).toContain('deposit');
    expect(BOOKING_WORKFLOW_GUIDANCE).toContain('booking-next-actions');
    expect(BOOKING_WORKFLOW_GUIDANCE).toContain('Legacy');
  });
  it('keeps timing, scheduling, PDF library and shop questions on their existing guides', () => {
    expect(getCanonicalNavigationAnswer('My booking end time is invalid')).toBe(BOOKING_TIMING_GUIDANCE);
    expect(getCanonicalNavigationAnswer('How do I schedule radio interviews?')).toBe(WORKSPACE_SCHEDULE_GUIDANCE);
    expect(getCanonicalNavigationAnswer('How do I upload a rider PDF?')).toBe(RIDER_UPLOAD_GUIDANCE);
    expect(getCanonicalNavigationAnswer('Can a guest buy merchandise without an account?')).toBe(CREATOR_SHOP_PURCHASE_GUIDANCE);
  });
  it('provides a deep-linked lifecycle article and truthful payment guidance', () => {
    expect(help).toContain("id: 'booking-next-actions'");
    expect(help).toContain('same saved package');
    expect(help).toContain('both actual parties');
    expect(help).toContain('Legacy');
    expect(help).toContain('refund');
  });
});
