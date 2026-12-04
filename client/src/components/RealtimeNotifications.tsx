import React, { useState, useRef, useEffect } from 'react';
import { Bell, X, MessageSquare, CreditCard, CheckCircle2, FileText, Star, ShoppingBag } from 'lucide-react';
import { trpc } from '../lib/trpc';
import { useLocation } from 'wouter';
import { useNotificationWatcher } from '../hooks/useBrowserNotifications';
import { notificationDestination } from '../lib/notificationNavigation';

function timeAgo(date: string | Date): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  const seconds = Math.floor((Date.now() - d.getTime()) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return d.toLocaleDateString();
}

const typeConfig: Record<string, { icon: React.ReactNode; accent: string }> = {
  booking: { icon: <CheckCircle2 className="h-4 w-4 text-purple-500" />, accent: 'bg-purple-50 dark:bg-purple-900/20' },
  message: { icon: <MessageSquare className="h-4 w-4 text-blue-500" />, accent: 'bg-blue-50 dark:bg-blue-900/20' },
  payment: { icon: <CreditCard className="h-4 w-4 text-green-500" />, accent: 'bg-green-50 dark:bg-green-900/20' },
  contract: { icon: <FileText className="h-4 w-4 text-amber-500" />, accent: 'bg-amber-50 dark:bg-amber-900/20' },
  review: { icon: <Star className="h-4 w-4 text-yellow-500" />, accent: 'bg-yellow-50 dark:bg-yellow-900/20' },
};
const merchOrderConfig = { icon: <ShoppingBag className="h-4 w-4 text-emerald-600" />, accent: 'bg-emerald-50 dark:bg-emerald-900/20' };

