import React, { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  buildBookingEventDetails,
  parseOptionalEventCount,
  validateEventArrangement,
  BOOKING_DETAILS_LIMIT,
} from "../client/src/lib/bookingEventDetails";
import {
  ARTIST_FILTER_KEYS,
  readArtistFilters,
  discoveryPath,
} from "../shared/discoveryParams";

const f = vi.hoisted(() => ({
  user: null as any,
  slug: "7",
  estimate: {
    data: { feeRangeMin: 17329, feeRangeMax: 28461, touringPartySize: 13 },
    isLoading: false,
    isError: false,
    isFetching: false,
  } as any,
  estimates: [] as any[],
  queries: [] as any[],
  mutate: vi.fn(),
  clientMutate: vi.fn(),
  quickMutate: vi.fn(),
  navigate: vi.fn(),
  toast: vi.fn(),
  artist: {
    id: 7,
    userId: 99,
    artistName: "Fixture Artist",
    talentType: "artist",
    genre: ["Jazz"],
    location: "Fixture City",
    bio: "Independent creator biography.",
    feeRangeMin: 17329,
    feeRangeMax: 28461,
    touringPartySize: 13,
  } as any,
}));
vi.mock("../client/src/lib/trpc", () => {
  const endpoint = (name: string): any =>
    new Proxy(
      {},
      {
        get: (_, prop) => {
          if (prop === "useQuery")
            return (input: any, options: any) => {
              f.queries.push({ name, input, options });
              if (name === "artist.getBookingEstimate") {
                f.estimates.push({ input, options });
                return f.estimate;
              }
              const data =
                name === "artist.getProfile" ||
                name === "artist.getProfileBySlug"
                  ? f.artist
                  : name === "venue.getMyProfile"
                    ? {
                        organizationName: "Fixture Hall",
                        location: "Fixture Town",
                      }
                    : name === "artist.search"
                      ? [f.artist]
                      : name === "review.getAverageRating" ||
                          name === "artistReview.getAverageRating"
                        ? { averageRating: 0, totalReviews: 0 }
                        : [];
              return {
                data,
                isLoading: false,
                isError: false,
                refetch: vi.fn(),
              };
            };
          if (prop === "useInfiniteQuery")
            return () => ({
              data: { pages: [] },
              isLoading: false,
              isError: false,
              fetchNextPage: vi.fn(),
            });
          if (prop === "useMutation")
            return () => ({
              mutate:
                name === "booking.requestToPerform" ? f.quickMutate : f.mutate,
              mutateAsync: f.clientMutate,
              isPending: false,
            });
          if (prop === "invalidate") return vi.fn();
          return endpoint(`${name}.${String(prop)}`);
        },
      }
    );
  return {
    trpc: new Proxy(
      {},
      {
        get: (_, prop) =>
          prop === "useUtils"
            ? () => endpoint("utils")
            : endpoint(String(prop)),
      }
    ),
  };
});
vi.mock("../client/src/_core/hooks/useAuth", () => ({
  useAuth: () => ({ user: f.user, isAuthenticated: !!f.user, loading: false }),
}));
vi.mock("wouter", async () => {
  const { createElement } = await import("react");
  return {
    useRoute: () => [true, { artistId: "7" }],
    useParams: () => ({ id: f.slug }),
    useLocation: () => ["/book/7", f.navigate],
    useSearch: () => "artistId=7",
    Link: ({ href, children }: any) => createElement("a", { href }, children),
  };
});
vi.mock("sonner", () => ({ toast: { error: f.toast, success: vi.fn() } }));
vi.mock("../client/src/utils/seoMeta", () => ({
  setMetaTags: vi.fn(),
  pageMetaTags: { artistProfile: () => ({}), browse: {} },
}));
vi.mock("../client/src/components/SiteHeader", () => ({
  SiteHeader: () => null,
  default: () => null,
}));
vi.mock("../client/src/components/ui/dialog", async () => {
  const { createContext, createElement, useContext } = await import("react");
  const State = createContext<any>({});
  const Wrap = ({ children }: any) => createElement("div", {}, children);
  return {
    Dialog: ({ open, onOpenChange, children }: any) =>
      createElement(
        State.Provider,
        { value: { open, onOpenChange } },
        children
      ),
    DialogTrigger: ({ children }: any) => {
      const state = useContext(State);
      return createElement(
        "div",
        {
          "data-booking-trigger": true,
          onClick: () => state.onOpenChange(true),
        },
        children
      );
    },
    DialogContent: ({ children }: any) =>
      useContext(State).open ? createElement("div", {}, children) : null,
    DialogHeader: Wrap,
    DialogTitle: Wrap,
    DialogDescription: Wrap,
    useDialogComposition: () => ({
      justEndedComposing: () => false,
      setComposing: () => {},
      markCompositionEnd: () => {},
    }),
  };
});
vi.mock("../client/src/components/StickyBookingBar", () => ({
  StickyBookingBar: ({ onBookClick }: any) =>
    createElement("button", { onClick: onBookClick }, "Sticky booking"),
}));
vi.mock("../client/src/components/PageBreadcrumb", () => ({
  default: () => null,
}));
vi.mock("../client/src/components/AcceptedPaymentMethods", () => ({
  AcceptedPaymentMethods: () => null,
}));
vi.mock("../client/src/components/QuickSignupModal", () => ({
  QuickSignupModal: () => null,
}));
vi.mock("../client/src/components/FollowButton", () => ({
  FollowButton: () => null,
}));
vi.mock("../client/src/components/FavoriteButton", () => ({
  FavoriteButton: () => null,
}));
vi.mock("../client/src/components/ShareProfileModal", () => ({
  ShareProfileModal: () => null,
}));
vi.mock("../client/src/components/ShareVideoButton", () => ({
  ShareVideoButton: () => null,
}));
vi.mock("../client/src/components/ReportVideoButton", () => ({
  ReportVideoButton: () => null,
}));
vi.mock("../client/src/components/AvailabilityCalendar", () => ({
  default: () => null,
}));
vi.mock("../client/src/components/RiderComparisonTool", () => ({
  RiderComparisonTool: () => null,
}));
vi.mock("../client/src/components/ReleaseCard", () => ({
  ReleaseCard: () => null,
}));
vi.mock("../client/src/components/ReviewSystem", () => ({
  ReviewSystem: () => null,
}));
vi.mock("../client/src/components/MerchDisplay", () => ({
  MerchDisplay: () => null,
}));
vi.mock("../client/src/components/ContentReleasesDisplay", () => ({
  ContentReleasesDisplay: () => null,
}));
vi.mock("../client/src/components/ProjectPreviewDisplay", () => ({
  ProjectPreviewDisplay: () => null,
}));
vi.mock("../client/src/components/TipQRCode", () => ({
  TipQRSection: () => null,
}));
vi.mock("../client/src/components/FanClubSection", () => ({
  FanClubSection: () => null,
}));
vi.mock("../client/src/components/SandboxPostSection", () => ({
  SandboxPostSection: () => null,
}));
vi.mock("../client/src/components/ProfileJourneyActions", () => ({
  ProfileJourneyActions: () => null,
}));
vi.mock("../client/src/components/ReportContentModal", () => ({
  ReportContentModal: () => null,
}));
vi.mock("../client/src/components/EntityBreadcrumb", () => ({
  default: () => null,
}));
vi.mock("../client/src/components/TouringDisplay", () => ({
  TouringDisplay: () => null,
  TouringBadge: () => null,
}));
vi.mock("../client/src/components/SponsorShowcase", () => ({
  SponsorShowcase: () => null,
}));
vi.mock("../client/src/components/OlogyLiveProfileSection", () => ({
  OlogyLiveProfileSection: () => null,
}));
vi.mock("../client/src/components/CrmBadge", () => ({ CrmBadge: () => null }));
vi.mock("../client/src/components/PortfolioPhotoViewer", () => ({
  PortfolioPhotoViewer: () => null,
}));

