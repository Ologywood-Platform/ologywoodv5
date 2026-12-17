import React, { useState, useEffect } from 'react';
import { Link, useSearch } from 'wouter';
import { PROFESSIONAL_GUIDES, TOOLBELT_GUIDE_SLUGS } from '@shared/professionalGuides';
import { messagingHelpArticles } from '@shared/messagingHelp';
import { bookingPricingHelpArticles } from '@shared/bookingPricingHelp';
import { producerHelpArticles } from '@shared/producerHelp';
import { ChevronDown, Search, Mail, MessageCircle, Phone } from 'lucide-react';
import SiteHeader from '@/components/SiteHeader';
import ProfessionalToolbeltChecklist from '@/components/ProfessionalToolbeltChecklist';
import IndustryGlossary from '@/components/IndustryGlossary';
import { setMetaTags, pageMetaTags } from '@/utils/seoMeta';

interface FAQItem {
  id: string;
  category: string;
  question: string;
  answer: string;
  reviewed?: string;
  sources?: { label: string; url: string }[];
}

export const MESSAGING_NOTIFICATION_HELP = 'Messaging alerts: the bell count is unread alerts, not unread conversation messages. New public messages are coalesced into one unread alert per conversation. Reading the visible latest messages in that conversation clears its associated bell alert. Mark all read clears alerts only; it does not mark unread conversation messages as read. New normal pending requests alert the recipient mailbox owner and open Personal inbox → Requests, even if a workspace was selected. The linked request is highlighted only if it is in the currently loaded authorized list; if absent, it may be closed, expired, hidden, or no longer available. The link does not search other inboxes, accept a request, send a read receipt, add a contact, or take a safety action. Conversation alerts open the exact authorized thread and recipient side. Alerts use generic text without private message bodies or names. Hidden or spam requests, team members, and internal notes do not generate these alerts. Message Notifications in account Settings controls these messaging alerts. Only new events after this messaging upgrade create alerts; existing requests and message history are not backfilled. The existing browser notification permission flow is unchanged; no messaging email or offline/background push delivery has been added.';

