import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

describe('Contact Venue Feature', () => {
  const venueRouterPath = join(__dirname, 'routers/venue.ts');
  const venueRouterContent = readFileSync(venueRouterPath, 'utf-8');

  const venueProfilePath = join(__dirname, '../client/src/pages/VenueProfile.tsx');
  const venueProfileContent = readFileSync(venueProfilePath, 'utf-8');

  describe('Backend: venue.contactVenue request adapter', () => {
    const section = venueRouterContent.split('contactVenue: protectedProcedure')[1]?.split('getBlockedDates:')[0] || '';
    it('keeps the legacy public procedure name and input fields', () => {
      expect(section).toContain('venueId:venueProfileId');
      expect(section).toContain("inquiryType:z.enum(['booking','general','availability','pricing'])");
      expect(section).toContain('preferredDate:calendarDate.optional()');
    });
    it('routes canonical profile identity through consent requests', () => {
      expect(section).toContain('createRequest(ctx.user.id');
      expect(section).toContain("profileType:'venue',profileId:input.venueId");
      expect(section).toContain('ensureMailbox(s,ctx.user.id)');
    });
    it('never creates placeholder bookings or directly writes messages', () => {
      expect(section).not.toContain('db.createBooking(');
      expect(section).not.toContain('db.createMessage(');
      expect(section).toContain('bookingId:0');
    });
    it('does not bypass hidden-request privacy with direct email or push', () => {
      expect(section).not.toContain('notifyNewMessage(');
      expect(section).not.toContain('sendEmail(');
      expect(section).toContain('awaiting acceptance');
    });
  });

  describe('Frontend: universal venue request entry', () => {
    const composer = readFileSync(join(__dirname, '../client/src/pages/MessageRequestNew.tsx'), 'utf-8');
    it('keeps the public Contact Venue entry and hides it for the owner', () => {
      expect(venueProfileContent).toContain('Contact Venue');
      expect(venueProfileContent).toContain('!isVenueOwner');
    });
    it('routes profile identity to the generic request composer instead of bookingId zero', () => {
      expect(venueProfileContent).toContain('/messages/new?profileType=venue&profileId=${resolvedVenueId}');
      expect(venueProfileContent).not.toContain('data.bookingId');
      expect(venueProfileContent).not.toContain('trpc.venue.contactVenue.useMutation');
    });
    it('has shared recipient resolution and verified-email consent controls', () => {
      expect(composer).toContain('messaging.resolveRecipient.query');
      expect(composer).toContain('messaging.requests.create.mutate');
      expect(composer).toContain('verifiedEmail');
      expect(composer).toContain('plainIntroductionValid');
    });
    it('has date-flexible booking and general introductions without a fake booking', () => {
      expect(composer).toContain('General introduction');
      expect(composer).toContain('Booking inquiry');
      expect(composer).toContain('Date flexible');
      expect(composer).toContain('type="date"');
      expect(composer).toContain('Request created');
      expect(composer).not.toContain('booking.create');
    });
    it('uses explicit pending/unknown intent handling and does not claim notification delivery', () => {
      expect(composer).toContain('useIntent(');
      expect(composer).toContain('IntentFeedback');
      expect(composer).toContain('create.busy');
      expect(venueProfileContent).not.toContain('The venue will be notified');
    });
  });
});
