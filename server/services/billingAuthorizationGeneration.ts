/** Grant history is independent of Stripe billing periods. Extending an active
 * Enterprise grant or switching an uninterrupted source must not freeze a team.
 * A revoke, a lower-tier replacement, or a re-grant after expiry must require
 * explicit delegation review even if no messaging request observed the gap. */
export type GrantHistoryEntry = { id: number; action: string; tier: string; expiresAt: Date | string | null; createdAt: Date | string };
export function grantLossGeneration(events: GrantHistoryEntry[]): number {
  let previous: GrantHistoryEntry | null = null;
  let loss = 0;
  for (const entry of [...events].sort((a,b) => a.id-b.id)) {
    if (previous?.action === 'grant' && previous.tier === 'enterprise') {
      const expired = previous.expiresAt != null && new Date(previous.expiresAt).getTime() <= new Date(entry.createdAt).getTime();
      if (expired || entry.action === 'revoke' || entry.tier !== 'enterprise') loss++;
    }
    previous = entry;
  }
  return loss;
}