import ArtistProfile from "../client/src/pages/ArtistProfile";
import ClientBooking from "../client/src/pages/ClientBooking";
import BookingCreate from "../client/src/pages/BookingCreate";
import { QuickBookingModal } from "../client/src/components/QuickBookingModal";
import {
  BookingEstimate,
  formatBookingEstimate,
} from "../client/src/components/BookingEstimate";
import { EventArrangementFields } from "../client/src/components/EventArrangement";

let root: ReactTestRenderer | undefined;
const blank = { performersAndCrew: "", expectedAudience: "" };
const text = () => JSON.stringify(root!.toJSON());
const button = (label: string) =>
  root!.root
    .findAllByType("button")
    .find(node =>
      node.children.some(
        child => typeof child === "string" && child.trim() === label
      )
    )!;
const input = (name: string) =>
  root!.root
    .findAllByType("input")
    .find(node => node.props.name === name || node.props.id === name)!;
async function mount(component: any, props: any = {}) {
  await act(async () => {
    root = create(createElement(component, props));
  });
}
async function change(name: string, value: string) {
  await act(async () => input(name).props.onChange({ target: { value } }));
}
async function click(label: string) {
  await act(async () => button(label).props.onClick());
}
async function submit() {
  await act(async () =>
    root!.root.findByType("form").props.onSubmit({ preventDefault: vi.fn() })
  );
}
async function clientStep3() {
  await mount(ClientBooking);
  const event = root!.root
    .findAllByType("button")
    .find(node =>
      JSON.stringify(
        node.children.map(child =>
          typeof child === "string" ? child : child.props?.children
        )
      ).includes("Wedding")
    )!;
  await act(async () => event.props.onClick());
  await click("Next");
  await change("scheduleDate", "2030-05-15");
  const bare = root!.root
    .findAllByType("input")
    .filter(node => !node.props.name && !node.props.id);
  for (const [index, value] of [
    [0, "Fixture Hall"],
    [2, "Atlanta"],
  ] as const)
    await act(async () => bare[index].props.onChange({ target: { value } }));
  await act(async () =>
    root!.root
      .findAllByType("select")
      .find(node => !node.props.name)!
      .props.onChange({ target: { value: "GA" } })
  );
  await click("Next");
}
beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("window", {
    scrollTo: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    location: { origin: "https://fixture.test" },
  });
  vi.stubGlobal("document", {
    createElement: () => ({ remove: vi.fn() }),
    head: { appendChild: vi.fn() },
  });
  f.user = {
    id: 42,
    role: "venue",
    name: "Fixture Booker",
    email: "fixture@example.test",
  };
  f.slug = "7";
  f.estimate = {
    data: { feeRangeMin: 17329, feeRangeMax: 28461, touringPartySize: 13 },
    isLoading: false,
    isError: false,
    isFetching: false,
  };
  f.estimates = [];
  f.queries = [];
  f.mutate.mockReset();
  f.clientMutate.mockReset();
  f.quickMutate.mockReset();
  f.toast.mockReset();
  f.navigate.mockReset();
  f.clientMutate.mockResolvedValue({ bookingId: 100 });
});
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

