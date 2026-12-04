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

  describe('Frontend: VenueProfile Contact Venue UI', () => {
    it('should import MessageSquare icon for the button', () => {
      expect(venueProfileContent).toContain('MessageSquare');
    });

    it('should have Contact Venue button text', () => {
      expect(venueProfileContent).toContain('Contact Venue');
    });

    it('should have a contact modal state', () => {
      expect(venueProfileContent).toContain('contactModalOpen');
      expect(venueProfileContent).toContain('setContactModalOpen');
    });

    it('should have a contact form state with all fields', () => {
      expect(venueProfileContent).toContain('inquiryType');
      expect(venueProfileContent).toContain('subject');
      expect(venueProfileContent).toContain('preferredDate');
    });

    it('should use the venue.contactVenue mutation', () => {
      expect(venueProfileContent).toContain('trpc.venue.contactVenue.useMutation');
    });

    it('should show login prompt for unauthenticated users', () => {
      expect(venueProfileContent).toContain('Log in to Contact Venue');
    });

    it('should hide the button for the venue owner', () => {
      expect(venueProfileContent).toContain('!isVenueOwner');
    });

    it('should have inquiry type selector with 4 options', () => {
      expect(venueProfileContent).toContain('Booking Request');
      expect(venueProfileContent).toContain('Check Availability');
      expect(venueProfileContent).toContain('Pricing Info');
      expect(venueProfileContent).toContain('General Question');
    });

    it('should validate subject and message before submission', () => {
      expect(venueProfileContent).toContain("toast.error('Please enter a subject')");
      expect(venueProfileContent).toContain("toast.error('Please enter a message')");
    });

    it('should show loading state during submission', () => {
      expect(venueProfileContent).toContain('contactVenueMutation.isPending');
      expect(venueProfileContent).toContain('Sending...');
    });

    it('should navigate to messages after successful inquiry', () => {
      expect(venueProfileContent).toContain('navigate(`/messages/${data.bookingId}`)');
    });

    it('should show date picker for booking and availability inquiries', () => {
      expect(venueProfileContent).toContain("contactForm.inquiryType === 'booking'");
      expect(venueProfileContent).toContain("contactForm.inquiryType === 'availability'");
    });
  });
});