export default function RealtimeNotifications() {
  const [isOpen, setIsOpen] = useState(false);
  const [swipeOffset, setSwipeOffset] = useState(0);
  const [actionError, setActionError] = useState<string | null>(null);
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const [, setLocation] = useLocation();
  // Poll only in the foreground; recover on focus and reconnect. No offline queue.
  const countQuery = trpc.notifications.unreadCount.useQuery(undefined, {
    refetchInterval: 15000, refetchIntervalInBackground: false,
    refetchOnWindowFocus: 'always', refetchOnReconnect: 'always', staleTime: 0, retry: false,
  });
  const unreadCount = countQuery.isError ? 0 : (countQuery.data ?? 0);
  const listQuery = trpc.notifications.list.useQuery({ limit: 20, offset: 0 }, {
    enabled: isOpen, staleTime: 0, refetchInterval: isOpen ? 15000 : false,
    refetchIntervalInBackground: false, refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always', retry: false,
  });
  const utils = trpc.useUtils();
  const updated = () => {
    void utils.notifications.unreadCount.invalidate();
    void utils.notifications.list.invalidate();
    setActionError(null);
  };
  const failed = () => setActionError('Could not update notifications. Please try again.');
  const markReadMutation = trpc.notifications.markRead.useMutation({ onSuccess: updated, onError: failed });
  const markAllReadMutation = trpc.notifications.markAllRead.useMutation({ onSuccess: updated, onError: failed });
  const deleteMutation = trpc.notifications.delete.useMutation({ onSuccess: updated, onError: failed });

  useEffect(() => {
    function outside(e: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) setIsOpen(false);
    }
    function escape(e: KeyboardEvent) { if (e.key === 'Escape') setIsOpen(false); }
    if (!isOpen) return;
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [isOpen]);

  const notifications = listQuery.isError ? [] : (listQuery.data?.items || []);
  useNotificationWatcher(unreadCount);
  const handleNotificationClick = (n: any) => {
    if (!n.isRead) markReadMutation.mutate({ id: n.id });
    if (n.actionUrl) { setIsOpen(false); setLocation(notificationDestination(n.actionUrl)); }
  };
  const handleDelete = (e: React.MouseEvent, id: number) => { e.stopPropagation(); deleteMutation.mutate({ id }); };
  const handleSwipeStart = (event: React.TouchEvent<HTMLDivElement>) => {
    const touch = event.touches[0];
    swipeStart.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
    setSwipeOffset(0);
  };
  const handleSwipeMove = (event: React.TouchEvent<HTMLDivElement>) => {
    const start = swipeStart.current, touch = event.touches[0];
    if (!start || !touch) return;
    const deltaX = touch.clientX - start.x, deltaY = touch.clientY - start.y;
    if (Math.abs(deltaY) > Math.abs(deltaX) || Math.abs(deltaX) < 8) return;
    setSwipeOffset(Math.max(-240, Math.min(240, deltaX)));
  };
  const handleSwipeEnd = () => {
    if (Math.abs(swipeOffset) >= 96) setIsOpen(false);
    setSwipeOffset(0); swipeStart.current = null;
  };
  const retry = () => { void countQuery.refetch(); void listQuery.refetch(); };

  return (
    <div className="relative" ref={dropdownRef}>
      <button
        onClick={() => { setActionError(null); setIsOpen(!isOpen); }}
        className="relative p-2 text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition"
        aria-label={countQuery.isError ? 'Notifications — unable to check unread count' : unreadCount > 0 ? `Notifications, ${unreadCount} unread` : 'Notifications'}
        aria-expanded={isOpen} aria-haspopup="dialog"
        title={countQuery.isError ? 'Notification check unavailable — open to retry' : 'Notifications'}
      >
        <Bell className="h-5 w-5" />
        {countQuery.isError && <span aria-hidden="true" className="absolute top-0 right-0 rounded-full bg-amber-500 px-1 text-xs font-bold text-black">!</span>}
        {unreadCount > 0 && <span className="absolute top-0.5 right-0.5 flex items-center justify-center min-w-[18px] h-[18px] px-1 text-[10px] font-bold text-white bg-red-500 rounded-full">{unreadCount > 99 ? '99+' : unreadCount}</span>}
      </button>
      {isOpen && (
        <div
          className="fixed left-2 right-2 top-[calc(env(safe-area-inset-top,0px)+4.5rem)] w-auto max-w-none bg-white dark:bg-gray-800 rounded-xl shadow-2xl border border-gray-200 dark:border-gray-700 z-[60] max-h-[calc(100dvh-6.5rem)] flex flex-col overflow-hidden sm:absolute sm:left-auto sm:right-0 sm:top-auto sm:mt-2 sm:w-96 sm:max-w-[calc(100vw-1rem)] sm:max-h-[calc(100dvh-8rem)]"
          role="dialog" aria-label="Notifications"
          onTouchStart={handleSwipeStart} onTouchMove={handleSwipeMove} onTouchEnd={handleSwipeEnd}
          style={{ transform: swipeOffset ? `translateX(${swipeOffset}px)` : undefined, transition: swipeOffset ? 'none' : 'transform 180ms ease-out', touchAction: 'pan-y' }}
        >
          <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100 dark:border-gray-700">
            <div className="min-w-0">
              <h3 className="font-semibold text-gray-900 dark:text-white text-sm">Notifications</h3>
              <p className="text-[11px] text-gray-500 dark:text-gray-400 mt-0.5">Tap an item for details; swipe sideways to close or scroll for more.</p>
            </div>
            <button aria-label="Close notifications" className="ml-2 p-1 text-gray-500 dark:text-gray-300" onClick={() => setIsOpen(false)}><X className="h-4 w-4" /></button>
            {unreadCount > 0 && <button disabled={markAllReadMutation.isPending} onClick={() => markAllReadMutation.mutate()} className="ml-3 flex-shrink-0 text-xs text-purple-600 dark:text-purple-400 font-medium">Mark all read</button>}
          </div>
          {(actionError || countQuery.isError) && <div role="alert" className="px-4 py-3 text-xs text-amber-800 dark:text-amber-200">{actionError || 'Unread count is temporarily unavailable.'}<button className="ml-2 underline" onClick={retry}>Retry</button></div>}
          <div className="flex-1 overflow-y-auto divide-y divide-gray-100 dark:divide-gray-700">
            {listQuery.isPending ? <div role="status" className="px-4 py-10 text-center text-sm text-gray-500 dark:text-gray-300">Loading notifications…</div>
              : listQuery.isError ? <div role="alert" className="px-4 py-10 text-center text-sm text-gray-600 dark:text-gray-300">Could not load notifications.<button className="ml-2 underline" onClick={() => void listQuery.refetch()}>Retry</button></div>
              : notifications.length > 0 ? notifications.map((n: any) => {
                const cfg = n.title?.startsWith('New merch order') ? merchOrderConfig : typeConfig[n.type] || typeConfig.booking;
                return <div key={n.id} role="button" tabIndex={0} onClick={() => handleNotificationClick(n)}
                  onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); handleNotificationClick(n); } }}
                  className={`flex items-start gap-3 px-4 py-3 cursor-pointer transition hover:bg-gray-50 dark:hover:bg-gray-700/50 ${!n.isRead ? cfg.accent : ''}`}>
                  <div className="flex-shrink-0 mt-0.5">{cfg.icon}</div>
                  <div className="flex-1 min-w-0">
                    <p className={`text-sm ${!n.isRead ? 'font-semibold text-gray-900 dark:text-white' : 'font-medium text-gray-700 dark:text-gray-300'}`}>{n.title}</p>
                    <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5 line-clamp-3">{n.message}</p>
                    <p className="text-[10px] text-gray-400 dark:text-gray-500 mt-1">{timeAgo(n.createdAt)}</p>
                  </div>
                  <button aria-label={`Delete notification: ${n.title}`} onClick={e => handleDelete(e, n.id)} className="flex-shrink-0 p-1 text-gray-300 dark:text-gray-500 hover:text-gray-500 dark:hover:text-gray-300 rounded"><X className="h-3.5 w-3.5" /></button>
                </div>;
              }) : <div className="py-12 text-center"><Bell className="h-8 w-8 text-gray-300 dark:text-gray-600 mx-auto mb-2" /><p className="text-sm text-gray-400 dark:text-gray-500">No notifications yet</p></div>}
          </div>
          <div className="border-t border-gray-100 dark:border-gray-700 px-4 py-2.5 text-center">
            <button onClick={() => { setIsOpen(false); setLocation('/notifications'); }} className="text-xs text-purple-600 dark:text-purple-400 font-medium">View All Notifications</button>
          </div>
        </div>
      )}
    </div>
  );
}
