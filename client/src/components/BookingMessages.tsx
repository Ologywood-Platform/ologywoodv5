import { Link } from 'wouter';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { MessageCircle } from 'lucide-react';

export default function BookingMessages({bookingId}:{bookingId:number;currentUserId:number}) {
  return <Card className="p-6"><div className="mb-3 flex items-center gap-2"><MessageCircle className="h-5 w-5 text-purple-500"/><h3 className="text-lg font-semibold">Booking conversation</h3></div><p className="mb-4 text-sm text-muted-foreground">Open the canonical conversation in Messages for live updates, accurate unread state and duplicate-safe sending. This link checks your booking participation before resolving the thread; it does not grant team, signing or payment access.</p><Button asChild><Link href={`/messages/${bookingId}`}>Open booking conversation</Link></Button></Card>;
}
