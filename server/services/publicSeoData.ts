import { and, asc, desc, eq, ne, or, sql } from 'drizzle-orm';
import { getDb } from '../db';
import { artistProfiles, venueProfiles, users, artistTeamMembers, blogPosts, merchItems, artistReleases, events, videoPortfolio, ologyLiveExperiences, sandboxPosts } from '../../drizzle/schema';
import { parsePortfolioVideoUrl } from '../../shared/videoPortfolio';
import { profileSeoPath } from '../../shared/seo';

// No appRouter/context imports: public HTML GETs may only SELECT. In particular,
// existing music/merch services call schema ensure helpers and MUST NOT run here.
const fields = (table: any, names: string[]) => Object.fromEntries(names.map(name => [name, table[name]]));
const artistFields = fields(artistProfiles, ['id', 'userId', 'artistName', 'talentType', 'genre', 'bio', 'location', 'city', 'state', 'country', 'profilePhotoUrl', 'feeRangeMin', 'feeRangeMax', 'touringPartySize', 'websiteUrl', 'socialLinks', 'tipLinks', 'crmSupporter', 'mediaGallery', 'sportCategory', 'sportPosition', 'sportTeam', 'athleteStats', 'athleteAchievements', 'nilDeals']);
const venueFields = fields(venueProfiles, ['id', 'userId', 'organizationName', 'bio', 'location', 'city', 'state', 'country', 'profilePhotoUrl', 'capacity', 'venueType', 'amenities', 'operatingHours', 'averageRating', 'reviewCount', 'mediaGallery', 'website', 'isListed']);
const blogFields = fields(blogPosts, ['id', 'slug', 'title', 'excerpt', 'content', 'coverImageUrl', 'authorName', 'category', 'tags', 'publishedAt', 'updatedAt', 'createdAt']);
const merchFields = fields(merchItems, ['id', 'userId', 'userType', 'title', 'description', 'sellingMethod', 'priceDisplay', 'priceInCents', 'externalUrl', 'productCategory', 'bookFormat', 'isbn', 'publisher', 'publicationDate', 'edition', 'pageCount', 'language', 'isSigned', 'imageUrls', 'variants', 'trackInventory', 'inventoryQuantity', 'isPreOrder', 'expectedFulfillmentDate', 'shippingAvailable', 'pickupAvailable', 'shippingAmountCents', 'fulfillmentTime', 'ebookFileFormat']);
const eventFields = fields(events, ['id', 'artistId', 'venueId', 'eventTitle', 'eventType', 'eventDate', 'eventTime', 'eventEndTime', 'location', 'capacity', 'description', 'coverImageUrl', 'ticketLink', 'status', 'isPublic']);
const creatorVisible = and(or(eq(users.role, 'artist'), eq(users.role, 'admin')), sql`lower(${artistProfiles.artistName}) not like '%team member%'`, sql`not exists (select 1 from ${artistTeamMembers} where ${artistTeamMembers.userId} = ${artistProfiles.userId} and ${artistTeamMembers.role} <> 'owner')`);
const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);

export type PublicSeoRepository = {
  artists(): Promise<any[]>;
  venues(): Promise<any[]>;
  artist(param: string): Promise<any | null>;
  venue(param: string): Promise<any | null>;
  blog(slug: string): Promise<any | null>;
  blogs(limit: number, offset: number, category?: string): Promise<{ posts: any[]; total: number }>;
  merch(id: number): Promise<any | null>;
  music(id: number): Promise<any | null>;
  event(param: string): Promise<any | null>;
  video(id: number): Promise<any | null>;
  live(id: number): Promise<any | null>;
  sandbox?(artistId: number): Promise<any | null>;
};

