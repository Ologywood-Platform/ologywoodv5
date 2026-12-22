import { router, protectedProcedure, adminProcedure } from '../_core/trpc';
import { z } from 'zod';
import { getDb } from '../db';
import { artistEarnings, artistPayouts, bookings, releasePurchases, artistReleases, ticketOrders, events, artistProfiles } from '../../drizzle/schema';
import { eq, sql, and, gte, lte, desc, inArray } from 'drizzle-orm';
import * as db from '../db';
import { TRPCError } from '@trpc/server';
import { isClientBookingSource } from '../services/bookingPartyPolicy';

const payoutId = z.number().int().safe().positive();
const payoutAmount = z.number().finite().positive().max(1_000_000)
  .refine((value) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-7, 'Amount must have at most two decimal places');
const bankAccountId = z.string().trim().regex(/^\d{1,10}$/, 'Invalid bank account identifier')
  .refine((value) => Number(value) <= 2_147_483_647, 'Invalid bank account identifier').optional();

const artistPayoutProcedure = protectedProcedure.use(async ({ ctx, next }) => {
  if (ctx.user.role !== 'artist' && ctx.user.role !== 'admin') {
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Artist access required' });
  }
  return next({ ctx });
});

export const payoutRouter = router({
  getPayouts: artistPayoutProcedure.query(async ({ ctx }: any) => {
    const database = await getDb();
    if (!database) return [];

    const payouts = await database
      .select()
      .from(artistPayouts)
      .where(eq(artistPayouts.artistId, ctx.user.id));

    return payouts;
  }),

  getEarnings: artistPayoutProcedure.query(async ({ ctx }: any) => {
    const database = await getDb();
    if (!database) {
      return {
        completedEarnings: 0,
        recentEarnings: [],
        pendingEarnings: 0,
        paidOutEarnings: 0,
        totalEarnings: 0,
      };
    }

    // Get earnings from the artist_earnings table
    const earnings = await database
      .select()
      .from(artistEarnings)
      .where(eq(artistEarnings.artistId, ctx.user.id));

    let completedEarnings = 0;
    let pendingEarnings = 0;
    let paidOutEarnings = 0;

    for (const e of earnings) {
      const net = parseFloat(e.netAmount as string) || 0;
      if (e.status === 'completed') completedEarnings += net;
      else if (e.status === 'pending') pendingEarnings += net;
      else if (e.status === 'paid_out') paidOutEarnings += net;
    }

    const totalEarnings = completedEarnings + pendingEarnings + paidOutEarnings;

    const recentEarnings = earnings
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 10)
      .map((e) => ({
        id: e.id,
        amount: parseFloat(e.netAmount as string) || 0,
        date: e.createdAt,
        bookingId: e.bookingId,
        status: e.status,
      }));

    return {
      completedEarnings,
      recentEarnings,
      pendingEarnings,
      paidOutEarnings,
      totalEarnings,
    };
  }),

  /**
   * Detailed earnings breakdown with per-booking revenue, door split calculations,
   * monthly/quarterly summaries
   */
  getEarningsBreakdown: artistPayoutProcedure
    .input(z.object({
      period: z.enum(['all', 'month', 'quarter', 'year']).default('all'),
    }).strict().optional())
    .query(async ({ ctx, input }) => {
      const database = await getDb();
      if (!database) {
        return { bookingEarnings: [], monthlySummary: [], quarterlySummary: [], totals: { gross: 0, platformFee: 0, net: 0, bookingCount: 0 } };
      }

      const period = input?.period || 'all';
      const artistProfile = await db.getArtistProfileByUserId(ctx.user.id);
      if (!artistProfile) {
        return { bookingEarnings: [], monthlySummary: [], quarterlySummary: [], totals: { gross: 0, platformFee: 0, net: 0, bookingCount: 0 } };
      }

      // Get all bookings for this artist that have financial data
      const artistBookings = await database.select().from(bookings)
        .where(eq(bookings.artistId, artistProfile.id))
        .orderBy(desc(bookings.eventDate));

      // Filter by period
      const now = new Date();
      let startDate: Date | null = null;
      if (period === 'month') {
        startDate = new Date(now.getFullYear(), now.getMonth(), 1);
      } else if (period === 'quarter') {
        const quarterMonth = Math.floor(now.getMonth() / 3) * 3;
        startDate = new Date(now.getFullYear(), quarterMonth, 1);
      } else if (period === 'year') {
        startDate = new Date(now.getFullYear(), 0, 1);
      }

      const filteredBookings = startDate
        ? artistBookings.filter(b => new Date(b.eventDate) >= startDate!)
        : artistBookings;

      // Calculate per-booking earnings with door split details
      const bookingEarnings = await Promise.all(
        filteredBookings
          .filter(b => b.status === 'confirmed' || b.status === 'completed')
          .map(async (b) => {
            const clientSource = isClientBookingSource(b.bookingSource);
            const venueProfile = clientSource ? null : await db.getVenueProfileById(b.venueId);
            const clientUser = clientSource ? await db.getUserById(b.venueId) : null;
            const venueName = clientSource
              ? b.clientName || clientUser?.name || b.venueName || 'Client'
              : venueProfile?.organizationName || `Venue #${b.venueId}`;

            // Calculate earnings based on payment terms
            let grossAmount = 0;
            let doorSplitDetails: { type: string; artistPercent?: number; doorRevenue?: number; guarantee?: number } | null = null;

            const termsType = b.paymentTermsType || 'flat_guarantee';

            if (termsType === 'flat_guarantee') {
              grossAmount = parseFloat(b.totalFee as string || '0');
              doorSplitDetails = { type: 'Flat Guarantee' };
            } else if (termsType === 'door_split') {
              const artistPercent = b.doorSplitArtistPercent || 80;
              const doorRevenue = parseFloat(b.doorRevenue as string || '0');
              grossAmount = doorRevenue > 0 ? doorRevenue * (artistPercent / 100) : parseFloat(b.totalFee as string || '0');
              doorSplitDetails = { type: 'Door Split', artistPercent, doorRevenue };
            } else if (termsType === 'guarantee_vs_percentage') {
              const guarantee = parseFloat(b.guaranteeAmount as string || '0');
              const artistPercent = b.doorSplitArtistPercent || 80;
              const doorRevenue = parseFloat(b.doorRevenue as string || '0');
              const doorAmount = doorRevenue * (artistPercent / 100);
              grossAmount = Math.max(guarantee, doorAmount) || parseFloat(b.totalFee as string || '0');
              doorSplitDetails = { type: 'Guarantee vs %', artistPercent, doorRevenue, guarantee };
            }

            // Use settlement amount if available
            if (b.settlementAmount) {
              grossAmount = parseFloat(b.settlementAmount as string);
            }

            const platformFee = grossAmount * 0.01; // 1% platform fee
            const netAmount = grossAmount - platformFee;

            return {
              bookingId: b.id,
              eventDate: b.eventDate,
              eventDetails: b.eventDetails || 'Event',
              venueName,
              status: b.status,
              paymentStatus: b.paymentStatus,
              paymentTermsType: termsType,
              doorSplitDetails,
              grossAmount: Math.round(grossAmount * 100) / 100,
              platformFee: Math.round(platformFee * 100) / 100,
              netAmount: Math.round(netAmount * 100) / 100,
              attendance: b.attendance,
              settledAt: b.settledAt,
            };
          })
      );

      // Monthly summary
      const monthlyMap: Record<string, { gross: number; platformFee: number; net: number; count: number }> = {};
      for (const e of bookingEarnings) {
        const monthKey = new Date(e.eventDate).toISOString().slice(0, 7); // YYYY-MM
        if (!monthlyMap[monthKey]) {
          monthlyMap[monthKey] = { gross: 0, platformFee: 0, net: 0, count: 0 };
        }
        monthlyMap[monthKey].gross += e.grossAmount;
        monthlyMap[monthKey].platformFee += e.platformFee;
        monthlyMap[monthKey].net += e.netAmount;
        monthlyMap[monthKey].count += 1;
      }
      const monthlySummary = Object.entries(monthlyMap)
        .sort(([a], [b]) => b.localeCompare(a))
        .map(([month, data]) => ({ month, ...data }));

      // Quarterly summary
      const quarterlyMap: Record<string, { gross: number; platformFee: number; net: number; count: number }> = {};
      for (const e of bookingEarnings) {
        const d = new Date(e.eventDate);
        const q = Math.floor(d.getMonth() / 3) + 1;
        const quarterKey = `${d.getFullYear()}-Q${q}`;
        if (!quarterlyMap[quarterKey]) {
          quarterlyMap[quarterKey] = { gross: 0, platformFee: 0, net: 0, count: 0 };
        }
        quarterlyMap[quarterKey].gross += e.grossAmount;
        quarterlyMap[quarterKey].platformFee += e.platformFee;
        quarterlyMap[quarterKey].net += e.netAmount;
        quarterlyMap[quarterKey].count += 1;
      }
      const quarterlySummary = Object.entries(quarterlyMap)
        .sort(([a], [b]) => b.localeCompare(a))
        .map(([quarter, data]) => ({ quarter, ...data }));

      // Totals
      const totals = {
        gross: bookingEarnings.reduce((sum, e) => sum + e.grossAmount, 0),
        platformFee: bookingEarnings.reduce((sum, e) => sum + e.platformFee, 0),
        net: bookingEarnings.reduce((sum, e) => sum + e.netAmount, 0),
        bookingCount: bookingEarnings.length,
      };

      return { bookingEarnings, monthlySummary, quarterlySummary, totals };
    }),

  getPayoutHistory: artistPayoutProcedure.query(async ({ ctx }: any) => {
    const database = await getDb();
    if (!database) return [];

    const payouts = await database
      .select()
      .from(artistPayouts)
      .where(eq(artistPayouts.artistId, ctx.user.id));

    return payouts;
  }),

  requestPayout: artistPayoutProcedure
    .input(
      z.object({
        amount: payoutAmount,
        payoutMethod: z.enum(['bank_transfer', 'stripe_connect', 'manual']),
        bankAccountId,
      }).strict()
    )
    .mutation(async ({ ctx, input }: any) => {
      const database = await getDb();
      if (!database) {
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Payout requests are temporarily unavailable.' });
      }

      const earningsRows = await database.select({ netAmount: artistEarnings.netAmount, status: artistEarnings.status })
        .from(artistEarnings)
        .where(eq(artistEarnings.artistId, ctx.user.id));
      const completedEarnings = earningsRows
        .filter((earning) => earning.status === 'completed')
        .reduce((sum, earning) => sum + parseFloat(earning.netAmount as string || '0'), 0);
      const payoutRows = await database.select({ amount: artistPayouts.amount, status: artistPayouts.status })
        .from(artistPayouts)
        .where(eq(artistPayouts.artistId, ctx.user.id));
      const committedPayouts = payoutRows
        .filter((payout) => ['pending', 'processing', 'completed'].includes(payout.status))
        .reduce((sum, payout) => sum + parseFloat(payout.amount as string || '0'), 0);
      if (input.amount > Math.max(0, completedEarnings - committedPayouts) + 1e-9) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Requested payout exceeds your available completed earnings' });
      }

      // Create a payout request in the database
      await database.insert(artistPayouts).values({
        artistId: ctx.user.id,
        amount: input.amount.toFixed(2),
        currency: 'USD',
        status: 'pending',
        payoutMethod: input.payoutMethod,
        bankAccountId: input.bankAccountId ? parseInt(input.bankAccountId) : null,
        notes: 'Payout request via dashboard',
      });

      return { success: true, message: 'Payout request submitted' };
    }),

  processPayout: adminProcedure
    .input(z.object({ payoutId }).strict())
    .mutation(async ({ ctx, input }: any) => {
      const database = await getDb();
      if (!database) {
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Payout processing is temporarily unavailable.' });
      }

      const result = await database
        .update(artistPayouts)
        .set({ status: 'processing', processedAt: new Date() })
        .where(and(eq(artistPayouts.id, input.payoutId), eq(artistPayouts.status, 'pending')));
      if (result[0].affectedRows !== 1) {
        throw new TRPCError({ code: 'CONFLICT', message: 'Payout is not pending or does not exist' });
      }

      return { success: true, message: 'Payout processing started' };
    }),

  completePayout: adminProcedure
    .input(z.object({ payoutId }).strict())
    .mutation(async ({ ctx, input }: any) => {
      const database = await getDb();
      if (!database) {
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Payout completion is temporarily unavailable.' });
      }

      const result = await database
        .update(artistPayouts)
        .set({ status: 'completed', completedAt: new Date() })
        .where(and(eq(artistPayouts.id, input.payoutId), eq(artistPayouts.status, 'processing')));
      if (result[0].affectedRows !== 1) {
        throw new TRPCError({ code: 'CONFLICT', message: 'Payout is not processing or does not exist' });
      }

      return { success: true, message: 'Payout completed' };
    }),

  /**
   * Unified transaction history: combines bookings, release sales, and ticket sales
   * into a single chronological list for the Earnings page
   */
  getTransactionHistory: artistPayoutProcedure.query(async ({ ctx }: any) => {
    const database = await getDb();
    if (!database) {
      return { transactions: [], summary: { bookings: 0, releases: 0, tickets: 0 } };
    }

    const userId = ctx.user.id;
    const transactions: Array<{
      id: string;
      type: 'booking' | 'release' | 'ticket';
      source: string;
      date: string;
      grossAmount: number;
      platformFee: number;
      netAmount: number;
      status: string;
    }> = [];

    // 1. Get artist profile to find bookings and events
    const [profile] = await database.select().from(artistProfiles).where(eq(artistProfiles.userId, userId)).limit(1);

    // 2. Booking earnings (from artist_earnings table which links to bookings)
    const earningsRows = await database.select().from(artistEarnings).where(eq(artistEarnings.artistId, userId));
    
    for (const earning of earningsRows) {
      // Try to get booking details for source name
      let sourceName = `Booking #${earning.bookingId}`;
      try {
        const [booking] = await database.select().from(bookings).where(eq(bookings.id, earning.bookingId)).limit(1);
        if (booking) {
          sourceName = booking.eventType || `Booking #${booking.id}`;
        }
      } catch (e) { /* fallback to generic name */ }

      transactions.push({
        id: `booking-${earning.id}`,
        type: 'booking',
        source: sourceName,
        date: earning.createdAt.toISOString(),
        grossAmount: parseFloat(earning.grossAmount as string) || 0,
        platformFee: parseFloat(earning.platformFee as string) || 0,
        netAmount: parseFloat(earning.netAmount as string) || 0,
        status: earning.status,
      });
    }

    // 3. Release sales (from release_purchases joined with artist_releases)
    if (profile) {
      const artistReleasesRows = await database.select({ id: artistReleases.id, title: artistReleases.title })
        .from(artistReleases)
        .where(eq(artistReleases.artistId, profile.id));

      if (artistReleasesRows.length > 0) {
        const releaseIds = artistReleasesRows.map(r => r.id);
        const purchases = await database.select().from(releasePurchases)
          .where(inArray(releasePurchases.releaseId, releaseIds));

        for (const purchase of purchases) {
          const release = artistReleasesRows.find(r => r.id === purchase.releaseId);
          const gross = purchase.amountPaidCents / 100;
          const fee = purchase.platformFeeCents / 100;
          const net = purchase.artistNetCents / 100;

          transactions.push({
            id: `release-${purchase.id}`,
            type: 'release',
            source: release?.title || `Release #${purchase.releaseId}`,
            date: purchase.purchasedAt.toISOString(),
            grossAmount: gross,
            platformFee: fee,
            netAmount: net,
            status: 'completed',
          });
        }
      }

      // 4. Ticket sales (from ticket_orders joined with events)
      const artistEvents = await database.select({ id: events.id, eventTitle: events.eventTitle })
        .from(events)
        .where(eq(events.artistId, profile.id));

      if (artistEvents.length > 0) {
        const eventIds = artistEvents.map(e => e.id);
        const orders = await database.select().from(ticketOrders)
          .where(and(
            inArray(ticketOrders.eventId, eventIds),
            eq(ticketOrders.status, 'completed')
          ));

        for (const order of orders) {
          const event = artistEvents.find(e => e.id === order.eventId);
          const gross = order.totalAmount / 100;
          const fee = order.platformFee / 100;
          const net = (order.totalAmount - order.platformFee) / 100;

          transactions.push({
            id: `ticket-${order.id}`,
            type: 'ticket',
            source: event?.eventTitle || `Event #${order.eventId}`,
            date: order.createdAt.toISOString(),
            grossAmount: gross,
            platformFee: fee,
            netAmount: net,
            status: 'completed',
          });
        }
      }
    }

    // Sort by date descending
    transactions.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    // Income summary by source type
    const summary = {
      bookings: transactions.filter(t => t.type === 'booking').reduce((sum, t) => sum + t.netAmount, 0),
      releases: transactions.filter(t => t.type === 'release').reduce((sum, t) => sum + t.netAmount, 0),
      tickets: transactions.filter(t => t.type === 'ticket').reduce((sum, t) => sum + t.netAmount, 0),
    };

    return { transactions, summary };
  }),
});
