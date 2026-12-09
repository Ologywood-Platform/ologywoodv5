import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  getCanonicalNavigationAnswer,
  WORKSPACE_SCHEDULE_GUIDANCE,
} from "./routers/aiChat";

const help = readFileSync(
  new URL("../client/src/pages/Help.tsx", import.meta.url),
  "utf8"
);

describe("ordinary booking time guidance", () => {
  it.each([
    "Why does my booking show an invalid start time?",
    "My friend is booking an artist and the end time is missing",
    "How do I set Next Day when booking an artist overnight?",
    "What is a date-level reservation for a booking?",
    "The timed appointment in my booking has an error",
  ])("answers the actual booking form question: %s", message => {
    const answer = getCanonicalNavigationAnswer(message);
    expect(answer).toContain("Timed appointment");
    expect(answer).toContain("both start and end times");
    expect(answer).toContain("AM or PM");
    expect(answer).toContain("Next Day");
    expect(answer).toContain("displayed timezone");
    expect(answer).toContain("Next again");
    expect(answer).toContain("remain in the form");
    expect(answer).toContain(
      "/help?article=booking-time-errors#booking-time-errors"
    );
  });

  it("retains the separate Workspace appointment instructions", () => {
    expect(
      getCanonicalNavigationAnswer("How do I schedule radio interviews?")
    ).toBe(WORKSPACE_SCHEDULE_GUIDANCE);
  });

  it("links required clocks and overnight guidance to the existing booking Help category", () => {
    expect(help).toContain("id: 'booking-time-errors'");
    expect(help).toContain(
      "Why does my booking ask me to check the start or end time?"
    );
    expect(help).toContain("complete start time and a complete end time");
    expect(help).toContain("including AM or PM");
    expect(help).toContain("Your entered booking details remain in the form");
    expect(help).toContain(
      "Date-level reservation does not require clock times"
    );
  });

  it("keeps timing, conflict and DST rules explicit in support answers", () => {
    const answer = getCanonicalNavigationAnswer(
      "Why does my booking show an invalid start time?"
    );
    expect(answer).toContain("end must be after the start");
    expect(answer).toContain("daylight-saving");
    expect(answer).toContain("Conflicting commitments still block");
    expect(help).toContain("rather than changing the timezone to bypass it");
  });
});
