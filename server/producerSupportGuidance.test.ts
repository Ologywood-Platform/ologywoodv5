import { describe, expect, it, vi } from 'vitest';
vi.mock('./_core/llm', () => ({ invokeLLM: vi.fn() }));
import { getCanonicalNavigationAnswer, MY_OLOGY_GUIDANCE } from './routers/aiChat';
import { MESSAGING_SUPPORT_GUIDANCE } from '../shared/messagingHelp';
import { PRODUCER_SPECIALTIES_HELP_PATH, PRODUCER_SPECIALTIES_SUPPORT_GUIDANCE } from '../shared/producerHelp';

describe('canonical producer specialty support', () => {
  it.each([
    'Is Producer a role for creators on the platform?',
    'How do I add Music Producer to my profile?',
    'How do I change my Film/TV Producer specialties?',
    'Where do I find Video/Content Producers in Browse?',
    'Can I select multiple producer specialties on one account?',
    'Remove producer specialties from my profile',
  ])('routes %s accurately without a model call', message => {
    expect(getCanonicalNavigationAnswer(message)).toBe(PRODUCER_SPECIALTIES_SUPPORT_GUIDANCE);
  });
  it('links the same user-facing guide and avoids permission or verification promises', () => {
    expect(PRODUCER_SPECIALTIES_SUPPORT_GUIDANCE).toContain(PRODUCER_SPECIALTIES_HELP_PATH);
    expect(PRODUCER_SPECIALTIES_SUPPORT_GUIDANCE).toContain('not a separate account or permission role');
    expect(PRODUCER_SPECIALTIES_SUPPORT_GUIDANCE).toContain('Existing profiles stay unassigned');
    expect(PRODUCER_SPECIALTIES_SUPPORT_GUIDANCE.split(/\s+/).length).toBeLessThan(150);
  });
  it.each([
    'How do I add compression like a music producer?',
    'What royalties does a producer receive on their profile?',
    'Does the producer specialty grant copyright ownership?',
    'How do I add a producer to my production?',
    'How do I add a producer to my booking?',
    'How do I change producer pricing?',
    'How does billing work for a producer account?',
  ])('does not hijack %s with setup instructions', message => {
    expect(getCanonicalNavigationAnswer(message)).not.toBe(PRODUCER_SPECIALTIES_SUPPORT_GUIDANCE);
  });
  it('preserves messaging and unrelated navigation guidance', () => {
    expect(getCanonicalNavigationAnswer('How does messaging a producer work?')).toBe(MESSAGING_SUPPORT_GUIDANCE);
    expect(getCanonicalNavigationAnswer('Where is My Ology?')).toBe(MY_OLOGY_GUIDANCE);
    expect(getCanonicalNavigationAnswer('What is a compressor?')).toBeNull();
  });
});
