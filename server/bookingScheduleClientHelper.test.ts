import { describe, expect, it } from "vitest";
import {
  bookingErrorMessage,
  bookingEventTime,
  bookingSchedulePayload,
  canonicalBookingSchedule,
  validateBookingSchedule,
} from "../client/src/lib/bookingSchedule";
import {
  bufferedInterval,
  resolveScheduleInterval,
  scheduleTimingSchema,
  type ScheduleTimingInput,
} from "../shared/schedule";

const timed: ScheduleTimingInput = {
  date: "2027-01-01",
  endDate: "2027-01-02",
  startTime: "22:30",
  endTime: "01:15",
  allDay: false,
  timezone: "America/New_York",
  preparationMinutes: 45,
  travelMinutes: 30,
};
const check = (patch: Partial<ScheduleTimingInput>) =>
  validateBookingSchedule({ ...timed, ...patch });

describe("booking schedule client validation", () => {
  it("omits display blanks without mutating the draft or inventing clocks", () => {
    const draft = { ...timed, startTime: "", endTime: "", endDate: "" };
    const canonical = canonicalBookingSchedule(draft);
    expect(canonical).not.toHaveProperty("startTime");
    expect(canonical).not.toHaveProperty("endTime");
    expect(canonical).not.toHaveProperty("endDate");
    expect(draft.startTime).toBe("");
    expect(check({ startTime: "", endTime: "" })).toMatchObject({
      success: false,
      errors: {
        startTime: expect.stringContaining("Enter a start time"),
        endTime: expect.stringContaining("Enter an end time"),
      },
    });
  });

  it("keeps date-level requests free of hidden clocks and does not erase draft values", () => {
    const draft = { ...timed, allDay: true, startTime: "bad", endTime: "" };
    const payload = bookingSchedulePayload(draft);
    expect(payload).not.toHaveProperty("startTime");
    expect(payload).not.toHaveProperty("endTime");
    expect(validateBookingSchedule(draft)).toMatchObject({
      success: true,
      interval: { allDay: true, preparationMinutes: 0, travelMinutes: 0 },
    });
    expect(draft.startTime).toBe("bad");
  });

  it("reports both omitted timed clocks instead of a root-path Zod error", () => {
    const result = check({ startTime: undefined, endTime: undefined });
    expect(result).toMatchObject({
      success: false,
      errors: { startTime: expect.any(String), endTime: expect.any(String) },
    });
    if (!result.success) {
      expect(result.message).toContain("Enter a start time");
      expect(result.message).toContain("Enter an end time");
      expect(result.message).not.toMatch(/regex|invalid_format|\"path\"/);
    }
  });

  it.each([
    "9:00",
    "25:00",
    "12:99",
    "not-a-time",
    " 12:30",
    "12:30:00",
    "12:30:05",
    "12:30:00.123",
  ])("rejects malformed or second-bearing timed clocks: %s", time => {
    expect(
      canonicalBookingSchedule({ ...timed, startTime: time }).startTime
    ).toBe(time);
    expect(check({ startTime: time })).toMatchObject({
      success: false,
      errors: { startTime: expect.stringContaining("valid start time") },
    });
    expect(check({ endTime: time })).toMatchObject({
      success: false,
      errors: { endTime: expect.stringContaining("valid end time") },
    });
    expect(bookingEventTime(time)).toBeUndefined();
  });

  it("resolves the Jan 1 to Jan 2 overnight in New York exactly like the strict resolver", () => {
    const result = validateBookingSchedule(timed);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.interval).toEqual(resolveScheduleInterval(timed));
      expect(new Date(result.interval.startAt).toISOString()).toBe(
        "2027-01-02T03:30:00.000Z"
      );
      expect(new Date(result.interval.endAt).toISOString()).toBe(
        "2027-01-02T06:15:00.000Z"
      );
      expect(bufferedInterval(result.interval)).toEqual({
        startAt: result.interval.startAt - 45 * 60000,
        endAt: result.interval.endAt + 30 * 60000,
      });
    }
  });

  it.each([
    {
      date: "2027-03-14",
      endDate: undefined,
      startTime: "02:30",
      endTime: "04:00",
    },
    {
      date: "2027-11-07",
      endDate: undefined,
      startTime: "01:30",
      endTime: "03:00",
    },
    {
      date: "2027-03-14",
      endDate: undefined,
      startTime: "00:30",
      endTime: "02:30",
    },
    {
      date: "2027-11-07",
      endDate: undefined,
      startTime: "00:30",
      endTime: "01:30",
    },
  ])("retains DST gap and fold rejection: $date $startTime–$endTime", patch => {
    const result = check(patch);
    expect(result).toMatchObject({
      success: false,
      message: expect.stringContaining("clocks change"),
      errors: { startTime: expect.any(String), endTime: expect.any(String) },
    });
  });

  it.each(["22:30", "21:30", "01:15"])(
    "rejects equal or earlier same-day end %s with overnight instructions",
    endTime => {
      expect(check({ endDate: undefined, endTime })).toMatchObject({
        success: false,
        message: expect.stringContaining("next day"),
        errors: { endTime: expect.any(String) },
      });
    }
  );

  it.each([
    { patch: { date: "" }, field: "date" },
    { patch: { date: "2027-02-30" }, field: "date" },
    { patch: { date: "01/01/2027" }, field: "date" },
    { patch: { endDate: "2027-02-30" }, field: "endDate" },
    { patch: { timezone: "Not/A_Zone" }, field: "timezone" },
    { patch: { timezone: "+05:00" }, field: "timezone" },
    { patch: { timezone: "" }, field: "timezone" },
  ])(
    "reports friendly invalid $field without schema diagnostics",
    ({ patch, field }) => {
      const result = check(patch);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.errors).toHaveProperty(field);
        expect(result.message).toMatch(/Choose a valid/);
        expect(result.message).not.toMatch(/invalid_format|regex|\"path\"/);
      }
    }
  );

  it("keeps end-date ordering and the 31-calendar-day limit unchanged", () => {
    expect(check({ endDate: "2026-12-31" })).toMatchObject({
      success: false,
      message: "End date must not be before the start date.",
      errors: { endDate: expect.any(String) },
    });
    expect(check({ endDate: "2027-01-31" })).toMatchObject({ success: true });
    expect(check({ endDate: "2027-02-01" })).toMatchObject({
      success: false,
      message: "Schedule commitments may span at most 31 calendar days.",
      errors: { endDate: expect.any(String) },
    });
  });

  it.each([-1, 721, 1.5, NaN])(
    "retains strict buffer validation: %s",
    preparationMinutes => {
      expect(check({ preparationMinutes })).toMatchObject({
        success: false,
        errors: { preparationMinutes: expect.stringContaining("0 to 720") },
      });
      expect(check({ travelMinutes: preparationMinutes })).toMatchObject({
        success: false,
        errors: { travelMinutes: expect.stringContaining("0 to 720") },
      });
    }
  );

  it("does not loosen the shared optional-clock schema", () => {
    expect(
      scheduleTimingSchema.safeParse({ ...timed, startTime: "" }).success
    ).toBe(false);
    expect(
      scheduleTimingSchema.safeParse({ ...timed, startTime: "12:30:00" })
        .success
    ).toBe(false);
    expect(bookingEventTime("22:30")).toBe("22:30");
    expect(bookingEventTime("")).toBeUndefined();
  });
});