describe("private estimate and public profile mounted behavior", () => {
  it.each([null, { id: 42, role: "venue" }, { id: 42, role: "user" }])(
    "never requests or renders booking estimates on an idle public profile: %s",
    async user => {
      f.user = user;
      await mount(ArtistProfile);
      expect(f.estimates).toHaveLength(0);
      expect(text()).toContain("Request booking details and pricing");
      expect(text()).not.toContain("17329");
      expect(text()).not.toContain("28461");
      expect(text()).not.toContain("13 people");
    }
  );
  it("renders the actual sticky booking control without legacy fee props", async () => {
    const actual = await vi.importActual<
      typeof import("../client/src/components/StickyBookingBar")
    >("../client/src/components/StickyBookingBar");
    await mount(actual.StickyBookingBar, {
      artistName: "Fixture Artist",
      feeRangeMin: 17329,
      feeRangeMax: 28461,
      heroRef: { current: { getBoundingClientRect: () => ({ bottom: -1 }) } },
      onBookClick: vi.fn(),
    });
    expect(text()).toContain("Request booking details and pricing");
    expect(text()).not.toContain("17329");
    expect(text()).not.toContain("28461");
    expect(text()).toContain("translate-y-0");
  });
  it.each([ClientBooking, BookingCreate])(
    "does not mount a private estimate on signed-out booking pages: %s",
    async component => {
      f.user = null;
      await mount(component);
      expect(f.estimates).toHaveLength(0);
      expect(text()).not.toContain("Booking estimate—not a final quote.");
    }
  );
  it("never calls the private estimate hook during public profile SSR, even for a signed-in fixture", () => {
    const html = renderToStaticMarkup(createElement(ArtistProfile));
    expect(f.estimates).toHaveLength(0);
    expect(html).not.toContain("17329");
    expect(html).not.toContain("28461");
    expect(html).toContain("Request booking details and pricing");
  });
  it("queries only after the venue activates booking and does not prefill its offer or lineup", async () => {
    f.slug = "fixture-artist";
    await mount(ArtistProfile);
    await click("Sticky booking");
    expect(f.estimates.at(-1)).toMatchObject({
      input: { id: 7 },
      options: { enabled: true, trpc: { ssr: false }, gcTime: 0 },
    });
    expect(text()).toContain("Booking estimate—not a final quote.");
    expect(input("totalFee").props.value).toBe("");
    expect(input("performersAndCrew").props.value).toBe("");
    await click("Cancel");
    expect(text()).not.toContain("Booking estimate—not a final quote.");
  });
  it.each([
    { active: false, user: { id: 42 } },
    { active: true, user: null },
  ])("keeps disabled query data invisible: %s", async state => {
    f.user = state.user;
    await mount(BookingEstimate, { artistId: 7, active: state.active });
    expect(f.estimates.at(-1).options.enabled).toBe(false);
    expect(root!.toJSON()).toBeNull();
  });
  it.each(["loading", "error", "missing"])(
    "keeps booking creation usable with %s estimates",
    async state => {
      f.estimate = {
        data: null,
        isLoading: state === "loading",
        isError: state === "error",
      };
      await mount(BookingCreate);
      expect(text()).toMatch(/quote/);
      expect(button("Send Booking Request").props.disabled).toBe(false);
      expect(input("budget").props.value).toBe("");
    }
  );
  it("disables an estimate when the signed-in viewer becomes anonymous", async () => {
    await mount(BookingEstimate, { artistId: 7 });
    expect(text()).toContain("17,329");
    f.user = null;
    await act(async () =>
      root!.update(createElement(BookingEstimate, { artistId: 7 }))
    );
    expect(f.estimates.at(-1).options.enabled).toBe(false);
    expect(root!.toJSON()).toBeNull();
  });
  it.each([
    [{ feeRangeMin: null, feeRangeMax: null }, null],
    [{ feeRangeMin: 0, feeRangeMax: 0 }, "$0.00"],
    [{ feeRangeMin: 100, feeRangeMax: null }, "From $100.00"],
    [{ feeRangeMin: null, feeRangeMax: 300 }, "Up to $300.00"],
    [{ feeRangeMin: 100, feeRangeMax: 300 }, "$100.00–$300.00"],
    [{ feeRangeMin: 400, feeRangeMax: 300 }, null],
  ])(
    "formats nullable booking estimate %s without invented bounds",
    (data, expected) => expect(formatBookingEstimate(data)).toBe(expected)
  );
});

