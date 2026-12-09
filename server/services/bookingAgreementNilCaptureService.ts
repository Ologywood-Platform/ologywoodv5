import type { RowDataPacket } from 'mysql2/promise';
import type { ScheduleConnection } from './scheduleService';
import { NIL_CONTRACT_TEMPLATE_VERSION, NIL_TERMS_VERSION } from '../../shared/nilCompliance';

const iso = (value: unknown): string | null => {
  if (value == null) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) throw new Error('Invalid recorded NIL compliance date');
  return date.toISOString();
};
/** Existing contract-safe snapshot only. No DDL, connection acquisition, private contacts, or writes. */
export async function captureBookingNilMetadataOnConnection(connection: ScheduleConnection, artist: Record<string, any>): Promise<Record<string, any>> {
  if (artist.talentType !== 'athlete') return {};
  const artistId = Number(artist.id);
  if (!Number.isSafeInteger(artistId) || artistId <= 0) throw new Error('Artist profile identity is required for NIL capture');
  const [profiles] = await connection.execute<RowDataPacket[]>(
    'SELECT athleticStatus,institutionName,institutionState,associationName,divisionLevel,eligibilityEndsAt,representativeInvolved,athleteAttestedAt,termsVersion FROM nil_athlete_compliance_profiles WHERE artistProfileId=? LIMIT 1',
    [artistId],
  );
  const profile = profiles[0];
  return { templateVersion: NIL_CONTRACT_TEMPLATE_VERSION, nilTermsVersion: NIL_TERMS_VERSION,
    complianceSnapshot: profile ? {
      athleticStatus: profile.athleticStatus, institutionName: profile.institutionName,
      institutionState: profile.institutionState, associationName: profile.associationName,
      divisionLevel: profile.divisionLevel, eligibilityEndsAt: iso(profile.eligibilityEndsAt),
      representativeInvolved: profile.representativeInvolved === true || profile.representativeInvolved === 1,
      athleteAttestedAt: iso(profile.athleteAttestedAt), termsVersion: profile.termsVersion,
    } : null };
}
