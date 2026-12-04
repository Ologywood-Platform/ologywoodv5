let visits = 0;

/** A fresh request-alert intent resets the personal folder even on identical re-entry. */
export function notificationDestination(actionUrl: string): string {
  if (!actionUrl.startsWith('/messages?')) return actionUrl;
  const params = new URLSearchParams(actionUrl.slice('/messages?'.length));
  if (params.get('folder') !== 'requests') return actionUrl;
  params.set('notificationVisit', `${Date.now().toString(36)}-${++visits}`);
  return `/messages?${params.toString()}`;
}