const faqItems: FAQItem[] = [
  ...messagingHelpArticles.map(article => article.id === 'messaging-inbox'
    ? { ...article, answer: `${article.answer} ${MESSAGING_NOTIFICATION_HELP}` }
    : article),
  // Getting Started
  ...producerHelpArticles,
  {
    id: 'getting-started-1',
    category: 'Getting Started',
    question: 'How do I create an account?',
    answer: 'Click the "Sign Up" button on the homepage. You can sign up with your email or use Google/social login. After verifying your email, choose your role: Artist, Venue, or Fan. Each role unlocks different features tailored to your needs.',
  },
  {
    id: 'getting-started-2',
    category: 'Getting Started',
    question: 'What are the different account types?',
    answer: 'Ologywood has several account types tailored to different needs. Talent accounts (Artist, Athlete, Creator, Band, DJ, Comedian, Actor, Influencer, Speaker) are for performers and creators who want to get booked, sell music, grow their fanbase, and run Fan Clubs. Venue accounts are for event organizers and clubs looking to book talent. Fan/User accounts let you browse, follow talent, book for private events, purchase music, join Fan Clubs, and leave reviews. Blogger accounts are for content creators who write blog posts for the platform.',
  },
  {
    id: 'getting-started-3',
    category: 'Getting Started',
    question: 'Is there a fee to join Ologywood?',
    answer: 'Joining is free! The Free tier includes basic features and up to 2 bookings per month. Premium subscriptions (Starter at $9/month, Professional at $29/month, and Enterprise at $79/month) unlock advanced features like unlimited bookings, Rider Builder, contracts, e-signatures, analytics, sponsor showcase, media kit, and more.',
  },
  {
    id: 'getting-started-4',
    category: 'Getting Started',
    question: 'How do I set up my artist profile?',
    answer: 'After selecting the Artist role, complete the onboarding form with your bio, genres, location, and pricing. Upload a professional profile photo. Then visit Edit Profile from your Dashboard to add social links, tip links (Cash App, Venmo, etc.), and media. Set your availability calendar so venues can see when you are free.',
  },
  {
    id: 'public-profile-discovery',
    category: 'Getting Started',
    question: 'How can people find my public profile, and when will it appear in search engines?',
    answer: 'People can explore public talent profiles in Browse and listed venue profiles in the venue directory without first submitting a search. Use the search and filters to narrow the results, open your public profile, and share that page link. Keep your public name, specialty, location, bio and media accurate; confirm the saved page displays what you intend to share. Public event and Creator Shop item links lead to their own detail pages, while drafts and private account tools are not public promotion pages. Search engines decide when to crawl, index and refresh a page, and may take time to show changes or choose not to index a page. Being public, appearing in a directory or being included in a sitemap does not guarantee indexing, a particular ranking, traffic or bookings. A new or changed profile may be available through its direct link before a search engine updates its results.',
  },
  {
    id: 'profile-photos-and-sections',
    category: 'Getting Started',
    question: 'How do I view full portfolio photos or show all music and videos on a profile?',
    answer: 'Click or tap a photo in the Portfolio gallery to open the full original image without cropping. Use Previous photo, Next photo, or the left/right arrow keys to browse the loaded photos. Close photo viewer, Escape, or the dark backdrop returns you to the profile. The first 12 photos load together; Load more photos makes additional uploaded photos available without loading a huge gallery at once. Music starts with three songs and Video Portfolio with six clips. Choose Show all to expand a longer section and Show less to shorten it again. These viewing controls do not change the creator’s saved order, uploads, prices, purchases, sharing links, or publication. Extra music previews stop through the existing player cleanup when their cards are collapsed.',
  },
  {
    id: 'video-portfolio-manage-guide',
    category: 'Getting Started',
    question: 'How do I correct a saved video title or rearrange my Video Portfolio?',
    answer: 'Open My Dashboard → Video Portfolio. Choose Edit Title beside a saved clip, correct the text, and choose Save Title; no re-upload is needed. Choose Reorder Videos to arrange clips with the desktop drag handle or Move Up and Move Down on a phone or keyboard, then Save Order. Cancel discards unsaved changes. How this works opens the quick guide. Only the actual talent profile owner can edit or reorder; an admin role or team membership alone does not grant access. If the saved title or list changed elsewhere, your draft is retained: reload the current version before retrying and confirm before discarding your draft. Preparing videos can be arranged, but are not publicly playable until existing processing finishes. Editing a title or order never changes the video file, thumbnail, category, share link, or moderation status. Existing active videos stay visible; this feature does not add pre-screening. Viewer reports and review against the platform guidelines remain the moderation process.',
  },

  {
    id: 'edu-enrollment-guide',
    category: 'Getting Started',
    question: 'How do I get started with EDU and what happens after student submission?',
    answer: 'Start as a student on the OlogyWood EDU page sends an interest form, not an account registration or eligibility approval. After a successful submission, the confirmation shows your submitted contact email and next steps: use Sign Up or Log In in the header (on a phone, open the menu), create or sign in to a free profile, then choose Submit evidence / check status. Existing users can choose Already have an account? Submit student verification on the EDU landing page. Submit accurate enrollment evidence and acknowledge manual review. A school email or code alone is not verification. The evidence confirmation means your request was saved for manual review, not approved; use Refresh status for the latest decision and Continue in your workspace to build your profile. For renewal, existing eligibility and grace dates stay unchanged while evidence is reviewed. Submission does not charge a payment, change a paid plan, or automatically apply a discount. If an interest submission fails, your inputs remain available: correct the error and retry. Check deadlines on the status page rather than assuming an email was delivered.',
  },
  {
    id: 'edu-sharing-guide',
    category: 'Getting Started',
    question: 'How do I share OlogyWood EDU with classmates or colleagues?',
    answer: 'Use Share with your classmates beneath the EDU landing-page enrollment links. Facebook, X, and LinkedIn open their own share composers; review and post there yourself. Copy link copies the public EDU page, and Copied appears only after copying succeeds. If copying is unavailable, select the displayed link and copy it manually. More opens your device sharing options when supported; you can cancel without posting. For Instagram, paste the copied EDU link into a Story link sticker or your bio. All these controls share the public EDU landing page, not your private enrollment evidence, student account, or checkout. Nothing is posted or emailed automatically. EDU links use a dedicated preview image; a social network may keep an older cached preview after an update.',
  },
  {
    id: 'edu-school-pilot-guide',
    category: 'Getting Started',
    question: 'How should a professor or department explore an EDU school pilot?',
    answer: 'On OlogyWood EDU choose Explore a school pilot and select I represent a school. Submit your institution or department, contact email, and what you want a cohort to practice. The school-specific confirmation shows the submitted email and next steps: prepare cohort goals and approximate size, then discuss the possible pilot with the OlogyWood team. Sending interest does not create an account, activate a pilot, or start billing. Faculty do not need to submit student enrollment evidence to request a partnership conversation. Student eligibility review is a separate path for genuinely eligible students; a professor should not claim student enrollment just to test it. A proposed pilot is a defined 90-day cohort with no automatic paid conversion. Scope and any institution-specific pricing require a separate discussion.',
  },

  // Professional Toolbelt
  {
    id: 'toolbelt-know-your-rights',
    category: 'Professional Toolbelt',
    question: 'Know Your Rights: what does a creator actually own?',
    answer: 'A recording can involve at least two separate copyrights: the musical work (the composition and lyrics) and the sound recording (the specific master). A creator may own one, both, or only a share of either. Publishing, master ownership, public performance, mechanical, digital-performance, sync, name/image/likeness, and neighboring-rights questions are different questions. ASCAP generally concerns songwriter and publisher performance rights; SoundExchange concerns qualifying digital performance royalties for featured artists and sound-recording copyright owners, not songwriter or publisher royalties. Music Reports is a rights-administration and licensing company, not a membership organization. Check your agreements and the current rules of each organization before assuming one registration collects every royalty. This article is educational information, not legal advice.',
    reviewed: 'November 10, 2026',
    sources: [{ label: 'U.S. Copyright Office: Musicians', url: 'https://www.copyright.gov/engage/musicians/' }, { label: 'ASCAP: Music Creators', url: 'https://www.ascap.com/music-creators' }, { label: 'SoundExchange FAQ', url: 'https://www.soundexchange.com/frequently-asked-questions/' }],
  },
  {
    id: 'toolbelt-royalty-map',
    category: 'Professional Toolbelt',
    question: 'Follow the Money: build your royalty map before releasing a project',
    answer: 'Keep one private rights file for every release. Record the title and alternate titles, writers, publishers, ownership percentages, signed split sheet, ISRC, ISWC when available, IPI/CAE numbers, producer and featured-artist details, master owner, distributor, copyright-registration record, and current royalty contacts. Then map each use to the likely income path: direct sale, streaming, mechanical, composition performance, digital sound-recording performance, sync license, master-use fee, live performance, merch, ticketing, tips, fan club or another direct-to-fan stream. ASCAP, BMI, SESAC and similar PROs generally concern public performance of musical works; SoundExchange concerns qualifying digital performance royalties for featured artists and sound-recording copyright owners; The MLC, distributors, publishers and administrators have different roles. Review the official terms before registering. Accurate metadata improves matching, but it does not replace a signed agreement or registration. This article is educational information, not legal advice.',
    reviewed: 'November 10, 2026',
    sources: [{ label: 'ASCAP: Registering Your Music', url: 'https://www.ascap.com/help/registering-your-music' }, { label: 'SoundExchange: Register', url: 'https://www.soundexchange.com/register/' }, { label: 'The MLC', url: 'https://www.themlc.com/' }],
  },
  {
    id: 'toolbelt-sync-ready',
    category: 'Professional Toolbelt',
    question: 'Get Sync Ready: prepare music for film, television, games and advertising',
    answer: 'A sync opportunity may require permission for the composition and a separate master-use permission for the recording. Prepare a one-page rights summary, writer and publisher splits, master ownership, clearance contacts, alternate or instrumental versions, stems when appropriate, lyrics, clean edits, metadata and any sample or interpolation clearances. Ask who will issue the composition and master licenses, what media and territory are covered, how long the license lasts, whether the use is exclusive, and how cue-sheet or reporting responsibilities work. Never represent a track as one-stop or fully cleared unless the rights documentation supports that claim. This article is educational information, not legal advice.',
    reviewed: 'November 10, 2026',
    sources: [{ label: 'ASCAP: Cue Sheets', url: 'https://www.ascap.com/help/royalties-and-payment/cue-sheets' }, { label: 'U.S. Copyright Office: Musicians', url: 'https://www.copyright.gov/engage/musicians/' }],
  },
  {
    id: 'toolbelt-radio-streaming',
    category: 'Professional Toolbelt',
    question: 'Radio, Streaming & Distribution: keep delivery and credits accurate',
    answer: 'Traditional radio, digital radio and interactive streaming can involve different rights and payment systems. Keep the recording title, featured-artist credit, sound-recording owner, writers, publishers, ISRC, release version, distributor and label information consistent across delivery platforms and rights organizations. SoundExchange explains that its sound-recording performance royalties apply to featured artists and sound-recording copyright owners, while composition performance royalties are handled through organizations such as ASCAP, BMI or SESAC. Do not assume that an interactive stream, terrestrial broadcast and digital broadcast use the same royalty path. Save delivery confirmations and statements, investigate mismatches, and update metadata through the responsible platform. This article is educational information, not legal or tax advice.',
    reviewed: 'November 10, 2026',
    sources: [{ label: 'SoundExchange FAQ', url: 'https://www.soundexchange.com/frequently-asked-questions/' }, { label: 'SoundExchange: Register', url: 'https://www.soundexchange.com/register/' }, { label: 'Apple Music for Artists Support', url: 'https://artists.apple.com/support' }],
  },
  {
    id: 'toolbelt-review-opportunity',
    category: 'Professional Toolbelt',
    question: 'Review an entertainment opportunity before you opt in',
    answer: 'Before accepting a confidential invitation, platform feature, sync request, radio opportunity or other deal, read what rights are granted and to whom. Check exclusivity, territory, duration, editing rights, advertising use, artificial-intelligence or training language, sublicensing, payment terms, reporting, cancellation or revocation rights, and whether the offer affects an existing label, publisher, distributor, PRO or administrator agreement. Ask which copyright and which version of the recording are covered. Save the original offer and your response. Do not assume that an invitation is automatically harmless or valuable. For unusual, broad or high-value terms, consult an entertainment attorney or qualified rights professional before signing. This article is educational information, not legal advice.',
    reviewed: 'November 10, 2026',
    sources: [{ label: 'U.S. Copyright Office: Musicians', url: 'https://www.copyright.gov/engage/musicians/' }, { label: 'ASCAP: Music Business 101', url: 'https://www.ascap.com/help' }],
  },
  {
    id: 'toolbelt-release-checklist',
    category: 'Professional Toolbelt',
    question: 'What should be in my professional release checklist?',
    answer: 'Before release: confirm the composition and master owners; finalize writer and publisher splits in writing; clear samples, interpolations, beats, features and artwork; confirm the ISRC and other metadata; verify distributor delivery; register the work with the organizations that fit your rights and uses; and keep clean, explicit, instrumental, stems, lyrics and cover-art files when relevant. For sync or film/TV use, confirm who supplies the cue sheet and follow up after placement. For digital radio, confirm featured-artist and sound-recording-owner registrations where applicable. For traditional radio, remember that sound-recording performance rules differ from composition performance rules. After release, save statements, licenses, emails, cue sheets and version history in one place. Use this as a preparation checklist, not as a substitute for legal or tax advice.',
    reviewed: 'November 10, 2026',
    sources: [{ label: 'ASCAP: Registering Your Music', url: 'https://www.ascap.com/help/registering-your-music' }, { label: 'SoundExchange: Register', url: 'https://www.soundexchange.com/register/' }, { label: 'ASCAP: Cue Sheets', url: 'https://www.ascap.com/help/royalties-and-payment/cue-sheets' }],
  },
  {
    id: 'toolbelt-sync-radio-placements',
    category: 'Professional Toolbelt',
    question: 'Sync Licensing & Radio Placements: prepare, pitch and document the use',
    answer: 'Sync licensing and radio placement are related career opportunities, but they are not the same permission or royalty path. For a sync use in film, television, advertising, games or digital video, prepare to clear both the musical work and the specific sound recording unless the project will use a new recording. Confirm every writer, publisher, master owner, featured artist, sample and interpolation clearance before describing a track as one-stop. Ask for the media, territory, term, exclusivity, edit rights, advertising context, approval rights, fee, backend reporting and cue-sheet responsibility. Keep instrumental, clean, stems and lyric versions clearly labeled, and send a rights summary with the correct contact for each share. For radio, first identify the outlet and type of use: terrestrial broadcast, non-interactive digital radio, or interactive streaming. A traditional radio spin does not use the same sound-recording royalty path as a qualifying digital performance, and a composition performance royalty is not the same as a master or sound-recording payment. Keep title, writer, publisher, featured-artist, sound-recording-owner, ISRC, label and distributor metadata consistent. Ask the station, programmer, distributor or rights organization what reporting is provided and save adds, playlists, airplay logs, delivery confirmations and statements. After a sync placement, follow up on the cue sheet and statements; after a radio placement, document the outlet, date, version and contact. Never pay an unverified intermediary or grant broad rights based only on a placement promise. This article is educational information, not legal, tax or royalty-administration advice.',
    reviewed: 'November 10, 2026',
    sources: [{ label: 'ASCAP: Cue Sheets', url: 'https://www.ascap.com/help/royalties-and-payment/cue-sheets' }, { label: 'U.S. Copyright Office: Musicians', url: 'https://www.copyright.gov/engage/musicians/' }, { label: 'SoundExchange FAQ', url: 'https://www.soundexchange.com/frequently-asked-questions/' }, { label: 'SoundExchange: Register', url: 'https://www.soundexchange.com/register/' }],
  },
  {
    id: 'toolbelt-pro-registration',
    category: 'Professional Toolbelt',
    question: 'How do I register with ASCAP and SoundExchange?',
    answer: 'Start by identifying the right you are registering. ASCAP is a PRO for public-performance rights in musical works; SoundExchange administers qualifying U.S. digital-performance royalties for featured artists and sound-recording copyright owners. They are not interchangeable, and SoundExchange does not collect songwriter or publisher royalties. For ASCAP: 1) gather your legal identity, tax/payment information and writer/publisher details; 2) use ASCAP’s official Join flow and choose new or existing member; 3) choose Writer, Publisher, or Writer & Publisher only when that matches your situation; 4) complete identity verification and submit the application; 5) sign in to Member Access or the ASCAP app; 6) choose Register a Work and enter the title, writers, publishers and agreed shares; 7) confirm the work appears correctly and keep the registration record. A writer can belong to only one U.S. PRO at a time, so check your current affiliation before switching. For SoundExchange: 1) use the official free registration page; 2) create or access SoundExchange Direct; 3) register in the role that applies to you as a featured artist and/or sound-recording copyright owner; 4) provide accurate identity, tax and payment information; 5) search your recordings by title, artist and ISRC; 6) claim or correct recordings you own or performed on; 7) review your catalog and payment information regularly. Do not claim a recording or share you do not control. Current forms, fees, eligibility and rules belong to each organization, so follow its official instructions. This article is educational information, not legal or tax advice.',
    reviewed: 'November 10, 2026',
    sources: [{ label: 'ASCAP: Join', url: 'https://www.ascap.com/ome' }, { label: 'ASCAP: Registering Your Music', url: 'https://www.ascap.com/help/registering-your-music' }, { label: 'SoundExchange: Register', url: 'https://www.soundexchange.com/register/' }, { label: 'SoundExchange FAQ', url: 'https://www.soundexchange.com/frequently-asked-questions/' }],
  },

  // Booking & Contracts
  ...bookingPricingHelpArticles,
  {
    id: 'booking-1',
    category: 'Booking & Contracts',
    question: 'How do I book an artist?',
    answer: 'Sign in, browse the artist directory, open a profile, and choose the booking button. Enter the event type, date, location, and contact details. Date-level reservation does not assume a duration. A Timed appointment needs start and end times in the displayed timezone; use Next Day for overnight events. Review and send the request. New bookings open a shared checklist and saved agreement package before confirmation.',
  },
  {
    id: 'booking-next-actions',
    category: 'Booking & Contracts',
    question: 'How do I use the booking checklist and saved package?',
    answer: 'Open My Bookings and select the booking. Next actions lists what you can do and what is waiting on the other party. Use Overview, Schedule, Financials, Documents, and Communication to reach the existing sections. Review the saved package before approval or signing. A changed package resets current-version consent and keeps old evidence in history. If the package changes during an action, refresh and review again; do not repeat an old signature automatically. A payment review warning means real money needs review and is not treated as qualifying evidence for different terms. After a confirmed event has ended, the artist can explicitly mark the performance complete. The platform does not mark new managed bookings completed from payment or the old daily completion job.',
  },
  {
    id: 'booking-time-errors',
    category: 'Booking & Contracts',
    question: 'Why does my booking ask me to check the start or end time?',
    answer: 'A Timed appointment needs both a complete start time and a complete end time. Use the time picker and finish every part, including AM or PM when shown. Check the displayed timezone. If the event ends after midnight, select Next Day or set the later end date; the end must be after the start. Correct the highlighted fields and choose Next again. Your entered booking details remain in the form after a validation error. Date-level reservation does not require clock times. Times skipped or repeated during daylight-saving changes need a different, unambiguous time. A conflicting commitment still blocks the booking; choose a different interval rather than changing the timezone to bypass it.',
  },
  {
    id: 'booking-2',
    category: 'Booking & Contracts',
    question: 'What happens after I send a booking request?',
    answer: 'Open the booking detail page after sending your request. For a new managed booking, both actual parties review and approve the same saved package, then sign that exact version. The booker pays a deposit before confirmation only when the package records a positive required amount. The artist confirms when the checklist is ready and the schedule passes a fresh conflict check. Paying or signing alone does not confirm a booking. Older bookings are labelled Legacy booking and keep their existing workflow.',
  },
  {
    id: 'booking-3',
    category: 'Booking & Contracts',
    question: 'Can I modify a booking after it\'s confirmed?',
    answer: 'For a pending managed booking, choose Propose new terms version in the saved agreement card. Enter explicit financial terms and a change reason. Earlier packages, approvals, and signatures remain in history; both parties must approve and sign the new version. Confirmed and completed packages are read-only in this first release. Use Communication to discuss later changes; formal amendments are not available yet. Cancellation records the cancellation but does not assume a refund succeeded.',
  },
  {
    id: 'booking-4',
    category: 'Booking & Contracts',
    question: 'What is a rider and how do I create one?',
    answer: 'A rider lists technical requirements, hospitality needs, and special requests. In My Riders, use the existing Rider Builder or upload a PDF with Starter or higher. A selected default is captured for future bookings. Adding a PDF to a pending managed booking creates a fresh saved package; both parties must approve and sign again. Replacing a library PDF never changes earlier booking attachments. A new basic booking agreement works without a rider template and requires both actual parties to sign.',
  },
  {
    id: 'rider-upload-guide',
    category: 'Booking & Contracts',
    question: 'How do I upload my own rider and let my manager manage it?',
    answer: 'Open My Riders → Uploaded Riders and choose Upload PDF. Name it, select a PDF up to 10 MB and 100 pages, then choose Save Upload. How this works beside Upload PDF opens a quick guide. Password-protected, malformed, or unsafe interactive PDFs are rejected; export a plain PDF and retry. Owners and authorized team members can preview/download privately. In Team Management, the talent owner can enable Manage Riders for an existing member; role or Upload Media permission alone is not enough. A manager uses the talent’s Team Workspace and the talent’s plan, not a separate artist account. Replacing a PDF saves a new version; versions already attached to bookings remain unchanged. Archive removes a rider from the active library and future selection, and does not erase historical booking attachments. Choose Set default for new bookings or Attach PDF in a booking; its participants receive access to that frozen version. Starter or higher is required for uploads, replacement, selecting a new default, and new attachments, while existing authorized documents remain viewable after a downgrade. Uploading a rider does not sign, accept, or price a contract.',
  },
  {
    id: 'booking-5',
    category: 'Booking & Contracts',
    question: 'How do contracts and e-signatures work?',
    answer: 'New bookings store a fixed agreement package before confirmation, including the recorded event, financial terms, structured rider, exact PDF versions, and any captured venue or athlete/NIL evidence. Both actual parties approve the package and provide typed or drawn signatures for its version and hash. Enter your legal name and separately confirm agreement to the terms and authority to sign. Previous-version signatures do not carry forward. Download the exact saved HTML and its separate signature certificate. The basic booking agreement has no paid-plan prerequisite; paid rider-library and venue-contract features retain their existing gates. Older signed contracts are shown as reconstructed stored snapshots, not newly verified original PDFs.',
  },

  // Payments & Billing
  {
    id: 'payment-complimentary',
    category: 'Payments & Billing',
    question: 'How does complimentary plan access work?',
    answer: 'Only the verified platform owner can grant account-specific Starter, Professional, or Enterprise access in Admin → Users → Manage complimentary access. The owner chooses a plan, optional expiry, and reason, reviews the billing notice, and confirms. Grants can be replaced or revoked with retained audit history. After each successful grant or replacement, the branded confirmation email is attempted automatically for that grant revision, using a verified email address and respecting unsubscribe preferences. Duplicate attempts are blocked. If email acceptance is uncertain, access still applies; the owner should review delivery logs before resending. Recipients see their granted plan at a $0 subscription fee and its expiry in subscription settings. No-expiry grants remain subject to owner revocation. Active, trialing, past-due, paused, period-end or unverified cancelled Stripe billing must be resolved separately before a grant; this tool does not cancel or refund Stripe billing. At expiry or revocation, access returns to the account’s underlying eligible subscription or Free plan, and no paid subscription is started automatically. Transaction fees, Stripe processing, fan purchases, normal plan limits, and role/ownership rules still apply. There is no public redemption code and grants do not make users admins or reveal other users’ private content.',
  },
  {
    id: 'payment-edu',
    category: 'Payments & Billing',
    question: 'How will OlogyWood EDU student pricing work?',
    answer: 'Eligible students can request 50% off Starter or Professional after documented enrollment evidence is manually approved and a separate successful checkout completes. Enterprise is handled separately for institutions. A school email or code is evidence for manual review, not automatic ownership or enrollment verification. Eligibility lasts 12 months with a 30-day renewal grace period; pending renewal review does not clear existing eligibility or grace dates. Check deadlines and decisions on your EDU status page rather than relying on email reminders. Approval alone does not activate a paid plan or apply a discount to an existing subscription. If eligibility ends, creative work remains retained; any applicable standard-price transition requires notice and billing reconciliation. A defined 90-day school pilot does not automatically convert participants to paid billing.',
  },
  {
    id: 'payment-1',
    category: 'Payments & Billing',
    question: 'How are payments handled?',
    answer: 'We use Stripe for secure payment processing. Artists can connect their Stripe account from the Earnings & Payouts page in their Dashboard to receive payments directly. All transactions are encrypted and secure.',
  },
  {
    id: 'payment-2',
    category: 'Payments & Billing',
    question: 'What payment methods do you accept?',
    answer: 'We accept all major credit cards (Visa, Mastercard, American Express), debit cards, and digital wallets through Stripe. Payments are processed securely.',
  },
  {
    id: 'payment-3',
    category: 'Payments & Billing',
    question: 'Can I get a refund?',
    answer: 'Review the saved booking terms and discuss any cancellation or refund with the other party. For a managed booking, cancellation does not issue or guarantee an automatic refund. The platform retains verified refund observations and shows when payment review is needed. Older bookings retain their existing cancellation flow. A cancelled booking stays cancelled even if a late payment arrives.',
  },
  {
    id: 'payment-4',
    category: 'Payments & Billing',
    question: 'How do I view my earnings and sales analytics?',
    answer: 'Artists can view their earnings from Dashboard > Earnings & Payouts. This page shows total earnings, completed payments, pending amounts, and paid out totals. It also includes Release Sales Analytics with per-release breakdowns showing sales count, gross revenue, net revenue (after 1% platform fee), and release status.',
  },
  {
    id: 'payment-5',
    category: 'Payments & Billing',
    question: 'How does the deposit payment work for bookings?',
    answer: 'For a new managed booking, the saved package determines whether a deposit is required and its exact amount. A zero or absent deposit means no deposit is required before confirmation; the platform does not substitute 50%. Both parties must approve and sign the package before its booker can use Checkout. A verified required deposit makes the payment requirement ready, but the artist must still confirm the booking. Final balance is available on a confirmed saved package. Paid in full is a payment state, not proof that the event is completed. Older bookings keep their existing payment actions.',
  },
  {
    id: 'payment-6',
    category: 'Payments & Billing',
    question: 'Where can I see my booking payment status?',
    answer: 'Go to My Bookings from the user dropdown menu in the navigation bar. Each booking card shows a payment status badge: "Deposit Paid" (50% paid), "Paid in Full" (100% paid), or "Refunded" if applicable. You can also pay outstanding balances directly from this page.',
  },
  {
    id: 'payment-7',
    category: 'Payments & Billing',
    question: 'I received an email from Stripe about a failing webhook. What should I do?',
    answer: 'This typically happens when a temporary development URL expires. Go to your Stripe Dashboard \u2192 Developers \u2192 Webhooks and delete any endpoint pointing to an old or expired URL (such as a sandbox URL ending in manus.computer). Then add a new webhook endpoint using your production domain: https://ologywood.com/api/stripe/webhook (current active webhook: https://ologywood-mp6flm6c.manus.space/api/stripe/webhook). Select all relevant events (checkout.session.completed, customer.subscription.created, customer.subscription.updated, customer.subscription.deleted, invoice.paid, invoice.payment_failed, payment_intent.succeeded, charge.refunded). Copy the new Signing Secret and update it in your project\'s Settings \u2192 Payment. This does not affect existing payments \u2014 it only impacts real-time event notifications.',
  },
  {
    id: 'payment-8',
    category: 'Payments & Billing',
    question: 'How do I set up Stripe for my production site?',
    answer: 'Your Stripe test keys are automatically configured during development. To go live with real payments: (1) Complete Stripe\'s KYC verification in your Stripe Dashboard, (2) Once approved, enter your live API keys in Settings \u2192 Payment in the Ologywood management panel, (3) Add a production webhook endpoint at https://ologywood.com/api/stripe/webhook in your Stripe Dashboard \u2192 Developers \u2192 Webhooks, and (4) Update the webhook signing secret in Settings \u2192 Payment. Use test card 4242 4242 4242 4242 to verify everything works in test mode before switching to live.',
  },

  // Merch & Shop
  {
    id: 'merch-1',
    category: 'Merch & Shop',
    question: 'How does Creator Shop work for talent?',
    answer: 'Eligible creators can add merchandise, physical books, or eBooks to Creator Shop from their Dashboard. Native OlogyWood checkout uses Stripe Connect, secure order tracking, and the current 1% platform fee; physical products are fulfilled by the creator and paid eBooks unlock through protected downloads. Creators may also use an optional external-store link. Upload up to 2 product images per listing (JPEG, PNG, or WebP, max 2MB each).',
  },
  {
    id: 'merch-2',
    category: 'Merch & Shop',
    question: 'How does the Shop feature work for venues?',
    answer: 'Venues on Starter and Professional plans can showcase branded items and offers on their public profile under \"Shop & Offers.\" This works the same as artist merch but is designed for venue merchandise (branded hats, glasses, shirts), gift cards, VIP packages, and promotional offers. Add items from your Dashboard \u2192 Shop & Offers quick action. Each item links out to your own store or ordering system. Starter plans allow up to 6 items; Professional plans allow up to 15.',
  },
  {
    id: 'merch-3',
    category: 'Merch & Shop',
    question: 'What are the merch item limits per subscription tier?',
    answer: 'Free accounts cannot add merch or shop items. Starter plan ($9/month) allows up to 6 items. Professional plan ($29/month) allows up to 15 items. If you reach your limit, you\'ll see an upgrade prompt. You can deactivate items without deleting them to free up slots.',
  },

  // Project Previews
  {
    id: 'project-1',
    category: 'Project Previews',
    question: 'What are Project Previews?',
    answer: 'Project Previews let artists showcase upcoming albums, EPs, mixtapes, and other unreleased projects on their public profile. You can upload cover art, add a track list with audio snippets, and link to streaming platforms. Fans can listen to short previews and share your project on social media. This feature is designed for building anticipation before a full release.',
  },
  {
    id: 'project-2',
    category: 'Project Previews',
    question: 'How many projects and tracks can I add?',
    answer: 'Project limits depend on your subscription tier. Starter plan ($9/month) allows 1 project with up to 6 tracks and 30-second audio snippets. Professional plan ($29/month) allows 3 projects with up to 12 tracks each and 60-second audio snippets. Free accounts do not have access to Project Previews.',
  },
  {
    id: 'project-3',
    category: 'Project Previews',
    question: 'How do I manage my Project Previews?',
    answer: 'Go to your My Dashboard and click the "Projects" quick action (or navigate to /projects). Create a new project by entering a title, release type (album, EP, mixtape, etc.), and optional release date. Upload cover art (JPEG, PNG, or WebP, max 2MB). Add tracks one by one, then upload audio snippets for each track (MP3, WAV, or M4A, max 5MB). Snippets are automatically limited to your tier\'s maximum duration. You can also add an external link to Spotify, Apple Music, or Bandcamp so fans can find the full release when it drops.',
  },

  // Music & Releases
  {
    id: 'music-1',
    category: 'Music & Releases',
    question: 'How do I sell my music on Ologywood?',
    answer: 'Go to your My Dashboard and navigate to the Releases section. Upload your track, add cover art, set your price, and publish. Fans can purchase and download your music directly from your artist profile. You keep 99% of each sale (1% platform fee).',
  },
  {
    id: 'music-2',
    category: 'Music & Releases',
    question: 'How do fans purchase and download releases?',
    answer: 'Fans click the "Buy" button on a release card, which opens a secure Stripe checkout. After payment, they are redirected to a Purchase Success page with a download button. Fans can also re-download from the "My Purchases" page (accessible from the user dropdown menu in the navigation bar). Each purchase allows up to 5 downloads. A branded confirmation email with download instructions is also sent to the buyer.',
  },
  {
    id: 'music-3',
    category: 'Music & Releases',
    question: 'Where can I see my purchased music?',
    answer: 'Click your name or email in the top navigation bar to open the user dropdown menu, then select "My Purchases." This page shows all your purchased releases with cover art, artist name, purchase date, and a download button. You can also access the download link from the confirmation email sent after each purchase.',
  },
  {
    id: 'music-4',
    category: 'Music & Releases',
    question: 'I completed a purchase but the page is stuck on "Processing." What should I do?',
    answer: 'If the Purchase Success page shows "Processing your purchase," wait a few seconds for automatic verification. If it takes longer, click the "Verify Payment Now" button. The system will confirm your payment directly with Stripe and unlock your download. You will also receive a confirmation email with a link to My Purchases where you can download your track anytime.',
  },
  {
    id: 'music-5',
    category: 'Music & Releases',
    question: 'How many times can I download a purchased release?',
    answer: 'Each purchase allows up to 5 downloads. You can download from the Purchase Success page immediately after buying, or return to My Purchases anytime to download again. The remaining download count is shown on each purchase card.',
  },
  {
    id: 'music-6',
    category: 'Music & Releases',
    question: 'How do I disclose AI use in a song or release?',
    answer: 'When creating or editing a Music Release or Content Release, turn on “Disclose AI use on this release.” Choose whether the work is AI-assisted or primarily AI-generated, then select the components involved, such as writing, composition, voice, sound, production, artwork, or video. You may also name tools and add a creator explanation. When enabled, a public tag shows your creator-provided details. Leaving the switch off means no disclosure was provided; OlogyWood does not claim the work is AI-free or independently certify ownership or rights.',
  },
  {
    id: 'music-7',
    category: 'Music & Releases',
    question: 'How do I replace an improved mix on an existing single?',
    answer: 'Keep the same release so its page, sales history, revenue, and buyer access remain connected. If the release is published, choose Unpublish first. Then choose Edit, select Replace Audio, upload the improved mix, save it, and listen to confirm the new file. When everything sounds right, choose Publish or Re-publish. Archived releases now show Edit / Replace Audio directly before Re-publish. Do not delete the old release or create a new one unless the audio is a separate version, such as a remix or radio edit.',
  },


  // Content Releases
  {
    id: 'content-release-1',
    category: 'Content Releases',
    question: 'What are Content Releases?',
    answer: 'Content Releases let you sell access to content hosted anywhere — YouTube, Vimeo, Spotify, your own website, etc. You create a listing with title, description, trailer, and price. Fans purchase access on Ologywood, then get the link to watch or listen. You keep your content where it performs best; Ologywood handles the business side.',
  },
  {
    id: 'content-release-2',
    category: 'Content Releases',
    question: 'How do I sell access to my movie or film?',
    answer: 'Go to your Dashboard and click Releases. Click New Release, select Movie or Documentary as the type, fill in the title, description, and genre. Paste your YouTube or Vimeo URL (use an unlisted link for paid content). Set the access model to Ticketed and enter your price. When fans purchase, they get the Watch button that opens your video.',
  },
  {
    id: 'content-release-3',
    category: 'Content Releases',
    question: 'What access models are available for Content Releases?',
    answer: 'Five models: Free (anyone can watch), Ticketed (one-time purchase at a fixed price), Fan Club Members Only (restricted to your subscribers), Pay What You Want (fans choose their price), and Unlock After Purchase (content locked until payment). Choose the model that fits your content strategy.',
  },
  {
    id: 'content-release-4',
    category: 'Content Releases',
    question: 'How do scheduled premieres work?',
    answer: 'Set a future Premiere Date when creating your release. Fans can buy tickets in advance. 24 hours before the premiere, all ticket holders receive a reminder email with the Watch button. This is perfect for movie premieres, album drops, or live event recordings.',
  },
  {
    id: 'content-release-5',
    category: 'Content Releases',
    question: 'Do I need to host my content on Ologywood?',
    answer: 'No. Ologywood is a monetization layer, not a content host. Your content lives wherever you choose — YouTube, Vimeo, Twitch, Spotify, Apple Podcasts, SoundCloud, or your personal website. Ologywood handles discovery, ticketing, access control, and revenue. This keeps your infrastructure costs near zero.',
  },
  {
    id: 'content-release-6',
    category: 'Content Releases',
    question: 'What types of content can I release?',
    answer: 'Singles, Albums, Movies, Documentaries, Short Films, Web Series, Concerts, Livestreams, Podcast Episodes, Courses, Masterclasses, Interviews, Music Videos, and Behind the Scenes content. Choose Single for one song hosted externally. The same system works for every creator type on the platform.',
  },
  {
    id: 'content-release-preview',
    category: 'Content Releases',
    question: 'How do 30-second release previews work?',
    answer: 'Fans can sample up to 30 seconds before buying. Uploaded Music Releases generate a separate trimmed audio clip automatically when first requested; later requests reuse it. For externally hosted Content Releases, edit or create your release and upload audio or video in 30-second Preview, then save. MP3, WAV, FLAC, AAC, M4A, MP4, MOV and WebM are supported up to 20 MB and five minutes. Uploads show transfer progress, then Preparing preview while the separate processing job runs. Keep the form open until preparation finishes; Save is disabled while uploading or processing. Temporary service errors keep the previous preview and your release fields intact. Retry with the same file if prompted; do not create another release to retry an upload. Files above 20 MB need a smaller preview sample, not a larger full-content upload. The server uses only the first 30 seconds, or the whole sample if shorter. You can replace or remove the sample when editing. Existing hosted releases are unchanged and show Preview not added yet until you add a sample. Full content stays with your chosen host; the preview never reveals a paid source link, grants full access, consumes downloads or changes prices, fees or plan limits.',
  },
  {
    id: 'content-release-single',
    category: 'Content Releases',
    question: 'How do I release a single song?',
    answer: 'Open Content Releases from your creator dashboard or Workspace, choose New Release, and select Single as the release type. Add your title, optional cover art, and hosted YouTube, Spotify, or SoundCloud link, then choose your access model and optional AI-use disclosure. Publish immediately only when you are ready to make the listing public. For uploading an audio file that fans can play and download, use Music Releases instead. If saving fails, the form keeps your entries so you can correct them and retry; it does not reset your draft.',
  },
  {
    id: 'upload-downloadable-song',
    category: 'Content Releases',
    question: 'Where do I upload songs fans can download?',
    answer: 'Open My Dashboard → Music Releases, or Workspace → Create → Music Release. Choose Upload a Song, upload your full audio file (MP3, WAV, FLAC, AAC or M4A, up to 50 MB) and cover art (JPG, PNG or WebP, up to 10 MB), add the title and price, and certify your distribution rights. Choose Create Draft, then Publish from the release list. Fans can sample up to 30 seconds, purchase the song and download it; it also appears in their My Ology music library. Content Releases are for externally hosted access, and Project Previews are promotional showcases, not download listings. Professional and Enterprise allow unlimited Music Releases; Starter allows two.',
  },
  {
    id: 'content-release-cover-art',
    category: 'Content Releases',
    question: 'How do I upload or replace cover art for a Content Release?',
    answer: 'Open New Release or Edit on an existing Content Release. In Cover Art, choose Upload cover art and select a JPG, PNG, or WebP image up to 10 MB. A square image is recommended, but your artwork is not cropped. Preview the image, then Create Release or Update Release to apply it. Replace cover art and Remove cover art are available while editing; changes are not applied until you save. If an upload fails, your previous cover and other form entries stay unchanged and you can retry. Cover art appears on your creator release list and public profile release cards. It is optional for all Content Release types, including Single.',
  },

  {
    id: 'buy-music-and-content',
    category: 'Content Releases',
    question: 'How do I buy music or a Content Release?',
    answer: 'On a creator profile, uploaded Music Releases show Buy with the price, or Name Your Price. These purchases provide an audio-file download and a playable track in My Ology → Music library. Externally hosted Content Releases show Buy access or a Your price field for Pay What You Want, including the minimum. Sign in, choose the amount, and continue to secure Stripe checkout. Access is granted only after Stripe confirms payment; find it in My Ology or My Purchases under Hosted content purchases and choose Watch / Listen. A creator viewing their own hosted release sees Creator preview instead of purchasing it. Hosted access does not include an audio-file download. Free releases use Watch / Listen, and Fan Club-only releases require membership. Professional and Enterprise allow unlimited releases; Starter allows two. Publishing limits do not hide or remove an already-published song.',
  },

  {
    id: 'release-section-differences',
    category: 'Content Releases',
    question: 'Why do Music and Content Releases appear in different profile sections?',
    answer: 'Music is the uploaded-song section, shown in the profile sidebar on wider screens. Fans preview a song and buy its audio download; purchases also appear in My Ology’s music library. Content Releases appear farther down the profile and provide free, paid, or membership-based access to content hosted on YouTube, Spotify, Vimeo or another creator-chosen platform. They do not include a downloadable music file. Project Previews are a separate promotional showcase of upcoming projects and track snippets, not purchase listings. Use Music Releases to sell an audio download and Content Releases to offer hosted access. These sections stay separate so existing purchases and access rights are preserved.',
  },

  {
    id: 'reorder-profile-singles',
    category: 'Content Releases',
    question: 'How do I change the order of singles on my profile?',
    answer: 'Open Music Releases for uploaded songs, or Content Releases for externally hosted Singles, and choose Reorder Singles from the release list. For a quick walkthrough, tap How to reorder beside that button; it opens on mobile or with a keyboard without loading or changing your order. Drag a single using its handle on desktop, or use Move Up and Move Down on mobile or with your keyboard. Choose Save Order to apply the arrangement to that section of your public profile. Cancel discards unsaved moves. Only published singles are included; drafts and other content types are not moved. Reset to Newest restores the default after confirmation. Newly published singles follow your saved selections until you arrange them. Only the actual creator profile owner can save an order. Changing presentation does not change prices, fees, purchases, previews, downloads, or fan playlists. If another edit or publication changes the list, reload the current order before saving again.',
  },

  {
    id: 'edit-share-music-single',
    category: 'Content Releases',
    question: 'How do I edit a published single description or share an individual song?',
    answer: 'Open Music Releases and choose Edit Description on the uploaded single. Add or revise up to 2,000 characters, then Save Description; clearing the text removes it, and Cancel discards unsaved changes. A published single stays live during a description edit: the song, price, purchases, release order, and fan playlists do not change. Only the actual creator profile owner can edit; team membership or admin status alone is not permission. If the description changed elsewhere, reload the saved description before retrying. The existing full Edit form is still for draft-release changes. For sharing, choose Share on a published single in Music Releases or on its public profile card. Copy its individual single-page link or open Facebook, X, LinkedIn, WhatsApp, Email, Text, or Device Share. For Instagram, use the copied link in your bio or a Story link sticker. Fans land on that song with its cover art, description, public preview of up to 30 seconds, and existing purchase options; no paid audio file or private download link is shared. Draft, archived, and taken-down singles cannot be shared publicly. Nothing is posted or emailed automatically, and social sites may retain an older cached preview until refreshed.',
  },

  // Subscription & Tier Limits
  {
    id: 'tier-1',
    category: 'Payments & Billing',
    question: 'Why am I seeing an upgrade message when I try to use a feature?',
    answer: 'Some features are restricted by subscription tier to keep the platform sustainable. Free plan: 2 bookings/month. Rider Builder requires Starter ($9/mo). Contracts require Professional ($29/mo). Sponsor features require Enterprise ($79/mo). Content Releases require Starter or higher. Visit the Pricing page to upgrade instantly.',
  },
  {
    id: 'tier-2',
    category: 'Payments & Billing',
    question: 'What is included in each subscription plan?',
    answer: 'Free: Profile, browse, messaging, calendar, AI Ad Assistant, 2 bookings/month. Starter ($9/mo): Unlimited bookings, Rider Builder, Fan email updates, 2 content releases. Professional ($29/mo): Contracts and e-signatures, advanced analytics, unlimited releases, priority support. Enterprise ($79/mo): Sponsor Showcase, Sponsor Analytics, Media Kit, branded event pages.',
  },

  // Filmmaker
  {
    id: 'filmmaker-1',
    category: 'Getting Started',
    question: 'I am a filmmaker. What can I do on Ologywood?',
    answer: 'As a Filmmaker, you can: create a professional profile with your biography and reel, list your films/documentaries with trailers and sell tickets to premieres, build a Fan Club for recurring revenue, sell merchandise, get booked for event coverage or music video production, and monetize your entire catalog through Content Releases. Select Filmmaker as your talent type during onboarding.',
  },
  {
    id: 'visual-artist-1',
    category: 'Getting Started',
    question: 'I am an illustrator or visual artist. Which profile type and event category should I choose?',
    answer: 'Choose Visual Artist as your profile type for illustration, fine art, graphic design, photography, sculpture, digital art, and related creative work. When posting an exhibition, gallery opening, art fair, or similar event, choose Arts & Culture as the event category. Your profile type describes who you are; the event category describes the event.',
  },
  {
    id: 'author-writer-1',
    category: 'Getting Started',
    question: 'I am an author or writer. What can I do on OlogyWood?',
    answer: 'Choose Author / Writer as your profile type, add your writing genres and author bio, sell physical books or eBooks through Creator Shop, build reader relationships through followers and Fan Club, share book updates, promote readings and signings, and accept booking requests for panels, workshops, school visits, and speaking engagements. You remain the author, publisher, or rights holder; OlogyWood provides the commerce, access, discovery, and fan-relationship tools.',
  },
  {
    id: 'author-writer-2',
    category: 'Getting Started',
    question: 'How are physical books and eBooks handled?',
    answer: 'Physical books use the existing OlogyWood order system with inventory, shipping, pickup, tracking, refunds, and creator fulfillment. eBooks use the same secure checkout, but the file stays private and becomes downloadable only after a verified purchase. Authors must confirm they have the rights to sell every uploaded book.',
  },

  // Fan Club
  {
    id: 'fanclub-1',
    category: 'Fan Club',
    question: 'What is the Fan Club feature?',
    answer: 'Fan Club lets talent (artists, athletes, creators) create paid membership tiers for their fans. Fans subscribe monthly to get access to exclusive content, behind-the-scenes posts, and special perks. It\'s a way for talent to build recurring revenue and deepen their connection with supporters.',
  },
  {
    id: 'fanclub-2',
    category: 'Fan Club',
    question: 'How do I create a Fan Club as talent?',
    answer: 'Go to your Dashboard and click the "Fan Club" button (or navigate to /fan-club). From the Fan Club Manager, click "Create Tier" to set up membership levels with a name, monthly price, and list of perks. You can create multiple tiers at different price points. Each tier is automatically connected to Stripe for recurring payments.',
  },
  {
    id: 'fanclub-3',
    category: 'Fan Club',
    question: 'How do I join an artist\'s Fan Club?',
    answer: 'Visit the talent\'s public profile and click the "Fan Club" tab. You\'ll see available membership tiers with pricing and perks. Click "Join" on your preferred tier, which opens a Stripe checkout for the monthly subscription. Once subscribed, you\'ll have access to their exclusive members-only content.',
  },
  {
    id: 'fanclub-4',
    category: 'Fan Club',
    question: 'What is the revenue share for Fan Club subscriptions?',
    answer: 'The revenue split is 90% to the talent and 10% to Ologywood as a platform fee. For example, on a $10 monthly subscription, Ologywood\'s application fee is $1.00 and $9.00 is transferred to the talent. Under the current Stripe Connect destination-charge setup, Stripe processing charges are separate and are debited from Ologywood\'s platform balance under Stripe\'s current terms.',
  },
  {
    id: 'fanclub-5',
    category: 'Fan Club',
    question: 'What is exclusive content and how does it work?',
    answer: 'Talent can post content marked as "Members Only" from their Fan Club Manager. These posts are only visible to paying subscribers. Non-members see a lock icon with a "Join to unlock" prompt. Public posts are visible to everyone. This lets talent reward their paying fans with behind-the-scenes content, early access, or special announcements.',
  },
  {
    id: 'fanclub-6',
    category: 'Fan Club',
    question: 'How do I cancel my Fan Club membership?',
    answer: 'You can cancel your subscription anytime from the talent\'s profile Fan Club section. Your access continues until the end of your current billing period. After that, you\'ll lose access to members-only content but can rejoin at any time.',
  },

  // Promote & AI Ad Assistant
  {
    id: 'promote-1',
    category: 'Promote & Ads',
    question: 'What is the AI Ad Assistant?',
    answer: 'The AI Ad Assistant (accessible from Dashboard > Promote or /promote) generates ready-to-use social media ad copy for your events, releases, or profile. Choose your target platform (Instagram, Facebook, TikTok, YouTube, or X), select a tone, and the AI creates headlines, ad copy, hashtags, targeting suggestions, and creative direction instantly.',
  },
  {
    id: 'promote-2',
    category: 'Promote & Ads',
    question: 'How does Boost My Event work?',
    answer: 'Boost My Event is a managed promotion service. Submit a request with your budget (minimum $50), goals, target audience, preferred platforms, and timeline. The Ologywood team reviews your request and runs the ad campaign on your behalf. You can track the status (submitted, in review, in progress, completed) from the Promote page.',
  },
  {
    id: 'promote-3',
    category: 'Promote & Ads',
    question: 'Does the AI Ad Assistant cost anything?',
    answer: 'No, the AI Ad Copy Generator is free to use for all talent on the platform. It generates ad copy and suggestions that you can copy and use on your own social media ad accounts. The Boost My Event managed service has a separate fee based on your campaign budget.',
  },
  {
    id: 'promote-4',
    category: 'Promote & Ads',
    question: 'What is the Budget Calculator?',
    answer: 'The Budget Calculator on the Promote page helps you estimate how many people you can reach with a given ad spend. Enter your daily budget and campaign duration, and it provides estimated reach based on typical social media advertising costs for entertainment and events.',
  },

  // Tips & Support Artists
  {
    id: 'tips-1',
    category: 'Tips & Support',
    question: 'How do tip links work?',
    answer: 'Artists can add their Cash App, Venmo, PayPal, and Zelle handles in Edit Profile under the "Support This Artist" section. These appear on the artist\'s public profile as subtle branded badges. Fans can click to tip directly through their preferred payment app. Tips go directly to the artist with zero platform fees.',
  },
  {
    id: 'tips-2',
    category: 'Tips & Support',
    question: 'How do I set up my tip links as an artist?',
    answer: 'Go to Dashboard > Edit Profile and scroll to the "Support This Artist" card. Enter your username or handle for Cash App, Venmo, PayPal, and/or Zelle. Click Save. Your tip links will appear on your public profile for fans to use.',
  },
  {
    id: 'tips-3',
    category: 'Tips & Support',
    question: 'Does Ologywood take a cut from tips?',
    answer: 'No. Tips go directly from the fan to the artist through their chosen payment app (Cash App, Venmo, PayPal, or Zelle). Ologywood does not process or take any fees from tips.',
  },

  // Notifications
  {
    id: 'notifications-1',
    category: 'Notifications',
    question: 'How do notifications work?',
    answer: 'The bell icon in the navigation bar shows unread in-app alerts for supported events, such as bookings, messages, contracts, reviews, and payments. Click an alert to open its relevant page. Messaging alerts are coalesced per conversation and use generic text without private bodies or names. Normal pending message requests open Personal inbox → Requests; hidden or spam requests and internal notes do not alert. See the Messaging guide for details. This messaging upgrade adds no email or offline/background push delivery; other event emails follow their existing workflows.',
  },
  {
    id: 'notifications-2',
    category: 'Notifications',
    question: 'How do I manage my notifications?',
    answer: 'Click the bell icon to review alerts, mark individual alerts as read, mark all as read, or delete them. Mark all read clears alerts only, not unread conversation messages. Reading the visible latest messages in a conversation clears its associated bell alert. Control messaging alerts with Message Notifications in account Settings. Only new events after the messaging upgrade create alerts; no historical requests or messages are backfilled. The existing browser notification permission flow is unchanged.',
  },

  {
    id: 'schedule-1', category: 'Booking & Contracts', question: 'How do I schedule radio interviews and several appointments in one day?',
    answer: 'Open Workspace → Schedule. Choose Add appointment for radio or podcast interviews, appearances, rehearsals, performances or private commitments. Enter the date, start and end times and named timezone. Add an end date for overnight activity. Multiple non-overlapping appointments can share a day; preparation time before and travel time after reserve extra space. These private or unpaid appointments do not require checkout and do not create a paid booking. Use Day or Week for a chronological agenda. Existing confirmed bookings and active Ology Live time slots use the same conflict checks. Old bookings without a reliable end time remain date-level reservations; their original records are not rewritten.'
  },
  {
    id: 'schedule-2', category: 'Booking & Contracts', question: 'How do all-day blocks, team access and Schedule reminders work?',
    answer: 'Turn on All day only when the whole calendar day should be reserved. The named timezone determines that day, including daylight-saving changes. Timed appointments reserve only their actual duration plus optional buffers. A collaborator must have Manage Calendar permission to see or edit the owner’s Schedule; calendar notes and titles are not public. Choose an in-app reminder when creating a private appointment. Reminders appear in the notification bell as Schedule or the inbox refreshes while you are signed in; there is no email or offline/background delivery guarantee. Turn reminder notifications on or off in Settings. Cancel or edit private appointments from Schedule; manage marketplace bookings and Live sessions in their original screens.'
  },
  // Following & Fans
  {
    id: 'fans-1',
    category: 'Following & Fans',
    question: 'How do I follow an artist?',
    answer: "Visit an artist's profile and click \"Follow.\" View artists you follow in My Ology → Following. Following only adds the artist to your list; it does not subscribe you to email or share your email address. After following, choose the separate optional Email updates control for that artist if you want to share your name and email for creator updates. You can revoke that permission later without unfollowing.",
  },
  {
    id: 'fans-2',
    category: 'Following & Fans',
    question: 'What is the Send Update feature?',
    answer: "Eligible paid creators can compose a branded update in the Fans section for followers who separately opted in to that creator’s updates, have a verified email, and have not globally blocked creator updates. It does not email all followers. Review the current eligible count, write and preview the subject and message, then choose Confirm Send. Send results show accepted, failed, and skipped counts; acceptance is not a delivery guarantee.",
  },
  {
    id: 'fans-3',
    category: 'Following & Fans',
    question: 'How do I leave a review for an artist?',
    answer: 'After attending a performance or purchasing a release, visit the artist\'s profile and scroll to the Reviews section. Click "Write a Review" to rate the artist and share your experience. Reviews help other fans and venues make informed booking decisions.',
  },

  // Profile & Settings
  {
    id: 'profile-1',
    category: 'Profile & Settings',
    question: 'How do I upload photos to my profile?',
    answer: 'Go to Dashboard > Edit Profile > Media Gallery. Click "Add Photos" to upload images. We automatically optimize images for performance. Your profile photo appears on browse cards, search results, and your public profile.',
  },
  {
    id: 'profile-2',
    category: 'Profile & Settings',
    question: 'How do I manage my availability?',
    answer: 'Artists can set their availability calendar in Dashboard > Availability. Mark dates when you are available to perform and block out unavailable dates. Venues will see your availability when browsing your profile, preventing scheduling conflicts.',
  },
  {
    id: 'profile-3',
    category: 'Profile & Settings',
    question: 'Can I change my subscription plan?',
    answer: 'Yes, you can upgrade or downgrade your subscription tiers anytime from your Dashboard or Account Settings. Changes take effect immediately. Upgrades are prorated; downgrades apply at the next billing cycle. Visit the Pricing page to compare plans.',
  },
  {
    id: 'profile-4',
    category: 'Profile & Settings',
    question: 'How do I add social media links to my profile?',
    answer: 'Go to Dashboard > Edit Profile and scroll to the Social Links section. Add your Instagram, Twitter/X, Facebook, YouTube, Spotify, SoundCloud, TikTok, or website URL. These appear as clickable icons on your public artist profile.',
  },
  {
    id: 'profile-5',
    category: 'Profile & Settings',
    question: 'What is a Sandbox Post?',
    answer: 'A Sandbox Post is a playful, one-at-a-time update directly beneath your profile bio. Talent can share up to 600 characters with an optional image or 30-second video. There are no comments, downvotes, reaction counts, or public post history. Use it to share what you are creating, promoting, thinking about, or celebrating right now.',
  },
  {
    id: 'profile-6',
    category: 'Profile & Settings',
    question: 'What happens when I replace or share a Sandbox Post?',
    answer: 'Publishing a new Sandbox Post permanently deletes the current post row from OlogyWood’s active database and replaces it at the same clean share link. The old post cannot be restored. Share buttons support social networks, email, text, copy link, and your device sharing menu. The shared link always resolves to your current post, so a replaced or deleted version is no longer shown. Limited security logs or provider backups may remain only as described in the Privacy Policy.',
  },

  // Event Ticketing
  {
    id: 'ticketing-1',
    category: 'Event Ticketing',
    question: 'How do I sell tickets for my event?',
    answer: 'After creating an event from your Dashboard, click the ticket icon next to the event. This opens the Ticket Management page where you can add ticket tiers (e.g., General Admission, VIP, Early Bird) with custom names, prices, and capacity limits. Once tiers are created, a "Get Tickets" section automatically appears on your event\'s public page for fans to purchase.',
  },
  {
    id: 'ticketing-2',
    category: 'Event Ticketing',
    question: 'What are the fees for selling tickets?',
    answer: 'Ologywood charges a flat $0.99 service fee per ticket, plus standard Stripe payment processing (2.9% + $0.30). There are no hidden fees, no percentage-based platform cuts, and no long-term contracts. This is significantly lower than traditional ticketing platforms.',
  },
  {
    id: 'ticketing-3',
    category: 'Event Ticketing',
    question: 'How do ticket tiers work?',
    answer: 'Ticket tiers let you offer different ticket types for the same event. For example, you might have General Admission at $25, VIP at $75, and Early Bird at $15. Each tier has its own name, description, price, total capacity, and maximum per-order limit. You can also set sale start and end dates to control when each tier goes on sale.',
  },
  {
    id: 'ticketing-4',
    category: 'Event Ticketing',
    question: 'How do promo codes work?',
    answer: 'Event organizers can create promo codes from the Ticket Management page under the "Promos" tab. Set a code name (e.g., EARLYBIRD20), choose percentage or fixed dollar discount, set optional max uses, and minimum ticket requirements. Fans enter the code on the ticket purchase page to see their discount applied before checkout.',
  },
  {
    id: 'ticketing-5',
    category: 'Event Ticketing',
    question: 'How does QR code check-in work at the door?',
    answer: 'After purchasing tickets, buyers receive QR codes on their confirmation page and via email. At the event, venue staff open the Check-In page (accessible from Ticket Management) on any phone or tablet. Scan QR codes using the camera or enter ticket codes manually. The system validates the ticket in real-time, prevents duplicate scans, and shows live attendance stats.',
  },
  {
    id: 'ticketing-6',
    category: 'Event Ticketing',
    question: 'Can I transfer or gift a ticket to someone else?',
    answer: 'Yes! On the ticket confirmation page or in My Tickets, click "Transfer" on any valid ticket. Enter the recipient\'s email address and they will receive an email with a link to accept the transfer. Once accepted, the ticket is reassigned to the new owner with a fresh QR code. The original ticket becomes invalid.',
  },
  {
    id: 'ticketing-7',
    category: 'Event Ticketing',
    question: 'Where can I find my purchased tickets?',
    answer: 'Go to "My Tickets" from the navigation menu. This page shows all your purchased tickets organized by event, with QR codes for check-in, event details, and the option to transfer tickets. You also receive a confirmation email with your ticket details and QR codes after every purchase.',
  },
  {
    id: 'ticketing-8',
    category: 'Event Ticketing',
    question: 'How do I view ticket sales analytics?',
    answer: 'From the Ticket Management page, click the "Analytics" tab. You\'ll see total revenue, tickets sold vs. available, sell-through percentages per tier, and a list of recent orders. This helps you track performance and optimize pricing for future events.',
  },

  // Events
  {
    id: 'events-1',
    category: 'Events',
    question: 'How do events work on Ologywood?',
    answer: 'Venues and artists can create events from their Dashboard with details like date, time, location, description, and ticket tiers. Events appear on the Events page where fans can discover them, purchase tickets, and connect with organizers directly through the platform.',
  },
  {
    id: 'events-2',
    category: 'Events',
    question: 'How do I create an event?',
    answer: 'Go to your Dashboard and click "Create Event". Fill in the event name, date, time, description, and location. Once published, your event will be visible on the Events page. Then add ticket tiers from the Ticket Management page to start selling tickets.',
  },

  // Disputes
  {
    id: 'disputes-1',
    category: 'Disputes',
    question: 'What is a dispute and how do I file one?',
    answer: 'If you have a payment issue with a booking \u2014 such as a no-show, unauthorized charge, or service not delivered \u2014 you can file a dispute directly with your bank or card issuer. Stripe, our payment processor, handles the entire chargeback and dispute process in accordance with card network rules (Visa, Mastercard, etc.). You can also report issues through the booking details page to flag concerns to the other party.',
  },
  {
    id: 'disputes-2',
    category: 'Disputes',
    question: 'How long does it take to resolve a dispute?',
    answer: 'Payment disputes and chargebacks are managed by Stripe and follow card network timelines, which typically take 60-90 days for a final resolution. Stripe will notify the relevant parties throughout the process. For non-payment issues (e.g., communication problems or scheduling conflicts), use the Report Issue feature on the booking page to flag concerns directly.',
  },
  {
    id: 'disputes-3',
    category: 'Disputes',
    question: 'What evidence should I provide when filing a dispute?',
    answer: 'Include any relevant details such as screenshots of messages, contract terms, payment receipts, photos, or videos that support your claim. The more evidence you provide, the faster and more accurately our team can resolve the issue.',
  },

  // Reviews
  {
    id: 'reviews-1',
    category: 'Reviews',
    question: 'How do I leave a review?',
    answer: 'After a completed booking, both artists and venues can leave reviews for each other from the booking details page. Reviews include a star rating and written feedback. Fans can also leave reviews on purchased music releases from the artist profile or My Purchases page.',
  },
  {
    id: 'reviews-2',
    category: 'Reviews',
    question: 'Can I edit or delete a review?',
    answer: 'Currently, reviews cannot be edited once submitted. If you believe a review violates our community guidelines or is fraudulent, contact support@ologywood.com and our team will investigate.',
  },

  // Platform Setup (Admin)
  {
    id: 'setup-1',
    category: 'Platform Setup',
    question: 'How do I update my Stripe webhook endpoint after deployment?',
    answer: 'After deploying your site, go to the Stripe Dashboard \u2192 Developers \u2192 Webhooks. Remove any old endpoints pointing to expired development URLs. Click \"Add endpoint\" and enter your production webhook URL: https://ologywood.com/api/stripe/webhook (current active: https://ologywood-mp6flm6c.manus.space/api/stripe/webhook). Select the events to listen for: checkout.session.completed, customer.subscription.created, customer.subscription.updated, customer.subscription.deleted, invoice.paid, invoice.payment_failed, payment_intent.succeeded, payment_intent.payment_failed, charge.refunded, payout.paid, and payout.failed. Save the endpoint, then copy the new Signing Secret and update it in your project\'s Settings \u2192 Payment panel.',
  },
  {
    id: 'setup-2',
    category: 'Platform Setup',
    question: 'Why is Stripe sending me emails about failing webhooks?',
    answer: 'Stripe sends these emails when it cannot reach your webhook endpoint URL. The most common cause is that the URL points to an old development/sandbox server that has been shut down or restarted. This does not affect existing payments or payouts. To fix it: (1) Go to Stripe Dashboard \u2192 Developers \u2192 Webhooks, (2) Delete the failing endpoint, (3) If you still need webhooks, add a new endpoint with your current production URL (https://ologywood.com/api/stripe/webhook or https://ologywood-mp6flm6c.manus.space/api/stripe/webhook). If you are only in test mode and not actively testing webhooks, you can safely remove the old endpoint to stop the emails.',
  },

  // Enterprise & Sponsors
  {
    id: 'enterprise-1',
    category: 'Enterprise & Sponsors',
    question: 'What is the Enterprise tier?',
    answer: 'The Enterprise tier ($79/month or $790/year) is our top-level plan designed for established artists with brand partnerships. It includes everything in the Professional plan plus: Sponsor Showcase (up to 5 sponsor slots on your profile and event pages), Sponsor Analytics (track impressions, clicks, and CTR for each sponsor), Auto-generated Media Kit (shareable press kit with your platform stats, bio, and achievements), and sponsor logo integration on ticket confirmation emails.',
  },
  {
    id: 'enterprise-2',
    category: 'Enterprise & Sponsors',
    question: 'How does the Sponsor Showcase work?',
    answer: 'Enterprise artists can add up to 5 sponsor slots from their Dashboard under the Sponsors section. For each sponsor, upload a logo, enter the company name, website URL, and optional description. Active sponsors appear in a "Sponsored By" section on your public artist profile and on all your event pages. Each sponsor\'s impressions and clicks are tracked automatically so you can report results to your brand partners.',
  },
  {
    id: 'enterprise-3',
    category: 'Enterprise & Sponsors',
    question: 'What is Sponsor Analytics?',
    answer: 'Sponsor Analytics is a dedicated dashboard (accessible from Dashboard > Sponsor Analytics) that shows how your sponsors are performing. Track total impressions (how many times sponsor logos were seen), clicks (how many times fans clicked through to sponsor websites), click-through rate (CTR), and breakdowns by source (profile views vs. event page views). Use these metrics to demonstrate value to your sponsors and negotiate better deals.',
  },
  {
    id: 'enterprise-4',
    category: 'Enterprise & Sponsors',
    question: 'What is the Media Kit feature?',
    answer: 'The Media Kit is an auto-generated, shareable press page that showcases your platform stats, bio, achievements, genres, and contact information. Access it from Dashboard > Media Kit. You can toggle it public or private and share the link with potential sponsors, labels, or press. It pulls your real platform data (followers, bookings, reviews) to create a professional pitch document.',
  },
  {
    id: 'enterprise-5',
    category: 'Enterprise & Sponsors',
    question: 'Do sponsor logos appear on ticket confirmation emails?',
    answer: 'Yes. When fans purchase tickets to your events, the confirmation email includes a "Sponsored By" section with your active sponsors\' logos and links. This gives your sponsors additional exposure beyond just your profile and event pages.',
  },
  {
    id: 'enterprise-6',
    category: 'Enterprise & Sponsors',
    question: 'Can I track which source generates the most sponsor engagement?',
    answer: 'Yes. Sponsor Analytics breaks down impressions and clicks by source: "profile" (from your artist profile page) and "event" (from your event detail pages). This helps you understand where fans interact with your sponsors most and optimize placement accordingly.',
  },

  // Athletes & NIL
  {
    id: 'athlete-1',
    category: 'Athletes & NIL',
    question: 'How does Ologywood work for athletes?',
    answer: 'Ologywood is purpose-built for athletes alongside artists and creators. When you sign up and select "Athlete" as your talent type, you get a profile tailored to your sport with fields for position, team, stats, achievements, and highlight reels. You can accept bookings for appearances, autograph signings, speaking engagements, camps/clinics, and brand endorsements — each with its own professional rider template.',
  },
  {
    id: 'athlete-2',
    category: 'Athletes & NIL',
    question: 'What is the NIL Engagement Contract?',
    answer: 'The NIL Engagement Contract is a versioned, auto-generated athlete booking document with parties, services, compensation, separated platform/processing/representative fees, term and termination provisions, media rights, optional proposed protections, and e-signatures. It is a readiness template—not a certification of NCAA, institutional, state, or federal compliance. Review it with your institution and qualified sports counsel before signing.',
  },
  {
    id: 'athlete-3',
    category: 'Athletes & NIL',
    question: 'How do I set up my athlete profile?',
    answer: 'After selecting "Athlete" during onboarding (or changing your talent type in Edit Profile), you\'ll see sport-specific fields: select your sport, enter your position, team, key stats, and achievements. Upload highlight clips (up to 10 short videos categorized by type: Highlights, Training, Game Day, Behind-the-Scenes). Set your availability calendar so brands and venues can see when you\'re open for bookings.',
  },
  {
    id: 'athlete-4',
    category: 'Athletes & NIL',
    question: 'What types of bookings can athletes accept?',
    answer: 'Athletes can accept 5 booking types: (1) Appearances — meet & greets, event appearances, public events. (2) Autograph Signings — dedicated signing sessions. (3) Speaking Engagements — keynotes, panels, motivational talks. (4) Camps/Clinics — sports camps, training clinics, youth programs. (5) Brand Endorsements/NIL Deals — sponsored content, brand partnerships. Each type has its own rider template with relevant sections.',
  },
  {
    id: 'athlete-5',
    category: 'Athletes & NIL',
    question: 'How does the Video Portfolio work?',
    answer: 'Talent can add up to 10 Video Portfolio clips, each no longer than two minutes or larger than 100 MB. Upload MP4, MOV, WebM, AVI, or MKV, or paste a supported YouTube or Vimeo URL. OlogyWood securely converts AVI, MKV, and browser-incompatible MOV files to a browser-ready MP4 and creates the thumbnail for you. Each clip receives a title and category, appears on your public profile, and can be opened and shared.',
  },
  {
    id: 'athlete-6',
    category: 'Athletes & NIL',
    question: 'Does Ologywood certify that my NIL contract is compliant?',
    answer: 'No. Ologywood provides a versioned athlete contract and educational readiness checks, but it does not certify NCAA, conference, institutional, state, or federal compliance and does not determine eligibility. Review every agreement with your institution\'s compliance office and qualified sports counsel before signing.',
  },
  {
    id: 'athlete-7',
    category: 'Athletes & NIL',
    question: 'How does the athlete booking dashboard work?',
    answer: 'Your dashboard shows "Incoming Requests" with the venue/brand name, date, booking type, proposed budget, and event details. You can Accept, Decline, or Counter any offer. Counter offers let you propose a different amount with a message. Once accepted, you can generate the NIL Engagement Contract directly from the dashboard. A visual status indicator tracks whether the contract is pending, signed by one party, or fully executed.',
  },
  {
    id: 'athlete-8',
    category: 'Athletes & NIL',
    question: 'Can athletes sell merchandise on the platform?',
    answer: 'Yes! Athletes have full access to the Merch feature. Upload product images, set prices, and offer pre-pay merchandise — fans order and pay upfront, you produce and ship. This is perfect for custom jerseys, signed memorabilia, training gear, or branded apparel. You keep 100% of merch revenue with zero platform commission.',
  },
  {
    id: 'athlete-9',
    category: 'Athletes & NIL',
    question: 'How does the Fan Club work for athletes?',
    answer: 'Athletes can create Fan Club membership tiers just like artists. Post exclusive content categorized by type: Training Clips, Game Day footage, Behind-the-Scenes content, and Q&A Sessions. Fans subscribe monthly through Stripe. Non-members see a blurred paywall preview with a "Subscribe to Unlock" button. Members can like posts and leave comments, and athletes can reply directly to fan questions.',
  },
  {
    id: 'athlete-10',
    category: 'Athletes & NIL',
    question: 'Where is the NIL Compliance Center?',
    answer: 'Sign in with an Athlete profile, open My Dashboard, and select NIL Compliance Center, or go to /nil-compliance. The private center stores your athletic status, institution and eligibility details, representative information, NIL deal log, proposed reporting reminders, submission attestations, evidence, and audit history. These private records do not appear on your public profile.',
  },
  {
    id: 'athlete-11',
    category: 'Athletes & NIL',
    question: 'Does Ologywood limit athlete-agent fees to 5%?',
    answer: 'Ologywood\'s optional proposed-protection workflow blocks an entered representative fee above 5% only for a covered student-athlete endorsement contract. The Protect College Sports Act of 2026 remains proposed, not enacted, and Ologywood does not decide whether a person or agreement is legally covered. Platform service fees and Stripe processing fees are separate from athlete-agent compensation. Consult qualified sports counsel.',
  },
  {
    id: 'athlete-12',
    category: 'Athletes & NIL',
    question: 'How do NIL reporting reminders work?',
    answer: 'When you choose the optional proposed Division I workflow and your private log reaches $600 from the same source during the rolling 12-month window, Ologywood calculates a five-day agreement reminder. After you record received compensation, it calculates a thirty-day compensation reminder. Reminders refresh when you open the NIL tools. Ologywood does not submit or verify disclosures; you record the recipient and attest when you have submitted them.',
  },
  {
    id: 'athlete-13',
    category: 'Athletes & NIL',
    question: 'How are NIL fees shown?',
    answer: 'The private NIL deal log separates athlete gross compensation, athlete-agent or representative compensation, Ologywood technology marketplace service fees, and Stripe payment-processing fees. Ologywood does not act as an athlete agent or charge the representative fee. Current platform rates do not change because you use the readiness tools.',
  },
  {
    id: 'athlete-14',
    category: 'Athletes & NIL',
    question: 'Can I keep proof that I made an NIL disclosure?',
    answer: 'Yes. You can record the recipient and submission status, attest that the information is accurate, and optionally upload a PDF or image as private evidence. Files are stored under your account and opened through an owner-authorized link. Ologywood records your action but does not file the disclosure or certify that it was sufficient.',
  },

  // Ology Live
  {
    id: 'ology-live-1',
    category: 'Ology Live',
    question: 'What is Ology Live?',
    answer: 'Ology Live is a virtual experience marketplace built into Ologywood. Talent (artists, athletes, creators) can host paid live sessions — gaming, Q&A/AMA, music listening parties, fitness workouts, workshops, photography, film breakdowns, creative sessions, and brand building — on platforms like Twitch, Discord, Zoom, FaceTime, Google Meet, or YouTube Live. Fans browse, book, and join sessions in real time.',
  },
  {
    id: 'ology-live-2',
    category: 'Ology Live',
    question: 'How do I host an Ology Live session as talent?',
    answer: 'Go to your Dashboard and click "Ology Live." Create an experience by choosing a category, setting a title, description, duration (15-120 min), price, capacity type (one-on-one, small group, or broadcast), and your preferred platform. Add available time slots so fans can book. Once a fan books, you receive a notification and can share the session link.',
  },
  {
    id: 'ology-live-3',
    category: 'Ology Live',
    question: 'How do I book and join an Ology Live session as a fan?',
    answer: 'Browse Ology Live from the navigation menu to discover available sessions by category, price, and talent. Select an experience, pick an available time slot, add optional notes, and confirm your booking. Before the session starts, you can submit questions for the talent to answer live. A countdown timer shows when the session begins, and a Join button activates 5 minutes before start time.',
  },
  {
    id: 'ology-live-4',
    category: 'Ology Live',
    question: 'What is the Submit a Question feature?',
    answer: 'Fans who have booked a session can submit up to 5 questions (5-500 characters each) before or during the session. Talent sees all submitted questions in their dashboard and can mark them as answered during the live session. This creates a structured, interactive Q&A experience that makes every session personal and engaging.',
  },
  {
    id: 'ology-live-5',
    category: 'Ology Live',
    question: 'How much can I earn with Ology Live?',
    answer: 'You set your own price per session — from $5 to $500+. Choose one-on-one for premium pricing, small group for moderate pricing with multiple attendees, or broadcast for lower per-person pricing at scale. Track your Ology Live earnings separately in the Earnings tab of your Ology Live dashboard, with charts showing revenue over time.',
  },
  {
    id: 'ology-live-6',
    category: 'Ology Live',
    question: 'What session categories are available?',
    answer: 'Ology Live supports 10 categories: Gaming, Music/Listening Party, Fitness/Workout, Q&A/AMA, Workshop/Tutorial, Photography, Film/Content Review, Creative Session, Brand Building, and Other. Each category helps fans discover the type of experience they want.',
  },

  // Support & Contact
  {
    id: 'support-1',
    category: 'Support & Contact',
    question: 'How do I contact support?',
    answer: 'Use the Contact Us form, email support@ologywood.com, or select the OlogyWood AI sparkle icon in the header. We typically respond within 24 hours.',
  },
  {
    id: 'support-2',
    category: 'Support & Contact',
    question: 'What are your support hours?',
    answer: 'Our support team is available Monday through Friday, 9 AM to 6 PM EST. For urgent issues, use the in-app chat for faster response.',
  },
  {
    id: 'support-3',
    category: 'Support & Contact',
    question: 'How do I report a problem or issue?',
    answer: 'Contact support@ologywood.com with details about what happened, including screenshots if possible. You can also use the Contact Us page or the chat widget. We will investigate and respond within 24 hours.',
  },
];

