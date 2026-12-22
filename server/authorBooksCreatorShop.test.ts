import { describe, expect, it, vi } from 'vitest';
vi.mock('./db', () => ({ getDb: vi.fn().mockResolvedValue(null) }));
import { seoHtml, seoRepository, htmlMeta } from './testSupport/seoPipeline';
import fs from 'fs';
import path from 'path';
import {
  BOOK_FORMAT_VALUES,
  DEFAULT_EBOOK_DOWNLOAD_LIMIT,
  EBOOK_FILE_FORMAT_VALUES,
  MAX_EBOOK_SIZE_BYTES,
  isEbook,
  isPhysicalBook,
  normalizeIsbn,
} from '../shared/bookCommerce';
import { AUTHOR_GENRES, TALENT_TYPE_OPTIONS, getTalentTypeLabel } from '../shared/talentTypes';

const root = path.resolve(import.meta.dirname, '..');
const read = (relativePath: string) => fs.readFileSync(path.join(root, relativePath), 'utf8');

describe('Author / Writer profile type', () => {
  it('defines the public identity and curated writing genres centrally', () => {
    expect(TALENT_TYPE_OPTIONS).toContainEqual(expect.objectContaining({
      value: 'author_writer',
      label: 'Author / Writer',
      description: 'Books, Poetry & Publishing',
    }));
    expect(getTalentTypeLabel('author_writer')).toBe('Author / Writer');
    expect(AUTHOR_GENRES).toEqual(expect.arrayContaining([
      'Fiction', 'Poetry', "Children's", 'Comics & Graphic Novels', 'Biography & Memoir', 'Essays & Journalism',
    ]));
  });

  it('supports author-specific onboarding, editing, discovery, profiles, help, and tours', () => {
    const onboarding = read('client/src/pages/ArtistOnboarding.tsx');
    const editing = read('client/src/pages/ArtistEditProfile.tsx');
    const browse = read('client/src/pages/Browse.tsx');
    const profile = read('client/src/pages/ArtistProfile.tsx');
    const filters = read('client/src/components/SearchFilters.tsx');
    const tours = read('client/src/components/OnboardingTour.tsx');
    const help = read('client/src/pages/Help.tsx');

    expect(onboarding).toContain("talentType === 'author_writer'");
    expect(onboarding).toContain('Your name or published pen name');
    expect(onboarding).toContain('Writing Genres');
    expect(editing).toContain("talentType === 'author_writer'");
    expect(browse).toContain("talentType === 'author_writer'");
    expect(filters).toContain("talentType === 'author_writer'");
    expect(profile).toContain("(artist as any).talentType === 'author_writer'");
    expect(tours).toContain('AUTHOR_WRITER_TOUR_STEPS');
    expect(help).toContain('I am an author or writer. What can I do on OlogyWood?');
  });
});

describe('Book metadata and compatibility', () => {
  it('normalizes ISBNs and distinguishes physical and digital formats', () => {
    expect(BOOK_FORMAT_VALUES).toEqual(['paperback', 'hardcover', 'ebook']);
    expect(EBOOK_FILE_FORMAT_VALUES).toEqual(['pdf', 'epub']);
    expect(normalizeIsbn('978-1-4028-9462-6')).toBe('9781402894626');
    expect(normalizeIsbn('0-306-40615-2')).toBe('0306406152');
    expect(() => normalizeIsbn('1234')).toThrow(/10 or 13/);
    expect(isPhysicalBook('paperback')).toBe(true);
    expect(isPhysicalBook('hardcover')).toBe(true);
    expect(isPhysicalBook('ebook')).toBe(false);
    expect(isEbook('ebook')).toBe(true);
    expect(MAX_EBOOK_SIZE_BYTES).toBe(25 * 1024 * 1024);
    expect(DEFAULT_EBOOK_DOWNLOAD_LIMIT).toBe(5);
  });

  it('adds book fields without replacing the existing merch and order tables', () => {
    const schema = read('drizzle/schema.ts');
    const migration = read('drizzle/0107_square_trish_tilby.sql');
    const fulfillmentMigration = read('drizzle/0108_bouncy_corsair.sql');
    const accessStatusMigration = read('drizzle/0109_mysterious_war_machine.sql');

    expect(schema).toContain('productCategory: mysqlEnum("productCategory", ["merch", "book"])');
    expect(schema).toContain('bookFormat: mysqlEnum("bookFormat", ["paperback", "hardcover", "ebook"])');
    expect(schema).toContain('export const bookDownloadAccess = mysqlTable("book_download_access"');
    expect(schema).toContain('status: mysqlEnum("status", ["active", "refunded", "revoked"])');
    expect(migration).toContain('ADD COLUMN IF NOT EXISTS `productCategory`');
    expect(migration).toContain('CREATE TABLE IF NOT EXISTS `book_download_access`');
    expect(fulfillmentMigration).toContain("enum('shipping','pickup','digital')");
    expect(accessStatusMigration).toContain('ADD COLUMN IF NOT EXISTS `status`');
  });
});

