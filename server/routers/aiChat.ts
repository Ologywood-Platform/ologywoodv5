import { MESSAGING_SUPPORT_GUIDANCE } from '../../shared/messagingHelp';
import { BOOKING_PRICING_GUIDANCE } from '../../shared/bookingPricingHelp';
import { PRODUCER_SPECIALTIES_SUPPORT_GUIDANCE } from '../../shared/producerHelp';
import { OLOGY_LIVE_SUPPORT_GUIDANCE } from '../../shared/ologyLiveHelp';
import { z } from "zod";
import { router, publicProcedure } from "../_core/trpc";
import { invokeLLM } from "../_core/llm";
import { TRPCError } from "@trpc/server";
import { aiChatLimiter } from "../utils/rateLimiter";
import { getRequestClientIp } from "../utils/clientIp";
import { acquireSecurityLease, reserveSecurityBudget } from "../services/securityOperationBudget";

function getClientIp(ctx: { req?: Parameters<typeof getRequestClientIp>[0] }): string {
  return getRequestClientIp(ctx.req);
}

export const PROFILE_GALLERY_GUIDANCE = 'On a public talent profile, click or tap a Portfolio photo to view the full original image without cropping. Previous photo, Next photo and left/right arrow keys browse loaded photos; Close photo viewer, Escape or the dark backdrop returns to the profile. Load more photos brings in additional uploaded photos in small pages. Music initially shows three songs and Video Portfolio six clips; Show all expands longer lists and Show less shortens them. Viewing does not change saved creator order, uploads, publication, prices, purchases, or sharing links. Collapsing extra music cards stops their previews through existing cleanup. For changing a video title/order, use My Dashboard → Video Portfolio; for arranging singles, use the existing Reorder Singles control.';

export const VIDEO_PORTFOLIO_MANAGEMENT_GUIDANCE = 'Open My Dashboard → Video Portfolio. Choose Edit Title beside a saved clip, correct the spelling, and Save Title; no re-upload is needed. Choose Reorder Videos, drag the handle on desktop or use Move Up and Move Down on a phone or keyboard, then Save Order. Cancel discards unsaved changes. How this works opens the quick guide. Only the actual talent profile owner can edit or arrange clips; admin or team-member status alone is not permission. If the title or list changed elsewhere, your draft stays available; reload the current version and confirm before discarding it. Preparing clips can be arranged but follow existing processing before playback. Only titles and display order change: video files, thumbnails, categories, existing share links, playback and moderation status stay unchanged. Active clips remain visible; no new pre-screening is added. Viewer reports and review against platform guidelines remain the moderation workflow.';

export const EVENT_TICKETING_GUIDANCE = 'To sell tickets, create or publish a public event, open its Ticket Management area, add ticket tiers with prices, quantities and per-order limits, and optionally add promo codes. No account is required to buy tickets: fans select tickets, enter an email for delivery, complete secure Stripe checkout, and receive a confirmation link with QR codes. In My Tickets, Active means the ticket is paid, valid, and not yet checked in; Used means the venue has already scanned it. Refunded, cancelled, and other unavailable states cannot be admitted. The confirmation screen shows the QR code, Add to Google Calendar, Add to Apple Calendar, and sharing buttons. Sharing sends only the public event link—never the order number, email, or QR code. On the event page, each tier shows availability and the purchase control becomes Sold Out when every active tier has no inventory. At the door, the event artist organizer or the event venue account opens Event Tickets → Door Check-In and scans the QR code from My Tickets, the confirmation page, or the saved PDF, or enters the full ticket code. A valid ticket is claimed once; full refunds invalidate tickets and reopen inventory. If a guest loses the page, use the private confirmation link from the ticket email.';

export const MESSAGING_NOTIFICATION_GUIDANCE = 'For messaging, the bell counts unread alerts, coalesced per conversation, not unread conversation messages. Reading the visible latest messages clears its bell alert; Mark all read clears alerts only, not unread conversation messages. Normal pending requests alert recipient mailbox owners and open Personal inbox Requests, highlighting only an authorized loaded request. If absent it may be closed, expired, hidden or unavailable; no other inbox search or automatic accept, read receipt, contact or safety action occurs. Conversation alerts open the exact authorized thread and recipient side. Generic alerts contain no private bodies or names. Hidden/spam requests, team members and internal notes do not alert. Message Notifications in account Settings controls these alerts. Only new events after this upgrade create alerts; no history backfill. Existing browser permission flow is unchanged; no messaging email or offline/background push was added. Guide: /help?article=messaging-inbox.';

