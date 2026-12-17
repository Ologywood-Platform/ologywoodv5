import { SEO_DEFAULT_IMAGE, SEO_HOME_DESCRIPTION, SEO_HOME_TITLE, SEO_ORIGIN, canonicalSeoPath, getStaticSeo, isPrivateSeoPath, profileSeoPath, seoDescription } from '../../shared/seo';
import { isSeoIndexExcluded } from '../../shared/seoVisibility';
import { PROFESSIONAL_GUIDES } from '../../shared/professionalGuides';
import { readArtistFilters, readBlogCategory, readPage } from '../../shared/discoveryParams';
import { musicReleasePath, musicReleaseSeoDescription } from '../../shared/musicReleaseShare';
import { normalizeProducerRoles } from '../../shared/producerRoles';
import { merchItemPath } from '../../shared/merchShare';
import { sandboxPostDescription } from '../../shared/sandboxPost';
import { EDU_SHARE_IMAGE_ALT } from '../../shared/eduShare';
import { portfolioVideoPath, portfolioVideoDescription } from '../../shared/portfolioVideoShare';
import { createPublicSeoRepository, type PublicSeoRepository } from './publicSeoData';
import type { PublicSeoHead, PublicSeoResolution, PublicQuerySeed } from '../../client/src/ssr/publicTypes';
import { generateArtistJsonLd, generateVenueJsonLd, generateEventJsonLd, generateArticleJsonLd, generateProductJsonLd, generateMusicRecordingJsonLd, generateOrganizationJsonLd, generateWebSiteJsonLd, generateBreadcrumbJsonLd } from '../utils/jsonLd';

// Keep public hydration safe even if a repository adapter returns a fuller row.
function publicArtist(row: any): any {
  if (!row) return row;
  const visible = { ...row };
  for (const key of ['feeRangeMin', 'feeRangeMax', 'touringPartySize']) delete visible[key];
  if ('producerRoles' in visible) visible.producerRoles = normalizeProducerRoles(visible.producerRoles);
  return visible;
}

const seed = (procedure: string, input: unknown, data: unknown): PublicQuerySeed => ({ procedure: procedure.split('.'), input, data });
const idAtEnd = (value: string) => { const match = value.match(/(?:^|-)([1-9]\d*)$/); const id = match ? Number(match[1]) : 0; return Number.isSafeInteger(id) ? id : 0; };
const productPath = merchItemPath;
const image = (value?: string | null) => { try { const url = new URL(value || SEO_DEFAULT_IMAGE, SEO_ORIGIN); return /^https?:$/.test(url.protocol) ? url.href : SEO_DEFAULT_IMAGE; } catch { return SEO_DEFAULT_IMAGE; } };
function resolution(head: PublicSeoHead, seeds: PublicQuerySeed[] = [], render = true): PublicSeoResolution {
  return { status: 200, head: { ...head, description: seoDescription(head.description), image: image(head.image), noindex: Boolean(head.noindex || (head.path && isSeoIndexExcluded(head.path))) }, seeds, render };
}
function missing(): PublicSeoResolution { return { status: 404, head: { title: 'Page not found | OlogyWood', description: 'This page is not available. Discover creators, venues, events and independent creative work on OlogyWood.', noindex: true }, seeds: [], render: false }; }
function breadcrumb(name: string, path: string, parent?: { name: string; url: string }) { return generateBreadcrumbJsonLd([{ name: 'Home', url: '/' }, ...(parent ? [parent] : []), { name, url: path }], SEO_ORIGIN); }

/** Same response policy for people, Googlebot, Bingbot and social previews.
 * An actual empty SELECT is a 404. Source failures are 503 + working CSR shell,
 * never cached permanent absence. No auth/session context is constructed here.
 */