describe("optional proposed counts validation and retained request details", () => {
  it.each([
    "0",
    "-1",
    "1.5",
    "1e2",
    "Infinity",
    "NaN",
    "abc",
    "9007199254740992",
    "+2",
  ])("rejects invalid count %s rather than silently dropping it", value => {
    expect(() => parseOptionalEventCount(value)).toThrow();
    expect(
      validateEventArrangement({
        performersAndCrew: value,
        expectedAudience: "",
      })
    ).toHaveProperty("performersAndCrew");
    expect(
      buildBookingEventDetails("Keep these notes", {
        performersAndCrew: "2",
        expectedAudience: value,
      }).success
    ).toBe(false);
  });
  it("keeps blank counts unknown and accepts safe positive integer counts", () => {
    expect(parseOptionalEventCount(" ")).toBeUndefined();
    expect(parseOptionalEventCount("2")).toBe(2);
    expect(parseOptionalEventCount("9007199254740991")).toBe(
      Number.MAX_SAFE_INTEGER
    );
    expect(
      buildBookingEventDetails("  Original notes\nwith formatting  ", blank)
    ).toEqual({
      success: true,
      eventDetails: "  Original notes\nwith formatting  ",
    });
    expect(buildBookingEventDetails("", blank)).toEqual({
      success: true,
      eventDetails: "",
    });
  });
  it("retains notes exactly and labels one supplied count with the other unknown", () => {
    const result = buildBookingEventDetails("  Note\nSecond line  ", {
      performersAndCrew: "2",
      expectedAudience: "",
    });
    expect(result).toEqual({
      success: true,
      eventDetails:
        "  Note\nSecond line  \n\nProposed event arrangements (artist review required):\nPerformers and crew for this event: 2\nExpected audience size: Unknown",
    });
  });
  it("rejects combined oversize notes and counts without truncation, including a saved event name prefix", () => {
    expect(
      buildBookingEventDetails("x".repeat(BOOKING_DETAILS_LIMIT), blank).success
    ).toBe(true);
    expect(
      buildBookingEventDetails("x".repeat(BOOKING_DETAILS_LIMIT), {
        performersAndCrew: "2",
        expectedAudience: "200",
      }).success
    ).toBe(false);
    expect(
      buildBookingEventDetails(
        "x".repeat(BOOKING_DETAILS_LIMIT),
        blank,
        "Event name\n\n"
      ).success
    ).toBe(false);
  });
  it("renders accessible errors and separate optional inputs without using typical artist defaults", async () => {
    await mount(EventArrangementFields, {
      idPrefix: "test",
      value: { performersAndCrew: "0", expectedAudience: "" },
      onChange: vi.fn(),
    });
    expect(input("performersAndCrew").props["aria-invalid"]).toBe(true);
    expect(input("expectedAudience").props.value).toBe("");
    expect(root!.root.findAllByProps({ role: "alert" })).toHaveLength(1);
    expect(text()).toContain("executed booking packages remain read-only");
  });
  it("blocks profile venue form zero counts before submission", async () => {
    await mount(ArtistProfile);
    await click("Sticky booking");
    await change("performersAndCrew", "0");
    await submit();
    expect(f.mutate).not.toHaveBeenCalled();
    expect(f.toast).toHaveBeenCalled();
  });
  it("saves profile venue form counts together with the original event notes", async () => {
    await mount(ArtistProfile);
    await click("Sticky booking");
    await change("performersAndCrew", "3");
    await change("expectedAudience", "220");
    await act(async () =>
      root!.root
        .findByType("textarea")
        .props.onChange({ target: { value: "Original profile notes" } })
    );
    await submit();
    expect(f.mutate).toHaveBeenCalledOnce();
    expect(f.mutate.mock.calls[0][0].eventDetails).toContain(
      "Original profile notes\n\nProposed event arrangements"
    );
    expect(f.mutate.mock.calls[0][0].eventDetails).toContain(
      "Performers and crew for this event: 3"
    );
    expect(f.mutate.mock.calls[0][0].eventDetails).toContain(
      "Expected audience size: 220"
    );
    expect(f.mutate.mock.calls[0][0].totalFee).toBeUndefined();
  });
  it("saves BookingCreate notes and proposed counts without changing compensation or schedule payloads", async () => {
    await mount(BookingCreate);
    await change("scheduleDate", "2030-05-15");
    for (const [name, value] of [
      ["eventDetails", "Original event"],
      ["notes", "Keep additional notes"],
    ])
      await act(async () =>
        root!.root
          .findAllByType("textarea")
          .find(node => node.props.name === name)!
          .props.onChange({ target: { name, value } })
      );
    await change("performersAndCrew", "4");
    await change("expectedAudience", "300");
    await submit();
    const payload = f.mutate.mock.calls[0][0];
    expect(payload.eventDetails).toContain(
      "Original event\n\nAdditional Notes: Keep additional notes"
    );
    expect(payload.eventDetails).toContain(
      "Performers and crew for this event: 4"
    );
    expect(payload.eventDetails).toContain("Expected audience size: 300");
    expect(payload.paymentTermsType).toBe("flat_guarantee");
    expect(payload.schedule).toBeDefined();
  });
  it("blocks zero counts and oversize combined details before creating a booking", async () => {
    await mount(BookingCreate);
    await change("scheduleDate", "2030-05-15");
    await act(async () =>
      root!.root
        .findAllByType("textarea")[0]
        .props.onChange({
          target: { name: "eventDetails", value: "Original event" },
        })
    );
    await change("performersAndCrew", "0");
    await submit();
    expect(f.mutate).not.toHaveBeenCalled();
    expect(f.toast).toHaveBeenCalled();
    await change("performersAndCrew", "2");
    await act(async () =>
      root!.root
        .findAllByType("textarea")[0]
        .props.onChange({
          target: {
            name: "eventDetails",
            value: "x".repeat(BOOKING_DETAILS_LIMIT),
          },
        })
    );
    await submit();
    expect(f.mutate).not.toHaveBeenCalled();
    expect(text()).toContain("nothing has been removed");
  });
  it("reviews and saves ClientBooking counts with notes, and leaves the offer unpopulated", async () => {
    f.user.role = "user";
    await clientStep3();
    await change("performersAndCrew", "2");
    await change("expectedAudience", "150");
    await act(async () =>
      root!.root
        .findByType("textarea")
        .props.onChange({ target: { value: "Original client notes" } })
    );
    await click("Review");
    expect(text()).toContain("Expected audience size: 150");
    await click("Send Booking Request");
    expect(f.clientMutate).toHaveBeenCalledOnce();
    const payload = f.clientMutate.mock.calls[0][0];
    expect(payload.eventDetails).toContain("Original client notes");
    expect(payload.eventDetails).toContain(
      "Performers and crew for this event: 2"
    );
    expect(payload.eventDetails).toContain("Expected audience size: 150");
    expect(payload.totalFee).toBeUndefined();
  });
  it("blocks ClientBooking review for zero audience counts", async () => {
    await clientStep3();
    await change("expectedAudience", "0");
    await click("Review");
    expect(f.clientMutate).not.toHaveBeenCalled();
    expect(text()).toContain("Use positive whole numbers");
  });
  it("sends QuickBookingModal notes and counts in the existing message without a new payload key", async () => {
    await mount(QuickBookingModal, {
      venue: { id: 10, organizationName: "Fixture Hall" },
      onClose: vi.fn(),
    });
    await change("eventName", "Fixture event");
    await change("scheduleDate", "2030-05-15");
    await change("performersAndCrew", "5");
    await change("expectedAudience", "240");
    const notes = "Original notes ".repeat(45);
    await act(async () =>
      root!.root
        .findByType("textarea")
        .props.onChange({ target: { value: notes } })
    );
    expect(root!.root.findByType("textarea").props.value).toBe(notes);
    expect(root!.root.findByType("textarea").props.maxLength).toBeUndefined();
    await submit();
    const payload = f.quickMutate.mock.calls[0][0];
    expect(payload.message).toContain(notes);
    expect(payload.message).toContain("Performers and crew for this event: 5");
    expect(payload.message).toContain("Expected audience size: 240");
    expect(payload).not.toHaveProperty("eventDetails");
    expect(payload.paymentTermsType).toBe("flat_guarantee");
    expect(payload.schedule).toBeDefined();
    expect(f.estimates).toHaveLength(0);
  });
  it("blocks QuickBookingModal invalid counts before submission", async () => {
    await mount(QuickBookingModal, { venue: { id: 10 }, onClose: vi.fn() });
    await change("eventName", "Fixture event");
    await change("scheduleDate", "2030-05-15");
    await change("performersAndCrew", "0");
    await submit();
    expect(f.quickMutate).not.toHaveBeenCalled();
    expect(f.toast).toHaveBeenCalled();
  });
});