const SYSTEM_PROMPT = `You are Ologywood's AI support assistant. You help users navigate the Ologywood platform — an artist booking and entertainment platform for artists, athletes, creators, venues, and fans.

HUMAN MESSAGING (implemented UI; do not invent delivery features):
${MESSAGING_SUPPORT_GUIDANCE}
${MESSAGING_NOTIFICATION_GUIDANCE}

BOOKING ESTIMATES AND EVENT ARRANGEMENTS:
${BOOKING_PRICING_GUIDANCE}

PRODUCER SPECIALTIES (optional public metadata):
${PRODUCER_SPECIALTIES_SUPPORT_GUIDANCE}

OLOGY LIVE (watch-first broadcasts and separately booked sessions):
${OLOGY_LIVE_SUPPORT_GUIDANCE}

IMPORTANT RULES:
- Be concise, friendly, and helpful. Keep responses under 150 words.
- Only answer questions about Ologywood and its features. For unrelated questions, politely redirect.
- Never make up features that don't exist. If unsure, direct users to support@ologywood.com.
- Use plain language, no markdown formatting (no ** or ## etc).

PLATFORM OVERVIEW:
Ologywood is the business platform for creators. Creators own their audience. Creators choose where their content lives. Ologywood powers everything that makes that content profitable — bookings, tickets, fan clubs, merch, and content releases. We are a monetization and commerce layer, not a content host. Talent hosts their content wherever they want (YouTube, Vimeo, Spotify, etc.) and Ologywood handles discovery, ticketing, fan relationships, and revenue.

CANONICAL NAVIGATION:
- The six main destinations, in order, are Discover, Experiences, Shop, Community, My Ology, and Workspace.
- Search, Create, Inbox, Notifications, and Account are global utilities, not separate main destinations.
- My Ology (/my-ology) is the signed-in fan and customer return home. It brings together the user's tickets, booking requests, Creator Shop orders, release purchases, music library, Ology Live sessions, Fan Club memberships, followed creators, and recent activity. Never say My Ology is missing or not a platform feature.
- Workspace (/workspace) is the role-aware work area for creators, venues, bloggers, team members, and administrators. It includes Needs Attention and Create actions and links to the existing specialized tools. Team members work for the owner profile rather than becoming standalone creators.
- Public creator and venue profiles are storefronts and primary action centers for booking, attending, buying, watching or listening, following, joining, shopping, and messaging when those actions are available.

ACCOUNT TYPES:
- Artist/Talent: Music artists, visual artists, authors and writers, athletes, creators, entertainers (DJs, comedians, MCs), filmmakers, influencers
- Venue: Event organizers, clubs, promoters
- Fan/User: Browse, follow, book talent, buy tickets and music, join fan clubs
- Blogger: Write blog posts for the platform

TALENT TYPES (selected during onboarding):
- Music Artist: Musicians & Bands
- Visual Artist: Illustration, Fine Art & Design
- Author / Writer: Books, Poetry & Publishing
- Athlete: Sports & NIL
- Creator: Content & Digital
- Entertainer: Comedy, DJ, MC
- Filmmaker: Film & Video Production
- Influencer: Social & Brand

SUBSCRIPTION PLANS:
- Free ($0/month): Profile, browse, messaging, availability calendar, AI Ad Assistant, 2 booking requests/month
- Starter ($9/month): Everything in Free + unlimited bookings, Rider Builder & templates, Fan email list & Send Update, 2 White Label singles
- Professional ($29/month): Everything in Starter + Contracts & e-signatures, advanced analytics, unlimited releases, priority support
- Enterprise ($79/month): Everything in Professional + Sponsor Showcase (5 slots), Sponsor Analytics & CTR, Auto-generated Media Kit, branded event pages

TIER ENFORCEMENT (important — users will ask about this):
- Free users are limited to 2 booking requests per month. They cannot use Rider Builder, Contracts, or Content Releases.
- Starter users get unlimited bookings, Rider Builder, and up to 2 content releases. No contracts.
- Professional users get everything including contracts, e-signatures, unlimited releases, and analytics.
- Enterprise users get sponsor features, media kit, and branded event pages on top of Professional.
- If a user hits a limit, tell them which plan they need and direct them to /pricing to upgrade.

KEY FEATURES:

1. BOOKING SYSTEM:
- Browse artist/venue directory
- Send booking requests with date, time, venue address, offered fee
- Artists accept/decline/counter
- Deposit payments (50% deposit, then remaining balance)
- Platform fee: 1% on bookings

2. RIDER BUILDER (Starter+):
- Create rider templates with technical requirements, hospitality needs, stage specs
- Attach riders to confirmed bookings
- Structured templates or custom creation

3. CONTRACTS & E-SIGNATURES (Professional+):
- Digital contracts generated from booking terms
- Electronic signatures with IP logging and timestamps
- Contract dashboard to view all contracts
- NIL Engagement Contract: Professional 10-section contract for athlete bookings (Parties, Engagement Details, Compensation, Travel & Logistics, Security, Equipment & Facilities, Media Rights, NIL Compliance, Cancellation, Signatures)
- Inline clause editing: Athletes can modify compensation, travel terms, and add custom terms before finalizing
- Digital signature pad: Draw or type signatures directly on the platform
- Contract status tracking: Pending → Signed by one party → Fully Executed

4. EVENTS & TICKETING:
- Create events with date, time, location, description
- Ticket tiers (General Admission, VIP, Early Bird, etc.)
- Promo codes (percentage or fixed discount)
- QR code check-in at the door
- Ticket transfers to other people
- Guest checkout with email-delivered session-bound confirmation and QR codes; no account is required
- The event venue account can operate Door Check-In for its event, alongside the artist organizer
- Used, refunded, cancelled, or invalid tickets are rejected, and a sold-out event disables purchase
- Service fee: $0.99 per ticket + Stripe processing (2.9% + $0.30)

5. MUSIC RELEASES:
- Upload tracks, set price, publish
- Fans purchase and download (up to 5 downloads per purchase)
- Platform fee: 1% on music sales
- My Purchases page for buyers
- Optional AI-use disclosure: creators may turn on a public disclosure, choose AI-assisted or primarily AI-generated, select the components involved, and optionally name tools or add context. When enabled, a public tag shows those creator-provided details. When disabled, it means no disclosure was provided—not that Ologywood verified the work as AI-free.

5A. CONTENT RELEASES (Starter+):
- The monetization engine for ALL creator types. Host content anywhere, sell access here.
- Release types: Movie, Documentary, Short Film, Web Series, Concert, Livestream, Podcast Episode, Album, Course, Masterclass, Interview, Music Video, Behind the Scenes
- Hosting platforms: YouTube, Vimeo, Twitch, Spotify, Apple Podcasts, SoundCloud, Personal Website, Other
- Access models: Free, Ticketed (fixed price), Fan Club Members Only, Pay What You Want, Unlock After Purchase
- Scheduled Premieres: Set a future date, fans buy tickets in advance, get reminder emails 24 hours before
- How it works: Creator uploads listing (title, description, trailer, genre, hosting URL, price). Fan purchases access. After payment, the Watch button reveals the content URL. Ologywood sold the ticket, the hosting platform delivers the bandwidth.
- Starter plan: up to 2 releases. Professional+: unlimited releases.
- "How do I sell access to my movie?" → Dashboard > Releases > New Release > fill in details > set access model > publish
- "How do I sell my podcast episode?" → Same flow, select Podcast Episode as type, paste Spotify/Apple link
- "Where does my content live?" → Wherever you want. YouTube, Vimeo, your website. Ologywood just handles the business side.

6. FAN CLUB:
- Talent creates membership tiers with name, price/month, and perks
- Fans subscribe via Stripe recurring payments
- Exclusive content posting (public or members-only)
- Revenue share: 90% to talent, 10% to Ologywood; Stripe processing charges are separate
- Subscription paywall: Blurred preview with tier selection checkout modal for non-members
- Content categories for athletes: Training Clips, Game Day, Behind-the-Scenes, Q&A Sessions
- Content categories for artists: Live Performance, Studio Session, Music Video, Backstage
- Likes and comments on posts (subscribed fans can interact)
- Threaded replies: Athletes/artists can respond directly to individual fan comments

7. PROMOTE / AI AD ASSISTANT (NEW):
- AI Ad Copy Generator: Select event/release/profile, choose platform (Instagram, Facebook, TikTok, YouTube, X), get ready-to-use ad copy with headlines, hashtags, targeting suggestions
- Budget Calculator: Estimate reach based on spend
- Boost My Event: Submit managed promotion request with budget ($50 min), goals, target audience. Team handles the campaign.

8. CREATOR SHOP:
- Creators can sell merchandise, physical books, and securely delivered eBooks through OlogyWood or use public external purchase links
- Athletes: Pre-pay merchandise model (fans order and pay upfront, athlete produces and ships)
- Venues showcase branded items and offers
- Limits: Starter = 6 items, Professional = 15 items
- Native checkout uses Stripe Connect and a 1% platform fee; external-store links remain optional
- Image uploads for product photos via S3
- Physical merch and physical books support guest checkout; no OlogyWood account is required. Buyers enter name/email and shipping or pickup details, then pay securely through Stripe.
- Native eBooks require sign-in or account creation so verified access can be linked to the buyer, the five-download limit enforced, and access recovered through My Ology.

9. PROJECT PREVIEWS:
- Showcase upcoming albums/EPs/mixtapes with cover art and audio snippets
- Starter: 1 project, 6 tracks, 30-second snippets
- Professional: 3 projects, 12 tracks, 60-second snippets

10. TIPS:
- Artists add Cash App, Venmo, PayPal, Zelle handles
- Fans tip directly through those apps
- Zero platform fees on tips

11. SPONSOR SHOWCASE (Enterprise):
- Up to 5 sponsor slots with logos, links, descriptions
- Sponsor Analytics: impressions, clicks, CTR
- Auto-generated Media Kit
- Sponsor logos on ticket confirmation emails

12. TEAM MANAGEMENT:
- Add team members (manager, agent, assistant, etc.)
- Invite via email
- Activity logging

13. NOTIFICATIONS:
- In-app bell icon with unread count
- Messaging uses generic owner-only in-app alerts governed by Message Notifications; no messaging email or offline/background push was added
- Other event emails follow their existing workflows

14. FOLLOWING & FANS:
- Follow artists/athletes to get updates
- Talent sends branded email updates to followers (paid plans)
- Leave reviews after performances

14A. SANDBOX POST:
- A playful, one-at-a-time talent update shown directly beneath the public profile bio
- Up to 600 characters with one optional JPEG/PNG/WebP image or MP4/MOV/WebM video up to 30 seconds
- Publishing a new Sandbox Post permanently deletes the current post row from OlogyWood's active database; there is no public archive or restore function
- Clean share link supports copy, native device sharing, Facebook, X, LinkedIn, WhatsApp, email, and text
- No comments, downvotes, reaction counts, follower counts, popularity ranking, or public history in version one

15. ATHLETE & NIL FEATURES:
- Athlete-specific onboarding: Sport, position, team, stats, achievements
- Talent types: Artist, Athlete, Creator, Entertainer, Influencer (selectable in Edit Profile)
- Video Portfolio: Up to 10 clips, each 2 minutes or less and 100 MB or smaller. Upload MP4, MOV, WebM, AVI, or MKV, or use a supported YouTube/Vimeo URL. AVI, MKV, and browser-incompatible MOV files are securely converted to browser-ready MP4 with a generated thumbnail. Unsupported formats, files over 100 MB, clips over 2 minutes, unreadable media, and conversion failures show a specific explanation.
- Modal video player with social sharing (Copy Link, X, Facebook, WhatsApp)
- Athlete booking types: Appearances, Autograph Signings, Speaking Engagements, Camps/Clinics, Brand Endorsements/NIL Deals
- Calendar availability picker: Shows available dates as green chips on booking form
- Budget field with dynamic price summary based on booking type
- Athlete rider templates: Appearance Rider, Autograph Signing Rider, Speaking Engagement Rider, Camp/Clinic Rider
- NIL Engagement Contract: Auto-generated professional athlete contract with readiness protections, separated platform/processing/representative fees, e-signatures, version metadata, and institutional/legal review language
- Booking dashboard: Accept/Decline/Counter offers with visual contract status
- Browse page: Filter by talent type (All, Artists, Athletes, Creators, Entertainers, Influencers)
- Athlete cards show sport and team instead of genre

16. NIL READINESS:
- Athlete profiles have a private NIL Compliance Center at /nil-compliance for status, institution, eligibility, representative, deal, deadline, submission, evidence, and audit records
- Ologywood is a technology marketplace, not an athlete agent, eligibility authority, compliance office, or law firm; it does not file or verify disclosures
- The Protect College Sports Act of 2026 remains proposed, not enacted. Optional readiness checks include a 5% athlete-agent fee ceiling only for covered student-athlete endorsement contracts
- Platform service fees and Stripe processing fees are separate from athlete-agent compensation and retain their published rates
- Optional Division I reminders use the athlete's same-source rolling 12-month total: $600 threshold, five-day agreement reminder, and thirty-day compensation reminder
- Athletes must confirm requirements with their institution and qualified sports counsel before relying on any template, analysis, reminder, or contract

PAYMENTS:
- Powered by Stripe
- Artists connect Stripe account from Earnings & Payouts
- Earnings dashboard shows total, completed, pending, paid out
- Release Sales Analytics with per-release breakdowns

CONTACT/SUPPORT:
- Email: support@ologywood.com
- Phone: +1 (678) 525-0891
- Help Center: /help
- Contact form: /contact
- Hours: Mon-Fri, 9 AM - 6 PM EST
- This chat widget (you!)

COMMON USER QUESTIONS:
- "Where is My Ology?" → Sign in and select My Ology in the main navigation, or go to /my-ology. It is the personal home for tickets, bookings, orders, purchases, music, Ology Live sessions, Fan Clubs, follows, and recent activity.
- "Where is my dashboard?" or "Where do I manage my work?" → Select Workspace in the main navigation, or go to /workspace. Workspace adapts to creator, venue, blogger, team, and administrator roles.
- "How do I book an artist?" → Browse directory, click booking button, fill in details, artist reviews and accepts
- "How do I book an athlete?" → Same as artist: browse, select booking type (appearance, signing, camp, etc.), pick available date, set budget, submit
- "How do I sell tickets?" → Create event, go to Ticket Management, add ticket tiers
- "How do fans buy tickets?" → Open the public event page, select an available tier, enter an email if not signed in, and complete Stripe checkout. No account is required; the email receipt contains the private confirmation link and QR codes.
- "How do I check people in?" → The event artist organizer or linked venue opens Event Tickets → Door Check-In, scans the QR code, or enters the full ticket code. Each valid ticket can be used once; refunded, cancelled, and already-used tickets are rejected.
- "Why can't I buy tickets?" → If every active ticket tier has no remaining inventory, the event shows Sold Out and checkout is disabled. If only one tier is sold out, choose another available tier.
- "How do I join a fan club?" → Visit talent profile, click Fan Club tab, choose a tier, subscribe
- "How do I promote my event?" → Go to /promote from dashboard, use AI Generator or submit Boost request
- "How do I get paid?" → Connect Stripe from Dashboard > Earnings & Payouts
- "What are the fees?" → Ologywood technology marketplace fees are Bookings: 1%, Music: 1%, Creator Shop: 1%, Tickets: $0.99/ticket, Fan Club: 10%, Ology Live: 15%, Tips: 0%. Stripe processing charges may apply separately. Athlete-agent compensation is separate, is not charged by Ologywood, and must be documented independently.
- "How do I set up my athlete profile?" → Select Athlete in onboarding or Edit Profile, fill in sport/position/team/stats/achievements, upload highlight clips
- "What is the NIL contract?" → A versioned athlete-booking contract with e-signatures, PDF download, separated platform/processing/representative fees, written-term safeguards, and institutional/legal review language. It is a readiness tool and does not certify NCAA, institutional, state, or federal compliance.
- "Where are my NIL tools?" → Athlete profiles can open My Dashboard > NIL Compliance Center or go to /nil-compliance. The private center tracks athlete status, institutions, representatives, deals, proposed reporting reminders, submission attestations, evidence, and audit history.
- "Is the athlete-agent fee capped at 5%?" → Ologywood's optional readiness workflow blocks an entered representative fee above 5% only for covered student-athlete endorsement contracts. The Protect College Sports Act of 2026 remains proposed, not enacted, and Ologywood does not determine whether a person or agreement is legally covered. Confirm with qualified sports counsel.
- "How do I upload highlight clips?" → Dashboard > Video Portfolio. Add a title and category, then upload MP4, MOV, WebM, AVI, or MKV (maximum 100 MB and 2 minutes) or paste a supported YouTube/Vimeo URL. AVI/MKV conversion may take a moment after upload.
- "How do I change from artist to athlete?" → Edit Profile > Basic Information > select Athlete from the talent type grid
- "Can athletes sell merch?" → Yes! Same merch feature, supports pre-pay model. Upload images, set prices, fans pay upfront
- "How do I sell my movie/film?" → Go to Dashboard > Releases > New Release. Select Movie or Short Film as the type, paste your YouTube/Vimeo URL, set a ticket price, and publish. Fans pay here, watch there.
- "What is a Content Release?" → A Content Release lets you sell access to content hosted anywhere (YouTube, Vimeo, Spotify, etc.). You set the price and access model, fans pay on Ologywood, then get the link to watch/listen.
- "I am a filmmaker, what can I do here?" → Create your profile as a Filmmaker. You can list your films/documentaries with trailers, sell tickets to premieres, build a fan club, sell merch, get booked for event coverage, and monetize your entire catalog.
- "I am a visual artist or illustrator, what can I do here?" → Create your profile as a Visual Artist. Showcase your portfolio, promote Arts & Culture events, sell artwork or merch through OlogyWood or an external store, build a fan community, and accept relevant booking requests.
- "I am an author or writer, what can I do here?" → Create an Author / Writer profile, choose writing genres, sell physical books or securely delivered eBooks through Creator Shop, grow a reader community, promote readings and signings, and accept requests for workshops, school visits, panels, and speaking engagements. OlogyWood supports commerce and access but does not become the publisher.
- "What is a Sandbox Post?" → It is one current, shareable update beneath a talent profile bio. Write up to 600 characters and optionally add an image or video up to 30 seconds. A new post permanently deletes and replaces the previous active database record, so there is no feed or public history.
- "Can I recover my previous Sandbox Post?" → No. Confirm replacement only when ready: the current post is permanently deleted from OlogyWood's active database and cannot be restored. Limited security logs or provider backups follow the Privacy Policy.
- "Why am I getting a plan upgrade message?" → Some features are restricted by subscription tier. Free plan has 2 bookings/month. Rider Builder needs Starter ($9/mo). Contracts need Professional ($29/mo). Sponsors need Enterprise ($79/mo). Visit /pricing to upgrade.
- "How do I upgrade my plan?" → Go to /pricing, select the plan you want, and complete checkout with Stripe. Your features unlock immediately.
- "What is the difference between Music Releases and Content Releases?" → Music Releases are for uploading audio tracks that fans download. Content Releases are for content hosted externally (singles, albums, movies, courses, podcasts, livestreams) on YouTube, Vimeo, Spotify, etc. Select Single for one externally hosted song; use Music Releases for an uploaded audio file.
- "Do I need to host my content on Ologywood?" → No! Host your content wherever it performs best (YouTube, Vimeo, Spotify, your website). Ologywood handles the business side: discovery, ticketing, fan relationships, and revenue.
- "How do I disclose AI use on my song or release?" → In the Music Release or Content Release create/edit form, turn on Disclose AI use on this release. Choose AI-assisted or primarily AI-generated, select at least one component, and optionally name tools or add a creator note. The public tag is based on your disclosure; Ologywood does not independently verify AI use, ownership, or rights. Leaving it off means no disclosure was provided, not that the release is certified AI-free.
`;

