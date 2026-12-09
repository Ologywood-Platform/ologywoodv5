import { EventArrangementFields, BookingEventDetailsReview } from "@/components/EventArrangement";
import { buildBookingEventDetails, type EventArrangementInput } from "@/lib/bookingEventDetails";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { DollarSign, Music, X, Send, CheckCircle } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";
import { AcceptedPaymentMethods } from "./AcceptedPaymentMethods";
import BookingScheduleFields, {
  getBrowserTimezone,
} from "./BookingScheduleFields";
import type { ScheduleTimingInput } from "@shared/schedule";
import {
  bookingErrorMessage,
  bookingEventTime,
  validateBookingSchedule,
  type BookingScheduleErrors,
} from "@/lib/bookingSchedule";

interface QuickBookingModalProps {
  venue: {
    id: number;
    venueName?: string;
    organizationName?: string;
    location?: string;
    capacity?: number;
  };
  onClose: () => void;
}

export function QuickBookingModal({ venue, onClose }: QuickBookingModalProps) {
  const [eventDate, setEventDate] = useState("");
  const [eventTime, setEventTime] = useState("");
  const [schedule, setSchedule] = useState<ScheduleTimingInput>(() => ({
    date: "",
    allDay: true,
    timezone: getBrowserTimezone(),
    preparationMinutes: 0,
    travelMinutes: 0,
  }));
  const [eventName, setEventName] = useState("");
  const [message, setMessage] = useState("");
  const [arrangement, setArrangement] = useState<EventArrangementInput>({ performersAndCrew: "", expectedAudience: "" });
  const [paymentTerms, setPaymentTerms] = useState<
    "flat" | "door_split" | "guarantee_vs_percentage"
  >("flat");
  const [fee, setFee] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [scheduleErrors, setScheduleErrors] = useState<BookingScheduleErrors>();

  const requestToPerform = trpc.booking.requestToPerform.useMutation({
    onSuccess: () => {
      setSubmitted(true);
      toast.success("Request sent to venue!");
    },
    onError: err => {
      toast.error(bookingErrorMessage(err, "Failed to send request. Please try again."));
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!eventDate || !eventName) {
      toast.error("Please fill in the event name and date");
      return;
    }

    const timing = validateBookingSchedule(schedule);
    if (!timing.success) {
      setScheduleErrors(timing.errors);
      toast.error(timing.message);
      return;
    }
    setScheduleErrors(undefined);

    const paymentTermsMap = {
      flat: "flat_guarantee" as const,
      door_split: "door_split" as const,
      guarantee_vs_percentage: "guarantee_vs_percentage" as const,
    };

    const details = buildBookingEventDetails(message, arrangement, `${eventName}\n\n`);
    if (!details.success) { toast.error(details.message); return; }
    requestToPerform.mutate({
      venueId: venue.id,
      eventName,
      eventDate,
      eventTime: bookingEventTime(eventTime),
      schedule: timing.schedule,
      message: details.eventDetails || undefined,
      paymentTermsType: paymentTermsMap[paymentTerms],
      proposedFee: fee ? parseFloat(fee) : undefined,
    });
  };

  const venueName = venue.venueName || venue.organizationName || "Venue";

  const resetAndClose = () => {
    setEventDate("");
    setEventTime("");
    setScheduleErrors(undefined);
    setSchedule({
      date: "",
      allDay: true,
      timezone: getBrowserTimezone(),
      preparationMinutes: 0,
      travelMinutes: 0,
    });
    setEventName("");
    setMessage("");
    setArrangement({ performersAndCrew: "", expectedAudience: "" });
    setPaymentTerms("flat");
    setFee("");
    setSubmitted(false);
    onClose();
  };

  if (submitted) {
    return (
      <div
        className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4"
        onClick={resetAndClose}
      >
        <Card className="w-full max-w-md" onClick={e => e.stopPropagation()}>
          <CardContent className="pt-8 pb-8 text-center">
            <CheckCircle className="w-16 h-16 text-green-500 mx-auto mb-4" />
            <h3 className="text-xl font-bold mb-2">Request Sent!</h3>
            <p className="text-gray-600 mb-6">
              Your request to perform has been sent to{" "}
              <strong>{venueName}</strong>. They'll review it and get back to
              you.
            </p>
            <Button onClick={resetAndClose} className="w-full">
              Done
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4"
      onClick={resetAndClose}
    >
      <Card
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto"
        onClick={e => e.stopPropagation()}
      >
        <CardHeader className="pb-3">
          <div className="flex justify-between items-start">
            <div>
              <CardTitle className="text-lg">Request to Perform</CardTitle>
              <p className="text-sm text-gray-600 mt-1">
                Send a performance request to <strong>{venueName}</strong>
              </p>
            </div>
            <button
              onClick={resetAndClose}
              className="p-1 hover:bg-gray-100 rounded"
            >
              <X className="w-5 h-5 text-gray-500" />
            </button>
          </div>
          {venue.location && (
            <Badge variant="secondary" className="w-fit text-xs mt-2">
              {venue.location} {venue.capacity ? `• ${venue.capacity} cap` : ""}
            </Badge>
          )}
        </CardHeader>

        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            {/* Event Name */}
            <div>
              <label className="block text-sm font-medium mb-1">
                <Music className="w-4 h-4 inline mr-1" />
                Show / Event Name *
              </label>
              <input
                id="eventName"
                name="eventName"
                type="text"
                value={eventName}
                onChange={e => setEventName(e.target.value.slice(0, 100))}
                placeholder="e.g. Friday Night Live, Album Release Party"
                maxLength={100}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500"
                required
              />
              <p className="text-xs text-gray-400 mt-1 text-right">
                {eventName.length}/100
              </p>
            </div>

            <BookingScheduleFields
              idPrefix="quick-booking"
              value={schedule}
              legacyEventTime={eventTime}
              disabled={requestToPerform.isPending}
              errors={scheduleErrors}
              onChange={nextSchedule => {
                setScheduleErrors(undefined);
                setSchedule(nextSchedule);
                setEventDate(nextSchedule.date);
                setEventTime(
                  nextSchedule.allDay ? eventTime : nextSchedule.startTime || ""
                );
              }}
            />

            <EventArrangementFields idPrefix="quick-booking" value={arrangement} onChange={setArrangement} disabled={requestToPerform.isPending} />

            {/* Payment Terms */}
            <div>
              <label className="block text-sm font-medium mb-1">
                <DollarSign className="w-4 h-4 inline mr-1" />
                Preferred Payment Terms
              </label>
              <select
                id="paymentTerms"
                name="paymentTerms"
                value={paymentTerms}
                onChange={e => setPaymentTerms(e.target.value as any)}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 bg-white"
              >
                <option value="flat">Flat Guarantee</option>
                <option value="door_split">Door Split %</option>
                <option value="guarantee_vs_percentage">
                  Guarantee vs. Percentage
                </option>
              </select>
              <p className="text-xs text-gray-500 mt-1">
                {paymentTerms === "flat" &&
                  "Fixed amount paid regardless of attendance"}
                {paymentTerms === "door_split" &&
                  "Percentage of door revenue (e.g. 80/20 split)"}
                {paymentTerms === "guarantee_vs_percentage" &&
                  "Whichever is higher: guaranteed minimum or % of door"}
              </p>
            </div>

            {/* Fee / Rate */}
            {paymentTerms === "flat" && (
              <div>
                <label className="block text-sm font-medium mb-1">
                  Your offer — proposed fee ($)
                </label>
                <input
                  id="proposedFee"
                  name="proposedFee"
                  type="number"
                  value={fee}
                  onChange={e => setFee(e.target.value)}
                  placeholder="e.g. 500"
                  min="0"
                  step="50"
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500"
                />
                <p className="text-xs text-gray-500 mt-1">
                  This is your proposed fee — the venue may negotiate. Leave
                  blank if you're flexible.
                </p>
              </div>
            )}

            {/* Message */}
            <div>
              <label className="block text-sm font-medium mb-1">
                Message to Venue
              </label>
              <textarea
                id="performMessage"
                name="performMessage"
                value={message}
                onChange={e => setMessage(e.target.value)}
                placeholder="Tell the venue about your act, expected draw, genre, or any special requirements..."
                rows={3}
                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 resize-none max-h-[120px] overflow-y-auto"
              />
              <div className="flex justify-between items-center mt-1">
                <p className="text-xs text-gray-500">
                  Mention your expected draw, genre, and what makes your show a
                  good fit.
                </p>
                <p
                  className={`text-xs ${message.length >= 9000 ? "text-orange-500" : "text-gray-400"}`}
                >
                  {message.length} characters; notes and counts together must fit within 10,000
                </p>
              </div>
            </div>

            <BookingEventDetailsReview notes={message} value={arrangement} prefix={`${eventName}\n\n`} />

            {/* Submit */}
            <Button
              type="submit"
              className="w-full"
              disabled={requestToPerform.isPending}
            >
              {requestToPerform.isPending ? (
                "Sending..."
              ) : (
                <>
                  <Send className="w-4 h-4 mr-2" />
                  Send Request to Perform
                </>
              )}
            </Button>

            <div className="mt-3">
              <AcceptedPaymentMethods size="sm" showLabel={false} />
            </div>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
