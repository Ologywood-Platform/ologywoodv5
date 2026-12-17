import { useState } from 'react';
import { Video, ExternalLink } from 'lucide-react';
import { Button } from './ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';

export function OlogyLiveBroadcastViewer({ title, watchUrl, embedUrl, ended = false }: {
  title: string; watchUrl: string; embedUrl: string; ended?: boolean;
}) {
  const [showPlayer, setShowPlayer] = useState(false);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Video className="h-5 w-5" /> {ended ? 'Watch the replay' : 'Watch this broadcast'}
        </CardTitle>
        <CardDescription>
          {ended ? 'This broadcast has ended. The host has enabled public replay viewing.' : 'This is a free, public broadcast.'}
          {' '}You do not need to book a time slot to watch.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {showPlayer ? (
          <div className="aspect-video w-full overflow-hidden rounded-lg bg-black">
            <iframe
              src={embedUrl}
              title={`${title} — YouTube ${ended ? 'replay' : 'broadcast'}`}
              className="h-full w-full border-0"
              allow="accelerometer; encrypted-media; gyroscope; picture-in-picture; web-share"
              allowFullScreen
              referrerPolicy="strict-origin-when-cross-origin"
            />
          </div>
        ) : (
          <Button className="w-full sm:w-auto" size="lg" onClick={() => setShowPlayer(true)}>
            <Video className="mr-2 h-4 w-4" /> {ended ? 'Watch replay' : 'Watch broadcast'}
          </Button>
        )}
        <Button variant="outline" className="w-full sm:w-auto" asChild>
          <a href={watchUrl} target="_blank" rel="noopener noreferrer">
            <ExternalLink className="mr-2 h-4 w-4" /> Open on YouTube
          </a>
        </Button>
        <p className="text-sm text-muted-foreground">
          {ended
            ? 'The player loads from YouTube when you choose Watch replay. The recording may still be processing or unavailable; YouTube controls playback.'
            : 'The player loads from YouTube when you choose Watch broadcast. YouTube shows whether the host is live, the stream is scheduled, or a replay is available.'}
          {' '}If playback or sign-in does not work here, choose Open on YouTube.
        </p>
        <p className="text-xs text-muted-foreground">
          Watching does not create a booking or reserve an attendee spot. Session content is
          provided by the host. <a href="/disclaimer" className="underline">View Disclaimer</a>
        </p>
      </CardContent>
    </Card>
  );
}