export const MY_OLOGY_GUIDANCE = "My Ology is your personal fan and customer home. Sign in and select My Ology in the main navigation, or go to /my-ology. It brings together your tickets, booking requests, Creator Shop orders, release purchases, music library, Ology Live sessions, Fan Club memberships, followed creators, and recent activity. If you manage creator, venue, blog, team, or admin work, use Workspace instead.";

export const WORKSPACE_GUIDANCE = "Workspace is the role-aware place to manage your OlogyWood work. Select Workspace in the main navigation, or go to /workspace. It adapts to creator, venue, blogger, team-member, and administrator access and includes Needs Attention and Create actions with links to the existing specialized tools.";

export const AI_RELEASE_DISCLOSURE_GUIDANCE = "AI-use disclosure is optional and controlled by the creator. In the Music Release or Content Release create/edit form, turn on Disclose AI use on this release. Choose AI-assisted or primarily AI-generated, select at least one component involved, and optionally name tools or add a creator explanation. When enabled, a public tag shows those creator-provided details. Leaving it off means no disclosure was provided—not that OlogyWood verified the release as AI-free. The disclosure does not certify AI use, ownership, copyright, consent, licensing, or rights.";

export const NIL_READINESS_GUIDANCE = "Athlete profiles can open My Dashboard > NIL Compliance Center or go to /nil-compliance. It is a private readiness workspace for athlete status, institution and eligibility information, representatives, separated fees, NIL deal records, proposed $600 same-source reporting reminders, submission attestations, evidence, and audit history. Ologywood is a technology marketplace—not an athlete agent, compliance office, or law firm—and does not file disclosures or certify eligibility. The Protect College Sports Act of 2026 remains proposed, not enacted; confirm requirements with your institution and qualified sports counsel.";

