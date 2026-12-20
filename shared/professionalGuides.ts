import { PROFESSIONAL_GUIDE_METADATA } from './professionalGuideMeta';

export interface ProfessionalGuideContent {
  slug: string;
  title: string;
  description: string;
  sections: { heading: string; paragraphs: string[] }[];
  sources: { label: string; url: string }[];
  reviewedAt: string;
}

export const PROFESSIONAL_GUIDE_DISCLAIMER = 'Educational information only, not legal, tax or royalty-administration advice. This guide is not a certification, a clearance decision or a promise of royalties or placements. Check your agreements and each organization’s current official instructions; consult a qualified professional for advice about your situation.';

// Adapted and editorially reviewed on 2026-12-05 from Help.tsx's existing source-linked
// Professional Toolbelt: Know Your Rights, Follow the Money, Get Sync Ready,
// Radio/Streaming/Distribution, Understand the Deal, and Professional Toolkit,
// including the existing registration and sync/radio walkthroughs. This is the
// adaptation date, not an assertion that linked organizations were re-audited live.
export const PROFESSIONAL_GUIDES: ProfessionalGuideContent[] = [
  {
    ...PROFESSIONAL_GUIDE_METADATA[0],
    sections: [
      {
        heading: 'Do you need ASCAP, SoundExchange, or both?',
        paragraphs: [
          'ASCAP handles public-performance rights in musical works (compositions and lyrics) for songwriters and publishers. SoundExchange administers qualifying U.S. digital-performance royalties for sound recordings played on non-interactive services, such as internet and satellite radio, for featured artists and sound-recording copyright owners. SoundExchange does not collect songwriter or publisher royalties. If you hold both sets of roles, you may need both; neither registration replaces the other.',
          'A song release can involve at least two separate copyrights: the musical work and the sound recording, meaning the specific recorded master. You may own one, both, or only a share of either. Being the writer of a song does not, by itself, establish ownership of the recording, and a featured performance does not establish ownership of the composition. Begin by writing down which role you actually hold and checking the agreements that establish each share.',
        ],
      },
      {
        heading: 'Step 1: Gather your work and recording details',
        paragraphs: [
          'Gather accurate legal identity, tax and payment information privately. For each work, prepare the title and alternate titles, writers, publishers and agreed ownership percentages. Keep signed split sheets and current contacts for the people who can resolve a discrepancy. Existing IPI/CAE identifiers and an ISWC when available can help keep the work record organized.',
          'For the recording, collect the exact recording title, featured-artist credit, ISRC, release version and sound-recording owner. Reconcile these against distributor delivery records. Accurate metadata improves matching, but it is not a substitute for a signed agreement, registration or evidence that you control the claimed rights.',
        ],
      },
      {
        heading: 'Step 2: Join ASCAP and check your work registrations',
        paragraphs: [
          'Use ASCAP’s official Join flow and choose the path for a new or existing member. Select Writer, Publisher, or Writer & Publisher only when those roles match your situation. Follow the organization’s current identity-verification and application instructions rather than relying on an old form or a third-party promise.',
          'Membership and work registration are separate steps. After joining, sign in to Member Access or the ASCAP app and check your catalog. If your publisher, administrator or co-writer already registered the work with ASCAP, confirm the details rather than creating a duplicate. If it has not been registered, coordinate with whoever handles registration under your agreements, then use Register a Work to enter the title, writers, publishers and agreed shares. Follow ASCAP’s writer and publisher share instructions, confirm the work appears correctly and retain the registration record.',
          'A writer can belong to only one U.S. PRO at a time, so check your current affiliation and its terms before considering a switch. Membership alone is not a reason to assume every work has been registered.',
        ],
      },
      {
        heading: 'Step 3: Register and claim recordings with SoundExchange',
        paragraphs: [
          'Use the official free SoundExchange registration page and create or access SoundExchange Direct. Register in the role that applies to you as a featured artist and/or sound-recording copyright owner. Provide accurate identity, tax and payment information through the official process.',
          'Search for your recordings by title, artist and ISRC. Claim or correct the recordings you own or performed on, using the applicable role. Do not claim a recording or share you do not control. Keep the confirmation and review your catalog, contact details and payment information regularly, especially when a version or ownership record changes.',
        ],
      },
      {
        heading: 'What do these registrations not cover?',
        paragraphs: [
          'These registrations are not interchangeable and do not automatically cover every use. SoundExchange’s U.S. statutory collection does not cover traditional over-the-air radio broadcasts or interactive, on-demand streams. Mechanical royalties, distributor receipts, composition performance, qualifying digital sound-recording performance, sync and master-use fees have different paths. The MLC, publishers, administrators and distributors have roles distinct from a PRO or SoundExchange. Music Reports is a rights-administration and licensing company, not a membership organization.',
          'Save applications, work records, recording claims, statements and correction correspondence in one private release file. If a payment or credit is missing, identify the right, version and responsible organization before asking for a correction. Current forms, fees, eligibility and rules belong to each organization; follow the official sources below.',
        ],
      },
    ],
    sources: [
      { label: 'ASCAP: Join', url: 'https://www.ascap.com/ome' },
      { label: 'ASCAP: Registering Your Music', url: 'https://www.ascap.com/help/registering-your-music' },
      { label: 'SoundExchange: Register', url: 'https://www.soundexchange.com/register/' },
      { label: 'SoundExchange FAQ', url: 'https://www.soundexchange.com/frequently-asked-questions/' },
      { label: 'U.S. Copyright Office: Musicians', url: 'https://www.copyright.gov/engage/musicians/' },
      { label: 'The MLC', url: 'https://www.themlc.com/' },
    ],
  },
  {
    ...PROFESSIONAL_GUIDE_METADATA[1],
    sections: [
      {
        heading: 'Separate sync permission from master-use permission',
        paragraphs: [
          'Music used with film, television, advertising, games or digital video may require permission for the musical work and separate permission to use the specific sound recording. If a project will make a new recording, the master question differs, but the composition still needs attention. Do not treat a radio placement or distribution delivery as permission for a sync use.',
          'List every writer, publisher, master owner and clearance contact. Confirm agreed shares and any featured-artist, sample, interpolation or beat restrictions in the relevant agreements. A track is not one-stop or fully cleared merely because you uploaded it or performed on it. Use those descriptions only when your rights documentation supports them.',
        ],
      },
      {
        heading: 'Build a one-page rights summary',
        paragraphs: [
          'Prepare a concise record of the title and alternate titles, writer and publisher splits, master ownership and contact for each share. Include the ISRC for the exact recording version and other available work identifiers. Keep the supporting agreements in a private file so the summary can be checked against the underlying documentation.',
          'Identify who can issue the composition license and who can issue the master license. Flag unanswered questions before a pitch: an unresolved ownership share or missing sample permission is not made safe by a polished presentation. If you cannot verify a clearance, explain the gap rather than implying that permission is already secured.',
        ],
      },
      {
        heading: 'Prepare clearly labeled delivery versions',
        paragraphs: [
          'Keep the main recording, clean edit, instrumental, lyrics and stems when appropriate to the opportunity. Label each version consistently with its metadata and distinguish a remix or radio edit from the original. Confirm that the version offered for licensing is the version covered by your rights summary.',
          'Keep distributor, label, featured-artist and owner credits consistent across your records. Save delivery confirmations and correspondence. Sending an instrumental or stems is a preparation step, not a grant of unlimited use; the intended use and permission still need to be documented.',
        ],
      },
      {
        heading: 'Review scope before agreeing to a placement',
        paragraphs: [
          'Ask what media, territory and term the license covers, whether it is exclusive, and what fee and reporting are proposed. Review edit rights, advertising context, approval rights and sublicensing. Understand who receives which rights and whether the proposal conflicts with an existing label, publisher, distributor, PRO or administrator agreement.',
          'Check broad language involving artificial intelligence or training, cancellation or revocation, payment timing and further uses. Save the original offer and your response. A confidential invitation or placement promise is not automatically harmless or valuable. Do not pay an unverified intermediary or grant broad rights based only on a promised outcome; consult an entertainment attorney or qualified rights professional for unusual, broad or high-value terms.',
        ],
      },
      {
        heading: 'After a placement, follow the reporting trail',
        paragraphs: [
          'Confirm who supplies the cue sheet and who follows up on reporting. Retain the signed licenses, agreed version, placement details, cue sheets and statements together. A cue sheet is part of the reporting trail; it is not a substitute for permission to use the composition or master.',
          'Keep sync and radio follow-up distinct. For radio, document the outlet, date, recording version, contact, playlists or airplay logs. Traditional broadcast, non-interactive digital radio and interactive streaming do not all use the same royalty path. For a sync placement, follow up on the cue sheet and relevant statements rather than assuming a placement guarantees a particular payment.',
        ],
      },
    ],
    sources: [
      { label: 'ASCAP: Cue Sheets', url: 'https://www.ascap.com/help/royalties-and-payment/cue-sheets' },
      { label: 'U.S. Copyright Office: Musicians', url: 'https://www.copyright.gov/engage/musicians/' },
      { label: 'ASCAP: Music Business 101', url: 'https://www.ascap.com/help' },
      { label: 'SoundExchange FAQ', url: 'https://www.soundexchange.com/frequently-asked-questions/' },
    ],
  },
  {
    ...PROFESSIONAL_GUIDE_METADATA[2],
    sections: [
      {
        heading: 'Create one private rights file for each release',
        paragraphs: [
          'Begin with the musical work and the master as separate assets. Record who owns each and which shares are controlled by collaborators, publishers or a label. Finalize writer and publisher splits in writing and retain signed split sheets, producer and featured-artist agreements, and current royalty contacts.',
          'Check samples, interpolations, beats, features and artwork before release. Keep the relevant permission and restriction with the specific version it covers. A completed checklist is not a clearance decision or proof that someone has granted rights; unresolved ownership and permission questions need actual documentation.',
        ],
      },
      {
        heading: 'Record identifiers and version details',
        paragraphs: [
          'Keep the title and alternate titles, writers, publishers, ownership percentages, ISRC, ISWC when available, IPI/CAE numbers, featured-artist details, sound-recording owner, distributor and copyright-registration record. Use consistent spellings and credits across your delivery records and rights organizations.',
          'Distinguish the main mix, clean edit, explicit version, instrumental and other versions. Save lyrics, stems when relevant, and cover-art files alongside delivery confirmations. Accurate metadata helps match a use to a work or recording, but does not replace a signed agreement or registration.',
        ],
      },
      {
        heading: 'Map each use to its income path',
        paragraphs: [
          'List the uses you expect: direct sales, streaming, mechanical, composition performance, qualifying digital sound-recording performance, sync, master-use fees or live performance. Keep merch, ticketing, tips and fan-club receipts visible as separate direct-to-fan streams rather than treating every receipt as the same kind of music royalty.',
          'ASCAP, BMI, SESAC and similar PROs generally concern public performance of musical works. SoundExchange concerns qualifying digital performance royalties for featured artists and sound-recording copyright owners, not songwriter or publisher royalties. The MLC, distributors, publishers and administrators have different roles. Identify the relevant right and official terms before registering or assuming one service collects everything.',
        ],
      },
      {
        heading: 'Verify registrations and delivery before release',
        paragraphs: [
          'Register the work or recording with the organizations appropriate to your roles and uses. Keep confirmation records and check that the titles, shares and identifiers are correct. Registering as a member is not the same task as verifying that an individual work or recording appears in your catalog.',
          'Verify distributor delivery and the recording version supplied. Traditional radio, digital radio and interactive streaming can involve different rights and payment systems. Do not assume a terrestrial spin uses the same sound-recording royalty path as a qualifying digital performance, or that a composition performance payment is the same as a master payment.',
        ],
      },
      {
        heading: 'Review opportunities and follow up after release',
        paragraphs: [
          'Before accepting a deal, review which copyright and version are covered, the territory, term, exclusivity, editing, advertising, AI or training language, sublicensing, payment and reporting. Check for conflicts with existing agreements. For sync or film/TV use, confirm both the licensing contacts and who supplies the cue sheet; do not represent a track as one-stop without the supporting rights records.',
          'After release, retain statements, licenses, emails, cue sheets, airplay records and version history in the same private file. Investigate mismatched titles, identifiers or ownership with the responsible organization or platform and keep the correction correspondence. Review current contacts and catalog details regularly. The purpose is to make follow-up traceable, not to promise that registration, airplay or a placement will produce a particular income.',
        ],
      },
    ],
    sources: [
      { label: 'ASCAP: Registering Your Music', url: 'https://www.ascap.com/help/registering-your-music' },
      { label: 'SoundExchange: Register', url: 'https://www.soundexchange.com/register/' },
      { label: 'SoundExchange FAQ', url: 'https://www.soundexchange.com/frequently-asked-questions/' },
      { label: 'The MLC', url: 'https://www.themlc.com/' },
      { label: 'ASCAP: Cue Sheets', url: 'https://www.ascap.com/help/royalties-and-payment/cue-sheets' },
      { label: 'Apple Music for Artists Support', url: 'https://artists.apple.com/support' },
    ],
  },
];

/** Existing Help URLs stay valid; these links lead to the expanded public reading pages. */
export const TOOLBELT_GUIDE_SLUGS: Record<string, string> = {
  'toolbelt-know-your-rights': 'music-royalty-checklist',
  'toolbelt-royalty-map': 'music-royalty-checklist',
  'toolbelt-sync-ready': 'sync-licensing-readiness',
  'toolbelt-radio-streaming': 'music-royalty-checklist',
  'toolbelt-review-opportunity': 'sync-licensing-readiness',
  'toolbelt-release-checklist': 'music-royalty-checklist',
  'toolbelt-sync-radio-placements': 'sync-licensing-readiness',
  'toolbelt-pro-registration': 'ascap-soundexchange-registration',
};
