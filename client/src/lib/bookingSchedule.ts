import {
  resolveScheduleInterval,
  scheduleTimeSchema,
  scheduleTimingSchema,
  type ScheduleInterval,
  type ScheduleTimingInput,
} from "@shared/schedule";

export type BookingScheduleField = keyof ScheduleTimingInput;
export type BookingScheduleErrors = Partial<
  Record<BookingScheduleField, string>
>;

/** Empty native inputs are display values, not optional contract values. */
export function canonicalBookingSchedule(
  value: ScheduleTimingInput
): ScheduleTimingInput {
  const next = { ...value };
  for (const field of ["startTime", "endTime"] as const) {
    if (!next[field]) delete next[field];
  }
  if (!next.endDate) delete next.endDate;
  return next;
}

/** Keep only a valid user-entered informational clock in the legacy optional field. */
export function bookingEventTime(value: string): string | undefined {
  return scheduleTimeSchema.safeParse(value).success ? value : undefined;
}

/** Hidden clocks cannot invalidate date-level requests; the controlled draft retains them. */
export function bookingSchedulePayload(
  value: ScheduleTimingInput
): ScheduleTimingInput {
  const next = canonicalBookingSchedule(value);
  if (next.allDay) {
    delete next.startTime;
    delete next.endTime;
  }
  return next;
}

function fieldMessage(field: string, missing = false): string | undefined {
  switch (field) {
    case "date":
      return "Choose a valid start date.";
    case "endDate":
      return "Choose a valid end date.";
    case "timezone":
      return "Choose a valid named timezone.";
    case "startTime":
      return missing
        ? "Enter a start time for the timed appointment."
        : "Enter a valid start time in hours and minutes (HH:mm), without seconds.";
    case "endTime":
      return missing
        ? "Enter an end time for the timed appointment."
        : "Enter a valid end time in hours and minutes (HH:mm), without seconds.";
    case "eventTime":
      return "Enter a valid event time in hours and minutes (HH:mm), without seconds.";
    case "preparationMinutes":
      return "Preparation must be a whole number from 0 to 720 minutes.";
    case "travelMinutes":
      return "Travel must be a whole number from 0 to 720 minutes.";
    default:
      return undefined;
  }
}

type Issue = { path?: unknown[]; code?: string };
function issuesMessage(issues: Issue[], fallback: string): string {
  const messages = issues
    .map(issue => fieldMessage(String(issue.path?.at(-1) || "")))
    .filter(Boolean);
  return [...new Set(messages)].join(" ") || fallback;
}

/** tRPC may serialize Zod issues into message. Do not display diagnostic JSON or regexes. */
export function bookingErrorMessage(
  error: unknown,
  fallback = "Could not send the booking request. Please try again."
): string {
  if (!error || typeof error !== "object") return fallback;
  const candidate = error as {
    message?: unknown;
    issues?: Issue[];
    data?: { code?: string };
    code?: string;
  };
  if ((candidate.data?.code || candidate.code) === "INTERNAL_SERVER_ERROR")
    return fallback;
  if (Array.isArray(candidate.issues))
    return issuesMessage(candidate.issues, fallback);
  if (typeof candidate.message !== "string") return fallback;
  const message = candidate.message.trim();
  if (!message) return fallback;
  if (/^[\[{]/.test(message)) {
    try {
      const parsed = JSON.parse(message);
      const issues = Array.isArray(parsed) ? parsed : parsed.issues;
      return Array.isArray(issues) ? issuesMessage(issues, fallback) : fallback;
    } catch {
      return fallback;
    }
  }
  if (message.length > 1000) return fallback;
  if (
    /invalid_format|invalid_type|ZodError|\^\(\[01\]|stack trace|SQL|ECONN|TypeError|INTERNAL_SERVER_ERROR/i.test(
      message
    )
  )
    return fallback;
  // Keep actionable business messages, including conflicts, closures and auth failures.
  return message;
}

export type BookingScheduleValidation =
  | { success: true; schedule: ScheduleTimingInput; interval: ScheduleInterval }
  | { success: false; message: string; errors: BookingScheduleErrors };

export function validateBookingSchedule(
  value: ScheduleTimingInput
): BookingScheduleValidation {
  const schedule = bookingSchedulePayload(value);
  const errors: BookingScheduleErrors = {};
  const parsed = scheduleTimingSchema.safeParse(schedule);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = issue.path[0] as BookingScheduleField;
      errors[field] = fieldMessage(field) || "Check this booking timing value.";
    }
  }
  if (!schedule.allDay) {
    for (const field of ["startTime", "endTime"] as const) {
      if (!schedule[field]) errors[field] = fieldMessage(field, true);
    }
  }
  if (Object.keys(errors).length) {
    return { success: false, message: Object.values(errors).join(" "), errors };
  }
  try {
    return {
      success: true,
      schedule,
      interval: resolveScheduleInterval(schedule),
    };
  } catch (error) {
    const message = bookingErrorMessage(
      error,
      "Check the booking dates, times and timezone, then try again."
    );
    if (message.startsWith("End date") || message.includes("31 calendar days"))
      errors.endDate = message;
    else if (message.startsWith("End time")) errors.endTime = message;
    else if (message.includes("clocks change")) {
      errors.startTime = message;
      errors.endTime = message;
    } else errors.date = message;
    return { success: false, message, errors };
  }
}
