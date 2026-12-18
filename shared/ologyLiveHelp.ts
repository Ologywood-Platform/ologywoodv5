export const OLOGY_LIVE_HELP_PATH = '/help?article=ology-live-2';
export const OLOGY_LIVE_WATCH_HELP_PATH = '/help?article=ology-live-watch';
export const OLOGY_LIVE_ENDED_HELP_PATH = '/help?article=ology-live-ended-replay';
export const OLOGY_LIVE_BOOKED_HELP_PATH = '/help?article=ology-live-3';
export const OLOGY_LIVE_TROUBLESHOOTING_HELP_PATH = '/help?article=ology-live-troubleshooting';

export type OlogyLiveHelpPath = typeof OLOGY_LIVE_HELP_PATH
  | typeof OLOGY_LIVE_WATCH_HELP_PATH
  | typeof OLOGY_LIVE_ENDED_HELP_PATH
  | typeof OLOGY_LIVE_BOOKED_HELP_PATH
  | typeof OLOGY_LIVE_TROUBLESHOOTING_HELP_PATH;

// Preserve the six legacy FAQ IDs so existing Help deep links remain useful.
export const ologyLiveHelpArticles = [
  {
    id: 'ology-live-1',
    category: 'Ology Live',
    question: 'What is Ology Live, and who can use it?',
    answer: 'Ology Live is OlogyWood’s platform-wide virtual experience feature, not an athlete-only service. Creators with existing talent access can manage experiences, and viewers can browse experiences from different creator categories. Experiences can use private 1-on-1, small-group or broadcast formats. Some require a booking and payment; eligible active, free public YouTube or Twitch broadcasts can be watched without booking. OlogyWood lists the experience and manages its existing access controls; the host’s chosen provider controls the stream and playback. This is embedded provider viewing, not native camera or microphone broadcasting. Using Ology Live does not grant new account permissions, content rights or financial entitlements.',
  },
  {
    id: 'ology-live-2',
    category: 'Ology Live',
    question: 'How do I create and manage an Ology Live experience as a host?',
    answer: 'Open the Ology Live dashboard at /ology-live/dashboard and choose New Experience. Fill in the title, description, category, duration, price, Session Type, platform and other relevant fields, then choose Create Experience. My Experiences provides Edit, Pause and Activate controls. To offer free public watching, choose Broadcast, set Price per Person to 0, and select YouTube Live with a valid HTTPS YouTube video link, or Twitch with a channel link such as https://www.twitch.tv/yourchannel. Twitch also supports a stable recording link such as https://www.twitch.tv/videos/123456789. Clips, collections and pasted iframe code are not supported here. Leave “I’ll send the link after booking is confirmed” unchecked. The experience must be active for public viewing. Viewers choose Watch broadcast on its detail page without booking, reserving capacity or needing available time slots. You need your own Twitch account to broadcast on Twitch; OlogyWood does not need a separate Twitch account or stream key to embed a public channel. Selecting the platform does not start the stream or verify playback. Twitch requires a player area at least 400 by 300 pixels; narrow-phone viewers can rotate to landscape or choose Open on Twitch. Private, paid and after-booking access remain separate, and a publicly available Twitch channel is not ticket-exclusive. Use Mark broadcast ended when your eligible broadcast finishes, and Replay settings after ending. A Twitch channel link cannot replay that specific ended event: edit its Platform Link to a playable stable video URL before explicitly enabling replay. Pause hides the offering and is not the same as ending. The Hosting guide opens in a new tab without submitting or saving your current form.',
  },
  {
    id: 'ology-live-3',
    category: 'Ology Live',
    question: 'How do I book an experience and access my booked session?',
    answer: 'For an experience that requires booking, open its detail page, select an available time slot, add optional notes, and use Book Free Session or Book & Pay as shown. Paid bookings use the existing checkout and confirmation process; starting checkout alone does not confirm payment or session access. Sign in to the account that made the booking and open My Sessions at /ology-live/my-sessions to review Upcoming, Past or All Sessions and the booking status. Join Session appears only for a confirmed session with a stored join link, and becomes usable according to the existing session countdown. If the link is missing, check your booking status and contact the host; do not assume an email or invitation was sent. Private, paid, small-group and after-booking links are not public watch links. An eligible free public YouTube or Twitch broadcast instead offers Watch broadcast without any booking or available slot. Ended broadcasts cannot accept new bookings; existing booking records and booked-participant access remain separate.',
  },
  {
    id: 'ology-live-4',
    category: 'Ology Live',
    question: 'How does Submit a Question work for my booked session?',
    answer: 'In My Live Sessions, pending or confirmed booking cards provide Submit a Question. Open the panel, enter a question, and choose Submit. The implemented limit is five questions per booking, with each question between 5 and 500 characters. You must be signed in as the booked fan; cancelled bookings cannot accept questions. The panel shows submitted questions and their Pending or Answered status, and lets you delete a pending question. The host can mark a question answered, but submission does not guarantee a live response. This is a booked-session feature, not a requirement for watching a free public YouTube or Twitch broadcast. Twitch chat is not added by this integration. Opening a help guide does not submit a question.',
  },
  {
    id: 'ology-live-5',
    category: 'Ology Live',
    question: 'Where can I review Ology Live earnings?',
    answer: 'Open Ology Live Earnings at /ology-live/earnings to review the existing earnings summary and monthly chart. Hosts set the experience price in their creation or editing form, including 0 for a free experience. Listed prices are not a promise of bookings, revenue or payout. Watching a free public broadcast does not create a paid booking. Marking a broadcast ended or changing its replay preference does not change existing bookings, payments, refunds or payment evidence. These help guides do not change fees, payment rules, permissions or content rights.',
  },
  {
    id: 'ology-live-6',
    category: 'Ology Live',
    question: 'What experience categories and platforms can hosts choose?',
    answer: 'The host creation form offers Gaming, Music / Listening Party, Fitness / Workout, Q&A / AMA, Workshop / Tutorial, Photography, Film / Content Review, Creative Session, Brand Building and Other. Its platform choices include Twitch, Discord, Zoom, FaceTime, Google Meet, YouTube Live and Other. Categories describe the experience; they do not restrict Ology Live to athletes or grant professional permissions. The embedded public player supports eligible active, free public YouTube broadcasts with a valid HTTPS video link and Twitch broadcasts with a valid HTTPS channel or stable video link, both without an after-booking link requirement. Other providers and restricted formats keep their existing booked-session access; selecting Zoom does not add a Zoom meeting player. Selecting a platform does not create a meeting, start a stream or guarantee provider availability. No Twitch chat, account linking, native streaming or automatic recording discovery is added.',
  },
  {
    id: 'ology-live-watch',
    category: 'Ology Live',
    question: 'How do I watch a free public YouTube or Twitch broadcast without booking?',
    answer: 'Open the experience from Ology Live Browse or the host’s profile. An active, free public YouTube broadcast with a valid HTTPS video link and no after-booking link requirement offers Watch broadcast on the detail page. Eligible Twitch broadcasts work the same way with a valid HTTPS channel or stable video link. Choose Watch broadcast to load the player, then use YouTube’s player controls or Twitch’s controls to play; autoplay is not enabled. Watching does not create a booking, reserve an attendee spot or require any available time slot. The public watch page does not require an OlogyWood booking or sign-in, but YouTube may require sign-in or restrict playback, and Twitch controls its own availability and restrictions. Choose Open on YouTube or Open on Twitch if embedded playback or sign-in does not work. Twitch requires an unobscured player area at least 400 by 300 pixels. If the available area is narrower, no Twitch iframe is loaded: rotate your phone to landscape or choose Open on Twitch. Public Twitch viewing does not require OlogyWood to have a Twitch account; Twitch may require login for account actions or restricted content. Active means the offering is visible on OlogyWood; it does not certify that the host is currently live. A Twitch channel displays its current stream, not an automatically saved recording of this event. Private, paid, small-group, after-booking and unsupported-provider experiences do not gain public playback through this guide. For an ended event, Watch replay appears only when the host opted in and the public link remains eligible; Twitch replay requires a stable video URL, not a channel URL. Otherwise the page shows This broadcast has ended.',
  },
  {
    id: 'ology-live-ended-replay',
    category: 'Ology Live',
    question: 'How do Mark broadcast ended, Pause and public replay work?',
    answer: 'For your eligible free public YouTube broadcast, end the stream on YouTube first; for Twitch, end it on Twitch first. In the Ology Live dashboard, choose Mark broadcast ended on the experience card. In the dialog, Offer a public replay is off by default. Check that the YouTube recording is actually playable before selecting it, then choose Mark ended. For Twitch, a channel URL shows the current channel rather than that event’s recording, so its replay option is disabled. Use Edit to replace Platform Link with a playable stable URL such as https://www.twitch.tv/videos/123456789, save it, then open Replay settings and opt in. Turn replay off before changing an enabled recording link back to a channel. This updates the OlogyWood event only: it does not stop YouTube or Twitch, automatically detect the stream’s status or verify a replay. Processing, embedding and sign-in restrictions can still prevent playback, and Twitch recordings can expire or be removed. An active ended event keeps its existing public experience link and shows Ended. With eligible replay enabled, viewers choose Watch replay to load the player or Open on YouTube/Open on Twitch as a fallback; watching creates no booking. Without public replay, the page shows This broadcast has ended with no player, playback link, booking form or available-slot query. Use Replay settings and Save replay settings to change the opt-in later. Pause still hides the offering; ending does not pause it. Pause, Activate, editing and replay changes do not reset the first end marker. Create a new experience for your next broadcast. Ending prevents new reservations and checkout, but keeps existing bookings, payments, payment evidence, refunds, booked-participant links and provider settings unchanged.',
  },
  {
    id: 'ology-live-troubleshooting',
    category: 'Ology Live',
    question: 'Why is the public player or replay missing or not playing?',
    answer: 'On an eligible public broadcast page, choose Watch broadcast or Watch replay first: the provider player loads only after that click, with autoplay disabled. Use the player’s controls to start playback. If it fails, choose Open on YouTube or Open on Twitch to check provider status and complete any required provider sign-in. Twitch needs HTTPS, the correct embedding domains and an unobscured player at least 400 by 300 pixels. On a narrow phone, rotate to landscape or use Open on Twitch; OlogyWood intentionally does not shrink or crop the player. Privacy/ad blockers, embedding or account restrictions and provider availability can still affect playback. A scheduled stream may not have started, a recording may still be processing, or a Twitch recording may have expired or been removed. A saved link or Replay enabled badge is not a playback guarantee. Hosts should check the actual playable recording before enabling replay. If no public player is offered, confirm the experience is active, free, Broadcast, on YouTube Live or Twitch, has a supported valid HTTPS link and does not require the link after booking. An ended broadcast without eligible opted-in replay intentionally shows This broadcast has ended and no public playback or booking controls. A Twitch channel URL never becomes a recording just because replay was selected; the host must supply a stable video URL. Do not book just to repair eligible free public watching. Private or paid access stays with your booked session in My Sessions; for missing booked access, check the confirmation status and contact the host. If the OlogyWood page still fails, reload it and report the experience URL and visible error through Contact Us without sharing private join links, stream keys or payment details.',
  },
];

export const OLOGY_LIVE_SUPPORT_GUIDANCE = 'Ology Live is platform-wide. Host: /ology-live/dashboard → New Experience. Active free public YouTube/Twitch Broadcast + supported HTTPS link + no after-booking requirement: Watch broadcast loads the player; use its controls or Open on YouTube/Open on Twitch. No booking or slots needed; paid/private access stays in My Sessions. Twitch needs a 400×300 player area: narrow phones rotate to landscape or open Twitch. End the provider stream first → Mark broadcast ended; OlogyWood only, not automatic detection. Pause hides it. Replay is opt-in/off by default; verify recording first. Twitch needs a stable /videos/<id> link, never a channel replay. Ended without eligible replay has no player/new bookings. Playback is not guaranteed; event link, bookings and payments remain. Create a new experience next time. Guides: /help?article=ology-live-2, /help?article=ology-live-watch, /help?article=ology-live-ended-replay';
