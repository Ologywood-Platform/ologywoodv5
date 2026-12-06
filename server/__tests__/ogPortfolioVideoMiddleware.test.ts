import { describe, expect, it, vi } from 'vitest';
vi.mock('../db', () => ({ getDb: vi.fn().mockResolvedValue(null) }));
import { seoRepository, seoRequest } from '../testSupport/seoPipeline';

describe('portfolio video Open Graph public SEO pipeline', () => {
  it('renders the saved thumbnail, creator, category, and clean canonical URL', async () => {
    const repo = seoRepository({ video: vi.fn().mockResolvedValue({
      id: 2, title: 'Video test', thumbnailUrl: 'https://cdn.example.com/adonis-video-thumbnail.jpg',
      category: 'highlights', status: 'active', artistName: 'Adonis',
    }) });
    const response = await seoRequest('/portfolio-video/old-title-2', repo);
    expect(repo.video).toHaveBeenCalledWith(2);
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('text/html');
    expect(response.text).toContain('<meta property="og:type" content="video.other" />');
    expect(response.text).toContain('Video test | Adonis on OlogyWood');
    expect(response.text).toContain('Watch “Video test,” a Highlights video from Adonis on OlogyWood.');
    expect(response.text).toContain('https://www.ologywood.com/api/og-image/portfolio-video/2');
    expect(response.text).toContain('https://www.ologywood.com/portfolio-video/video-test-2');
    expect(response.text).toContain('Thumbnail for Video test by Adonis');
  });
  it('does not render video metadata for a removed or missing clip', async () => {
    const response = await seoRequest('/portfolio-video/private-clip-999', seoRepository());
    expect(response.status).toBe(404);
    expect(response.headers['x-robots-tag']).toContain('noindex');
    expect(response.text).not.toContain('content="video.other"');
    expect(response.text).not.toContain('private-clip');
    expect(response.text).not.toContain('rel="canonical"');
  });
});
