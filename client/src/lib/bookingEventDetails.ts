export const BOOKING_DETAILS_LIMIT = 10_000;
export const BOOKING_ARRANGEMENT_HELP =
  "/help?article=booking-pricing-and-lineup#booking-pricing-and-lineup";

export interface EventArrangementInput {
  performersAndCrew: string;
  expectedAudience: string;
}

export type EventArrangementErrors = Partial<
  Record<keyof EventArrangementInput, string>
>;

/** A blank count is unknown, never zero or the artist's typical touring default. */
export function parseOptionalEventCount(value: string): number | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const count = Number(trimmed);
  if (!/^\d+$/.test(trimmed) || !Number.isSafeInteger(count) || count < 1) {
    throw new Error(
      "Enter a positive whole number, or leave blank if unknown."
    );
  }
  return count;
}

export function validateEventArrangement(
  value: EventArrangementInput
): EventArrangementErrors {
  const errors: EventArrangementErrors = {};
  for (const key of ["performersAndCrew", "expectedAudience"] as const) {
    try {
      parseOptionalEventCount(value[key]);
    } catch {
      errors[key] = "Enter a positive whole number, or leave blank if unknown.";
    }
  }
  return errors;
}

/** Use the existing eventDetails string; preserve notes and reject oversize payloads, never truncate. */
export function buildBookingEventDetails(
  notes: string,
  value: EventArrangementInput,
  prefix = ""
):
  | { success: true; eventDetails: string }
  | { success: false; errors: EventArrangementErrors; message: string } {
  const errors = validateEventArrangement(value);
  if (Object.keys(errors).length) {
    return {
      success: false,
      errors,
      message:
        "Check the performers and crew and expected audience counts. Use positive whole numbers or leave them blank.",
    };
  }
  const performers = parseOptionalEventCount(value.performersAndCrew);
  const audience = parseOptionalEventCount(value.expectedAudience);
  const arrangement =
    performers !== undefined || audience !== undefined
      ? [
          "Proposed event arrangements (artist review required):",
          `Performers and crew for this event: ${performers ?? "Unknown"}`,
          `Expected audience size: ${audience ?? "Unknown"}`,
        ].join("\n")
      : "";
  const eventDetails =
    notes + (arrangement ? `${notes ? "\n\n" : ""}${arrangement}` : "");
  // requestToPerform saves the event name before its message; account for that prefix too.
  if ((prefix + eventDetails).trim().length > BOOKING_DETAILS_LIMIT) {
    return {
      success: false,
      errors: {},
      message: `Event details, notes and proposed counts together must fit within ${BOOKING_DETAILS_LIMIT.toLocaleString("en-US")} characters. Shorten your notes before sending; nothing has been removed.`,
    };
  }
  return { success: true, eventDetails };
}
