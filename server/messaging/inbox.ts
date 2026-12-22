import { actor, type Scope, scopeAccess, sideAccess } from "./auth";
import { fail, one, page, type Sql } from "./store";
import { resolveBooking, summary, type ThreadInput } from "./threads";
/** Explicit bounded, restartable adapter. No mass migration and no client-email identity inference. */
export async function syncBookingInbox(
  s: Sql,
  userId: number,
  input: { cursor?: number; limit: number }
) {
  await actor(s, userId);
  const rows = await s.rows<{ id: number }>(
    `SELECT DISTINCT b.id FROM bookings b JOIN artist_profiles a ON a.id=b.artistId JOIN venue_profiles v ON v.id=b.venueId WHERE COALESCE(b.bookingSource,'') NOT IN ('client','client_booking') AND (a.userId=? OR v.userId=?) AND b.id<? ORDER BY b.id DESC LIMIT ?`,
    [userId, userId, input.cursor ?? 2147483647, input.limit + 1]
  );
  const results = [];
  for (const b of rows.slice(0, input.limit))
    results.push({
      bookingId: b.id,
      ...(await resolveBooking(s, userId, b.id)),
    });
  return {
    items: results,
    nextCursor: rows.length > input.limit ? rows[input.limit - 1]!.id : null,
  };
}
export async function threadContext(
  s: Sql,
  userId: number,
  input: ThreadInput
) {
  const a = await sideAccess(s, userId, input);
  const result = await summary(s, userId, input);
  const scope = await one<Scope>(
    s,
    "SELECT * FROM messaging_scopes WHERE sideId=?",
    [input.sideId]
  );
  if (!scope) return { ...result, teamScope: null };
  // Discovery is only for the explicitly selected own-side workspace or mailbox
  // owner. Scope IDs do not disclose the opposite organization's activity.
  if (
    input.workspaceId !== undefined &&
    scope.workspaceId !== input.workspaceId
  )
    fail("NOT_FOUND");
  const t = await scopeAccess(
    s,
    userId,
    { workspaceId: scope.workspaceId, scopeId: scope.id },
    "read"
  );
  return {
    ...result,
    teamScope: {
      workspaceId: scope.workspaceId,
      scopeId: scope.id,
      sideId: scope.sideId,
      canReadNotes: t.isOwner || !!t.grant?.canNote,
      canAssign: t.enterprise && (t.isOwner || !!t.grant?.canAssign),
    },
  };
}
