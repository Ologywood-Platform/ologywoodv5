import { describe, expect, it, vi } from 'vitest';
vi.mock('../db', () => ({ getDb: vi.fn().mockResolvedValue(null) }));
import { seoRepository, seoRequest, htmlMeta } from '../testSupport/seoPipeline';

describe('merch product Open Graph public SEO pipeline', () => {
  it('renders product image, creator, canonical URL, and native USD price metadata', async () => {
    const repo = seoRepository({ merch: vi.fn().mockResolvedValue({
      id: 42, title: 'Tour Hoodie', description: 'Official limited-run tour hoodie.',
      priceDisplay: '$45.00', priceInCents: 4500, sellingMethod: 'ologywood', sellerName: 'Adonis',
      imageUrls: ['https://cdn.example.com/tour-hoodie.webp'], isActive: true,
    }) });
    const response = await seoRequest('/merch/old-title-42', repo);
    expect(repo.merch).toHaveBeenCalledWith(42);
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('text/html');
    expect(htmlMeta(response.text, 'og:type')).toBe('product');
    expect(htmlMeta(response.text, 'og:title')).toContain('Tour Hoodie');
    expect(htmlMeta(response.text, 'og:title')).toContain('Adonis');
    expect(response.text).toContain('https://www.ologywood.com/api/og-image/merch/42');
    expect(response.text).toContain('https://www.ologywood.com/merch/tour-hoodie-42');
    expect(htmlMeta(response.text, 'product:price:amount')).toBe('45.00');
    expect(htmlMeta(response.text, 'product:price:currency')).toBe('USD');
  });
  it('does not render product metadata for an inactive or missing item', async () => {
    const response = await seoRequest('/merch/private-shirt-999', seoRepository());
    expect(response.status).toBe(404);
    expect(response.headers['x-robots-tag']).toContain('noindex');
    expect(response.text).not.toContain('content="product"');
    expect(response.text).not.toContain('private-shirt');
    expect(response.text).not.toContain('rel="canonical"');
  });
});
