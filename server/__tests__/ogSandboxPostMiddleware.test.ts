import { describe, expect, it, vi } from 'vitest';
vi.mock('../db', () => ({ getDb: vi.fn().mockResolvedValue(null) }));
import { seoRepository, seoRequest, htmlMeta } from '../testSupport/seoPipeline';

describe('Sandbox Post Open Graph public SEO pipeline', () => {
  it('renders the active current post at the clean talent URL with its post image', async () => {
    const post = {
      id: 81, content: 'Sketching the next chapter today.', mediaType: 'image',
      mediaUrl: 'https://cdn.example.com/current-sketch.webp', mediaThumbnailUrl: null,
      artistUserId: 7, artistName: 'Dawud Anyabwile', profilePhotoUrl: 'https://cdn.example.com/dawud.webp',
    };
    const repo = seoRepository({ artist: vi.fn().mockResolvedValue({ id: 12, artistName: 'Dawud Anyabwile' }), sandbox: vi.fn().mockResolvedValue(post) });
    const response = await seoRequest('/artist/dawud-anyabwile/sandbox', repo);
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('text/html');
    expect(htmlMeta(response.text, 'og:title')).toContain('Dawud Anyabwile');
    expect(htmlMeta(response.text, 'og:title')).toContain('Sandbox Post | OlogyWood');
    expect(htmlMeta(response.text, 'og:description')).toContain(post.content);
    expect(response.text).toContain('https://www.ologywood.com/artist/dawud-anyabwile/sandbox');
    expect(response.text).toContain('https://www.ologywood.com/api/og-image/sandbox-post/81');
    expect(htmlMeta(response.text, 'og:type')).toBe('article');
    expect(repo.artist).toHaveBeenCalledWith('dawud-anyabwile');
    expect(repo.sandbox).toHaveBeenCalledWith(12);
  });
  it('does not render post metadata when the current post is missing or hidden', async () => {
    const response = await seoRequest('/artist/dawud-anyabwile/sandbox', seoRepository({ artist: vi.fn().mockResolvedValue({ id: 12, artistName: 'Dawud Anyabwile' }) }));
    expect(response.status).toBe(404);
    expect(response.headers['x-robots-tag']).toContain('noindex');
    expect(response.text).not.toContain('Sandbox Post |');
    expect(response.text).not.toContain('rel="canonical"');
  });
  it('does not render post metadata for a non-owner team-member account', async () => {
    // The public repository returns null after the owner/team eligibility check.
    const repo = seoRepository({ artist: vi.fn().mockResolvedValue({ id: 99, artistName: 'Test Profile' }), sandbox: vi.fn().mockResolvedValue(null) });
    const response = await seoRequest('/artist/test-profile/sandbox', repo);
    expect(repo.sandbox).toHaveBeenCalledWith(99);
    expect(response.status).toBe(404);
    expect(response.headers['x-robots-tag']).toContain('noindex');
    expect(response.text).not.toContain('Not public.');
    expect(response.text).not.toContain('rel="canonical"');
  });
});
