import React, { createElement, useState } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resolveScheduleInterval,
  type ScheduleTimingInput,
} from "../shared/schedule";

const fixture = vi.hoisted(() => ({
  mutate: vi.fn(),
  navigate: vi.fn(),
  focus: vi.fn(),
  user: {
    id: 42,
    name: "Fixture Booker",
    email: "fixture@example.test",
    role: "venue",
  },
  venueMutate: vi.fn(),
  quickMutate: vi.fn(),
  toast: vi.fn(),
  options: {} as any,
}));
vi.mock("../client/src/lib/trpc", () => ({
  trpc: {
    artist: {
      getBookingEstimate: { useQuery: () => ({ data: undefined, isLoading: false, isError: false }) },
      getProfile: {
        useQuery: () => ({ data: { id: 7, artistName: "Adonis" } }),
      },
    },
    venue: {
      getMyProfile: {
        useQuery: () => ({
          data: { organizationName: "Fixture Hall", location: "Fixture City" },
        }),
      },
    },
    booking: {
      clientCreate: { useMutation: () => ({ mutateAsync: fixture.mutate }) },
      create: {
        useMutation: (options: any) => {
          fixture.options.venue = options;
          return { mutate: fixture.venueMutate, isPending: false };
        },
      },
      requestToPerform: {
        useMutation: (options: any) => {
          fixture.options.quick = options;
          return { mutate: fixture.quickMutate, isPending: false };
        },
      },
    },
  },
}));
vi.mock("../client/src/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: fixture.user,
    loading: false,
    isAuthenticated: true,
  }),
}));
vi.mock("wouter", () => ({
  useRoute: () => [true, { artistId: "7" }],
  useLocation: () => ["/book/7", fixture.navigate],
  useSearch: () => "artistId=7",
}));
vi.mock("sonner", () => ({
  toast: { error: fixture.toast, success: vi.fn() },
}));
vi.mock("../client/src/components/SiteHeader", () => ({
  SiteHeader: () => null,
}));
vi.mock("../client/src/components/PageBreadcrumb", () => ({
  default: () => null,
}));
vi.mock("../client/src/components/AcceptedPaymentMethods", () => ({
  AcceptedPaymentMethods: () => null,
}));
import BookingScheduleFields from "../client/src/components/BookingScheduleFields";
import ClientBooking from "../client/src/pages/ClientBooking";
import BookingCreate from "../client/src/pages/BookingCreate";
import { QuickBookingModal } from "../client/src/components/QuickBookingModal";

let root: ReactTestRenderer;
const text = () => JSON.stringify(root.toJSON());
const input = (name: string) =>
  root.root.findAllByType("input").find(node => node.props.name === name)!;
const button = (label: string) =>
  root.root
    .findAllByType("button")
    .find(node =>
      node.children.some(
        child => typeof child === "string" && child.trim() === label
      )
    )!;
async function change(name: string, value: string | boolean) {
  await act(async () =>
    input(name).props.onChange({
      target: typeof value === "boolean" ? { checked: value } : { value },
    })
  );
}
async function click(label: string) {
  await act(async () => button(label).props.onClick());
}
async function mount(component: any, props: any = {}) {
  await act(async () => {
    root = create(createElement(component, props), {
      createNodeMock: element => ({
        focus: () => fixture.focus(element.props.id),
      }),
    });
  });
}
async function step2() {
  await mount(ClientBooking);
  await act(async () =>
    root.root
      .findAllByType("button")
      .find(node =>
        node
          .findAllByType("span")
          .some(span => span.children.includes("Wedding"))
      )!
      .props.onClick()
  );
  await click("Next");
  await change("scheduleDate", "2027-01-01");
  await act(async () =>
    root.root
      .findByProps({ name: "scheduleTimezone" })
      .props.onChange({ target: { value: "America/New_York" } })
  );
  for (const [placeholder, value] of [
    [
      "e.g., The Grand Ballroom, My Backyard, First Baptist Church",
      "Fixture Hall",
    ],
    ["Atlanta", "Fixture City"],
  ]) {
    await act(async () =>
      root.root
        .findByProps({ placeholder })
        .props.onChange({ target: { value } })
    );
  }
  await act(async () =>
    root.root
      .findAllByType("select")
      .find(node => !node.props.name)!
      .props.onChange({ target: { value: "NY" } })
  );
}
async function timed() {
  await act(async () => inputByValue("timed").props.onChange());
}
const inputByValue = (value: string) =>
  root.root
    .findAllByType("input")
    .find(node => node.props.type === "radio" && node.props.value === value)!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("React", React);
  fixture.mutate.mockReset().mockResolvedValue({ bookingId: 123 });
  fixture.navigate.mockReset();
  fixture.focus.mockReset();
  fixture.venueMutate.mockReset();
  fixture.quickMutate.mockReset();
  fixture.toast.mockReset();
});
afterEach(async () => {
  await act(async () => root?.unmount());
  vi.unstubAllGlobals();
});

