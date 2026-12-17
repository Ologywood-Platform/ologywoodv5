import { PRODUCER_ROLE_OPTIONS } from './producerRoles';

export const PRODUCER_SPECIALTIES_HELP_PATH = '/help?article=producer-specialties';

const producerLabels = PRODUCER_ROLE_OPTIONS.map(option => option.label).join(', ');

export const PRODUCER_SPECIALTIES_GUIDANCE = `Open Dashboard → Edit Profile → Producer specialties (optional), check the specialties that apply, then choose Save Changes. The options are ${producerLabels}. You can choose one, multiple, all three, or none on your existing profile; you do not need an extra account. All creator profile types are eligible, and choosing specialties leaves your profile type and genres unchanged. During onboarding, selections are included in the local autosaved draft on this browser; that draft is not a saved public profile. Complete Setup submits the new profile, while Save Changes saves edits to an existing profile. To remove every saved specialty, uncheck all three and choose Save Changes; this explicitly saves an empty selection ([]). Existing creators remain unassigned until the profile owner chooses and saves specialties. Saved specialties appear as readable badges on the public profile and Browse cards. In Browse, the singular Producer specialty filter selects one specialty at a time and combines with the talent category and other active filters; it does not replace them. Choose All producer specialties or use Clear producer specialty filter to remove only that filter. Reset or Clear All clears the combined search and filters. Changing or clearing filters returns results to page 1. Browse text search and header search can match the readable specialty labels, such as ${producerLabels}. These specialties describe public creative work; they are not permission roles, verification, or a grant of royalties or rights. How producer specialties work opens this guide in a new tab so your current form draft stays open; opening help does not save or submit the form.`;

export const producerHelpArticles = [{
  id: 'producer-specialties',
  category: 'Getting Started',
  question: 'How do I add, change or remove producer specialties on my profile?',
  answer: PRODUCER_SPECIALTIES_GUIDANCE,
}];

export const PRODUCER_SPECIALTIES_SUPPORT_GUIDANCE = 'Producer is an optional specialty on your existing creator profile, not a separate account or permission role. Open Dashboard → Edit Profile → Producer specialties, choose Music Producer, Film/TV Producer, Video/Content Producer, or multiple options, then Save Changes. Your profile type and genres stay the same. Uncheck all and save to clear them. Saved specialties appear on your public profile and Browse cards. In Browse, use Producer specialty with the category and other filters, or search the readable specialty names. Existing profiles stay unassigned until their owners choose. Guide: ' + PRODUCER_SPECIALTIES_HELP_PATH;
