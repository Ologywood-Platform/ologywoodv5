import { useEffect, useState } from 'react';
import { hasBroadcastEnded, parsePublicBroadcastUrl } from '@shared/ologyLiveBroadcast';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { OlogyLiveHelpLink } from './OlogyLiveHelpLink';
import { OLOGY_LIVE_ENDED_HELP_PATH } from '@shared/ologyLiveHelp';

export interface EndBroadcastExperience {
  id: number;
  title: string;
  platform?: unknown;
  platformLink?: unknown;
  broadcastEndedAt?: unknown;
  broadcastReplayEnabled?: unknown;
}

export function OlogyLiveEndBroadcastDialog({ experience, pending, error, onCancel, onSave }: {
  experience: EndBroadcastExperience;
  pending: boolean;
  error?: string;
  onCancel: () => void;
  onSave: (replayEnabled: boolean) => void;
}) {
  const ended = hasBroadcastEnded(experience);
  const isTwitch = experience.platform === 'twitch';
  const providerName = isTwitch ? 'Twitch' : 'YouTube';
  // Older callers omit provider fields and retain the existing YouTube dialog contract.
  const replaySupported = experience.platform === undefined
    || parsePublicBroadcastUrl(experience.platform, experience.platformLink)?.replaySupported === true;
  const [replayEnabled, setReplayEnabled] = useState(
    replaySupported && ended && (experience.broadcastReplayEnabled === true || experience.broadcastReplayEnabled === 1),
  );
  useEffect(() => { if (!replaySupported) setReplayEnabled(false); }, [replaySupported]);
  const offerReplay = replaySupported && replayEnabled;
  return (
    <Dialog open onOpenChange={open => { if (!open && !pending) onCancel(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{ended ? 'Replay settings' : 'Mark broadcast ended'}</DialogTitle>
          <DialogDescription>
            {ended ? 'Choose whether viewers can access a public replay of' : 'Confirm that the live session has ended for'}{' '}
            <span className="font-medium break-words">{experience.title}</span>.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 text-sm">
          <p>
            {`This updates the OlogyWood event only. End your stream on ${providerName} first. `}
            Existing bookings and payments are not changed, and the event link is kept.
          </p>
          <label className="flex items-start gap-3 rounded-lg border p-4">
            <input
              type="checkbox"
              checked={offerReplay}
              disabled={pending || !replaySupported}
              onChange={event => { if (!pending && replaySupported) setReplayEnabled(event.target.checked); }}
              className="mt-1 h-4 w-4 shrink-0"
            />
            <span>
              <span className="block font-medium">Offer a public replay</span>
              <span className="block mt-1 text-muted-foreground">
                {`Check that your ${providerName} recording is playable before enabling this. `}
                Processing, embedding, or sign-in restrictions can still affect viewers.
              </span>
            </span>
          </label>
          {!replaySupported && <p role="status" className="text-muted-foreground break-words">
            {isTwitch
              ? 'A Twitch channel link cannot replay this ended event. Use Edit to change the platform link to a playable stable video URL such as https://www.twitch.tv/videos/123456789, save it, then open Replay settings and explicitly enable replay.'
              : 'Replay requires a supported playable recording link. Use Edit to update the platform link, save it, then open Replay settings.'}
          </p>}
          <p className="text-muted-foreground">
            {offerReplay
              ? 'Viewers will see Ended and Watch replay. Watching does not create a booking.'
              : 'Viewers will see This broadcast has ended, with no player or booking form.'}
            {' '}Pause still hides the offering. Create a new experience for your next broadcast.
          </p>
          <OlogyLiveHelpLink href={OLOGY_LIVE_ENDED_HELP_PATH}>Ended &amp; replay guide</OlogyLiveHelpLink>
          {error && <p role="alert" className="text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={onCancel}>Cancel</Button>
          <Button disabled={pending} onClick={() => { if (!pending) onSave(offerReplay); }}>
            {pending ? 'Saving…' : ended ? 'Save replay settings' : 'Mark ended'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