export async function resolvePublicSeo(url: string, repository: PublicSeoRepository = createPublicSeoRepository()): Promise<PublicSeoResolution> {
  const parsed = new URL(url, SEO_ORIGIN);
  let path = parsed.pathname.replace(/\/+$/, '') || '/';
  try { path = decodeURI(path); } catch { return missing(); }
  const canonical = canonicalSeoPath(path, parsed.search);
  if (isPrivateSeoPath(path)) return resolution({ title: 'Your account | OlogyWood', description: SEO_HOME_DESCRIPTION, noindex: true }, [], false);
  const guide = path.match(/^\/guides\/([^/]+)$/);
  if (guide) {
    const content = PROFESSIONAL_GUIDES.find(item => item.slug === guide[1]);
    return content ? resolution({ title: `${content.title} | OlogyWood`, description: content.description, path, type: 'article', jsonLd: [{ ...generateArticleJsonLd({ title: content.title, url: path, description: content.description, updatedAt: content.reviewedAt }, SEO_ORIGIN), '@type': 'Article' }, breadcrumb(content.title, path)] }) : missing();
  }
  const staticMeta = getStaticSeo(path);
  try {
    if (staticMeta) {
      const seeds: PublicQuerySeed[] = [];
      let render = true;
      if (path === '/' || path === '/home') {
        const [artists, venues] = await Promise.all([repository.artists(), repository.venues()]);
        seeds.push(seed('artist.search', {}, artists.map(publicArtist)), seed('venue.getFeatured', undefined, venues.slice(0, 6)));
      } else if (path === '/browse') {
        const filters = readArtistFilters(parsed.searchParams);
        // Do not seed unfiltered results under a filtered query key. The existing
        // API has additional touring/date/rate logic; those requests stay CSR.
        if (Object.keys(filters).length || parsed.searchParams.get('tab') === 'venues') render = false;
        else seeds.push(seed('artist.search', filters, (await repository.artists()).map(publicArtist)));
      } else if (path === '/venues') {
        seeds.push(seed('venue.search', { searchQuery: undefined, location: undefined, limit: 50, offset: 0 }, await repository.venues()));
      } else if (path === '/blog') {
        const page = Math.min(readPage(parsed.searchParams.get('page')), 111112);
        const category = readBlogCategory(parsed.searchParams);
        const input = { limit: 9, offset: (page - 1) * 9, category };
        seeds.push(seed('blog.list', input, await repository.blogs(input.limit, input.offset, category)));
      } else if (['/events', '/ology-live', '/fan-club-discovery'].includes(path)) {
        // These browse APIs are not yet split into a proven public display DTO.
        render = false;
      }
      return resolution({ ...staticMeta, imageAlt: path === '/edu' ? EDU_SHARE_IMAGE_ALT : undefined, path: canonical, title: parsed.searchParams.has('page') && canonical.includes('?page=') ? `${staticMeta.title} — Page ${readPage(parsed.searchParams.get('page'))}` : staticMeta.title, jsonLd: staticMeta.path === '/' ? [generateOrganizationJsonLd(SEO_ORIGIN), generateWebSiteJsonLd(SEO_ORIGIN)] : breadcrumb(staticMeta.title.split('|')[0].trim(), canonical) }, seeds, render);
    }
    const artist = path.match(/^\/artist\/([^/]+)$/);
    if (artist) {
      const row = publicArtist(await repository.artist(artist[1])); if (!row) return missing();
      const target = profileSeoPath('artist', row.artistName, row.id);
      return resolution({ title: `${row.artistName} - Book on Ologywood`, description: seoDescription(row.bio, `${row.artistName}${row.location ? ` based in ${row.location}` : ''}. Explore this creator and booking opportunities on OlogyWood.`), path: target, image: row.profilePhotoUrl ? `${SEO_ORIGIN}/api/og-image/artist/${row.id}` : undefined, imageAlt: `${row.artistName} artist profile on OlogyWood`, type: 'profile', jsonLd: [generateArtistJsonLd(row, SEO_ORIGIN), breadcrumb(row.artistName, target, { name: 'Browse Artists', url: '/browse' })] }, [seed(/^\d+$/.test(artist[1]) ? 'artist.getProfile' : 'artist.getProfileBySlug', /^\d+$/.test(artist[1]) ? { id: Number(artist[1]) } : { slug: artist[1] }, row)]);
    }
    const venue = path.match(/^\/venues?\/([^/]+)$/);
    if (venue) {
      const row = await repository.venue(venue[1]); if (!row) return missing();
      const target = profileSeoPath('venue', row.organizationName, row.id);
      return resolution({ title: `${row.organizationName} | Ologywood`, description: seoDescription(row.bio, `${row.organizationName}${row.location ? ` in ${row.location}` : ''}. Explore this venue and artist booking opportunities on OlogyWood.`), path: target, image: row.profilePhotoUrl ? `${SEO_ORIGIN}/api/og-image/venue/${row.id}` : undefined, imageAlt: `${row.organizationName} venue profile on OlogyWood`, type: 'business.business', noindex: row.isListed === false, jsonLd: [generateVenueJsonLd(row, SEO_ORIGIN), breadcrumb(row.organizationName, target, { name: 'Venues', url: '/venues' })] }, [seed(/^\d+$/.test(venue[1]) ? 'venue.getById' : 'venue.getBySlug', /^\d+$/.test(venue[1]) ? { id: Number(venue[1]) } : { slug: venue[1] }, row)]);
    }
    const blog = path.match(/^\/blog\/([^/]+)$/);
    if (blog) {
      const row = await repository.blog(blog[1]); if (!row) return missing();
      return resolution({ title: `${row.title} - Ologywood Blog`, description: row.excerpt, path: `/blog/${row.slug}`, image: row.coverImageUrl, type: 'article', jsonLd: [generateArticleJsonLd(row, SEO_ORIGIN), breadcrumb(row.title, path, { name: 'Blog', url: '/blog' })] }, [seed('blog.getBySlug', { slug: blog[1] }, row)]);
    }
    const merch = path.match(/^\/merch\/([^/]+)$/);
    if (merch) {
      const id = idAtEnd(merch[1]); if (!id) return missing();
      const row = await repository.merch(id); if (!row) return missing();
      return resolution({ title: `${row.title} | ${row.sellerName} | OlogyWood`, description: seoDescription(row.description, `Shop ${row.title} by ${row.sellerName} on OlogyWood. ${row.priceDisplay || ''}`), path: productPath(row.title, row.id), image: row.imageUrls?.[0] ? `${SEO_ORIGIN}/api/og-image/merch/${row.id}` : undefined, imageAlt: row.productCategory === 'book' ? `Cover of ${row.title} by ${row.sellerName}` : `${row.title} from ${row.sellerName}`, ...(row.sellingMethod === 'ologywood' && Number.isSafeInteger(row.priceInCents) && row.priceInCents >= 0 ? { productPriceAmount: (row.priceInCents / 100).toFixed(2), productPriceCurrency: 'USD' } : {}), type: 'product', jsonLd: [generateProductJsonLd({ title: row.title, description: row.description, url: productPath(row.title, row.id), imageUrl: row.imageUrls?.[0], productType: row.productCategory === 'book' ? 'Book' : 'Product', isbn: row.isbn, ...(row.sellingMethod === 'ologywood' ? { priceInCents: row.priceInCents, currency: 'USD', availability: row.isPreOrder ? 'PreOrder' : row.trackInventory ? (row.inventoryQuantity > 0 ? 'InStock' : 'OutOfStock') : undefined } : {}) }, SEO_ORIGIN), breadcrumb(row.title, productPath(row.title, row.id), { name: 'Creator Shop', url: '/shop' })] }, [seed('merch.getPublicItem', { itemId: id }, row)]);
    }
    const music = path.match(/^\/music\/([^/]+)$/);
    if (music) {
      const id = idAtEnd(music[1]); if (!id) return missing();
      const row = await repository.music(id); if (!row) return missing();
      return resolution({ title: `${row.title} | ${row.artistName} | OlogyWood`, description: musicReleaseSeoDescription(row), path: musicReleasePath(row.title, row.id), image: `${SEO_ORIGIN}/api/og-image/music/${id}`, imageAlt: `Cover art for ${row.title} by ${row.artistName}`, type: 'product', jsonLd: generateMusicRecordingJsonLd(row, SEO_ORIGIN) }, [seed('release.getPublicSingle', { id }, row)]);
    }
    const event = path.match(/^\/events\/([^/]+)$/);
    if (event) {
      const row = await repository.event(event[1]); if (!row) return missing();
      return resolution({ title: `${row.eventTitle} | Ologywood Events`, description: seoDescription(row.description, `Discover ${row.eventTitle}${row.location ? ` at ${row.location}` : ''} on OlogyWood.`), path: `/events/${row.id}`, image: row.coverImageUrl, type: 'event', jsonLd: generateEventJsonLd({ ...row, eventDate: row.eventDate instanceof Date ? row.eventDate.toISOString().slice(0, 10) : row.eventDate }, SEO_ORIGIN) }, [seed(/^\d+$/.test(event[1]) ? 'events.getById' : 'events.getBySlug', /^\d+$/.test(event[1]) ? { id: Number(event[1]) } : { slug: event[1] }, row)]);
    }
    const video = path.match(/^\/portfolio-video\/([^/]+)$/);
    if (video) {
      const id = idAtEnd(video[1]); if (!id) return missing();
      const row = await repository.video(id); if (!row) return missing();
      return resolution({ title: `${row.title} | ${row.artistName} on OlogyWood`, description: portfolioVideoDescription(row.title, row.artistName, row.category), path: portfolioVideoPath(row.title, row.id), image: row.thumbnailUrl ? `${SEO_ORIGIN}/api/og-image/portfolio-video/${id}` : undefined, imageAlt: `Thumbnail for ${row.title} by ${row.artistName}`, type: 'video.other' }, [seed('artist.getPortfolioVideo', { videoId: id }, row)]);
    }
    const live = path.match(/^\/ology-live\/([^/]+)$/);
    if (live) {
      const id = idAtEnd(live[1]); if (!id) return missing();
      const row = await repository.live(id); if (!row) return missing();
      return resolution({ title: `${row.title} | Ology Live`, description: seoDescription(row.description, `Explore ${row.title}, a creator-hosted live experience on OlogyWood.`), path: `/ology-live/${id}`, image: row.coverImageUrl }, [], false);
    }
    // These working public subroutes remain client rendered, not false 404s.
    const subroute = path.match(/^\/artist\/([^/]+)\/(portfolio|sandbox)$/);
    if (subroute) {
      const row = publicArtist(await repository.artist(subroute[1])); if (!row) return missing();
      if (subroute[2] === 'sandbox') {
        const post = await repository.sandbox?.(row.id);
        if (!post) return missing();
        const preferredImage = post.mediaType === 'image' ? post.mediaUrl : post.mediaThumbnailUrl || post.profilePhotoUrl;
        return resolution({ title: `${row.artistName}'s Sandbox Post | OlogyWood`, description: seoDescription(sandboxPostDescription(post.content, row.artistName)), path: `${profileSeoPath('artist', row.artistName, row.id)}/sandbox`, image: preferredImage ? `${SEO_ORIGIN}/api/og-image/sandbox-post/${post.id}` : undefined, imageAlt: `Current Sandbox Post from ${row.artistName} on OlogyWood`, type: 'article' }, [], false);
      }
      return resolution({ title: `${row.artistName} — ${subroute[2] === 'portfolio' ? 'Portfolio' : 'Sandbox Post'} | OlogyWood`, description: seoDescription(row.bio), path: `${profileSeoPath('artist', row.artistName, row.id)}/${subroute[2]}`, image: row.profilePhotoUrl }, [], false);
    }
    return missing();
  } catch (error) {
    console.error('[SEO] Public source unavailable:', error instanceof Error ? error.name : 'UnknownError');
    return { status: 503, head: { title: staticMeta?.title || 'Temporarily unavailable | OlogyWood', description: staticMeta?.description || 'This page is temporarily unavailable. Please try again shortly.', keywords: staticMeta?.keywords, path: canonical, image: staticMeta?.image || SEO_DEFAULT_IMAGE }, seeds: [], render: false };
  }
}