describe("booking time repair mounted regressions", () => {
  it("omits blank optional clocks and end date after all-day date updates", async () => {
    let latest: ScheduleTimingInput;
    function ControlledFields() {
      const [value, setValue] = useState<ScheduleTimingInput>({
        date: "",
        allDay: true,
        timezone: "America/New_York",
      });
      latest = value;
      return createElement(BookingScheduleFields, {
        value,
        onChange: setValue,
      });
    }
    await mount(ControlledFields);
    await change("scheduleDate", "2027-01-01");
    expect(latest!).not.toHaveProperty("startTime");
    expect(latest!).not.toHaveProperty("endTime");
    await change("scheduleEndDate", "");
    expect(latest!).not.toHaveProperty("endDate");
    expect(() => resolveScheduleInterval(latest!)).not.toThrow();
  });

  it("blocks missing timed clocks with an actionable alert and focuses the first invalid field", async () => {
    await step2();
    await timed();
    await change("scheduleNextDay", true);
    await click("Next");
    expect(text()).toContain("Step ");
    expect(root.root.findAllByProps({ role: "alert" })).toHaveLength(1);
    expect(text()).toContain("Enter a start time");
    expect(text()).not.toContain("invalid_format");
    expect(input("scheduleStartTime").props["aria-invalid"]).toBe(true);
    expect(input("scheduleEndTime").props["aria-invalid"]).toBe(true);
    expect(fixture.focus).toHaveBeenLastCalledWith("client-booking-start-time");
    expect(fixture.mutate).not.toHaveBeenCalled();
  });

  it("accepts correction to an overnight schedule without losing fields and submits the selected payload", async () => {
    await step2();
    await timed();
    await change("scheduleNextDay", true);
    await change("scheduleStartTime", "not-a-time");
    await change("scheduleEndTime", "01:15");
    await click("Next");
    expect(text()).toContain("Enter a valid start time");
    expect(input("scheduleEndTime").props.value).toBe("01:15");
    expect(input("scheduleDate").props.value).toBe("2027-01-01");
    expect(input("scheduleEndDate").props.value).toBe("2027-01-02");
    expect(fixture.mutate).not.toHaveBeenCalled();
    await change("scheduleStartTime", "22:30");
    await click("Next");
    await click("Review");
    fixture.mutate.mockRejectedValueOnce(
      new Error("This artist has a schedule conflict. Choose another time.")
    );
    await click("Send Booking Request");
    expect(text()).toContain("schedule conflict");
    expect(text()).toContain("Fixture Hall");
    await click("Back");
    await click("Back");
    expect(input("scheduleStartTime").props.value).toBe("22:30");
    expect(input("scheduleEndTime").props.value).toBe("01:15");
    await click("Next");
    await click("Review");
    await click("Send Booking Request");
    expect(fixture.mutate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        artistId: 7,
        eventDate: "2027-01-01",
        eventTime: "22:30",
        venueName: "Fixture Hall",
        clientName: "Fixture Booker",
        schedule: expect.objectContaining({
          date: "2027-01-01",
          endDate: "2027-01-02",
          startTime: "22:30",
          endTime: "01:15",
          timezone: "America/New_York",
          allDay: false,
        }),
      })
    );
  });
});

