import { useEffect, useRef, useState } from 'react';
import { buildTwitchEmbedUrl, parsePublicBroadcastUrl } from '@shared/ologyLiveBroadcast';
import { getTwitchEmbedParents } from '@/lib/twitchEmbedContext';
import { Video, ExternalLink } from 'lucide-react';
import { Button } from './ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';

type BroadcastViewerProps = {
  title: string;
  watchUrl: string;
  embedUrl: string;
  ended?: boolean;
  provider?: 'youtube' | 'twitch';
};

export function OlogyLiveBroadcastViewer(props: BroadcastViewerProps) {
  // Reset consent synchronously on URL/provider changes, including callers that do not provide a key.
  return <BroadcastPlayer key={`${props.provider ?? 'youtube'}:${props.watchUrl}:${props.embedUrl}`} {...props} />;
}

function BroadcastPlayer({ title, watchUrl, embedUrl, ended = false, provider = 'youtube' }: BroadcastViewerProps) {
  const [showPlayer, setShowPlayer] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number | null>(null);
  const [twitchEmbedUrl, setTwitchEmbedUrl] = useState<string | null>(null);
  const isTwitch = provider === 'twitch';
  const providerName = isTwitch ? 'Twitch' : 'YouTube';
  // Twitch never trusts the supplied embedUrl, or parent/query arguments from a host's link.
  const canonicalTwitch = isTwitch ? parsePublicBroadcastUrl('twitch', watchUrl) : null;
  const externalUrl = isTwitch ? canonicalTwitch?.watchUrl : watchUrl;

  useEffect(() => {
    if (!isTwitch || typeof window === 'undefined') return;
    const measure = () => {
      const actualWidth = wrapper.current?.getBoundingClientRect().width;
      setWidth(typeof actualWidth === 'number' && Number.isFinite(actualWidth) ? Math.floor(actualWidth) : null);
      setTwitchEmbedUrl(buildTwitchEmbedUrl(watchUrl, getTwitchEmbedParents()));
    };
    measure();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (wrapper.current) observer?.observe(wrapper.current);
    window.addEventListener?.('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener?.('resize', measure);
    };
  }, [isTwitch, watchUrl]);

  const twitchFits = width !== null && width >= 400;
  const twitchReady = twitchFits && !!twitchEmbedUrl;
  const height = Math.max(300, Math.ceil((width ?? 400) * 9 / 16));
  const watchButton = (
    <Button className="w-full sm:w-auto" size="lg" onClick={() => setShowPlayer(true)}>
      <Video className="mr-2 h-4 w-4" /> {ended ? 'Watch replay' : 'Watch broadcast'}
    </Button>
  );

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
      <CardContent className="min-w-0 space-y-4">
        {isTwitch ? (
          <div ref={wrapper} data-twitch-player-wrapper className="w-full min-w-0">
            {twitchReady ? showPlayer ? (
              <iframe
                src={twitchEmbedUrl!}
                title={`${title} — Twitch ${ended ? 'replay' : 'broadcast'}`}
                width={width!}
                height={height}
                style={{ display: 'block', width: '100%', height, minHeight: 300 }}
                className="border-0"
                allow="encrypted-media; picture-in-picture"
                allowFullScreen
                referrerPolicy="strict-origin-when-cross-origin"
              />
            ) : watchButton : (
              <p role="status" className="text-sm text-muted-foreground">
                {!twitchEmbedUrl
                  ? 'The Twitch player requires a supported HTTPS browser context. Choose Open on Twitch to watch.'
                  : 'The Twitch player needs at least 400 pixels of available width and 300 pixels of height. Rotate your phone to landscape, use a wider screen, or choose Open on Twitch.'}
              </p>
            )}
          </div>
        ) : showPlayer ? (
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
        ) : watchButton}
        {externalUrl && <Button variant="outline" className="w-full sm:w-auto" asChild>
          <a href={externalUrl} target="_blank" rel="noopener noreferrer">
            <ExternalLink className="mr-2 h-4 w-4" /> Open on {providerName}
          </a>
        </Button>}
        <p className="text-sm text-muted-foreground">
          {ended
            ? `The player loads from ${providerName} when you choose Watch replay. The recording may still be processing or unavailable; ${providerName} controls playback.`
            : `The player loads from ${providerName} when you choose Watch broadcast. ${providerName} controls availability and shows whether the host is live, the stream is scheduled, or a recording is available.`}
          {` Loading the player shares browser information with ${providerName}. If playback or sign-in does not work here, choose Open on ${providerName}.`}
        </p>
        <p className="text-xs text-muted-foreground">
          Watching does not create a booking or reserve an attendee spot. Session content is
          provided by the host. <a href="/disclaimer" className="underline">View Disclaimer</a>
        </p>
      </CardContent>
    </Card>
  );
}