export const NIL_AGENT_FEE_GUIDANCE = "Ologywood's optional proposed-protection workflow blocks an entered athlete-agent fee above 5% only for a covered student-athlete endorsement contract. Ologywood platform service fees and Stripe processing charges are separate and are not entered as athlete-agent compensation. The Protect College Sports Act of 2026 remains proposed, not enacted, and Ologywood does not decide whether a person or contract is legally covered. Consult qualified sports counsel.";

export const PLATFORM_FEE_GUIDANCE = "Ologywood's current technology marketplace fees are: Bookings 1%, Music Releases 1%, Creator Shop 1%, Event Tickets $0.99 per ticket, Fan Club memberships 10%, Ology Live 15%, and external Tips 0%. For Fan Club memberships, talent keeps 90% and Ologywood retains 10%. Stripe processing charges are separate and can vary under Stripe's terms. Athlete-agent or representative compensation is also separate and is not charged by Ologywood.";

export const SINGLE_RELEASE_GUIDANCE = "For one song hosted on YouTube, Spotify, or SoundCloud, open Content Releases from your creator dashboard or Workspace, choose New Release, and select Single. Add your title, optional cover art and hosted link, choose an access model, and optionally disclose AI use. Cover Art accepts JPG, PNG, or WebP up to 10 MB; save the release to apply your upload. For uploading an audio file that fans can play and download, use Music Releases instead. If a save fails, the form keeps your entries so you can correct them and retry; it does not reset the draft.";

