import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const serverDir = join(__dirname, '..');
const routersContent = readFileSync(join(serverDir, 'routers.ts'), 'utf-8');
const authContent = readFileSync(join(serverDir, 'routers', 'auth.ts'), 'utf-8');
const fanClubContent = readFileSync(join(serverDir, 'routers', 'fanClub.ts'), 'utf-8');
const creditExpirationContent = readFileSync(join(serverDir, 'handlers', 'creditExpiration.ts'), 'utf-8');

describe('Security Audit Fixes', () => {
  describe('SQL Injection Prevention', () => {
    it('should NOT use sql.raw() in fanClub router', () => {
      expect(fanClubContent).not.toContain('sql.raw(');
    });

    it('should use inArray() for parameterized IN queries', () => {
      expect(fanClubContent).toContain('inArray(fanClubPostLikes.postId, input.postIds)');
    });
  });

  describe('Booking Ownership Checks', () => {
    it('should verify booking ownership in updateStatus', () => {
      const updateStatusSection = routersContent.split('updateStatus: artistProcedure')[1]?.split('counterOffer:')[0] || '';
      expect(updateStatusSection).toContain('Ownership check');
      expect(updateStatusSection).toContain('booking.artistId !== artistProfile.id');
    });
  });

  describe('Message Ownership Checks', () => {
    const adapter = readFileSync(join(serverDir, 'routers', 'legacyMessaging.ts'), 'utf-8');
    const service = readFileSync(join(serverDir, 'messaging', 'threads.ts'), 'utf-8');
    it('wires the canonical service instead of an inline bypass', () => {
      expect(routersContent).toContain('message: legacyMessagingRouter');
      expect(adapter.replace(/\s/g, '')).toContain('resolveBooking(s,ctx.user.id,input.bookingId)');
    });
    it('verifies actual profile owners and never trusts client email participation', () => {
      expect(service).toContain('a.userId artistUserId,v.userId venueUserId');
      expect(service).toContain('isClientBookingSource(b.bookingSource)');
      expect(service).toContain("COALESCE(b.bookingSource,'') NOT IN ('client','client_booking')");
      const policy = readFileSync(join(serverDir, 'services', 'bookingPartyPolicy.ts'), 'utf-8');
      expect(policy).toContain("source === 'client' || source === 'client_booking'");
      expect(service.replace(/\s/g, '')).toContain("userId!==b.artistUserId&&userId!==b.venueUserId");
    });
    it('enforces recipient identity and rider authorization without admin bypass', () => {
      expect(adapter.replace(/\s/g, '')).toContain('input.receiverId!==other.ownerUserId');
      expect(adapter).not.toContain("role === 'admin'");
      expect(service).toContain('r.id=? AND r.artistId=?');
      expect(service).toContain('await requireAllowedContact(');
    });
    it('bounds message text and prevents generic message rider replacement', () => {
      expect(adapter).toContain('.max(5000)');
      expect(service).not.toContain('UPDATE bookings SET riderTemplateId');
    });
  });

  describe('Scheduled Endpoint Authentication', () => {
    it('should require a verified Heartbeat cron session in creditExpiration handler', () => {
      expect(creditExpirationContent).toContain('requireVerifiedCronTask(req, res)');
      expect(creditExpirationContent).toContain('cronAuth');
    });
  });

  describe('Password Security', () => {
    it('should use BCRYPT_ROUNDS constant (12) instead of hardcoded 10', () => {
      expect(authContent).toContain('const BCRYPT_ROUNDS = 12');
      expect(authContent).not.toContain('bcrypt.hash(input.password, 10)');
      expect(authContent).not.toContain('bcrypt.hash(input.newPassword, 10)');
    });

    it('should enforce password complexity (uppercase, lowercase, number)', () => {
      expect(authContent).toContain('regex(/[A-Z]/');
      expect(authContent).toContain('regex(/[a-z]/');
      expect(authContent).toContain('regex(/[0-9]/');
    });

    it('should use passwordSchema for all password inputs', () => {
      // Count occurrences of passwordSchema usage
      const passwordSchemaCount = (authContent.match(/password: passwordSchema|newPassword: passwordSchema/g) || []).length;
      expect(passwordSchemaCount).toBeGreaterThanOrEqual(4); // signup, setPassword, linkEmail, changePassword, resetPassword
    });
  });

  describe('Session Token Not Exposed in Response', () => {
    it('should NOT return sessionToken in response bodies', () => {
      // sessionToken should only appear in cookie-setting lines, not in return objects
      const lines = authContent.split('\n');
      const sessionTokenInReturn = lines.filter(line => 
        line.trim() === 'sessionToken,' && !line.includes('cookie')
      );
      expect(sessionTokenInReturn.length).toBe(0);
    });
  });
});
