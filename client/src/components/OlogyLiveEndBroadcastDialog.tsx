import { useState } from 'react';
import { hasBroadcastEnded } from '@shared/ologyLiveBroadcast';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { OlogyLiveHelpLink } from './OlogyLiveHelpLink';
import { OLOGY_LIVE_ENDED_HELP_PATH } from '@shared/ologyLiveHelp';

export interface EndBroadcastExperience {
  id: number;
  title: string;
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
  const [replayEnabled, setReplayEnabled] = useState(
    ended && (experience.broadcastReplayEnabled === true || experience.broadcastReplayEnabled === 1),
  );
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
            This updates the OlogyWood event only. End your stream on YouTube first.
            Existing bookings and payments are not changed, and the event link is kept.
          </p>
          <label className="flex items-start gap-3 rounded-lg border p-4">
            <input
              type="checkbox"
              checked={replayEnabled}
              disabled={pending}
              onChange={event => setReplayEnabled(event.target.checked)}
              className="mt-1 h-4 w-4 shrink-0"
            />
            <span>
              <span className="block font-medium">Offer a public replay</span>
              <span className="block mt-1 text-muted-foreground">
                Check that your YouTube recording is playable before enabling this.
                Processing, embedding, or sign-in restrictions can still affect viewers.
              </span>
            </span>
          </label>
          <p className="text-muted-foreground">
            {replayEnabled
              ? 'Viewers will see Ended and Watch replay. Watching does not create a booking.'
              : 'Viewers will see This broadcast has ended, with no player or booking form.'}
            {' '}Pause still hides the offering. Create a new experience for your next broadcast.
          </p>
          <OlogyLiveHelpLink href={OLOGY_LIVE_ENDED_HELP_PATH}>Ended &amp; replay guide</OlogyLiveHelpLink>
          {error && <p role="alert" className="text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={onCancel}>Cancel</Button>
          <Button disabled={pending} onClick={() => onSave(replayEnabled)}>
            {pending ? 'Saving…' : ended ? 'Save replay settings' : 'Mark ended'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