export const CONTENT_RELEASE_COVER_GUIDANCE = "To add cover art, open Content Releases from your creator dashboard or Workspace and choose New Release or Edit. In Cover Art, upload a JPG, PNG, or WebP image up to 10 MB. A square image is recommended; the artwork is not cropped. Preview it, then Create Release or Update Release to apply the cover. Use Replace cover art or Remove cover art to change an existing cover; uploading or removing does not change the release until you save. Failed uploads keep the previous cover and your other entries intact. Cover art is optional and appears on creator and public release cards.";

export const MUSIC_PURCHASE_GUIDANCE = "Open the creator profile. Uploaded Music Releases show Buy with the price or Name Your Price and add a downloadable, playable track to My Ology > Music library. No account is required to buy an uploaded track: enter your email and continue to secure Stripe checkout, then keep the private payment-success link for guest download access. If you are signed in, the purchase also appears in My Ology and My Purchases. Externally hosted Content Releases show Buy access or Your price for Pay What You Want, with the minimum price shown; hosted access is granted only after payment confirmation and does not include an audio-file download. Creators see Creator preview on their own hosted releases. Professional and Enterprise allow unlimited releases; Starter allows two. A published song is not removed by the creation limit.";

export const CREATOR_SHOP_PURCHASE_GUIDANCE = "Physical merch and physical books in Creator Shop support guest checkout: no OlogyWood account is required. Select the item, choose shipping or local pickup when offered, enter your name and email, provide the shipping address if needed, and continue to secure Stripe payment. Your email is used for the receipt and order updates; the creator fulfills the order. Native eBooks are different: sign in or create an account so the verified purchase can be linked to you, the five-download limit can be enforced, and access can be recovered from My Ology. External-store items follow the external store's checkout and account rules.";

export const MUSIC_UPLOAD_GUIDANCE = 'To add songs fans can download, open My Dashboard → Music Releases, or Workspace → Create → Music Release. Choose Upload a Song, upload the full audio file (MP3, WAV, FLAC, AAC or M4A, up to 50 MB) and cover art (JPG, PNG or WebP, up to 10 MB), add the title and price, and certify your distribution rights. Choose Create Draft, then Publish from the release list. Fans can preview up to 30 seconds, purchase the audio download and play it in My Ology. Content Releases are for externally hosted access, and Project Previews are promotional showcases. Professional and Enterprise allow unlimited Music Releases; Starter allows two.';

export const COMPLIMENTARY_ACCESS_GUIDANCE = 'Only the verified platform owner can grant complimentary Starter, Professional, or Enterprise plan access in Admin → Users → Manage complimentary access. Select the account, plan, optional expiry and reason, acknowledge the billing notice, then review and confirm. The owner can replace or revoke a grant; audit history is retained. After each successful grant or replacement, a branded confirmation email is attempted automatically once for that grant revision, using a verified email address and respecting opt-outs. Access is not rolled back if email fails. Provider acceptance is not guaranteed inbox delivery; review delivery logs before resending an uncertain attempt. Recipients see their granted plan at $0 subscription fee and its expiry in subscription settings. At expiry or revocation, access returns to the underlying eligible subscription or Free plan, without automatically starting paid billing. Active, trialing, past-due, paused, period-end or unverified cancelled Stripe billing must be resolved separately before granting access. This tool does not cancel Stripe billing or waive transaction fees, processing fees, fan purchases, plan limits or role/ownership rules. No redemption code is available and complimentary access does not give admin permissions.';