export function getRequestedHelpArticle(search: string): FAQItem | undefined {
  const id = new URLSearchParams(search).get('article');
  return faqItems.find(item => item.id === id);
}

const EDU_HELP_CATEGORY = 'EDU & Professional Toolbelt';
const isEduHelpArticle = (item: FAQItem) => item.id.startsWith('edu-') || item.category === 'Professional Toolbelt' || item.id === 'payment-edu';

export default function Help() {
  const search = useSearch();
  const [searchTerm, setSearchTerm] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<string>('All');

  // Set SEO meta tags
  useEffect(() => {
    setMetaTags(pageMetaTags.help);
  }, []);

  useEffect(() => {
    const article = getRequestedHelpArticle(search);
    if (!article) return;
    setSelectedCategory(article.category);
    setExpandedId(article.id);
    const frame = requestAnimationFrame(() => {
      const element = document.getElementById(article.id);
      element?.scrollIntoView({ block: 'start', behavior: 'auto' });
      element?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [search]);

  const categories = ['All', EDU_HELP_CATEGORY, ...new Set(faqItems.map(item => item.category))];
  
  const filteredFAQs = faqItems.filter(item => {
    const matchesSearch = item.question.toLowerCase().includes(searchTerm.toLowerCase()) ||
                         item.answer.toLowerCase().includes(searchTerm.toLowerCase());
    const matchesCategory = selectedCategory === 'All' ||
      (selectedCategory === EDU_HELP_CATEGORY ? isEduHelpArticle(item) : item.category === selectedCategory);
    return matchesSearch && matchesCategory;
  });

  return (
    <div className="min-h-screen flex flex-col">
      <SiteHeader />
      <div className="flex-1 bg-gradient-to-br from-slate-50 to-slate-100">
      {/* Header */}
      <div className="bg-gradient-to-r from-purple-600 to-purple-700 text-white py-12">
        <div className="max-w-4xl mx-auto px-4">
          <h1 className="text-4xl font-bold mb-4">Help Center</h1>
          <p className="text-purple-100 text-lg">Find answers to common questions about Ologywood</p>
        </div>
      </div>

      {/* Search Bar */}
      <div className="max-w-4xl mx-auto px-4 py-8">
        <div className="relative">
          <Search className="absolute left-4 top-3.5 text-gray-400 z-10" size={20} />
          <input
            type="text"
            placeholder="Search help articles..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full pl-12 pr-10 py-3 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500"
          />
          {searchTerm && (
            <button
              type="button"
              onClick={() => setSearchTerm('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
              aria-label="Clear search"
            >
              <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          )}
        </div>
      </div>

      <section className="max-w-4xl mx-auto px-4 mb-8" aria-labelledby="public-guide-title">
        <h2 id="public-guide-title" className="text-xl font-semibold mb-3">Professional Toolbelt guides</h2>
        <p className="text-sm text-gray-600 mb-4">Read the expanded music-rights guides on their own public pages. Existing Help links and the browser-only learning checklist remain available below.</p>
        <ul className="grid gap-3 sm:grid-cols-3">{PROFESSIONAL_GUIDES.map(guide => <li key={guide.slug} className="rounded-lg border bg-white p-4"><Link href={`/guides/${guide.slug}`} className="font-semibold text-purple-700 underline">{guide.title}</Link><p className="mt-2 text-sm text-gray-600">{guide.description}</p></li>)}</ul>
      </section>

      {/* Category Filter */}
      <div className="max-w-4xl mx-auto px-4 mb-8">
        <div className="flex flex-wrap gap-2">
          {categories.map(category => (
            <button
              key={category}
              onClick={() => setSelectedCategory(category)}
              className={`px-4 py-2 rounded-full font-medium transition-colors ${
                selectedCategory === category
                  ? 'bg-purple-600 text-white'
                  : 'bg-white text-gray-700 border border-gray-300 hover:bg-gray-50'
              }`}
            >
              {category}
            </button>
          ))}
        </div>
        {selectedCategory === EDU_HELP_CATEGORY && (
          <p className="mt-3 rounded-lg border border-purple-100 bg-purple-50 px-4 py-3 text-sm text-purple-900">
            EDU &amp; Professional Toolbelt brings student enrollment, verification, school pilots, rights education, royalty mapping, sync/radio preparation, and release-readiness guidance into one place.
          </p>
        )}
      </div>

      {/* FAQ Items */}
      <div className="max-w-4xl mx-auto px-4 pb-12">
        {filteredFAQs.length > 0 ? (
          <div className="space-y-3">
            {filteredFAQs.map(item => (
              <div key={item.id} id={item.id} className="scroll-mt-24 bg-white rounded-lg border border-gray-200 shadow-sm hover:shadow-md transition-shadow">
                <button
                  type="button"
                  aria-expanded={expandedId === item.id}
                  aria-controls={`${item.id}-answer`}
                  onClick={() => setExpandedId(expandedId === item.id ? null : item.id)}
                  className="w-full px-6 py-4 flex items-start justify-between text-left hover:bg-gray-50 transition-colors"
                >
                  <div className="flex-1">
                    <h3 className="font-semibold text-gray-900">{item.question}</h3>
                    <p className="text-sm text-gray-500 mt-1">{item.category}</p>
                  </div>
                  <ChevronDown
                    size={20}
                    className={`text-purple-600 flex-shrink-0 ml-4 transition-transform ${
                      expandedId === item.id ? 'transform rotate-180' : ''
                    }`}
                  />
                </button>
                {expandedId === item.id && (
                  <div id={`${item.id}-answer`} className="px-6 py-4 border-t border-gray-200 bg-gray-50">
                    <p className="text-gray-700 leading-relaxed">{item.answer}</p>
                    {TOOLBELT_GUIDE_SLUGS[item.id] && <p className="mt-4"><Link href={`/guides/${TOOLBELT_GUIDE_SLUGS[item.id]}`} className="font-semibold text-purple-700 underline underline-offset-2">Read the expanded standalone guide</Link></p>}
                    {item.id === 'public-profile-discovery' && <p className="mt-4 flex flex-wrap gap-4 text-sm"><Link href="/browse" className="text-purple-700 underline">Talent directory</Link><Link href="/venues" className="text-purple-700 underline">Venue directory</Link></p>}
                    {item.category === 'Professional Toolbelt' && item.reviewed && <p className="mt-4 text-xs font-medium uppercase tracking-wide text-gray-500">Last reviewed: {item.reviewed}</p>}
                    {item.category === 'Professional Toolbelt' && item.sources && (
                      <div className="mt-3 rounded-lg border border-gray-200 bg-white p-3">
                        <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Official sources</p>
                        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
                          {item.sources.map(source => <a key={source.url} href={source.url} target="_blank" rel="noreferrer" className="text-sm text-purple-700 underline underline-offset-2 hover:text-purple-900">{source.label}</a>)}
                        </div>
                      </div>
                    )}
                    {item.category === 'Professional Toolbelt' && <IndustryGlossary />}
                    {item.category === 'Professional Toolbelt' && <ProfessionalToolbeltChecklist />}
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="text-center py-12">
            <p className="text-gray-500 text-lg">No results found. Try a different search term.</p>
          </div>
        )}
      </div>

      {/* Contact Support Section */}
      <div className="bg-white border-t border-gray-200 py-12">
        <div className="max-w-4xl mx-auto px-4">
          <h2 className="text-2xl font-bold text-gray-900 mb-8">Still need help?</h2>
          <div className="grid md:grid-cols-3 gap-6">
            {/* Email */}
            <div className="text-center">
              <div className="inline-flex items-center justify-center w-12 h-12 bg-purple-100 rounded-full mb-4">
                <Mail className="text-purple-600" size={24} />
              </div>
              <h3 className="font-semibold text-gray-900 mb-2">Email Support</h3>
              <p className="text-gray-600 mb-4">support@ologywood.com</p>
              <p className="text-sm text-gray-500">Response time: 24 hours</p>
            </div>

            {/* Chat */}
            <div className="text-center">
              <div className="inline-flex items-center justify-center w-12 h-12 bg-purple-100 rounded-full mb-4">
                <MessageCircle className="text-purple-600" size={24} />
              </div>
              <h3 className="font-semibold text-gray-900 mb-2">Live Chat</h3>
              <p className="text-gray-600 mb-4">Available in your dashboard</p>
              <p className="text-sm text-gray-500">Mon-Fri, 9 AM - 6 PM EST</p>
            </div>

            {/* Phone */}
            <div className="text-center">
              <div className="inline-flex items-center justify-center w-12 h-12 bg-purple-100 rounded-full mb-4">
                <Phone className="text-purple-600" size={24} />
              </div>
              <h3 className="font-semibold text-gray-900 mb-2">Phone Support</h3>
              <p className="text-gray-600 mb-4">+1 (678) 525-0891</p>
              <p className="text-sm text-gray-500">Mon-Fri, 9 AM - 6 PM EST</p>
            </div>
          </div>
        </div>
      </div>

      {/* Contact Form CTA */}
      <div className="bg-gradient-to-r from-purple-600 to-purple-700 text-white py-12">
        <div className="max-w-4xl mx-auto px-4 text-center">
          <h2 className="text-2xl font-bold mb-4">Can't find what you're looking for?</h2>
          <p className="text-purple-100 mb-6">Send us a message and our support team will get back to you shortly.</p>
          <a
            href="/contact"
            className="inline-block bg-white text-purple-600 font-semibold px-8 py-3 rounded-lg hover:bg-purple-50 transition-colors"
          >
            Contact Us
          </a>
        </div>
      </div>
      </div>

    </div>
  );
}