describe("booking error display", () => {
  it("maps local and nested serialized Zod clock/date/timezone issues to useful text", () => {
    const error = scheduleTimingSchema.safeParse({
      ...timed,
      startTime: "",
      endTime: "",
      date: "bad",
      timezone: "Not/A_Zone",
    });
    expect(error.success).toBe(false);
    if (!error.success) {
      expect(bookingErrorMessage(error.error)).toContain("valid start time");
      const nested = error.error.issues.map(issue => ({
        ...issue,
        path: ["schedule", ...issue.path],
      }));
      const message = bookingErrorMessage({ message: JSON.stringify(nested) });
      expect(message).toContain("valid end time");
      expect(message).toContain("valid start date");
      expect(message).toContain("valid named timezone");
      expect(message).not.toMatch(/invalid_format|pattern|\"path\"/);
    }
  });

  it.each([
    { message: '[{"code":"invalid_format","path":[],"pattern":"rawregex"}]' },
    { message: '{"secret":"diagnostic value"}' },
    { message: "[malformed JSON" },
    {
      message: "SQL connection exception",
      data: { code: "INTERNAL_SERVER_ERROR" },
    },
    { message: "INTERNAL_SERVER_ERROR" },
    { message: "connect ECONNREFUSED" },
    {},
    null,
  ])("shows a fallback for generic diagnostic errors: %j", error => {
    expect(bookingErrorMessage(error, "Please try again.")).toBe(
      "Please try again."
    );
  });

  it.each([
    "This artist has a schedule conflict. Choose another time.",
    "This venue is unavailable on the selected date (private event). Please choose a different date.",
    "You cannot change this booking.",
    "Too many booking requests. Please try again later.",
  ])("preserves useful business messages: %s", message => {
    expect(bookingErrorMessage({ message, data: { code: "CONFLICT" } })).toBe(
      message
    );
  });
});