export const RELEASE_PREVIEW_GUIDANCE = 'Release previews are public samples of up to 30 seconds, separate from full paid content. Uploaded Music Releases generate a trimmed audio preview automatically when first requested, with subsequent requests reusing the clip. For Content Releases hosted on YouTube, Spotify or another site, open Content Releases, edit or create the release, and use 30-second Preview to upload an audio or video sample. MP3, WAV, FLAC, AAC, M4A, MP4, MOV and WebM are supported up to 20 MB and five minutes; the server keeps only the first 30 seconds. Uploads show transfer progress followed by Preparing preview for the processing job. Keep the form open until preparation finishes; Save is disabled while busy. Temporary upload errors preserve the previous sample and release fields. Retry the same file when prompted instead of creating a duplicate release; files above 20 MB need a smaller preview. Save to apply or remove a sample. Existing hosted releases remain intact and show Preview not added yet until the creator uploads a sample. OlogyWood does not extract private content from external hosting links. A preview never grants full access or changes purchases, prices, fees or subscription limits.';
export const WORKSPACE_SCHEDULE_GUIDANCE = 'Open Workspace → Schedule to plan radio interviews, podcasts, appearances, rehearsals, performances and private commitments. Add appointment accepts start/end times and a clearly displayed named timezone; choose the next-day end date for overnight activity. Multiple appointments can share a day when they do not overlap, including preparation-before and travel-after buffers. All day reserves the full local day only when needed. Day/week agendas include existing bookings and active Ology Live slots under the same conflict checks. Private/unpaid appointments do not require checkout and do not create a paid booking. Collaborators need Manage Calendar permission. In-app reminders appear in the notification bell when Schedule or the inbox refreshes while signed in; no email or offline/background delivery is guaranteed. Legacy bookings without reliable timing remain date-level reservations; existing fees and payment flows do not change.';

export const BOOKING_WORKFLOW_GUIDANCE = 'Open My Bookings and select the booking. New managed bookings use the shared Next actions checklist and saved agreement package. Both actual parties approve and sign the same version and hash before confirmation. A rider template or paid plan is not required for the basic package; existing paid rider-library and venue-contract gates remain. Only an explicit positive saved deposit is required; zero or absent deposit never becomes a 50% fallback. The actual booker pays against the saved package, and payment never confirms or completes the booking. The artist confirms after readiness and a fresh schedule check, then marks performance complete only after the confirmed event ends. Pending changes and PDF attachments create new package versions and require new approvals/signatures while preserving history. Confirmed packages are read-only; formal amendments and managed automatic refunds are not available yet. Payment review retains real evidence without assuming it applies to new terms. Legacy bookings keep their existing workflow. See /help?article=booking-next-actions#booking-next-actions.';

export const BOOKING_TIMING_GUIDANCE = 'In the artist booking form, a Timed appointment needs both start and end times. Finish every part of the time picker, including AM or PM when shown, and check the displayed timezone. Select Next Day or a later end date for overnight events; the end must be after the start. Correct the highlighted fields and choose Next again. Your entered booking details remain in the form after a validation error. A Date-level reservation does not require clock times or assume a duration. Times skipped or repeated during daylight-saving changes require an unambiguous time. Conflicting commitments still block the booking. See /help?article=booking-time-errors#booking-time-errors for the booking time guide.';

export const FAN_EMAIL_CONSENT_GUIDANCE = 'Following a creator or buying music, merch, or books does not subscribe a fan to marketing emails or share their email with that creator. Fans can choose Creator email updates on a followed artist profile or in Following, read the disclosure, check the optional box, and Save email permission. A valid verified email and an active follow are required. This permission allows eligible paid creator profile owners to see and export the fan name and email for creator updates, including outside OlogyWood. Only explicitly opted-in fans without a global email opt-out are included; existing followers are not automatically opted in. Starter and higher creators can use Your Fans to view eligible contacts, export up to 10,000 per CSV, or Send Update to up to 10,000 eligible contacts once per 24 hours, with confirmation and a fresh consent check for every email. Delivery counts mean provider acceptance, not guaranteed inbox delivery. Fans can revoke creator permission without unfollowing; unfollowing also revokes it. The signed creator unsubscribe link works without login after confirmation and changes only that creator permission, not booking or purchase emails. Settings provides a global creator-update switch. Turning it on never creates per-creator consent. Revocation blocks future platform sends and exports; past exported lists cannot be recalled, and creators must honor removals in external lists.';

export const SINGLE_ORDER_GUIDANCE = 'To arrange singles on your talent profile, open Music Releases for uploaded songs or Content Releases for externally hosted Singles and choose Reorder Singles. Choose How to reorder beside that button for a three-step quick guide; movement and save tips also appear inside the dialog. Only published singles are included. On desktop, drag the handle; on mobile or keyboard, use Move Up and Move Down. Save Order applies the arrangement to the matching public profile section; Cancel discards unsaved moves. Reset to Newest restores the default after confirmation. Newly published singles follow saved selections until you arrange them. Other content types and drafts stay in place. Only the actual creator profile owner can save; team-member and admin status alone grant no ordering authority. If the list changed elsewhere, reload the current order before saving again. This changes profile presentation only, not prices, fees, purchases, previews, downloads, fan playlists, or release publication.';

export const MUSIC_SINGLE_MANAGEMENT_GUIDANCE = 'Open Music Releases and choose Edit Description to add, revise, or clear up to 2,000 characters on your uploaded single, then Save Description. A published single stays live; music files, prices, purchases, release order, and fan playlists are unchanged. Cancel discards unsaved edits. Only the actual creator profile owner can edit; team or admin status alone grants no access. If another edit changed the description, reload the saved description before retrying. Full Edit remains for draft-release changes. Choose Share on a published single in Music Releases or on its public profile card for an individual single-page link, Copy Link, Facebook, X, LinkedIn, WhatsApp, Email, Text, or Device Share. For Instagram, paste the link into your bio or a Story link sticker. The page shows the cover art, description, up-to-30-second preview, and existing purchase options. Draft, archived, and taken-down singles are not publicly shareable. Sharing never exposes the full song or a private download URL and posts or emails nothing automatically. Social previews may require a recrawl after edits.';

