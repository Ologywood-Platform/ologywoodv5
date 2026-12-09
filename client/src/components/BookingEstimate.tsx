import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { BOOKING_ARRANGEMENT_HELP } from "@/lib/bookingEventDetails";

export interface BookingEstimateData {
  feeRangeMin: number | string | null;
  feeRangeMax: number | string | null;
  touringPartySize?: number | null;
}

function amount(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

export function formatBookingEstimate(
  data?: BookingEstimateData | null
): string | null {
  const min = amount(data?.feeRangeMin);
  const max = amount(data?.feeRangeMax);
  const usd = (value: number) =>
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 2,
    }).format(value);
  if (min !== null && max !== null) {
    if (min > max) return null;
    return min === max ? usd(min) : `${usd(min)}–${usd(max)}`;
  }
  if (min !== null) return `From ${usd(min)}`;
  if (max !== null) return `Up to ${usd(max)}`;
  return null;
}

/** Mount only in an active booking entry, never in public profile/SSR hydration. */
export function BookingEstimate({
  artistId,
  active = true,
}: {
  artistId: number;
  active?: boolean;
}) {
  const { user } = useAuth();
  const enabled =
    !!user && active && Number.isSafeInteger(artistId) && artistId > 0;
  const estimate = trpc.artist.getBookingEstimate.useQuery(
    { id: artistId },
    { enabled, trpc: { ssr: false }, gcTime: 0 }
  );
  // React Query may retain data when disabled. Never render it outside this signed-in flow.
  if (!enabled) return null;
  const range = formatBookingEstimate(estimate.data);
  return (
    <section
      aria-label="Private booking estimate"
      className="rounded-lg border bg-muted/30 p-4 space-y-2"
    >
      <p className="text-sm font-semibold">
        Booking estimate—not a final quote.
      </p>
      {estimate.isLoading || (estimate.isFetching && !estimate.data) ? (
        <p role="status" className="text-sm">
          Loading the booking estimate. You can keep completing your request and
          ask the artist for a quote.
        </p>
      ) : estimate.isError ? (
        <p role="status" className="text-sm">
          The booking estimate could not be loaded. You can still send your
          request and ask the artist for a quote in the booking thread.
        </p>
      ) : range ? (
        <p className="text-sm">
          Indicative artist fee: <strong>{range}</strong>
        </p>
      ) : (
        <p className="text-sm">
          No booking estimate is available. Send your event details and ask the
          artist for a quote in the booking thread.
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        Event date, location, performance length, lineup, travel and rider
        requirements can affect the agreed price. Your offer is separate from
        this estimate; confirm compensation with the artist.
      </p>
      <a href={BOOKING_ARRANGEMENT_HELP} className="text-xs underline">
        How estimates, offers and event arrangements work
      </a>
    </section>
  );
}