describe("booking time correction and ordinary-flow fixtures", () => {
  it("preserves valid clocks, buffers and end date through all-day/timed toggles", async () => {
    await step2();
    await timed();
    expect(input("scheduleStartTime").props.step).toBe(60);
    expect(input("scheduleEndTime").props.step).toBe(60);
    await change("scheduleNextDay", true);
    await change("scheduleStartTime", "22:30");
    await change("scheduleEndTime", "01:15");
    await change("preparationMinutes", "45");
    await change("travelMinutes", "30");
    await act(async () => inputByValue("all-day").props.onChange());
    expect(
      root.root.findAllByProps({ name: "scheduleStartTime" })
    ).toHaveLength(0);
    await click("Next");
    await click("Back");
    await timed();
    expect(input("scheduleStartTime").props.value).toBe("22:30");
    expect(input("scheduleEndTime").props.value).toBe("01:15");
    expect(input("scheduleEndDate").props.value).toBe("2027-01-02");
    expect(input("preparationMinutes").props.value).toBe(45);
    expect(input("travelMinutes").props.value).toBe(30);
    await click("Next");
    await click("Review");
    await click("Send Booking Request");
    expect(fixture.mutate.mock.calls[0][0].schedule).toMatchObject({
      startTime: "22:30",
      endTime: "01:15",
      preparationMinutes: 45,
      travelMinutes: 30,
    });
  });

  it("blocks a cleared end time, retains the start time, and accepts correction", async () => {
    await step2();
    await timed();
    await change("scheduleNextDay", true);
    await change("scheduleStartTime", "22:30");
    await change("scheduleEndTime", "01:15");
    await change("scheduleEndTime", "");
    await click("Next");
    expect(
      root.root.findByProps({ role: "alert" }).children.join(" ")
    ).toContain("Enter an end time");
    expect(input("scheduleStartTime").props.value).toBe("22:30");
    expect(input("scheduleEndTime").props.value).toBe("");
    expect(fixture.focus).toHaveBeenLastCalledWith("client-booking-end-time");
    expect(fixture.mutate).not.toHaveBeenCalled();
    await change("scheduleEndTime", "01:15");
    await click("Next");
    expect(root.root.findAllByType("h2")[0].children.join("")).toBe(
      "Your Information"
    );
  });

  it("blocks equal/backwards same-day times until Next Day or a later time is selected", async () => {
    await step2();
    await timed();
    await change("scheduleStartTime", "22:30");
    await change("scheduleEndTime", "22:30");
    await click("Next");
    expect(
      root.root.findByProps({ role: "alert" }).children.join(" ")
    ).toContain("after the start time");
    await change("scheduleEndTime", "01:15");
    await click("Next");
    expect(
      root.root.findByProps({ role: "alert" }).children.join(" ")
    ).toContain("choose the next day");
    expect(fixture.mutate).not.toHaveBeenCalled();
    await change("scheduleNextDay", true);
    await click("Next");
    expect(root.root.findAllByType("h2")[0].children.join("")).toBe(
      "Your Information"
    );
  });

  it("never submits invalid hidden clocks in date-level mode and preserves the editable draft", async () => {
    await step2();
    await timed();
    await change("scheduleStartTime", "bad");
    await change("scheduleEndTime", "");
    await act(async () => inputByValue("all-day").props.onChange());
    await change("scheduleDate", "2027-01-02");
    await click("Next");
    await click("Review");
    fixture.mutate.mockRejectedValueOnce(
      new Error("Please retry this request.")
    );
    await click("Send Booking Request");
    expect(fixture.mutate.mock.calls[0][0].schedule).not.toHaveProperty(
      "startTime"
    );
    expect(fixture.mutate.mock.calls[0][0].schedule).not.toHaveProperty(
      "endTime"
    );
    expect(fixture.mutate.mock.calls[0][0].eventTime).toBeUndefined();
    await click("Back");
    await click("Back");
    await timed();
    expect(input("scheduleStartTime").props.value).toBe("bad");
    expect(input("scheduleDate").props.value).toBe("2027-01-02");
    await click("Next");
    expect(
      root.root.findByProps({ role: "alert" }).children.join(" ")
    ).toContain("valid start time");
    expect(fixture.mutate).toHaveBeenCalledTimes(1);
  });

  it("shows useful serialized server validation instead of JSON and permits retry without losing the form", async () => {
    await step2();
    await click("Next");
    await click("Review");
    fixture.mutate.mockRejectedValueOnce(
      new Error(
        JSON.stringify([
          {
            code: "invalid_format",
            path: ["schedule", "startTime"],
            pattern: "raw-regex",
          },
        ])
      )
    );
    await click("Send Booking Request");
    const alert = root.root.findByProps({ role: "alert" }).children.join(" ");
    expect(alert).toContain("valid start time");
    expect(alert).not.toContain("invalid_format");
    expect(text()).toContain("Fixture Hall");
    expect(button("Send Booking Request").props.disabled).toBe(false);
    await click("Send Booking Request");
    expect(fixture.mutate).toHaveBeenCalledTimes(2);
    expect(fixture.mutate.mock.calls[1][0]).toEqual(
      fixture.mutate.mock.calls[0][0]
    );
  });

  it.each([
    { component: BookingCreate, prefix: "venue-booking", mutation: "venue" },
    {
      component: QuickBookingModal,
      prefix: "quick-booking",
      mutation: "quick",
    },
  ])(
    "shares validation and omission in the mounted $mutation request surface",
    async ({ component, prefix, mutation }) => {
      await mount(
        component,
        component === QuickBookingModal
          ? { venue: { id: 8, venueName: "Fixture Venue" }, onClose: vi.fn() }
          : {}
      );
      if (mutation === "venue") {
        await act(async () =>
          root.root
            .findByProps({ name: "eventDetails" })
            .props.onChange({
              target: { name: "eventDetails", value: "Fixture performance" },
            })
        );
      } else await change("eventName", "Fixture performance");
      await change("scheduleDate", "2027-01-01");
      await act(async () =>
        root.root
          .findByProps({ name: "scheduleTimezone" })
          .props.onChange({ target: { value: "America/New_York" } })
      );
      const submit = async () => {
        await act(async () =>
          root.root
            .findByType("form")
            .props.onSubmit({ preventDefault: vi.fn() })
        );
      };
      const mutate =
        mutation === "venue" ? fixture.venueMutate : fixture.quickMutate;
      await submit();
      expect(mutate).toHaveBeenCalledTimes(1);
      expect(mutate.mock.calls[0][0].schedule).not.toHaveProperty("startTime");
      expect(mutate.mock.calls[0][0].schedule).not.toHaveProperty("endTime");
      expect(mutate.mock.calls[0][0].eventTime).toBeUndefined();
      await timed();
      await submit();
      expect(mutate).toHaveBeenCalledTimes(1);
      expect(fixture.toast).toHaveBeenLastCalledWith(
        expect.stringContaining("Enter a start time")
      );
      expect(input("scheduleStartTime").props["aria-invalid"]).toBe(true);
      expect(fixture.focus).toHaveBeenLastCalledWith(`${prefix}-start-time`);
      await change("scheduleStartTime", "22:30");
      await change("scheduleEndTime", "01:15");
      await change("scheduleNextDay", true);
      await submit();
      expect(mutate).toHaveBeenCalledTimes(2);
      expect(mutate.mock.calls[1][0].schedule).toMatchObject({
        date: "2027-01-01",
        endDate: "2027-01-02",
        startTime: "22:30",
        endTime: "01:15",
      });
      await act(async () =>
        fixture.options[mutation].onError({
          message:
            '[{"path":["schedule","endTime"],"code":"invalid_format","pattern":"raw-regex"}]',
        })
      );
      expect(fixture.toast).toHaveBeenLastCalledWith(
        expect.stringContaining("valid end time")
      );
      expect(input("scheduleStartTime").props.value).toBe("22:30");
    }
  );
});