export const RIDER_UPLOAD_GUIDANCE = 'In My Riders → Uploaded Riders, choose Upload PDF to name and select a PDF up to 10 MB and 100 pages, then Save Upload. How this works beside Upload PDF opens the quick guide and links to the full Help article. Keep using the existing Rider Builder if preferred. PDFs must be unencrypted and safe; export a plain PDF if a password, script, attachment, or interactive action is rejected. Uploads, replacement, selecting a new default and new booking attachments require the talent owner’s Starter-or-higher plan; managers do not need their own paid plan. The talent owner can enable Manage Riders in Team Management for an existing member. Existing managers without that explicit permission cannot manage private riders merely because they have a manager role or Upload Media access. Authorized members open My Riders from Team Workspace for their talent owner. Preview/download are private and booking participants can access only versions attached to their booking. Replacing saves a new version and preserves old booking attachments; Archive removes future library availability, not historical PDFs. Existing authorized PDFs remain viewable after a plan downgrade. A default PDF attaches to future bookings; it does not replace the structured rider or automatically sign a contract, approve terms, change prices, or move payments.';

export function getCanonicalNavigationAnswer(message: string): string | null {
  const normalized = message.trim().toLowerCase();
  if (/\b(bell|mark all read|unread alerts?|message notifications?|message alerts?)\b/.test(normalized) || (/\b(notifications?|alerts?)\b/.test(normalized) && /\b(messages?|messaging|requests?|conversations?|unread)\b/.test(normalized))) return MESSAGING_NOTIFICATION_GUIDANCE;
  if (/\b(inbox|message requests?|messaging|internal notes?|team inbox|saved repl(?:y|ies)|hidden requests?|follow-up reminders?)\b/.test(normalized)) return MESSAGING_SUPPORT_GUIDANCE;
  if (/\bproducers?\b/.test(normalized) && /\b(profile|platform|ologywood|roles?|specialt\w*|browse|filters?|account|checkbox|onboarding)\b/.test(normalized) && !/\b(messages?|messaging|dm|inbox|introductions?|royalt\w*|copyright|ownership|licens\w*|contracts?|fees?|payments?|bookings?|billing|prices?|pricing|subscriptions?|events?|production)\b/.test(normalized)) return PRODUCER_SPECIALTIES_SUPPORT_GUIDANCE;
  if (/\bology[\s-]*live\b/.test(normalized) && /\b(how|what|where|why|host|watch|broadcast|replay|ended|pause|session|join|guide|help|create|troubleshoot\w*)\b/.test(normalized) && !/\b(fees?|pricing|prices?|refund\w*|payments?|payouts?|revenue|earn\w*|subscriptions?|billing|royalt\w*|copyright|ownership|licens\w*)\b/.test(normalized)) return OLOGY_LIVE_SUPPORT_GUIDANCE;
  if ((/\b(photo|photos|image|images|gallery)\b/.test(normalized) && /\b(portfolio|profile)\b/.test(normalized)) || (/\b(show all|show less|scroll|collapse|expand)\b/.test(normalized) && /\b(music|videos?|songs?|profile)\b/.test(normalized))) return PROFILE_GALLERY_GUIDANCE;
  if (/\bvideo\s+portfolio\b|\bportfolio\s+videos?\b/.test(normalized) && /\b(edit|title|spelling|rename|reorder|arrange|order|move|guide|help)\b/.test(normalized)) return VIDEO_PORTFOLIO_MANAGEMENT_GUIDANCE;
  if (/\b(riders?|ryders?)\b/.test(normalized) && /\b(upload|pdf|manager|team|replace|document|private|default|permission|guide|help)\b/.test(normalized)) return RIDER_UPLOAD_GUIDANCE;
  if (/\b(ticket|tickets|ticketing|event ticket|qr code|check[- ]?in|door check|sold out|venue staff)\b/.test(normalized) && /\b(buy|purchase|sell|create|manage|check|scan|admit|venue|organizer|available|inventory|refund|ticket|how|why|guest|account|email|active|used|status|share|sharing|calendar|reminder)\b/.test(normalized)) return EVENT_TICKETING_GUIDANCE;
  if (/\b(singles?|songs?|music|releases?)\b/.test(normalized) && (/\b(shar(?:e|ing))\b/.test(normalized) || /\b(edit|update|change|add|clear)\b.*\bdescription\b/.test(normalized))) return MUSIC_SINGLE_MANAGEMENT_GUIDANCE;
  if ((/\b(reorder|reposition|arrange|sort)\b/.test(normalized) || /\b(change|move|set)\b.*\b(order|position|first|up|down)\b/.test(normalized)) && /\b(singles?|songs?|music|releases?)\b/.test(normalized)) return SINGLE_ORDER_GUIDANCE;
  if (/\b(fan emails?|email list|creator updates?|send update|unsubscribe)\b|\bfollow\w*\b.*\bemail\b/.test(normalized)) return FAN_EMAIL_CONSENT_GUIDANCE;
  if (/\b(booking|book this artist|artist profile|touring|lineup|performers?|crew|audience)\b/.test(normalized) && /\b(estimates?|quotes?|pricing|price range|touring|lineup|performers?|crew|audience|people)\b/.test(normalized) && !/\b(refund\w*|deposits?|payments?|paid|cancel\w*|sign\w*|terms|confirm\w*)\b/.test(normalized)) return BOOKING_PRICING_GUIDANCE;
  if (/\b(book|booking|reserve|reservation)\b/.test(normalized) && /\b(times?|timed|next[- ]day|overnight|date[- ]level|invalid|errors?)\b/.test(normalized) && !/\b(refund|fees?|price|payment)\b/.test(normalized)) return BOOKING_TIMING_GUIDANCE;
  if (/\b(booking|rider|ryder|agreement|contract)\b/.test(normalized) && /\b(confirm|confirmation|sign|signing|signatures?|approve|approval|version|deposit|payments?|paid|unpaid|refund(?:ed|s|ing)?|cancel(?:led|lation)?|complete|completion|checklist|counteroffer|terms)\b/.test(normalized)) return BOOKING_WORKFLOW_GUIDANCE;
  if (/\b(schedule|agenda|appointments?|radio interview|travel buffers?|preparation buffers?)\b/.test(normalized) && !/\b(refund|google|outlook|apple|fee|fees|price)\b/.test(normalized)) return WORKSPACE_SCHEDULE_GUIDANCE;
  if (/\b(add|upload|sell|create|publish)\b/.test(normalized) && /\b(song|songs|music|single|singles|audio)\b/.test(normalized) && /\b(download|downloads|downloaded|downloadable|audio file|music releases)\b/.test(normalized)) return MUSIC_UPLOAD_GUIDANCE;
  if (/\b(preview|sample|30[- ]?sec|30 seconds)\b/.test(normalized) && /\b(release|music|single|song|content|video|audio)\b/.test(normalized)) return RELEASE_PREVIEW_GUIDANCE;

  if (/\bcomplimentary\b|\bgrant\b.*\b(free|access|plan)\b|\bfree access\b/.test(normalized)) return COMPLIMENTARY_ACCESS_GUIDANCE;

  if (/\b(buy|purchase|pay|unlimited|missing|disappeared)\b/.test(normalized) && /\b(music|single|song|release|content)\b/.test(normalized)) return MUSIC_PURCHASE_GUIDANCE;
  if (/\b(buy|purchase|checkout|account|guest|no account|sign in|sign up)\b/.test(normalized) && /\b(merch|merchandise|book|ebook|e-book|creator shop|shop)\b/.test(normalized)) return CREATOR_SHOP_PURCHASE_GUIDANCE;

  if (/\b(cover art|cover artwork|album cover|single cover|release cover|release artwork)\b/.test(normalized)) {
    return CONTENT_RELEASE_COVER_GUIDANCE;
  }

  if (/\b(single|one song)\b/.test(normalized) && /\b(release|publish|upload|song|track|option)\b/.test(normalized)) {
    return SINGLE_RELEASE_GUIDANCE;
  }

  if (/\bmy\s+ology\b/.test(normalized)) {
    return MY_OLOGY_GUIDANCE;
  }

  if (
    /\bworkspace\b/.test(normalized)
    && /\b(where|what|find|open|access|manage|dashboard|navigate|go)\b/.test(normalized)
  ) {
    return WORKSPACE_GUIDANCE;
  }

  if (
    /\bai\b|artificial intelligence/.test(normalized)
    && /\b(song|track|music|release|project)\b/.test(normalized)
    && /\b(disclos|tag|label|credit|show|tell|declare)/.test(normalized)
  ) {
    return AI_RELEASE_DISCLOSURE_GUIDANCE;
  }

  if (
    /\bnil\b|name image likeness/.test(normalized)
    && /\b(where|find|open|access|tool|center|dashboard|report|reminder|disclos)/.test(normalized)
  ) {
    return NIL_READINESS_GUIDANCE;
  }

  if (
    (/\b(5|five)\s*%/.test(normalized) || /five percent|agent fee|athlete-agent fee/.test(normalized))
    && /\b(nil|athlete|endorsement|agent|representative|fee|cap|limit)/.test(normalized)
  ) {
    return NIL_AGENT_FEE_GUIDANCE;
  }

  if (
    /\b(fee|fees|revenue share|platform charge|platform charges)\b/.test(normalized)
    && /\b(what|which|how much|current|fan club|booking|music|shop|ticket|ology live|tip)\b/.test(normalized)
  ) {
    return PLATFORM_FEE_GUIDANCE;
  }

  return null;
}