describe("public discovery fee privacy source and URL contract", () => {
  it("ignores old fee links and retains nonfee URL filters", () => {
    expect(
      readArtistFilters(
        new URLSearchParams(
          "minFee=100&maxFee=300&genre=Jazz&state=GA&verifiedOnly=1"
        )
      )
    ).toEqual({ genre: ["Jazz"], state: "GA", verifiedOnly: true });
    expect(ARTIST_FILTER_KEYS).not.toContain("minFee");
    expect(ARTIST_FILTER_KEYS).not.toContain("maxFee");
    const url = new URL(
      discoveryPath("/browse", "minFee=100&maxFee=300&genre=Jazz&ref=share", {
        page: 2,
      }),
      "https://fixture.test"
    );
    expect(url.searchParams.get("minFee")).toBeNull();
    expect(url.searchParams.get("maxFee")).toBeNull();
    expect(url.searchParams.get("genre")).toBe("Jazz");
    expect(url.searchParams.get("ref")).toBe("share");
  });
  it("has no public price range or numerical touring-party consumption in profile, browse or sticky controls", () => {
    for (const path of [
      "pages/ArtistProfile.tsx",
      "pages/Browse.tsx",
      "components/StickyBookingBar.tsx",
    ]) {
      const source = readFileSync(
        new URL(`../client/src/${path}`, import.meta.url),
        "utf8"
      );
      expect(source).not.toContain("feeRangeMin");
      expect(source).not.toContain("feeRangeMax");
      expect(source).not.toContain("touringPartySize");
      expect(source).toContain("Request booking details and pricing");
    }
    for (const path of [
      "components/ArtistFilters.tsx",
      "components/SearchFilters.tsx",
    ]) {
      const source = readFileSync(
        new URL(`../client/src/${path}`, import.meta.url),
        "utf8"
      );
      expect(source).not.toContain("minFee");
      expect(source).not.toContain("maxFee");
    }
  });
});
