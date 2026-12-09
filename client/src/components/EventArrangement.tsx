import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  BOOKING_ARRANGEMENT_HELP,
  buildBookingEventDetails,
  validateEventArrangement,
  type EventArrangementInput,
} from "@/lib/bookingEventDetails";

export function EventArrangementFields({
  value,
  onChange,
  idPrefix,
  disabled = false,
}: {
  value: EventArrangementInput;
  onChange: (value: EventArrangementInput) => void;
  idPrefix: string;
  disabled?: boolean;
}) {
  const errors = validateEventArrangement(value);
  return (
    <fieldset className="space-y-3 rounded-lg border p-4" disabled={disabled}>
      <legend className="text-sm font-semibold px-1">
        Proposed event arrangements (optional)
      </legend>
      <p
        id={`${idPrefix}-arrangement-guidance`}
        className="text-xs text-muted-foreground"
      >
        Leave unknown counts blank. Performers and crew are separate from the
        audience, and the artist's typical team is not an agreed lineup.
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {(
          [
            ["performersAndCrew", "Performers and crew for this event"],
            ["expectedAudience", "Expected audience size"],
          ] as const
        ).map(([key, label]) => (
          <div key={key} className="space-y-1">
            <Label htmlFor={`${idPrefix}-${key}`}>
              {label} <span className="font-normal">(optional)</span>
            </Label>
            <Input
              id={`${idPrefix}-${key}`}
              name={key}
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              value={value[key]}
              placeholder="Unknown"
              aria-invalid={!!errors[key]}
              aria-describedby={`${idPrefix}-arrangement-guidance${errors[key] ? ` ${idPrefix}-${key}-error` : ""}`}
              onChange={event =>
                onChange({ ...value, [key]: event.target.value })
              }
            />
            {errors[key] && (
              <p
                id={`${idPrefix}-${key}-error`}
                role="alert"
                className="text-xs text-red-600"
              >
                {errors[key]}
              </p>
            )}
          </div>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        These counts are proposals. The artist confirms arrangements in the
        booking thread. Changes to agreed terms require the existing approval
        process; executed booking packages remain read-only.
      </p>
      <a href={BOOKING_ARRANGEMENT_HELP} className="text-xs underline">
        Help with pricing and event arrangements
      </a>
    </fieldset>
  );
}

export function BookingEventDetailsReview({
  notes,
  value,
  prefix = "",
}: {
  notes: string;
  value: EventArrangementInput;
  prefix?: string;
}) {
  const result = buildBookingEventDetails(notes, value, prefix);
  return (
    <section
      aria-label="Review event details and proposed counts"
      className="rounded-lg border p-4 space-y-2"
    >
      <p className="text-sm font-semibold">
        Review event details and proposed counts
      </p>
      <p className="text-xs text-muted-foreground">
        Performers and crew for this event:{" "}
        {value.performersAndCrew.trim() || "Unknown"} · Expected audience size:{" "}
        {value.expectedAudience.trim() || "Unknown"}
      </p>
      {result.success ? (
        <p className="text-sm whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
          {prefix + result.eventDetails ||
            "No additional event details. Counts are unknown until confirmed with the artist."}
        </p>
      ) : (
        <p role="alert" className="text-sm text-red-600">
          {result.message}
        </p>
      )}
    </section>
  );
}
