import { useEffect, useState } from "react";
import { Link } from "wouter";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  MessagingShell,
  Status,
  IntentFeedback,
} from "@/components/messaging/MessagingShell";
import {
  useIntent,
  useMessagingScope,
  useScopedQuery,
} from "@/hooks/messaging/useMessaging";
import {
  errorText,
  plainIntroductionValid,
  positiveId,
  type Inputs,
} from "@/lib/messaging/model";

export default function MessageRequestNew() {
  return (
    <MessagingShell title="New message request">
      <RequestComposer />
    </MessagingShell>
  );
}
function RequestComposer() {
  const api = trpc.useUtils().client,
    scope = useMessagingScope();
  const params = new URLSearchParams(window.location.search);
  const initialType = params.get("profileType"),
    initialId = positiveId(params.get("profileId"));
  const [recipient, setRecipient] = useState<{
    profileType: "artist" | "venue";
    profileId: number;
  } | null>(
    initialId && (initialType === "artist" || initialType === "venue")
      ? { profileType: initialType, profileId: initialId }
      : null
  );
  const [type, setType] = useState<"artist" | "venue">("artist"),
    [query, setQuery] = useState(""),
    [search, setSearch] = useState("");
  const [intro, setIntro] = useState(""),
    [purpose, setPurpose] = useState<"general" | "booking">(
      params.get("purpose") === "booking" ? "booking" : "general"
    );
  const [eventDate, setDate] = useState(""),
    [flexible, setFlexible] = useState(false),
    [location, setLocation] = useState(""),
    [budget, setBudget] = useState("");
  const [success, setSuccess] = useState<number | null>(null);
  const settings = useScopedQuery(scope, "settings", null, signal =>
    api.messaging.settings.get.query(undefined, { signal })
  );
  // Artist browse has no name-search input; filter its public browse result by display name locally.
  const artists = useScopedQuery(
    scope,
    "browse-artists",
    null,
    signal => api.artist.search.query({}, { signal }),
    !recipient && type === "artist" && search.length > 0
  );
  const venues = useScopedQuery(
    scope,
    "browse-venues",
    search,
    signal =>
      api.venue.search.query(
        { searchQuery: search, limit: 20, offset: 0 },
        { signal }
      ),
    !recipient && type === "venue" && search.length > 0
  );
  const resolved = useScopedQuery(
    scope,
    "recipient",
    recipient,
    signal => api.messaging.resolveRecipient.query(recipient!, { signal }),
    !!recipient
  );
  const create = useIntent(
    scope,
    "request.create",
    (i: Inputs["requests"]["create"]) =>
      api.messaging.requests.create.mutate(i),
    r => setSuccess(r.requestId)
  );
  if (success)
    return (
      <div className="msg-card max-w-2xl">
        <h2 className="text-xl font-semibold">Request created</h2>
        <p className="my-3 text-slate-300">
          Your introduction is awaiting acceptance. This is not a booking
          confirmation. No invitation or campaign email was sent.
        </p>
        <p className="text-sm text-slate-400">
          Request #{success}. Check Sent requests from your personal inbox.
        </p>
        <Link
          className="mt-4 inline-block text-violet-200 underline"
          href="/messages"
        >
          Back to Inbox
        </Link>
      </div>
    );
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="msg-card">
        <h2 className="text-xl font-medium">Start with an introduction</h2>
        <p className="mt-2 text-sm text-slate-400">
          One plain-text request, up to 500 characters. No links or attachments.
          Verified email is required. People choose whether to accept; paid
          plans do not bypass their preferences.
        </p>
      </div>
      {!recipient ? (
        <div className="msg-card">
          <form
            onSubmit={e => {
              e.preventDefault();
              setSearch(query.trim());
            }}
          >
            <label>
              Who would you like to contact?
              <select
                className="mt-2 w-full"
                value={type}
                onChange={e => {
                  setType(e.target.value as typeof type);
                  setSearch("");
                }}
              >
                <option value="artist">Artist, athlete or creator</option>
                <option value="venue">Venue</option>
              </select>
            </label>
            <label>
              Search by name
              <input
                className="mt-2 w-full"
                value={query}
                maxLength={100}
                onChange={e => setQuery(e.target.value)}
                placeholder="Public profile name"
              />
            </label>
            <Button disabled={!query.trim()}>Find profiles</Button>
          </form>
          {(artists.isFetching || venues.isFetching) && (
            <Status>Finding profiles…</Status>
          )}
          {(artists.isError || venues.isError) && (
            <Status>
              Profile search unavailable. Try again or open Message from a
              public profile.
            </Status>
          )}
          <div className="mt-4 space-y-2">
            {type === "artist" &&
              artists.data
                ?.filter(a =>
                  a.artistName.toLowerCase().includes(search.toLowerCase())
                )
                .slice(0, 30)
                .map(a => (
                  <button
                    key={a.id}
                    className="msg-card w-full text-left"
                    onClick={() =>
                      setRecipient({ profileType: "artist", profileId: a.id })
                    }
                  >
                    <strong>{a.artistName}</strong>
                    <span className="ml-2 text-sm text-slate-400">
                      {a.location}
                    </span>
                  </button>
                ))}
            {type === "venue" &&
              venues.data?.slice(0, 30).map(v => (
                <button
                  key={v.id}
                  className="msg-card w-full text-left"
                  onClick={() =>
                    setRecipient({ profileType: "venue", profileId: v.id })
                  }
                >
                  <strong>{v.organizationName}</strong>
                  <span className="ml-2 text-sm text-slate-400">
                    {v.location}
                  </span>
                </button>
              ))}
            {search && !artists.isFetching && !venues.isFetching && (
              <p className="text-xs text-slate-400">
                Can’t find them? Open their public profile from{" "}
                <Link
                  className="underline"
                  href={type === "artist" ? "/browse" : "/venues"}
                >
                  Browse
                </Link>{" "}
                and choose Message.
              </p>
            )}
          </div>
        </div>
      ) : (
        <div className="msg-card">
          <div className="msg-row justify-between">
            <h2 className="font-semibold">
              To: {resolved.data?.displayName ?? "Checking recipient…"}
            </h2>
            <Button
              variant="ghost"
              disabled={create.busy}
              onClick={() => {
                setRecipient(null);
                setSearch("");
              }}
            >
              Change recipient
            </Button>
          </div>
          {resolved.isError && (
            <Status action={() => void resolved.refetch()}>
              {errorText(resolved.error)}
            </Status>
          )}
          <label>
            Purpose
            <select
              className="ml-3"
              value={purpose}
              disabled={create.busy}
              onChange={e => setPurpose(e.target.value as typeof purpose)}
            >
              <option value="general">General introduction</option>
              <option value="booking">Booking inquiry</option>
            </select>
          </label>
          {purpose === "booking" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <label>
                Proposed event date
                <input
                  type="date"
                  className="mt-2 w-full"
                  value={eventDate}
                  disabled={create.busy || flexible}
                  onChange={e => setDate(e.target.value)}
                />
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={flexible}
                  onChange={e => setFlexible(e.target.checked)}
                />
                Date flexible
              </label>
              <label>
                Event location
                <input
                  className="mt-2 w-full"
                  maxLength={200}
                  value={location}
                  onChange={e => setLocation(e.target.value)}
                />
              </label>
              <label>
                Optional budget (USD)
                <input
                  className="mt-2 w-full"
                  inputMode="decimal"
                  value={budget}
                  pattern="[0-9]{1,8}(\.[0-9]{1,2})?"
                  onChange={e => setBudget(e.target.value)}
                />
              </label>
            </div>
          )}
          <label htmlFor="request-intro">Your introduction</label>
          <Textarea
            id="request-intro"
            rows={6}
            value={intro}
            disabled={create.busy}
            onChange={e => setIntro(e.target.value)}
            placeholder="Introduce yourself and explain why you’re reaching out."
          />
          <p className="my-2 text-xs text-slate-400">
            {[...intro.normalize("NFC")].length}/500 · plain text, no links
          </p>
          {intro && !plainIntroductionValid(intro) && (
            <p className="mb-3 text-sm text-amber-200">
              Use 1–500 characters without links or HTML.
            </p>
          )}
          {!settings.data?.verifiedEmail && (
            <p className="mb-3 text-sm text-amber-200">
              Verify your account email before creating a request.{" "}
              <Link className="underline" href="/settings">
                Account settings
              </Link>
            </p>
          )}
          {resolved.data &&
            !(purpose === "general"
              ? resolved.data.acceptsGeneralRequests
              : resolved.data.acceptsBookingInquiries) && (
              <p className="my-3 text-sm text-amber-200">
                This profile is not accepting this type of request right now.
              </p>
            )}
          <Button
            disabled={
              create.busy ||
              !settings.data?.capabilities.requests ||
              !resolved.data ||
              !plainIntroductionValid(intro) ||
              !(purpose === "general"
                ? resolved.data.acceptsGeneralRequests
                : resolved.data.acceptsBookingInquiries) ||
              (!!budget && !/^\d{1,8}(\.\d{1,2})?$/.test(budget))
            }
            onClick={() =>
              void create.run({
                senderMailboxId: settings.data!.mailboxId,
                recipient,
                purpose,
                intro: intro.trim().normalize("NFC"),
                ...(purpose === "booking"
                  ? {
                      inquiry: {
                        ...(eventDate && !flexible ? { eventDate } : {}),
                        dateFlexible: flexible,
                        ...(location ? { location } : {}),
                        ...(budget ? { budget, currency: "USD" } : {}),
                      },
                    }
                  : {}),
                idempotencyKey: "",
              })
            }
          >
            Create message request
          </Button>
          <IntentFeedback
            intent={create}
            onReview={() => void resolved.refetch()}
          />
        </div>
      )}
    </div>
  );
}
