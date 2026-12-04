import type { inferRouterInputs, inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../../server/routers";

export type Inputs = inferRouterInputs<AppRouter>["messaging"];
export type Outputs = inferRouterOutputs<AppRouter>["messaging"];
export type Side = Inputs["threads"]["get"];
export type TeamScope = NonNullable<Outputs["threads"]["get"]["teamScope"]>;
export type Snapshot = Outputs["snapshot"];
export type TeamSnapshot = Extract<Snapshot, { privateCursor: string }>;
export type Message = Outputs["messages"]["list"]["items"][number];
export type Note = Outputs["notes"]["list"]["items"][number];
export type Assignment = Outputs["assignments"]["get"];
export type Operation = Inputs["operationStatus"]["operation"];
export const intentKey = () => `ui-${crypto.randomUUID()}`;
export const threadUrl = (s: Side) =>
  `/messages/thread/${s.threadId}?sideId=${s.sideId}${s.workspaceId ? `&workspaceId=${s.workspaceId}` : ""}`;
export const positiveId = (s: string | null | undefined) =>
  s && /^\d+$/.test(s) && Number.isSafeInteger(Number(s)) && Number(s) > 0
    ? Number(s)
    : undefined;
export function parseThreadRoute(
  thread: string | undefined,
  search: string
): Side | null {
  const p = new URLSearchParams(search),
    threadId = positiveId(thread),
    sideId = positiveId(p.get("sideId"));
  const workspaceId = positiveId(p.get("workspaceId"));
  if (!threadId || !sideId || (p.has("workspaceId") && !workspaceId))
    return null;
  return { threadId, sideId, ...(workspaceId ? { workspaceId } : {}) };
}
export function mergeNotes(existing: Note[], incoming: Note[]): Note[] {
  const map = new Map(existing.map(n => [n.id, n]));
  for (const n of incoming) {
    const old = map.get(n.id);
    if (old && (old.version > n.version || (old.deletedAt && !n.deletedAt)))
      continue;
    map.set(n.id, n.deletedAt ? { ...n, body: null } : n);
  }
  return [...map.values()].sort((a, b) => a.noteSeq - b.noteSeq);
}
export function mergeAssignment(
  current: Assignment | undefined,
  next: Assignment
): Assignment {
  return current && current.version > next.version ? current : next;
}
export function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || !error) return undefined;
  const data = "data" in error ? error.data : null;
  return data && typeof data === "object" && "code" in data
    ? String(data.code)
    : undefined;
}
export function errorText(error: unknown) {
  return error instanceof Error
    ? error.message
    : "Unable to complete this action. Please retry.";
}
export const isAccessError = (e: unknown) =>
  ["UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND"].includes(errorCode(e) ?? "");
export const isUncertain = (e: unknown) =>
  !errorCode(e) ||
  ["INTERNAL_SERVER_ERROR", "TIMEOUT", "CLIENT_CLOSED_REQUEST"].includes(
    errorCode(e)!
  );
export const plainIntroductionValid = (text: string) => {
  const value = text.trim().normalize("NFC");
  return (
    [...value].length > 0 &&
    [...value].length <= 500 &&
    !/(https?:|www\.|\[dot\]|\(dot\)|\w+\.\w{2,}(?:\b|\/)|<[^>]*>)/iu.test(
      value
    )
  );
};
export function freshPermission(
  snapshot: { validUntil: number; serverNow: number } | undefined,
  receivedAt: number,
  now: number
) {
  return (
    !!snapshot &&
    now - receivedAt <
      Math.min(15_000, snapshot.validUntil - snapshot.serverNow)
  );
}
export type AssignmentOverlay = {
  mutationId: string;
  expectedVersion: number;
  assignee: number | null;
};
export function visibleAssignment(
  base: Assignment,
  overlay?: AssignmentOverlay
) {
  return overlay && overlay.expectedVersion === base.version
    ? overlay.assignee
    : base.assigneeMemberId;
}
export function ownsEpoch(captured: number, current: number) {
  return captured === current;
}
