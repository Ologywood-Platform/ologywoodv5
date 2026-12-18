# Twitch viewing in Ology Live — December 17, 2026

## Scope and publication boundary

Gary approved starting with Twitch. This enhancement adds Twitch alongside existing YouTube viewing, not native streaming, Zoom embedding, chat, account linking or recording discovery. Ology Live remains platform-wide. No platform-owned Twitch account, OAuth credentials, SDK, new dependency or database migration is needed. Creators broadcast through their own Twitch accounts.

The base Help checkpoint `270c1ec2527c9c9f0dfec832318ccfa2a7251df8` was independently confirmed live through the supported metadata POST, published `2026-12-18T00:02:46.312753783Z`. This Twitch release is a new checkpoint candidate; automatic publication remains disabled. Saving it is not publication. The owner publishes after review.

## Host and viewer behavior

A host chooses Broadcast, price 0, Twitch, and a valid HTTPS Twitch channel or stable video URL, leaves after-booking link delivery unchecked, and keeps the experience active. Public profile/Browse cards open the existing detail URL. Eligible public viewing requires no booking, account sign-in, available time slot or capacity reservation. Paid/private/small-group/after-booking links keep their existing booking access and do not become public.

Supported Twitch input is a channel such as `https://www.twitch.tv/yourchannel` or stable recording such as `https://www.twitch.tv/videos/123456789`. URL parsing reconstructs the canonical provider URL and rejects unsafe hosts/authority/paths, arbitrary iframe code, clips, collections and unsupported provider URLs. Raw platform links and recurring schedule data remain absent from public API payloads.

The Twitch iframe loads only after the viewer’s explicit watch action and disables autoplay. Its required `parent` values come from the actual HTTPS browser hostname and enclosing browser origins/referrer, never creator input or server Host headers. Only `https://player.twitch.tv` was added to the existing narrow CSP child-frame list; other providers, ancestor restrictions and middleware remain unchanged.

Twitch requires at least 400 by 300 unobscured player pixels. On a narrower container, no Twitch iframe/watch control is offered; visible guidance and Open on Twitch remain. Rotating a phone to landscape makes the watch control available if the measured area is wide enough. Returning to portrait removes the undersized player. No CSS scaling, crop, horizontal overflow or cover is used. YouTube keeps its original responsive player behavior.

## Ending and replay

Mark broadcast ended remains an owner-authorized operation under the existing schedule lock. The host ends the provider stream first; this marks OlogyWood only and does not infer live/offline status. The first end timestamp remains durable, Pause/Activate controls visibility independently, and existing bookings, payments, participant links and refunds remain unchanged. Authoritative ended-state reservation and Checkout guards remain in place.

A Twitch channel is the current channel, not a recording of an ended event. Channel replay cannot be selected; an ended channel shows no public playback even if a legacy raw replay preference is true. The host edits the existing Platform Link to a playable stable video URL and then explicitly enables replay through Replay settings. Turn replay off before converting an enabled recording to a channel.

Independent review found one stale-preference transition: a raw enabled channel flag could survive a link edit and silently publish the newly supplied VOD. The direct real-router regression reproduced two failures (boolean true and numeric 1). The fix now requires both source and merged links to support an existing replay preference, or rejects the edit with guidance to turn replay off first. The off → edit → explicit opt-in path and first timestamp remain covered. All final affected tests pass. No other confirmed defects were reported by the read-only review.

## Help

The existing nine shared Live FAQ entries retain all legacy IDs and canonical guide links. Host, public watch, booked access, ending/replay and troubleshooting guidance now explains Twitch setup, own-account versus viewer access, phone minimum size, provider restrictions, stable recording links and unchanged privacy/payment behavior. Real Help search discovers Twitch; the existing assistant reuses the same concise shared guidance. Messaging and producer guidance remain intact.

## Final validation

- Fourteen affected controlled suites: **544 passed, 27 skipped, zero failed**. Skips are existing opt-in SQL cases; SQL-engine behavior was not newly certified.
- Fresh TypeScript check passed.
- Complete production client, public SSR and server build passed.
- Existing bundle ceilings passed unchanged: shell 599666/600000 bytes, Home 49361/60000, artist dashboard 229075/240000, venue dashboard 140931/160000.
- Actual Dev Chromium: **65/65 checks passed**, zero JavaScript page errors, no write requests or real booking attempts. Widths 1280, 390, 320 and 820; phone rotation; public versus restricted/ended/VOD states; strict canonical fallback; YouTube compatibility; real Help deep links/search; no overflow.
- Enclosing-domain verification used the real native browser origin/helper modules inside an isolated frame. It is not certification of the full app’s third-party-storage/login behavior inside every Preview/browser combination.
- A real Twitch player request returned HTTP 200 and rendered TwitchDev’s OFFLINE screen at 798×449 pixels with the correct parent and autoplay=false. No active video, sign-in or player action was attempted. The real-provider observation retained browser-storage errors despite successful rendering; it is not a zero-error provider, active-stream, production or native Safari certification.
- Scoped diff checks passed. No real creator/event/profile/booking/provider/account/payment changes were performed.

The first browser attempts and their failures are preserved. The initial full-app framed attempt encountered denied third-party localStorage. The isolated native-helper fixture initially used nonexistent Vite module URLs, then used the actual URLs. A later fixture’s global consent setup ran inside foreign provider frames and generated storage errors; limiting that setup to the top document yielded the final clean 65-check UI run. These are separate records, not erased or reclassified as product success. Real-provider observations remain separate from intercepted provider-frame tests.

The final targeted real-player error-attribution observation retained two storage errors while Twitch rendered OFFLINE successfully. One recorded stack points to a script on `k.twitchcdn.net`; the other error did not supply a stack, so its exact source is unconfirmed. No application storage guard or external provider code was changed to suppress these observations. Browser/provider privacy restrictions remain documented playback limitations.

## Evidence and references

Evidence folder: `/home/ubuntu/ologywood-twitch-20261217/`. Final artifacts include `final-tests.log`, `final-typecheck.log`, `final-build.log`, `final-bundle.log`, `browser-result.json`, `browser.log`, screenshots, `actual-provider-result.json`, preserved first/intermediate observations, stale-replay before/after logs, source hashes and metadata/health responses. Browser/provider scripts are bounded verification tools, not unattended services.

Official provider requirements checked for implementation:

- https://dev.twitch.tv/docs/embed/
- https://dev.twitch.tv/docs/embed/video-and-clips/
- https://dev.twitch.tv/docs/embed/everything/

After publication, the remaining practical acceptance check is a host-controlled active Twitch broadcast with the host’s own public channel, including desktop and a supported phone landscape view. Twitch availability, sign-in/content/privacy restrictions, recording retention and browser policies remain external conditions; Open on Twitch is the fallback. Do not imply ticket-exclusive protection for a publicly available Twitch channel.
