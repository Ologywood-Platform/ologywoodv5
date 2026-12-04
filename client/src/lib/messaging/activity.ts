// Browser lifecycle hints trigger fresh authorization; they never override hidden/offline state.
export const documentActive = () =>
  navigator.onLine && document.visibilityState === "visible";

export const documentPauseReason = () =>
  !navigator.onLine
    ? "Paused · offline — reconnect to continue"
    : "Paused · tab inactive — return to this conversation";

export function watchDocumentActivity(update: () => void) {
  const windowEvents = ["online", "offline", "focus", "pageshow"] as const;
  for (const event of windowEvents) window.addEventListener(event, update);
  document.addEventListener("visibilitychange", update);
  return () => {
    for (const event of windowEvents) window.removeEventListener(event, update);
    document.removeEventListener("visibilitychange", update);
  };
}
