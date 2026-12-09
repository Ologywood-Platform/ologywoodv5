import { toSlug } from "@/lib/slugify";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { formatEventTime } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  ArrowLeft,
  Calendar,
  CalendarPlus,
  MapPin,
  DollarSign,
  Clock,
  Camera,
} from "lucide-react";
import { toast } from "sonner";
import BookingMessages from "@/components/BookingMessages";
import { ReviewForm } from "@/components/ReviewForm";
import { VenueReviewForm } from "@/components/VenueReviewForm";
import ArtistReviewForm from "@/components/ArtistReviewForm";
import PaymentSection from "@/components/PaymentSection";
import TestModeBadge from "@/components/TestModeBadge";
import { RiderContractSigning } from "@/components/RiderContractSigning";
import { RiderAttach } from "@/components/RiderAttach";
import { RiderRevisionPanel } from "@/components/RiderRevisionPanel";
import { NILContractViewer } from "@/components/NILContractViewer";
import { VenueContractSection } from "@/components/VenueContractSection";
import { BookingRiderDocuments } from "@/components/BookingRiderDocuments";
import { Star } from "lucide-react";
import { CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { BookingDetailSkeleton } from "@/components/SkeletonLoader";
import PageBreadcrumb from "@/components/PageBreadcrumb";
import ReportIssueDialog from "@/components/ReportIssueDialog";
import { useParams, useLocation } from "wouter";
import { useEffect, useRef } from "react";
import { SiteHeader } from "@/components/SiteHeader";
import { buildBookingIcs } from "@shared/bookingCalendar";
import { BookingWorkflowChecklist } from "@/components/BookingWorkflowChecklist";
import { BookingAgreementSigning, BookingWorkflowSupplementalAgreements } from "@/components/BookingAgreementSigning";
import { useBookingWorkflow } from "@/hooks/useBookingWorkflow";

type BookingScheduleDisplay = {
  startAt: number;
  endAt: number;
  timezone: string;
  allDay: boolean;
  preparationMinutes: number;
  travelMinutes: number;
};

function getBookingScheduleDisplay(
  booking: Record<string, unknown>
): BookingScheduleDisplay | null {
  const startAt = booking.scheduleStartAt;
  const endAt = booking.scheduleEndAt;
  const timezone = booking.scheduleTimezone;
  if (
    typeof startAt !== "number" ||
    typeof endAt !== "number" ||
    typeof timezone !== "string" ||
    !timezone
  )
    return null;
  return {
    startAt,
    endAt,
    timezone,
    allDay: Boolean(booking.scheduleAllDay),
    preparationMinutes:
      typeof booking.preparationMinutes === "number"
        ? booking.preparationMinutes
        : 0,
    travelMinutes:
      typeof booking.travelMinutes === "number" ? booking.travelMinutes : 0,
  };
}

function formatScheduleDate(epoch: number, timezone: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(epoch);
}

function formatScheduleClock(epoch: number, timezone: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(epoch);
}

export default function BookingDetail() {
  const { id } = useParams<{ id: string }>();
  const [, navigate] = useLocation();
  const { user } = useAuth();
  const bookingId = id ? parseInt(id, 10) : 0;
  const paymentVerified = useRef(false);

  const {
    data: booking,
    isLoading,
    refetch,
  } = trpc.booking.getById.useQuery(
    { id: bookingId },
    { enabled: bookingId > 0 }
  );
  const verifyPayment = trpc.payment.verifyPayment.useMutation();
  const workflow = useBookingWorkflow(bookingId, user?.id);
  const legacyRules = !workflow.error && workflow.snapshot?.mode === "legacy_unmanaged";
  const refreshBooking = () => { void refetch(); void workflow.refresh(); };
  const legacyPreview = trpc.riderContract.getRiderPreview.useQuery(
    { bookingId },
    { enabled: bookingId > 0 && !!user && legacyRules && !!booking?.riderTemplateId }
  );

  // Auto-verify payment when returning from Stripe checkout
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (
      params.get("payment") === "success" &&
      bookingId > 0 &&
      !paymentVerified.current
    ) {
      paymentVerified.current = true;
      const sessionId = params.get("session_id") || undefined;
      toast.info("Verifying your payment...");
      verifyPayment
        .mutateAsync({ bookingId, sessionId })
        .then(result => {
          if ("reviewRequired" in result && result.reviewRequired) {
            toast.info("Payment recorded — review needed.");
            refreshBooking();
          } else if (result.updated) {
            toast.success(
              result.status === "deposit_paid"
                ? "Deposit payment confirmed! The booking has been updated."
                : "Payment confirmed! The booking is now fully paid."
            );
            refreshBooking();
          } else if (result.status !== "unpaid") {
            toast.success("Payment already recorded.");
            refreshBooking();
          } else {
            toast.info(
              "Payment is being processed. It may take a moment to update."
            );
            // Retry after a short delay
            setTimeout(() => {
              verifyPayment
                .mutateAsync({ bookingId, sessionId })
                .then(retryResult => {
                  if ("reviewRequired" in retryResult && retryResult.reviewRequired) {
                    toast.info("Payment recorded — review needed.");
                    refreshBooking();
                  } else if (retryResult.updated) {
                    toast.success("Payment confirmed!");
                    refreshBooking();
                  }
                })
                .catch(() => {});
            }, 5000);
          }
          // Clean up URL
          window.history.replaceState({}, "", `/booking/${bookingId}`);
        })
        .catch(() => {
          toast.error("Could not verify payment. Please refresh the page.");
        });
    }
  }, [bookingId]);
  useEffect(() => {
    const onFocus = () => { if (user) refreshBooking(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [bookingId, user?.id]);
  const { data: existingReview } = trpc.review.getByBooking.useQuery(
    { bookingId },
    { enabled: bookingId > 0 }
  );
  const { data: existingVenueReview } = trpc.venueReview.getByBooking.useQuery(
    { bookingId },
    { enabled: bookingId > 0 }
  );
  const { data: existingArtistReview } =
    trpc.artistReview.getByBooking.useQuery(
      { bookingId },
      { enabled: bookingId > 0 }
    );
  const updateStatusMutation = trpc.booking.updateStatus.useMutation({
    onSuccess: () => {
      toast.success("Booking status updated");
      refreshBooking();
    },
    onError: error => {
      toast.error(error.message || "Failed to update booking");
    },
  });

  if (!bookingId || bookingId === 0) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <SiteHeader />
        <Card className="p-8 text-center">
          <p className="text-muted-foreground mb-4">Invalid booking ID</p>
          <Button onClick={() => navigate("/dashboard")}>
            Back to Dashboard
          </Button>
        </Card>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="max-w-4xl mx-auto px-4 py-8">
        <BookingDetailSkeleton />
      </div>
    );
  }

  if (!booking || !user) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Card className="p-8 text-center">
          <p className="text-muted-foreground mb-4">Booking not found</p>
          <Button onClick={() => navigate("/dashboard")}>
            <ArrowLeft className="h-4 w-4 mr-2" />
            Back to Dashboard
          </Button>
        </Card>
      </div>
    );
  }

  const isArtist = booking.bookingRole === "artist";
  const canUpdateStatus = isArtist;

  const handleStatusUpdate = (status: "confirmed" | "cancelled") => {
    if (status === "confirmed" && !legacyRules) return;
    if (
      window.confirm(
        `Are you sure you want to ${status === "confirmed" ? "confirm" : "cancel"} this booking?`
      )
    ) {
      updateStatusMutation.mutate({ id: bookingId, status });
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case "confirmed":
        return "bg-green-500";
      case "pending":
        return "bg-yellow-500";
      case "cancelled":
        return "bg-red-500";
      case "completed":
        return "bg-blue-500";
      default:
        return "bg-gray-500";
    }
  };

  const eventDate =
    booking.eventDate instanceof Date
      ? booking.eventDate
      : new Date(booking.eventDate);
  const schedule = getBookingScheduleDisplay(
    booking as unknown as Record<string, unknown>
  );
  const scheduleStartsDate = schedule
    ? formatScheduleDate(schedule.startAt, schedule.timezone)
    : "";
  // All-day end timestamps are midnight at the end boundary, so the prior instant is the final reserved date.
  const scheduleEndsDate = schedule
    ? formatScheduleDate(
        schedule.allDay ? schedule.endAt - 1 : schedule.endAt,
        schedule.timezone
      )
    : "";
  const scheduleSpansDates = Boolean(
    schedule && scheduleStartsDate !== scheduleEndsDate
  );
  const handleAddToCalendar = () => {
    const ics = buildBookingIcs({
      id: bookingId,
      venueName: booking.venueName,
      venueAddress: booking.venueAddress,
      eventDetails: booking.eventDetails,
      status: booking.status,
      scheduleStartAt: schedule?.startAt,
      scheduleEndAt: schedule?.endAt,
      scheduleTimezone: schedule?.timezone,
      scheduleAllDay: schedule?.allDay,
      eventDate: eventDate,
    });
    const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `ologywood-booking-${bookingId}.ics`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    toast.success("Calendar file downloaded");
  };

  return (
    <div className="min-h-screen bg-gradient-to-b from-purple-50 to-teal-50 py-12">
      <div className="container max-w-4xl">
        <PageBreadcrumb
          className="mb-6"
          segments={[
            {
              label: "Dashboard",
              href: user?.role === "venue" ? "/venue-dashboard" : "/dashboard",
            },
            { label: "Bookings", href: "/bookings" },
            { label: `Booking #${id}` },
          ]}
        />

        <div className="space-y-6">
          <nav aria-label="Booking sections" className="flex flex-wrap gap-2 text-sm">
            {[["overview", "Overview"], ["schedule", "Schedule"], ["financials", "Financials"], ["documents", "Documents"], ["communication", "Communication"]].map(([anchor, label]) => <a key={anchor} href={`#booking-${anchor}`} className="rounded-md border bg-card text-card-foreground px-3 py-2 hover:bg-muted focus-visible:outline focus-visible:outline-2">{label}</a>)}
          </nav>
          <BookingWorkflowChecklist snapshot={workflow.snapshot} isLoading={workflow.isLoading} isRefreshing={workflow.isRefreshing} error={workflow.error} pending={workflow.pending} onRetry={() => void workflow.retry()} onConfirm={() => void workflow.confirm()?.catch(() => {})} onComplete={() => void workflow.complete()?.catch(() => {})} />
          {/* Booking Header */}
          <Card id="booking-overview" className="p-6 scroll-mt-6">
            <div className="flex items-start justify-between mb-4">
              <div>
                <a
                  href={`/venue/${toSlug((booking as any).venueName || "")}`}
                  className="hover:underline cursor-pointer"
                >
                  <h1 className="text-3xl font-bold mb-2">Event Booking</h1>
                </a>
                <Badge className={getStatusColor(booking.status)}>
                  {booking.status.toUpperCase()}
                </Badge>
              </div>
            </div>

            <div id="booking-schedule" className="grid md:grid-cols-2 gap-4 mt-6 scroll-mt-6">
              {schedule ? (
                <>
                  <div className="flex items-center gap-3">
                    <Calendar className="h-5 w-5 text-muted-foreground" />
                    <div>
                      <p className="text-sm text-muted-foreground">
                        {schedule.allDay
                          ? "Reservation dates"
                          : "Appointment starts"}
                      </p>
                      <p className="font-medium">
                        {schedule.allDay
                          ? `${scheduleStartsDate}${scheduleSpansDates ? ` – ${scheduleEndsDate}` : ""}`
                          : `${scheduleStartsDate} · ${formatScheduleClock(schedule.startAt, schedule.timezone)}`}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <Clock className="h-5 w-5 text-muted-foreground" />
                    <div>
                      <p className="text-sm text-muted-foreground">
                        {schedule.allDay ? "Timing" : "Appointment ends"}
                      </p>
                      <p className="font-medium">
                        {schedule.allDay
                          ? `All-day reservation · ${schedule.timezone}`
                          : `${scheduleSpansDates ? `${scheduleEndsDate} · ` : ""}${formatScheduleClock(schedule.endAt, schedule.timezone)}${scheduleSpansDates ? " (Next Day)" : ""} · ${schedule.timezone}`}
                      </p>
                    </div>
                  </div>
                  {!schedule.allDay &&
                    (schedule.preparationMinutes > 0 ||
                      schedule.travelMinutes > 0) && (
                      <div className="flex items-center gap-3">
                        <Clock className="h-5 w-5 text-muted-foreground" />
                        <div>
                          <p className="text-sm text-muted-foreground">
                            Schedule buffers
                          </p>
                          <p className="font-medium">
                            {schedule.preparationMinutes > 0
                              ? `${schedule.preparationMinutes} min preparation before`
                              : "No preparation buffer"}
                            {schedule.preparationMinutes > 0 &&
                            schedule.travelMinutes > 0
                              ? " · "
                              : ""}
                            {schedule.travelMinutes > 0
                              ? `${schedule.travelMinutes} min travel after`
                              : ""}
                          </p>
                        </div>
                      </div>
                    )}
                </>
              ) : (
                <>
                  <div className="flex items-center gap-3">
                    <Calendar className="h-5 w-5 text-muted-foreground" />
                    <div>
                      <p className="text-sm text-muted-foreground">
                        Event Date
                      </p>
                      <p className="font-medium">
                        {eventDate.toLocaleDateString("en-US", {
                          year: "numeric",
                          month: "long",
                          day: "numeric",
                        })}
                      </p>
                    </div>
                  </div>
                  {booking.eventTime && (
                    <div className="flex items-center gap-3">
                      <Clock className="h-5 w-5 text-muted-foreground" />
                      <div>
                        <p className="text-sm text-muted-foreground">
                          Event Time
                        </p>
                        <p className="font-medium">
                          {formatEventTime(booking.eventTime)}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          Duration not specified (date-level reservation)
                        </p>
                      </div>
                    </div>
                  )}
                </>
              )}

              {booking.eventDetails && (
                <div className="flex items-center gap-3">
                  <MapPin className="h-5 w-5 text-muted-foreground" />
                  <div>
                    <p className="text-sm text-muted-foreground">
                      Event Details
                    </p>
                    <p className="font-medium">{booking.eventDetails}</p>
                  </div>
                </div>
              )}

              {booking.totalFee != null && (
                <div className="flex items-center gap-3">
                  <DollarSign className="h-5 w-5 text-muted-foreground" />
                  <div>
                    <p className="text-sm text-muted-foreground">Total Fee</p>
                    <p className="font-medium">${booking.totalFee}</p>
                  </div>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3 mt-6 pt-5 border-t">
              <Button
                type="button"
                variant="outline"
                onClick={handleAddToCalendar}
                disabled={booking.status === "cancelled"}
                title={booking.status === "cancelled" ? "Cancelled bookings cannot be added to a calendar" : undefined}
              >
                <CalendarPlus className="h-4 w-4 mr-2" />
                Add to Calendar
              </Button>
              {booking.status === "cancelled" && (
                <span className="text-sm text-muted-foreground">Cancelled bookings are not added to calendars.</span>
              )}
            </div>

            {/* Payment Terms */}
            {(booking as any).paymentTermsType &&
              (booking as any).paymentTermsType !== "flat_guarantee" && (
                <div className="mt-6 p-4 bg-slate-50 rounded-lg border border-slate-200">
                  <h3 className="text-sm font-semibold text-slate-700 mb-2 flex items-center gap-2">
                    <DollarSign className="h-4 w-4" />
                    Payment Terms
                  </h3>
                  <div className="text-sm text-slate-600 space-y-1">
                    {(booking as any).paymentTermsType === "door_split" && (
                      <>
                        <p className="font-medium text-slate-800">Door Split</p>
                        <p>
                          Artist receives{" "}
                          {(booking as any).doorSplitArtistPercent ?? "Not set"}% of
                          door revenue
                        </p>
                        <p>
                          Venue retains{" "}
                          {(booking as any).doorSplitArtistPercent == null ? "Not set" : 100 -
                            (booking as any).doorSplitArtistPercent}
                          % of door revenue
                        </p>
                      </>
                    )}
                    {(booking as any).paymentTermsType ===
                      "guarantee_vs_percentage" && (
                      <>
                        <p className="font-medium text-slate-800">
                          Guarantee vs. Percentage
                        </p>
                        <p>
                          Minimum guarantee: $
                          {(booking as any).guaranteeAmount ?? "Not set"}
                        </p>
                        <p>
                          OR {(booking as any).doorSplitArtistPercent ?? "Not set"}% of
                          door — whichever is higher
                        </p>
                      </>
                    )}
                  </div>
                </div>
              )}

            {(booking as any).paymentTermsType === "flat_guarantee" &&
              booking.totalFee != null && (
                <div className="mt-6 p-4 bg-slate-50 rounded-lg border border-slate-200">
                  <h3 className="text-sm font-semibold text-slate-700 mb-2 flex items-center gap-2">
                    <DollarSign className="h-4 w-4" />
                    Payment Terms
                  </h3>
                  <div className="text-sm text-slate-600">
                    <p className="font-medium text-slate-800">Flat Guarantee</p>
                    <p>
                      Artist receives ${booking.totalFee} regardless of door
                      revenue
                    </p>
                  </div>
                </div>
              )}

            {/* Action Buttons */}
            {canUpdateStatus && booking.status === "pending" && (
              <div className="flex gap-3 mt-6">
                <Button
                  onClick={() => legacyRules ? handleStatusUpdate("confirmed") : document.getElementById("booking-requirements")?.scrollIntoView({ behavior: "smooth" })}
                  disabled={updateStatusMutation.isPending || (!legacyRules && (workflow.isLoading || !!workflow.error || workflow.snapshot?.mode !== "managed"))}
                  className="flex-1 whitespace-normal h-auto min-h-10 py-2"
                >
                  {legacyRules ? "Confirm Booking" : "Review booking requirements"}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => handleStatusUpdate("cancelled")}
                  disabled={updateStatusMutation.isPending}
                  className="flex-1"
                >
                  Decline Booking
                </Button>
              </div>
            )}

            {booking.status === "confirmed" && canUpdateStatus && (
              <div className="mt-6 flex items-center gap-3">
                <Button
                  variant="destructive"
                  onClick={() => handleStatusUpdate("cancelled")}
                  disabled={updateStatusMutation.isPending}
                >
                  Cancel Booking
                </Button>
                <ReportIssueDialog
                  bookingId={bookingId}
                  onDisputeFiled={() => refetch()}
                />
              </div>
            )}

            {/* Report Issue - available on completed or cancelled bookings */}
            {(booking.status === "completed" ||
              booking.status === "cancelled") && (
              <div className="mt-6 flex items-center gap-3">
                <ReportIssueDialog
                  bookingId={bookingId}
                  onDisputeFiled={() => refetch()}
                />
                {/* Rebook shortcut for venues */}
                {booking.bookingRole === "venue" && (
                  <Button
                    variant="outline"
                    className="gap-2"
                    onClick={() => {
                      const params = new URLSearchParams({
                        artistId: booking.artistId?.toString() || "",
                        paymentTermsType:
                          (booking as any).paymentTermsType || "flat_guarantee",
                        ...(booking.totalFee
                          ? { totalFee: booking.totalFee }
                          : {}),
                        ...((booking as any).doorSplitArtistPercent
                          ? {
                              doorSplitArtistPercent: (
                                booking as any
                              ).doorSplitArtistPercent.toString(),
                            }
                          : {}),
                        ...((booking as any).guaranteeAmount
                          ? {
                              guaranteeAmount: (booking as any).guaranteeAmount,
                            }
                          : {}),
                      });
                      navigate(
                        `/booking/create?rebook=true&${params.toString()}`
                      );
                    }}
                  >
                    <Calendar className="h-4 w-4" />
                    Rebook Artist
                  </Button>
                )}
              </div>
            )}
          </Card>

          {/* Test Mode Notice */}
          <TestModeBadge showTestCard />

          {/* Payment Section */}
          <section id="booking-financials" className="scroll-mt-6" aria-label="Financials">
          <PaymentSection
            bookingId={bookingId}
            workflow={workflow}
            totalFee={booking.totalFee != null ? Number(booking.totalFee) : undefined}
            depositAmount={
              booking.depositAmount != null ? Number(booking.depositAmount) : undefined
            }
            paymentStatus={booking.paymentStatus || "unpaid"}
            isVenue={booking.bookingRole === "venue"}
            bookingStatus={booking.status}
            depositPaidAt={(booking as any).depositPaidAt || null}
            finalPaidAt={(booking as any).finalPaidAt || null}
          />
          </section>

          <section id="booking-documents" className="space-y-6 scroll-mt-6" aria-label="Documents">
          <BookingAgreementSigning key={`${bookingId}:${user.id}`} workflow={workflow} viewerUserId={user.id} />
          {/* Rider Attach (for artists without a rider on this booking) */}
          {legacyRules && <RiderAttach
            bookingId={bookingId}
            currentUserRole={
              booking.bookingRole === "venue" ? "venue" : "artist"
            }
            hasRider={!!booking.riderTemplateId}
            onRiderAttached={refreshBooking}
          />}

          <BookingRiderDocuments bookingId={bookingId} managed={workflow.snapshot?.mode === "managed"} readOnly={!legacyRules && (workflow.snapshot?.mode !== "managed" || workflow.snapshot.bookingStatus !== "pending" || !!workflow.error || workflow.isLoading || workflow.isRefreshing || workflow.pending)} onDocumentsChanged={refreshBooking} />
          <BookingWorkflowSupplementalAgreements workflow={workflow} />

          {/* Rider Contract & E-Signature */}
          {legacyRules && booking.riderTemplateId && (
            <RiderContractSigning
              bookingId={bookingId}
              currentUserRole={
                booking.bookingRole === "venue" ? "venue" : "artist"
              }
              onSigningComplete={refreshBooking}
            />
          )}

          {/* Rider Revision Panel - propose/review changes before signing */}
          {legacyRules && booking.riderTemplateId && legacyPreview.data && (
            <RiderRevisionPanel
              bookingId={bookingId}
              currentUserRole={
                booking.bookingRole === "venue" ? "venue" : "artist"
              }
              riderData={legacyPreview.data.riderData}
              contractStatus={legacyPreview.data.contractStatus}
            />
          )}

          {/* NIL Engagement Contract */}
          {legacyRules && <NILContractViewer
            bookingId={bookingId}
            currentUserRole={
              booking.bookingRole === "venue" ? "venue" : "artist"
            }
          />}

          {/* Venue Agreement / Contract */}
          {legacyRules && <VenueContractSection
            bookingId={bookingId}
            currentUserRole={
              booking.bookingRole === "venue" ? "venue" : "artist"
            }
            onContractChange={refreshBooking}
          />}
          </section>

          {/* Add to Portfolio - Only show for artists on completed bookings */}
          {booking.bookingRole === "artist" &&
            booking.status === "completed" && (
              <Card className="border-dashed border-2 border-primary/30 bg-primary/5">
                <CardContent className="py-5 flex items-center justify-between">
                  <div>
                    <h3 className="font-semibold text-sm">
                      Add to Your Portfolio
                    </h3>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Showcase this performance in your portfolio with photos
                      and details
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    className="gap-2 shrink-0"
                    onClick={() => {
                      const params = new URLSearchParams({
                        eventName: booking.eventDetails || "Performance",
                        eventDate: booking.eventDate
                          ? new Date(booking.eventDate)
                              .toISOString()
                              .split("T")[0]
                          : "",
                        bookingId: bookingId.toString(),
                      });
                      const artistName = String(
                        (booking as any).artistName || ""
                      ).trim();
                      const portfolioPath = artistName
                        ? `/artist/${toSlug(artistName)}/portfolio`
                        : `/artists/${booking.artistId}/history`;
                      navigate(
                        `${portfolioPath}?addFromBooking=true&${params.toString()}`
                      );
                    }}
                  >
                    <Camera className="h-4 w-4" />
                    Add to Portfolio
                  </Button>
                </CardContent>
              </Card>
            )}

          {/* Artist Review of Venue - Only show for artists on completed bookings */}
          {booking.bookingRole === "artist" &&
            booking.status === "completed" && (
              <div>
                {existingVenueReview ? (
                  <Card className="p-6">
                    <CardHeader>
                      <CardTitle>Your Review of the Venue</CardTitle>
                    </CardHeader>
                    <CardContent>
                      <div className="flex items-center gap-2 mb-2">
                        {[1, 2, 3, 4, 5].map(star => (
                          <Star
                            key={star}
                            className={`w-5 h-5 ${
                              star <= existingVenueReview.rating
                                ? "fill-yellow-400 text-yellow-400"
                                : "text-gray-300"
                            }`}
                          />
                        ))}
                      </div>
                      {existingVenueReview.comment && (
                        <p className="text-muted-foreground">
                          {existingVenueReview.comment}
                        </p>
                      )}
                      <p className="text-sm text-muted-foreground mt-2">
                        Submitted on{" "}
                        {new Date(
                          existingVenueReview.createdAt
                        ).toLocaleDateString()}
                      </p>
                    </CardContent>
                  </Card>
                ) : (
                  <VenueReviewForm
                    bookingId={bookingId}
                    venueId={booking.venueId}
                    venueName="Venue"
                    onReviewSubmitted={() => refetch()}
                  />
                )}
              </div>
            )}

          {/* Venue Review of Artist - Only show for venues on completed bookings */}
          {booking.bookingRole === "venue" &&
            booking.status === "completed" && (
              <div>
                {existingArtistReview ? (
                  <Card className="p-6">
                    <CardHeader>
                      <CardTitle>Your Artist Review</CardTitle>
                    </CardHeader>
                    <CardContent>
                      <div className="flex items-center gap-2 mb-2">
                        {[1, 2, 3, 4, 5].map(star => (
                          <Star
                            key={star}
                            className={`w-5 h-5 ${
                              star <= (existingArtistReview.rating ?? 0)
                                ? "fill-yellow-400 text-yellow-400"
                                : "text-gray-300"
                            }`}
                          />
                        ))}
                      </div>
                      {existingArtistReview.comment && (
                        <p className="text-muted-foreground">
                          {existingArtistReview.comment}
                        </p>
                      )}
                      <p className="text-sm text-muted-foreground mt-2">
                        Submitted on{" "}
                        {new Date(
                          existingArtistReview.createdAt
                        ).toLocaleDateString()}
                      </p>
                    </CardContent>
                  </Card>
                ) : (
                  <ArtistReviewForm
                    bookingId={bookingId}
                    artistId={booking.artistId}
                    artistName={(booking as any).artistName || "this artist"}
                    onSuccess={() => refetch()}
                  />
                )}
              </div>
            )}

          {/* Messages */}
          <section id="booking-communication" className="scroll-mt-6" aria-label="Communication">
          <BookingMessages bookingId={bookingId} currentUserId={user.id} />
          </section>
        </div>
      </div>
    </div>
  );
}
