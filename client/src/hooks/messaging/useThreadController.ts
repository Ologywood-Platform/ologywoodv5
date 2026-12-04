import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { trpc } from "@/lib/trpc";
import { scopeKey, sessionCurrent } from "@/lib/messaging/privacy";
import { ReadBatch } from "@/lib/messaging/reads";
import { PollFlight } from "@/lib/messaging/poller";
import {
  documentActive,
  documentPauseReason,
  watchDocumentActivity,
} from "@/lib/messaging/activity";
import {
  errorText,
  freshPermission,
  isAccessError,
  mergeNotes,
  mergeAssignment,
  type Side,
  type TeamScope,
  type Snapshot,
  type TeamSnapshot,
  type Note,
} from "@/lib/messaging/model";
import {
  useDocumentActive,
  useMessagingScope,
  useScopedQuery,
} from "./useMessaging";

export function useThreadController(
  side: Side,
  team: TeamScope | null,
  teamOpen: boolean
) {
  const api = trpc.useUtils().client,
    cache = useQueryClient();
  const scope = useMessagingScope(side),
    privateScope = useMessagingScope({
      ...side,
      workspaceId: team?.workspaceId,
      scopeId: team?.scopeId,
    });
  const active = useDocumentActive();
  const readAllowed = useRef(false);
  const publicReadBatch = useMemo(
    () =>
      new ReadBatch(
        async through => {
          const result = await api.messaging.read.mark.mutate({
            ...side,
            throughPublicSeq: through,
          });
          if (sessionCurrent(scope)) {
            void cache.invalidateQueries({ queryKey: [["notifications"]] });
          }
          return result;
        },
        () =>
          sessionCurrent(scope) &&
          readAllowed.current &&
          navigator.onLine &&
          document.visibilityState === "visible"
      ),
    [scope]
  );
  const privateReadBatch = useMemo(
    () =>
      team
        ? new ReadBatch(
            through =>
              api.messaging.notes.markRead.mutate({
                workspaceId: team.workspaceId,
                scopeId: team.scopeId,
                throughNoteSeq: through,
              }),
            () =>
              sessionCurrent(privateScope) &&
              readAllowed.current &&
              teamOpen &&
              navigator.onLine &&
              document.visibilityState === "visible"
          )
        : null,
    [privateScope, teamOpen]
  );
  useEffect(() => {
    publicReadBatch.start();
    return () => publicReadBatch.stop();
  }, [publicReadBatch]);
  useEffect(() => {
    privateReadBatch?.start();
    return () => privateReadBatch?.stop();
  }, [privateReadBatch]);
  const [status, setStatus] = useState("Checking permissions…"),
    [authorized, setAuthorized] = useState(false);
  readAllowed.current = authorized && active;
  const transport = useRef(new AbortController());
  const generation = useRef(0),
    availabilityRevision = useRef(0),
    flight = useRef(new PollFlight());
  const publicKey = useMemo(
    () => [...scopeKey(scope), "public-snapshot", "null"],
    [scope]
  );
  const privateKey = useMemo(
    () => [...scopeKey(privateScope), "private-snapshot", "null"],
    [privateScope]
  );
  const timelineKey = useMemo(() => [...scopeKey(scope), "timeline"], [scope]);
  const pub = useScopedQuery(
    scope,
    "public-snapshot",
    null,
    signal => api.messaging.snapshot.query(side, { signal }),
    false
  );
  const priv = useScopedQuery(
    privateScope,
    "private-snapshot",
    null,
    signal =>
      api.messaging.snapshot.query(
        { ...side, workspaceId: team!.workspaceId, scopeId: team!.scopeId },
        { signal }
      ),
    false
  );
  const timeline = useInfiniteQuery({
    queryKey: timelineKey,
    initialPageParam: undefined as number | undefined,
    enabled: !!scope.viewerId && !!pub.data,
    queryFn: async ({ pageParam, signal }) => {
      const epoch = generation.current;
      const result = await api.messaging.messages.list.query(
        { ...side, limit: 30, cursor: pageParam },
        { signal }
      );
      if (
        !sessionCurrent(scope) ||
        signal.aborted ||
        epoch !== generation.current
      )
        throw new Error("Context changed");
      return result;
    },
    getNextPageParam: page => page.nextCursor ?? undefined,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    networkMode: "always",
  });
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;
  const current = useRef<{
    pub?: Snapshot;
    priv?: TeamSnapshot;
    pubAt: number;
    privAt: number;
  }>({ pubAt: 0, privAt: 0 });
  const noteMutationRevision = useRef(0);
  const cursors = useRef({ public: "", private: "" }),
    notes = useRef<Note[]>([]);
  const valid = useCallback(
    (epoch: number) => generation.current === epoch && sessionCurrent(scope),
    [scope]
  );
  const clearTeam = useCallback(() => {
    current.current.priv = undefined;
    current.current.privAt = 0;
    notes.current = [];
    cursors.current.private = "";
    cache.setQueryData<Snapshot | null>(privateKey, null);
  }, [cache, privateKey]);
  const snapshot = useCallback(
    async (epoch: number, includePublic = true, includePrivate = teamOpen) => {
      const revision = availabilityRevision.current;
      const signal = transport.current.signal;
      const requireCurrentRead = () => {
        if (
          !valid(epoch) ||
          revision !== availabilityRevision.current ||
          !documentActive() ||
          signal.aborted
        )
          throw new Error("Reconnect and refresh permissions before reading.");
      };
      requireCurrentRead();
      if (includePublic) {
        const result = await api.messaging.snapshot.query(side, {
          signal,
        });
        requireCurrentRead();
        current.current.pub = result;
        current.current.pubAt = Date.now();
        cursors.current.public = result.publicCursor;
        cache.setQueryData(publicKey, result);
        // Advance the barrier BEFORE fetching the timeline. Any commit after
        // this snapshot is then either in the timeline or in the next poll;
        // never snapshot after a timeline read and silently skip that gap.
        // TanStack refetch normally resolves error results; those are not completed syncs.
        await timelineRef.current.refetch({ throwOnError: true });
        requireCurrentRead();
      }
      if (includePrivate && team?.canReadNotes) {
        const capturedNoteRevision = noteMutationRevision.current;
        const previousAssignment = current.current.priv?.assignment;
        const result = await api.messaging.snapshot.query(
          {
            ...side,
            workspaceId: team.workspaceId,
            scopeId: team.scopeId,
          },
          { signal }
        );
        requireCurrentRead();
        if (!("privateCursor" in result))
          throw new Error("Team panel unavailable");
        current.current.priv = {
          ...result,
          assignment: mergeAssignment(previousAssignment, result.assignment),
        };
        current.current.privAt = Date.now();
        cursors.current.private = result.privateCursor;
        // This transaction-consistent snapshot replaces old pages after event changes.
        // No stale pagination response can cross this barrier.
        notes.current = mergeNotes(
          capturedNoteRevision === noteMutationRevision.current
            ? []
            : notes.current,
          result.notes.items
        );
        cache.setQueryData(privateKey, {
          ...result,
          assignment: mergeAssignment(previousAssignment, result.assignment),
          notes: { ...result.notes, items: notes.current },
        });
      }
    },
    [
      api,
      side,
      team?.workspaceId,
      team?.scopeId,
      team?.canReadNotes,
      teamOpen,
      valid,
      cache,
      publicKey,
      privateKey,
    ]
  );
  const refresh = useCallback(async () => {
    const epoch = generation.current;
    const revision = availabilityRevision.current;
    const currentRefresh = () =>
      valid(epoch) &&
      revision === availabilityRevision.current &&
      documentActive();
    readAllowed.current = false;
    setAuthorized(false);
    if (!documentActive()) {
      setStatus(documentPauseReason());
      return;
    }
    setStatus("Checking permissions and history…");
    try {
      await flight.current.run(async () => {
        if (!currentRefresh()) return;
        await snapshot(epoch);
        if (currentRefresh()) {
          setAuthorized(true);
          setStatus("Live · securely checked");
        }
      });
    } catch (e) {
      if (currentRefresh()) {
        setAuthorized(false);
        clearTeam();
        cursors.current.public = "";
        setStatus(
          isAccessError(e)
            ? "Conversation or team access unavailable"
            : `Connection paused: ${errorText(e)}`
        );
        if (isAccessError(e)) {
          current.current.pub = undefined;
          cache.setQueryData<Snapshot | null>(publicKey, null);
          cache.removeQueries({ queryKey: timelineKey });
        }
      }
    }
  }, [snapshot, valid, clearTeam, cache, publicKey, timelineKey]);
  useEffect(() => {
    const epoch = ++generation.current;
    transport.current = new AbortController();
    let stopped = false,
      busy = false,
      failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const authorizedNow = () => !stopped && valid(epoch);
    const run = async () => {
      if (busy || !authorizedNow()) return;
      if (!documentActive()) {
        setAuthorized(false);
        setStatus(documentPauseReason());
        return;
      }
      const revision = availabilityRevision.current;
      const currentRun = () =>
        authorizedNow() &&
        revision === availabilityRevision.current &&
        documentActive();
      busy = true;
      try {
        await flight.current.run(async () => {
          if (!currentRun()) return;
          const state = current.current;
          if (
            !cursors.current.public ||
            !freshPermission(state.pub, state.pubAt, Date.now())
          )
            await snapshot(epoch, true, false);
          if (!currentRun()) return;
          if (
            teamOpen &&
            team?.canReadNotes &&
            (!cursors.current.private ||
              !freshPermission(state.priv, state.privAt, Date.now()))
          )
            await snapshot(epoch, false, true);
          if (!currentRun()) return;
          const publicEvents = await api.messaging.events.poll.query(
            {
              ...side,
              channel: "public",
              cursor: cursors.current.public,
              limit: 100,
            },
            { signal: transport.current.signal }
          );
          if (!currentRun()) return;
          if (publicEvents.resnapshotRequired) {
            setAuthorized(false);
            clearTeam();
            await snapshot(epoch);
          } else {
            cursors.current.public = publicEvents.cursor;
            if (publicEvents.events.length) {
              await snapshot(epoch, true, false);
            }
            if (!currentRun()) return;
            if (teamOpen && team?.canReadNotes && cursors.current.private) {
              const privateEvents = await api.messaging.events.poll.query(
                {
                  ...side,
                  workspaceId: team.workspaceId,
                  scopeId: team.scopeId,
                  channel: "private",
                  cursor: cursors.current.private,
                  limit: 100,
                },
                { signal: transport.current.signal }
              );
              if (!currentRun()) return;
              if (
                privateEvents.resnapshotRequired ||
                privateEvents.events.length
              ) {
                // Identifier events can edit/tombstone notes outside the newest page.
                // Replace the private dataset rather than accidentally retaining old text.
                setAuthorized(false);
                clearTeam();
                await snapshot(epoch, false, true);
              } else cursors.current.private = privateEvents.cursor;
            }
          }
          if (currentRun()) {
            setAuthorized(true);
            setStatus("Live · securely checked");
          }
        });
        failures = 0;
      } catch (e) {
        if (currentRun()) {
          setAuthorized(false);
          clearTeam();
          cursors.current.public = "";
          setStatus(
            isAccessError(e)
              ? "Conversation or team access unavailable"
              : `Connection paused: ${errorText(e)}`
          );
          if (isAccessError(e)) {
            current.current.pub = undefined;
            cache.setQueryData<Snapshot | null>(publicKey, null);
            cache.removeQueries({ queryKey: timelineKey });
          }
        }
        failures++;
      } finally {
        busy = false;
        if (authorizedNow() && documentActive())
          timer = setTimeout(
            run,
            revision !== availabilityRevision.current
              ? 0
              : Math.min(30000, 2500 * 2 ** Math.min(failures, 4))
          );
      }
    };
    setAuthorized(false);
    current.current = { pubAt: 0, privAt: 0 };
    cursors.current = { public: "", private: "" };
    void run();
    const wake = () => {
      availabilityRevision.current++;
      transport.current.abort();
      transport.current = new AbortController();
      readAllowed.current = false;
      if (timer) clearTimeout(timer);
      setAuthorized(false);
      clearTeam();
      cursors.current.public = "";
      current.current.pub = undefined;
      current.current.pubAt = 0;
      cache.setQueryData<Snapshot | null>(publicKey, null);
      void cache.cancelQueries({ queryKey: timelineKey });
      if (!documentActive()) {
        setStatus(documentPauseReason());
        return;
      }
      setStatus("Checking permissions and history…");
      // If a request is in flight, its finally schedules the next cycle.
      if (!busy) void run();
    };
    const stopActivity = watchDocumentActivity(wake);
    return () => {
      stopped = true;
      generation.current++;
      availabilityRevision.current++;
      transport.current.abort();
      if (timer) clearTimeout(timer);
      stopActivity();
      current.current = { pubAt: 0, privAt: 0 };
      notes.current = [];
      cursors.current = { public: "", private: "" };
      void cache.cancelQueries({ queryKey: timelineKey });
      cache.removeQueries({ queryKey: timelineKey });
      cache.setQueryData<Snapshot | null>(publicKey, null);
      clearTeam();
    };
  }, [
    scope,
    teamOpen,
    team?.scopeId,
    team?.workspaceId,
    snapshot,
    valid,
    clearTeam,
  ]);
  const ensureFresh = async (privateWrite = false) => {
    if (
      !active ||
      !documentActive() ||
      !authorized ||
      !readAllowed.current ||
      timelineRef.current.isError
    )
      throw new Error("Reconnect and refresh permissions before writing.");
    const epoch = generation.current;
    const revision = availabilityRevision.current;
    return flight.current.run(async () => {
      if (
        !valid(epoch) ||
        revision !== availabilityRevision.current ||
        !documentActive()
      )
        throw new Error("Context changed");
      const state = current.current;
      if (
        !freshPermission(state.pub, state.pubAt, Date.now()) ||
        (privateWrite && !freshPermission(state.priv, state.privAt, Date.now()))
      )
        await snapshot(epoch, true, privateWrite);
      if (
        !valid(epoch) ||
        revision !== availabilityRevision.current ||
        !documentActive()
      )
        throw new Error("Context changed");
      return privateWrite ? current.current.priv : current.current.pub;
    });
  };
  const mergeNote = (note: Note) => {
    if (!sessionCurrent(privateScope) || !current.current.priv) return;
    noteMutationRevision.current++;
    notes.current = mergeNotes(notes.current, [note]);
    const next = {
      ...current.current.priv,
      notes: { ...current.current.priv.notes, items: notes.current },
    };
    current.current.priv = next;
    cache.setQueryData(privateKey, next);
  };
  const loadNotes = async () => {
    const epoch = generation.current,
      snapshotAt = current.current.privAt,
      currentSnapshot = current.current.priv;
    if (!team || !currentSnapshot?.notes.nextCursor) return;
    const page = await api.messaging.notes.list.query({
      workspaceId: team.workspaceId,
      scopeId: team.scopeId,
      limit: 30,
      cursor: currentSnapshot.notes.nextCursor,
    });
    if (
      !valid(epoch) ||
      current.current.privAt !== snapshotAt ||
      !current.current.priv
    )
      return;
    notes.current = mergeNotes(notes.current, page.items);
    const next = {
      ...current.current.priv,
      notes: {
        ...current.current.priv.notes,
        items: notes.current,
        nextCursor: page.nextCursor,
      },
    };
    current.current.priv = next;
    cache.setQueryData(privateKey, next);
  };
  return {
    scope,
    privateScope,
    markPublicVisible: (through: number) => publicReadBatch.observe(through),
    markNoteVisible: (through: number) => privateReadBatch?.observe(through),
    publicSnapshot: pub.data ?? undefined,
    teamSnapshot:
      priv.data && "privateCursor" in priv.data
        ? (priv.data as TeamSnapshot)
        : undefined,
    timeline,
    status,
    active,
    ready: authorized && active && !timeline.isError && !timeline.isPending,
    ensureFresh,
    refresh,
    mergeNote,
    loadNotes,
    refreshTimeline: refresh,
    historyPending:
      timeline.isError ||
      timeline.isPending ||
      (timeline.data?.pages.some(p => p.historySyncPending) ?? true),
    serverTime: () => {
      const s = current.current.priv;
      return s ? s.serverNow + Date.now() - current.current.privAt : Date.now();
    },
  };
}