describe('Secure Creator Shop book commerce', () => {
  it('keeps private eBook storage fields out of public product responses', () => {
    const merchRouter = read('server/routers/merch.ts');
    expect(merchRouter).toContain('function toPublicMerchItem');
    expect(merchRouter).toContain('ebookFileKey: _ebookFileKey');
    expect(merchRouter).toContain('ebookMimeType: _ebookMimeType');
    expect(merchRouter).toContain('ebookFileName: _ebookFileName');
    expect(merchRouter).toContain('...toPublicMerchItem(item)');
  });

  it('requires authenticated ownership and rights confirmation for private uploads', () => {
    const bookFiles = read('server/routes/bookFiles.ts');
    expect(bookFiles).toContain("sdk.authenticateRequest(req)");
    expect(bookFiles).toContain("rightsConfirmed !== 'true'");
    expect(bookFiles).toContain("Only PDF and EPUB eBook files are allowed");
    expect(bookFiles).toContain('Number(item.userId) !== user.id');
    expect(bookFiles).toContain("router.post('/upload/:itemId', admittedUpload({");
    expect(bookFiles).toContain('authorize: getEbookUploadContext');
    expect(bookFiles).toContain('await storagePut(key, req.file.buffer, req.file.mimetype, { signal: uploadRequestSignal(req) })');
    expect(bookFiles).not.toContain('return res.json({ success: true, fileKey:');
  });

  it('authorizes downloads by paid order, owner identity, active access, and an atomic limit', () => {
    const bookFiles = read('server/routes/bookFiles.ts');
    expect(bookFiles).toContain("access.paymentStatus !== 'paid' || access.status !== 'active'");
    expect(bookFiles).toContain('const ownsAccess = ownsPurchase(access, user)');
    expect(bookFiles).toContain('if (!ownsAccess) return res.status(403)');
    expect(bookFiles).toContain("WHERE id = ? AND status = 'active' AND downloadCount < maxDownloads");
    expect(bookFiles).toContain('await storageGet(access.ebookFileKey)');
    expect(bookFiles).not.toContain('ebookFileKey: access.ebookFileKey');
  });

  it('reuses native checkout while separating digital from physical fulfillment', () => {
    const orders = read('server/routers/merchOrders.ts');
    const checkout = read('client/src/components/MerchCheckoutDialog.tsx');
    expect(orders).toContain("const digitalDelivery = item.productCategory === 'book' && isEbook(item.bookFormat)");
    expect(orders).toContain("Choose shipping or pickup for this physical item.");
    expect(orders).toContain("eBooks use secure digital delivery.");
    expect(orders).toContain("fulfillmentMethod: digitalDelivery ? 'digital' : input.fulfillmentMethod");
    expect(checkout).toContain("const isDigitalBook = item?.productCategory === 'book' && item?.bookFormat === 'ebook'");
    expect(checkout).toContain('Secure digital delivery');
  });

  it('grants paid access atomically and revokes it on refund', () => {
    const stripe = read('server/webhooks/stripe.ts');
    expect(stripe).toContain('await tx.insert(bookDownloadAccess).values');
    expect(stripe).toContain("await tx.update(bookDownloadAccess).set({ status: 'refunded' })");
    expect(stripe).toContain("fulfillmentMethod === 'digital' ? 'completed'");
    expect(stripe).toContain('if (!charge.refunded)');
    expect(stripe).toContain("eq(merchOrders.paymentStatus, 'paid')");
    expect(stripe).toContain('inventoryQuantity: sql`COALESCE(${merchItems.inventoryQuantity}, 0) + ${orderItem.quantity}`');
  });

  it('keeps paid and refunded orders visible to creators', () => {
    const orders = read('server/routers/merchOrders.ts');
    expect(orders).toContain("inArray(merchOrders.paymentStatus, ['paid', 'refunded'])");
  });

  it('shows books as a first-class Creator Shop category and buyer download', async () => {
    const manager = read('client/src/components/MerchManager.tsx');
    const item = read('client/src/pages/MerchItem.tsx');
    const display = read('client/src/components/MerchDisplay.tsx');
    const orders = read('client/src/pages/MerchOrders.tsx');
    const social = await seoHtml('/merch/creator-book-42', seoRepository({ merch: vi.fn().mockResolvedValue({ id: 42, title: 'Creator Book', sellerName: 'OlogyWood Creator', productCategory: 'book', bookFormat: 'ebook', description: 'A creator-owned book sold directly to independent readers and fans.' }) }));

    expect(manager).toContain('Creator Shop');
    expect(manager).toContain('Paperback, hardcover, or securely delivered eBook.');
    expect(manager).toContain('I own or control the rights needed to sell and distribute this eBook.');
    expect(item).toContain('OlogyWood processes payment and provides purchase-authorized access');
    expect(display).toContain('Books & Creator Shop');
    expect(orders).toContain('Download eBook');
    expect(htmlMeta(social.html, 'og:title')).toContain('OlogyWood Creator');
    expect(htmlMeta(social.html, 'og:image:alt')).toBe('Cover of Creator Book by OlogyWood Creator');
    expect(social.html).not.toContain('ebookFileKey');
  });

  it('supports explicit preorder status without coupling it to inventory', () => {
    const schema = read('drizzle/schema.ts');
    const router = read('server/routers/merch.ts');
    const manager = read('client/src/components/MerchManager.tsx');
    const item = read('client/src/pages/MerchItem.tsx');
    const display = read('client/src/components/MerchDisplay.tsx');
    expect(schema).toContain('isPreOrder: boolean("isPreOrder").default(false).notNull()');
    expect(schema).toContain('expectedFulfillmentDate: varchar("expectedFulfillmentDate", { length: 10 })');
    expect(router).toContain('isPreOrder: z.boolean().default(false)');
    expect(router).toContain('expectedFulfillmentDate: expectedFulfillmentDateSchema.optional()');
    expect(router).toContain('expectedFulfillmentDate: expectedFulfillmentDateSchema.optional().nullable()');
    expect(router).toContain('isPreOrder: z.boolean().optional()');
    expect(router).toContain('updates.isPreOrder = input.isPreOrder');
    expect(router).toContain('updates.expectedFulfillmentDate = null');
    expect(manager).toContain('Available now');
    expect(manager).toContain('Pre-order');
    expect(manager).toContain('Expected fulfillment date');
    expect(item).toContain("item.isPreOrder ? 'Pre-order' : 'Available now'");
    expect(item).toContain('Expected fulfillment date:');
    expect(display).toContain("item.isPreOrder ? 'Pre-order' : 'Available now'");
    expect(display).toContain('Expected fulfillment:');
  });

  it('keeps preorder acknowledgement and date-change notifications explicit', () => {
    const schema = read('drizzle/schema.ts');
    const orders = read('server/routers/merchOrders.ts');
    const checkout = read('client/src/components/MerchCheckoutDialog.tsx');
    const orderManagement = read('client/src/pages/MerchOrders.tsx');
    const email = read('server/email.ts');

    expect(schema).toContain('expectedFulfillmentDate: varchar("expectedFulfillmentDate", { length: 10 })');
    expect(schema).toContain('preorderDateAcknowledged: boolean("preorderDateAcknowledged").default(false).notNull()');
    expect(schema).toContain('fulfillmentDateUpdatesOptIn: boolean("fulfillmentDateUpdatesOptIn").default(false).notNull()');
    expect(orders).toContain('preorderDateAcknowledged: z.boolean().default(false)');
    expect(orders).toContain('fulfillmentDateUpdatesOptIn: z.boolean().default(false)');
    expect(orders).toContain('Please acknowledge that the preorder estimate may change');
    expect(orders).toContain('expectedFulfillmentDate: expectedFulfillmentDateSchema.optional().nullable()');
    expect(orders).toContain('order.fulfillmentDateUpdatesOptIn');
    expect(checkout).toContain('I understand the estimated fulfillment date is an estimate and may change.');
    expect(checkout).toContain('Email me if the creator updates this preorder’s estimated fulfillment date.');
    expect(checkout).toContain('No account required. Enter your email for your receipt and order updates.');
    expect(orderManagement).toContain('Expected preorder fulfillment:');
    expect(orderManagement).toContain('expected-fulfillment-date');
    expect(email).toContain('This is an estimate and may change.');
    expect(email).toContain('Estimated fulfillment date updated');
    expect(orders).toContain('dateUpdate: dateChanged && order.fulfillmentDateUpdatesOptIn');
  });

  it('documents creator rights, non-publisher status, access, and refunds', () => {
    const terms = read('client/src/pages/TermsOfService.tsx');
    const disclaimer = read('client/src/pages/Disclaimer.tsx');
    const privacy = read('client/src/pages/PrivacyPolicy.tsx');
    expect(terms).toContain('11B. Creator Shop Books and eBooks');
    expect(terms).toContain('not the publisher, printer, distributor, literary agent');
    expect(terms).toContain('limited, non-exclusive, non-transferable license');
    expect(disclaimer).toContain('Creator Shop, Books, and eBooks');
    expect(privacy).toContain('Creator Shop and eBook Data');
    expect(privacy.replace(/\s+/g, ' ')).toContain('Public product responses do not include private eBook storage keys');
  });
});