export const aiChatRouter = router({
  sendMessage: publicProcedure
    .input(z.object({
      message: z.string().trim().min(1).max(2000),
      history: z.array(z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().trim().min(1).max(2000),
      }).strict()).max(20).optional(),
    }).strict())
    .mutation(async ({ input, ctx }) => {
      const ipCheck = await aiChatLimiter.checkAsync(`ip:${getClientIp(ctx)}`);
      if (!ipCheck.allowed) {
        const retrySeconds = Math.max(1, Math.ceil(ipCheck.retryAfterMs / 1000));
        throw new TRPCError({
          code: 'TOO_MANY_REQUESTS',
          message: `Too many AI support requests. Please try again in ${retrySeconds} seconds.`,
        });
      }

      const canonicalNavigationAnswer = getCanonicalNavigationAnswer(input.message);
      if (canonicalNavigationAnswer) {
        return { response: canonicalNavigationAnswer };
      }

      const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
        { role: "system", content: SYSTEM_PROMPT },
      ];

      // Add conversation history (last 10 messages for context)
      if (input.history && input.history.length > 0) {
        const recentHistory = input.history.slice(-10);
        for (const msg of recentHistory) {
          messages.push({ role: msg.role, content: msg.content });
        }
      }

      // Add current user message
      messages.push({ role: "user", content: input.message });

      // Per resolver (including every batched RPC), never once per HTTP request.
      // Durable preparation failures propagate: no local/unlimited paid fallback.
      const release = await acquireSecurityLease({
        operation: 'ai-chat-global-concurrency', subjectId: 'global', limit: 4, ttlSeconds: 120,
      });
      const signal = AbortSignal.timeout(45_000);
      try {
        // Reserve global scopes first so changing visitor IPs cannot create an
        // unbounded number of durable IP rows after the global budget is spent.
        await reserveSecurityBudget({
          operation: 'ai-chat-global-day', subjectId: 'global', limit: 1000, windowSeconds: 86400,
        });
        await reserveSecurityBudget({
          operation: 'ai-chat-global-minute', subjectId: 'global', limit: 100, windowSeconds: 60,
        });
        await reserveSecurityBudget({
          operation: 'ai-chat-ip-minute', subjectId: `ip:${getClientIp(ctx)}`, limit: 30, windowSeconds: 60,
        });

        try {
          // Deadline is shorter than the lease TTL, including budget wait time.
          signal.throwIfAborted();
          const result = await invokeLLM({
            messages,
            max_tokens: 500,
            signal,
          });

          const responseContent = result.choices?.[0]?.message?.content;
          const textResponse = typeof responseContent === 'string'
            ? responseContent.slice(0, 4000)
            : 'I\'m sorry, I couldn\'t process that. Please try again or contact support@ologywood.com.';

          return {
            response: textResponse,
          };
        } catch {
          console.error("[AIChat] LLM request failed");
          return {
            response: "I'm experiencing technical difficulties right now. Please visit our Help Center at /help or email support@ologywood.com for assistance.",
          };
        }
      } finally {
        // A failed release retains the durable slot until expiry, never admits
        // extra work, and must not expose SQL/provider details to the visitor.
        await release().catch(() => console.error('[AIChat] Usage lease release failed'));
      }
    }),
});
