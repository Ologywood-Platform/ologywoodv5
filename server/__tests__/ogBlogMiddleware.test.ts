import { describe, expect, it, vi } from 'vitest';
vi.mock('../db', () => ({ getDb: vi.fn().mockResolvedValue(null) }));
import { seoRepository, seoRequest } from '../testSupport/seoPipeline';

describe('Blog Open Graph public SEO pipeline', () => {
  it('renders a published launch article with an absolute campaign-cover URL', async () => {
    const repo = seoRepository({ blog: vi.fn().mockResolvedValue({
      id: 8, slug: 'books-and-sandbox-post-launch', title: 'From Bookings to Book Sales',
      excerpt: 'Meet Books in Creator Shop and Sandbox Post.',
      coverImageUrl: '/manus-storage/ologywood-books-sandbox-post-launch_27b20296.png',
    }) });
    const response = await seoRequest('/blog/books-and-sandbox-post-launch', repo);
    expect(repo.blog).toHaveBeenCalledWith('books-and-sandbox-post-launch');
    expect(response.status).toBe(200);
    expect(response.text).toContain('<meta property="og:type" content="article" />');
    expect(response.text).toContain('https://www.ologywood.com/manus-storage/ologywood-books-sandbox-post-launch_27b20296.png');
    expect(response.text).toContain('https://www.ologywood.com/blog/books-and-sandbox-post-launch');
  });
  it('preserves an already absolute Blog cover URL', async () => {
    const response = await seoRequest('/blog/external-cover', seoRepository({ blog: vi.fn().mockResolvedValue({
      id: 9, slug: 'external-cover', title: 'External Cover', excerpt: 'Existing cover behavior.',
      coverImageUrl: 'https://cdn.example.com/blog-cover.jpg',
    }) }));
    expect(response.status).toBe(200);
    expect(response.text).toContain('https://cdn.example.com/blog-cover.jpg');
    expect(response.text).not.toContain('https://www.ologywood.comhttps://cdn.example.com');
  });
});