export function createPublicSeoRepository(): PublicSeoRepository {
  const database = async () => { const db = await getDb(); if (!db) throw new Error('Public SEO source unavailable'); return db; };
  const artists = async () => (await database()).select(artistFields).from(artistProfiles).innerJoin(users, eq(users.id, artistProfiles.userId)).where(creatorVisible).orderBy(asc(artistProfiles.id));
  const venues = async () => (await database()).select(venueFields).from(venueProfiles).where(eq(venueProfiles.isListed, true)).orderBy(desc(venueProfiles.id));
  return {
    artists,
    venues,
    async artist(param) { return (await artists()).find(row => /^\d+$/.test(param) ? row.id === Number(param) : profileSeoPath('artist', row.artistName, row.id) === `/artist/${param.toLowerCase()}`) || null; },
    async venue(param) { return (await (await database()).select(venueFields).from(venueProfiles)).find(row => /^\d+$/.test(param) ? row.id === Number(param) : profileSeoPath('venue', row.organizationName, row.id) === `/venue/${param.toLowerCase()}`) || null; },
    async blog(slug) { return (await (await database()).select(blogFields).from(blogPosts).where(and(eq(blogPosts.slug, slug), eq(blogPosts.status, 'published'))).limit(1))[0] || null; },
    async blogs(limit, offset, category) {
      const db = await database();
      const where = and(eq(blogPosts.status, 'published'), category ? eq(blogPosts.category, category as any) : undefined);
      const posts = await db.select(blogFields).from(blogPosts).where(where).orderBy(desc(blogPosts.publishedAt)).limit(limit).offset(offset);
      const [count] = await db.select({ count: sql<number>`count(*)` }).from(blogPosts).where(where);
      return { posts, total: Number(count?.count || 0) };
    },
    async merch(id) {
      const db = await database();
      const [item]: any[] = await db.select({ ...merchFields, ebookAvailable: sql<boolean>`(${merchItems.productCategory} = 'book' and ${merchItems.bookFormat} = 'ebook' and ${merchItems.ebookFileKey} is not null)` }).from(merchItems).where(and(eq(merchItems.id, id), eq(merchItems.isActive, true))).limit(1);
      if (!item) return null;
      const table = item.userType === 'venue' ? venueProfiles : artistProfiles;
      const name = item.userType === 'venue' ? venueProfiles.organizationName : artistProfiles.artistName;
      const [seller] = await db.select({ id: table.id, name, profilePhotoUrl: table.profilePhotoUrl }).from(table as any).where(eq(table.userId, item.userId)).limit(1);
      const publicItem = { ...item, ebookAvailable: Boolean((item as any).ebookAvailable) };
      const sellerName = seller?.name || 'OlogyWood Creator';
      return { ...publicItem, sellerName, sellerProfilePhotoUrl: seller?.profilePhotoUrl || null, sellerProfileUrl: seller ? profileSeoPath(item.userType === 'venue' ? 'venue' : 'artist', sellerName, seller.id) : '/browse' };
    },
    async music(id) {
      const db = await database();
      const [release]: any[] = await db.select({
        ...fields(artistReleases, ['id', 'artistId', 'title', 'description', 'genre', 'currency', 'priceInCents', 'allowPayWhatYouWant', 'durationSeconds', 'fileFormat', 'publishedAt', 'totalSales', 'aiUseDisclosureEnabled', 'aiUseLevel', 'aiUseComponents', 'aiUseTools', 'aiUseNotes']),
        artistName: artistProfiles.artistName,
        hasPreview: sql<boolean>`(${artistReleases.previewFileKey} is not null or ${artistReleases.audioFileKey} is not null)`,
      }).from(artistReleases).innerJoin(artistProfiles, eq(artistProfiles.id, artistReleases.artistId)).innerJoin(users, eq(users.id, artistProfiles.userId)).where(and(eq(artistReleases.id, id), eq(artistReleases.status, 'published'), creatorVisible)).limit(1);
      if (release?.aiUseDisclosureEnabled !== true) {
        for (const key of ['aiUseDisclosureEnabled', 'aiUseLevel', 'aiUseComponents', 'aiUseTools', 'aiUseNotes']) if (release) delete release[key];
      }
      return release ? { ...release, artistUrl: profileSeoPath('artist', release.artistName, release.artistId), coverArtUrl: `/api/og-image/music/${release.id}`, hasPreview: Boolean(release.hasPreview) } : null;
    },
    async event(param) {
      const rows: any[] = await (await database()).select({ ...eventFields, artistName: artistProfiles.artistName, artistPhoto: artistProfiles.profilePhotoUrl, artistProfileId: artistProfiles.id, artistGenre: artistProfiles.genre, artistBio: artistProfiles.bio, artistTalentType: artistProfiles.talentType }).from(events).leftJoin(artistProfiles, eq(artistProfiles.id, events.artistId)).where(and(eq(events.isPublic, true), /^\d+$/.test(param) ? eq(events.id, Number(param)) : undefined));
      const row = rows.find(row => /^\d+$/.test(param) || slug(row.eventTitle) === param);
      return row ? { ...row, artistName: row.artistName || 'Unknown Artist', artistGenre: Array.isArray(row.artistGenre) ? row.artistGenre.join(', ') : '' } : null;
    },
    async sandbox(artistId) {
      return (await (await database()).select({ ...fields(sandboxPosts, ['id', 'content', 'mediaType', 'mediaUrl', 'mediaThumbnailUrl']), profilePhotoUrl: artistProfiles.profilePhotoUrl }).from(sandboxPosts).innerJoin(artistProfiles, eq(artistProfiles.id, sandboxPosts.artistProfileId)).innerJoin(users, eq(users.id, sandboxPosts.artistUserId)).where(and(eq(sandboxPosts.artistProfileId, artistId), eq(sandboxPosts.status, 'active'), creatorVisible)).limit(1))[0] || null;
    },
    async video(id) {
      const [video]: any[] = await (await database()).select({ ...fields(videoPortfolio, ['id', 'title', 'thumbnailUrl', 'category', 'artistProfileId', 'videoUrl']), artistName: artistProfiles.artistName }).from(videoPortfolio).innerJoin(artistProfiles, eq(artistProfiles.id, videoPortfolio.artistProfileId)).innerJoin(users, eq(users.id, artistProfiles.userId)).where(and(eq(videoPortfolio.id, id), eq(videoPortfolio.status, 'active'), creatorVisible)).limit(1);
      if (!video) return null;
      const parsed = parsePortfolioVideoUrl(video.videoUrl);
      return { ...video, embedUrl: parsed?.embedUrl || null, thumbnailUrl: video.thumbnailUrl || parsed?.thumbnailUrl || null };
    },
    async live(id) {
      // Deliberately omit platformLink (private access link), owner identity,
      // availability and booking records. Detail SSR remains disabled until its
      // API DTO is split from those fields.
      return (await (await database()).select(fields(ologyLiveExperiences, ['id', 'title', 'description', 'duration', 'price', 'capacityType', 'maxAttendees', 'category', 'coverImageUrl'])).from(ologyLiveExperiences).where(and(eq(ologyLiveExperiences.id, id), eq(ologyLiveExperiences.isActive, true))).limit(1))[0] || null;
    },
  };
}
