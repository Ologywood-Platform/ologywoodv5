import { useState, useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from '@/lib/trpc';

type ArtistImageMime = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';
const getArtistImageMime = (value: string): ArtistImageMime => {
  if ((['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const).includes(value as ArtistImageMime)) {
    return value as ArtistImageMime;
  }
  return 'image/jpeg';
};
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { Music, ArrowRight, ArrowLeft, Check, Loader2, X, Mic2, Trophy, Sparkles, Plus, Trash2, Shield, ChevronDown, Copyright, DollarSign, Palette, Users, ShieldCheck, Film, BookOpen, RotateCcw, HelpCircle, Bug, ExternalLink } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Link } from "wouter";
import { toast } from "sonner";
import { SkeletonOnboarding } from "@/components/SkeletonLoaders";
import ImageCropper from "@/components/ImageCropper";
import { LocationInput } from '@/components/LocationInput';
import { AUTHOR_GENRES, TALENT_TYPE_OPTIONS, VISUAL_ART_DISCIPLINES, getTalentTypeOption, type TalentType } from '@shared/talentTypes';
import { NIL_ATHLETIC_STATUS_LABELS, NIL_ATHLETIC_STATUS_VALUES, type NilAthleticStatus } from '@shared/nilCompliance';
import ProducerRoleSelector from '@/components/ProducerRoleSelector';
import { normalizeProducerRoles, type ProducerRole } from '@shared/producerRoles';

const TALENT_TYPE_ICONS: Record<TalentType, typeof Mic2> = {
  artist: Mic2,
  visual_artist: Palette,
  author_writer: BookOpen,
  athlete: Trophy,
  creator: Sparkles,
  entertainer: Mic2,
  filmmaker: Film,
  influencer: Sparkles,
};

export default function ArtistOnboarding() {
  const { user } = useAuth();
  const [, navigate] = useLocation();
  const [currentStep, setCurrentStep] = useState(1);
  const totalSteps = 3;
  const [creatorRightsAcknowledged, setCreatorRightsAcknowledged] = useState(false);
  const [draftStatus, setDraftStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [showResumePrompt, setShowResumePrompt] = useState(false);
  const [showOnboardingHelp, setShowOnboardingHelp] = useState(false);

  // Block unverified users from creating a profile
  useEffect(() => {
    if (user && !user.emailVerified) {
      toast.error("Please verify your email before setting up your profile.");
      navigate(`/verify-email?email=${encodeURIComponent(user.email || '')}`);
    }
  }, [user, navigate]);

  // Check if user already has an artist profile — redirect to dashboard if so
  const existingProfile = trpc.artist.getMyProfile.useQuery(undefined, {
    enabled: !!user,
  });

  useEffect(() => {
    if (existingProfile.data) {
      toast.info("You already have an artist profile. Redirecting to edit page.");
      navigate("/profile/edit");
    }
  }, [existingProfile.data, navigate]);

  // Talent type selection
  const [talentType, setTalentType] = useState<TalentType>('artist');
  const [producerRoles, setProducerRoles] = useState<ProducerRole[]>([]);

  // Step 1: Basic Info
  const [artistName, setArtistName] = useState("");
  const [location, setLocation] = useState("");
  const [city, setCity] = useState("");
  const [state, setState] = useState("");
  const [country, setCountry] = useState("US");
  const [bio, setBio] = useState("");
  const [profilePhoto, setProfilePhoto] = useState<File | null>(null);
  const [profilePhotoPreview, setProfilePhotoPreview] = useState<string | null>(null);
  const [profilePhotoUrl, setProfilePhotoUrl] = useState<string | null>(null);
  const [cropperImage, setCropperImage] = useState<string | null>(null);
  const [showCropper, setShowCropper] = useState(false);

  // Step 2: Genre & Performance Details (Artist)
  const [genres, setGenres] = useState<string[]>([]);
  const [customGenre, setCustomGenre] = useState("");
  const [feeRangeMin, setFeeRangeMin] = useState("");
  const [feeRangeMax, setFeeRangeMax] = useState("");
  const [touringPartySize, setTouringPartySize] = useState("1");

  // Step 2: Athlete-specific fields
  const [sportCategory, setSportCategory] = useState("");
  const [sportPosition, setSportPosition] = useState("");
  const [sportTeam, setSportTeam] = useState("");
  const [athleteStats, setAthleteStats] = useState<{ label: string; value: string }[]>([]);
  const [newStatLabel, setNewStatLabel] = useState("");
  const [newStatValue, setNewStatValue] = useState("");
  const [athleteAchievements, setAthleteAchievements] = useState<{ title: string; year?: string }[]>([]);
  const [newAchievement, setNewAchievement] = useState("");
  const [newAchievementYear, setNewAchievementYear] = useState("");
  const [nilAthleticStatus, setNilAthleticStatus] = useState<NilAthleticStatus>('college_student_athlete');
  const [nilInstitutionName, setNilInstitutionName] = useState("");
  const [nilInstitutionState, setNilInstitutionState] = useState("");
  const [nilAssociationName, setNilAssociationName] = useState("");
  const [nilDivisionLevel, setNilDivisionLevel] = useState("");
  const [nilEligibilityEndsAt, setNilEligibilityEndsAt] = useState("");
  const [nilComplianceContactName, setNilComplianceContactName] = useState("");
  const [nilComplianceContactEmail, setNilComplianceContactEmail] = useState("");
  const [nilComplianceContactPhone, setNilComplianceContactPhone] = useState("");
  const [nilIsMinor, setNilIsMinor] = useState(false);
  const [nilGuardianName, setNilGuardianName] = useState("");
  const [nilGuardianEmail, setNilGuardianEmail] = useState("");
  const [nilRepresentativeInvolved, setNilRepresentativeInvolved] = useState(false);
  const [nilAttested, setNilAttested] = useState(false);

  const SPORT_OPTIONS = [
    "Basketball", "Football", "Baseball", "Soccer", "Track & Field",
    "Swimming", "Tennis", "Golf", "Volleyball", "Wrestling",
    "Gymnastics", "Lacrosse", "Hockey", "Softball", "Boxing",
    "MMA", "Esports", "Other"
  ];

  const addStat = () => {
    if (newStatLabel.trim() && newStatValue.trim()) {
      setAthleteStats(prev => [...prev, { label: newStatLabel.trim(), value: newStatValue.trim() }]);
      setNewStatLabel("");
      setNewStatValue("");
    }
  };

  const removeStat = (idx: number) => {
    setAthleteStats(prev => prev.filter((_, i) => i !== idx));
  };

  const addAchievement = () => {
    if (newAchievement.trim()) {
      setAthleteAchievements(prev => [...prev, { title: newAchievement.trim(), year: newAchievementYear.trim() || undefined }]);
      setNewAchievement("");
      setNewAchievementYear("");
    }
  };

  const removeAchievement = (idx: number) => {
    setAthleteAchievements(prev => prev.filter((_, i) => i !== idx));
  };

  const FILMMAKER_SPECIALIZATIONS = [
    "Music Videos", "Documentaries", "Short Films", "Commercials", "Event Coverage",
    "Corporate Video", "Wedding Films", "Narrative Film", "Animation", "Drone / Aerial",
    "Live Concert", "Behind the Scenes", "Social Media Content", "Trailers / Promos", "Other"
  ];

  const GENRE_OPTIONS = talentType === 'filmmaker' ? FILMMAKER_SPECIALIZATIONS : talentType === 'visual_artist' ? [...VISUAL_ART_DISCIPLINES] : talentType === 'author_writer' ? [...AUTHOR_GENRES] : [
    "Afrobeats", "Alternative", "Ambient", "Blues", "Classical", "Country",
    "Dancehall", "Electronic", "Experimental", "Folk", "Funk", "Gospel",
    "Hip-Hop", "House", "Indie", "Jazz", "Latin", "Lo-fi", "Metal", "Pop",
    "Punk", "R&B", "Reggae", "Rock", "Soul", "Techno", "Trap", "World", "Other"
  ];

  const isVisualArtist = talentType === 'visual_artist';
  const isAuthorWriter = talentType === 'author_writer';
  const detailNoun = talentType === 'filmmaker' ? 'specialization' : isVisualArtist ? 'discipline' : 'genre';
  const detailHeading = talentType === 'filmmaker' ? 'Production Details' : isVisualArtist ? 'Creative Practice' : isAuthorWriter ? 'Author Details' : 'Performance Details';
  const detailLabel = talentType === 'filmmaker' ? 'Specializations' : isVisualArtist ? 'Disciplines' : isAuthorWriter ? 'Writing Genres' : 'Genres';
  const profileNameLabel = talentType === 'artist' ? 'Artist / Stage Name' : talentType === 'athlete' ? 'Name / Brand Name' : talentType === 'filmmaker' ? 'Filmmaker Name' : isVisualArtist ? 'Artist / Studio Name' : isAuthorWriter ? 'Author Name / Pen Name' : 'Creator Name';
  const profileNamePlaceholder = talentType === 'artist' ? 'Your stage name or band name' : talentType === 'athlete' ? 'Your name or brand name' : talentType === 'filmmaker' ? 'Your name or production company' : isVisualArtist ? 'Your name or studio name' : isAuthorWriter ? 'Your name or published pen name' : 'Your creator name';

  const toggleGenre = (genre: string) => {
    setGenres((prev) =>
      prev.includes(genre) ? prev.filter((g) => g !== genre) : [...prev, genre]
    );
  };

  const addCustomGenre = () => {
    const trimmed = customGenre.trim();
    if (trimmed && !genres.includes(trimmed)) {
      setGenres((prev) => [...prev, trimmed]);
      setCustomGenre("");
    }
  };

  // Step 3: Social Links
  const [websiteUrl, setWebsiteUrl] = useState("");
  const [instagram, setInstagram] = useState("");
  const [facebook, setFacebook] = useState("");
  const [youtube, setYoutube] = useState("");
  const [spotify, setSpotify] = useState("");
  const [appleMusic, setAppleMusic] = useState("");
  const [tidal, setTidal] = useState("");
  const [soundcloud, setSoundcloud] = useState("");
  const [otherStreaming, setOtherStreaming] = useState("");

  // Keep an incomplete profile recoverable when auth refreshes, a user opens the
  // Bill of Rights in another tab, or a transient network error interrupts a step.
  // Files are intentionally excluded; the user can reselect a photo after resume.
  const onboardingDraftKey = user?.id ? `ologywood.artist-onboarding.v2.${user.id}` : null;
  const draftRestoredRef = useRef(false);
  useEffect(() => {
    if (!onboardingDraftKey || draftRestoredRef.current) return;
    try {
      const raw = localStorage.getItem(onboardingDraftKey);
      if (raw) {
        const draft = JSON.parse(raw) as Record<string, unknown>;
        const hasMeaningfulProgress =
          (typeof draft.currentStep === 'number' && draft.currentStep > 1) ||
          (typeof draft.artistName === 'string' && draft.artistName.trim().length > 0) ||
          (typeof draft.city === 'string' && draft.city.trim().length > 0) ||
          draft.creatorRightsAcknowledged === true ||
          (Array.isArray(draft.genres) && draft.genres.length > 0) ||
          normalizeProducerRoles(draft.producerRoles).length > 0;
        if (hasMeaningfulProgress) setShowResumePrompt(true);
        if (typeof draft.currentStep === 'number') setCurrentStep(Math.min(totalSteps, Math.max(1, draft.currentStep)));
        if (typeof draft.creatorRightsAcknowledged === 'boolean') setCreatorRightsAcknowledged(draft.creatorRightsAcknowledged);
        if (typeof draft.talentType === 'string') setTalentType(draft.talentType as TalentType);
        setProducerRoles(normalizeProducerRoles(draft.producerRoles));
        if (typeof draft.artistName === 'string') setArtistName(draft.artistName);
        if (typeof draft.location === 'string') setLocation(draft.location);
        if (typeof draft.city === 'string') setCity(draft.city);
        if (typeof draft.state === 'string') setState(draft.state);
        if (typeof draft.country === 'string') setCountry(draft.country);
        if (typeof draft.bio === 'string') setBio(draft.bio);
        if (Array.isArray(draft.genres)) setGenres(draft.genres.filter((value): value is string => typeof value === 'string'));
        if (typeof draft.feeRangeMin === 'string') setFeeRangeMin(draft.feeRangeMin);
        if (typeof draft.feeRangeMax === 'string') setFeeRangeMax(draft.feeRangeMax);
        if (typeof draft.touringPartySize === 'string') setTouringPartySize(draft.touringPartySize);
        for (const [value, setter] of [
          ['websiteUrl', setWebsiteUrl], ['instagram', setInstagram], ['facebook', setFacebook],
          ['youtube', setYoutube], ['spotify', setSpotify], ['appleMusic', setAppleMusic],
          ['tidal', setTidal], ['soundcloud', setSoundcloud], ['otherStreaming', setOtherStreaming],
        ] as const) {
          if (typeof draft[value] === 'string') setter(draft[value]);
        }
      }
    } catch {
      localStorage.removeItem(onboardingDraftKey);
    } finally {
      draftRestoredRef.current = true;
    }
  }, [onboardingDraftKey]);

  useEffect(() => {
    if (!onboardingDraftKey || !draftRestoredRef.current) return;
    setDraftStatus('saving');
    localStorage.setItem(onboardingDraftKey, JSON.stringify({
      currentStep, creatorRightsAcknowledged, talentType, artistName, location, city, state,
      country, bio, genres, producerRoles, feeRangeMin, feeRangeMax, touringPartySize, websiteUrl, instagram,
      facebook, youtube, spotify, appleMusic, tidal, soundcloud, otherStreaming,
    }));
    const savedTimer = window.setTimeout(() => setDraftStatus('saved'), 250);
    return () => window.clearTimeout(savedTimer);
  }, [onboardingDraftKey, currentStep, creatorRightsAcknowledged, talentType, artistName, location, city, state, country, bio, genres, producerRoles, feeRangeMin, feeRangeMax, touringPartySize, websiteUrl, instagram, facebook, youtube, spotify, appleMusic, tidal, soundcloud, otherStreaming]);

  const startOver = () => {
    if (onboardingDraftKey) localStorage.removeItem(onboardingDraftKey);
    window.location.reload();
  };

  const getBugReportHref = () => {
    const browserInfo = typeof navigator !== 'undefined' ? {
      userAgent: navigator.userAgent,
      platform: navigator.platform || 'Unavailable',
      language: navigator.language || 'Unavailable',
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Unavailable',
      touchPoints: navigator.maxTouchPoints ?? 0,
    } : { userAgent: 'Unavailable', platform: 'Unavailable', language: 'Unavailable', timezone: 'Unavailable', touchPoints: 0 };
    const viewport = typeof window !== 'undefined' ? `${window.innerWidth}x${window.innerHeight}` : 'Unavailable';
    const body = [
      `I need help with artist onboarding. I am on step ${currentStep} of ${totalSteps}.`,
      user?.email ? `Account email: ${user.email}` : '',
      '',
      'What happened:',
      '',
      'Diagnostic context (automatically included):',
      `Browser user agent: ${browserInfo.userAgent}`,
      `Device/platform: ${browserInfo.platform}`,
      `Viewport: ${viewport}`,
      `Language: ${browserInfo.language}`,
      `Timezone: ${browserInfo.timezone}`,
      `Touch points: ${browserInfo.touchPoints}`,
    ].filter(Boolean).join('\n');
    return `mailto:support@ologywood.com?subject=${encodeURIComponent('Artist onboarding help')}&body=${encodeURIComponent(body)}`;
  };

  const uploadPhoto = trpc.artist.uploadProfilePhoto.useMutation({
    onSuccess: (data) => {
      setProfilePhotoUrl(data.url);
      toast.success("Photo uploaded successfully");
    },
    onError: (error) => {
      toast.error(error.message || "Failed to upload photo");
    },
  });

  const saveNilComplianceProfile = trpc.nilCompliance.saveProfile.useMutation();

  const createProfile = trpc.artist.createProfile.useMutation({
    onSuccess: async () => {
      if (talentType === 'athlete') {
        try {
          await saveNilComplianceProfile.mutateAsync({
            athleticStatus: nilAthleticStatus,
            institutionName: nilInstitutionName || null,
            institutionState: nilInstitutionState || null,
            associationName: nilAssociationName || null,
            divisionLevel: nilDivisionLevel || null,
            eligibilityEndsAt: nilEligibilityEndsAt ? new Date(`${nilEligibilityEndsAt}T12:00:00.000Z`) : null,
            complianceContactName: nilComplianceContactName || null,
            complianceContactEmail: nilComplianceContactEmail || null,
            complianceContactPhone: nilComplianceContactPhone || null,
            isMinor: nilIsMinor,
            guardianName: nilIsMinor ? nilGuardianName || null : null,
            guardianEmail: nilIsMinor ? nilGuardianEmail || null : null,
            representativeInvolved: nilRepresentativeInvolved,
            attested: true,
          });
        } catch (error) {
          toast.error(error instanceof Error ? error.message : "Profile created, but the private NIL profile still needs attention.");
          navigate("/nil-compliance");
          return;
        }
      }
      toast.success("Profile created successfully!");
      if (onboardingDraftKey) localStorage.removeItem(onboardingDraftKey);
      navigate("/dashboard");
    },
    onError: (error) => {
      toast.error(error.message || "Failed to create profile");
    },
  });



  const handlePhotoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      if (file.size > 5 * 1024 * 1024) {
        toast.error("File size must be less than 5MB");
        return;
      }
      
      if (!file.type.startsWith('image/')) {
        toast.error("Please select an image file");
        return;
      }
      
      // Open cropper instead of setting directly
      const reader = new FileReader();
      reader.onloadend = () => {
        setCropperImage(reader.result as string);
        setShowCropper(true);
      };
      reader.readAsDataURL(file);
      // Reset input so same file can be re-selected
      e.target.value = '';
    }
  };

  const handleCropComplete = (croppedBlob: Blob) => {
    setShowCropper(false);
    setCropperImage(null);
    // Create a File from the cropped blob
    const croppedFile = new File([croppedBlob], 'profile-photo.jpg', { type: 'image/jpeg' });
    setProfilePhoto(croppedFile);
    // Create preview from cropped image
    const reader = new FileReader();
    reader.onloadend = () => {
      setProfilePhotoPreview(reader.result as string);
    };
    reader.readAsDataURL(croppedBlob);
  };

  const handleCropCancel = () => {
    setShowCropper(false);
    setCropperImage(null);
  };

  const handleUploadPhoto = async (): Promise<string | null> => {
    if (!profilePhoto) return null;
    
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = async () => {
        try {
          const result = await uploadPhoto.mutateAsync({
            fileData: reader.result as string,
            fileName: profilePhoto.name,
            mimeType: getArtistImageMime(profilePhoto.type),
          });
          resolve(result.url);
        } catch (err) {
          reject(err);
        }
      };
      reader.onerror = () => reject(new Error('Failed to read file'));
      reader.readAsDataURL(profilePhoto);
    });
  };

  const handleNext = () => {
    if (currentStep === 1) {
      if (!artistName.trim()) {
        toast.error("Please enter your artist name");
        return;
      }
      if (!city.trim() || !state) {
        toast.error("Please enter your city and state — this helps venues find local talent");
        return;
      }
      if (!creatorRightsAcknowledged) {
        toast.error("Please acknowledge the Creator Bill of Rights to continue");
        return;
      }
    }
    if (currentStep === 2) {
      if (talentType === 'athlete') {
        if (!sportCategory) {
          toast.error("Please select your sport");
          return;
        }
        if (nilAthleticStatus === 'college_student_athlete' && (!nilInstitutionName.trim() || !nilInstitutionState.trim())) {
          toast.error("Current college athletes must enter their institution and institution state");
          return;
        }
        if (nilIsMinor && (!nilGuardianName.trim() || !nilGuardianEmail.trim())) {
          toast.error("Guardian name and email are required for athletes under 18");
          return;
        }
        if (!nilAttested) {
          toast.error("Please confirm the private NIL information is accurate to continue");
          return;
        }
      } else {
        if (genres.length === 0) {
          toast.error(`Please select at least one ${detailNoun}`);
          return;
        }
        const partySize = parseInt(touringPartySize);
        if (!touringPartySize || isNaN(partySize) || partySize < 1) {
          toast.error("Touring party size must be at least 1 (including yourself)");
          return;
        }
      }
    }
    
    if (currentStep < totalSteps) {
      setCurrentStep(currentStep + 1);
    }
  };

  const handleBack = () => {
    if (currentStep > 1) {
      setCurrentStep(currentStep - 1);
    }
  };

  // Validate URL format (optional fields - only validate if user entered something)
  const isValidUrl = (url: string): boolean => {
    if (!url.trim()) return true; // empty is OK for optional fields
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  };

  const handleSubmit = async () => {
    if (!artistName.trim()) {
      toast.error("Profile name is required");
      return;
    }
    if (!city.trim() || !state) {
      toast.error("Location is required");
      return;
    }
    if (talentType !== 'athlete' && genres.length === 0) {
      toast.error(`Please select at least one ${detailNoun}`);
      return;
    }

    // Validate URL fields
    const urlFields = [
      { value: websiteUrl, label: 'Website' },
      { value: instagram, label: 'Instagram' },
      { value: facebook, label: 'Facebook' },
      { value: youtube, label: 'YouTube' },
      { value: spotify, label: 'Spotify' },
      { value: appleMusic, label: 'Apple Music' },
      { value: tidal, label: 'Tidal' },
      { value: soundcloud, label: 'SoundCloud' },
      { value: otherStreaming, label: 'Other Streaming' },
    ];
    for (const field of urlFields) {
      if (field.value && !isValidUrl(field.value)) {
        toast.error(`${field.label} URL is not valid. Please enter a full URL (e.g., https://example.com)`);
        return;
      }
    }

    // Upload photo first if one is selected but not yet uploaded
    let photoUrl = profilePhotoUrl;
    if (profilePhoto && !profilePhotoUrl) {
      try {
        photoUrl = await handleUploadPhoto();
      } catch {
        toast.error("Photo upload failed. You can add it later from Edit Profile.");
      }
    }

    createProfile.mutate({
      artistName,
      talentType,
      producerRoles,
      location: city && state ? `${city.trim()}, ${state}` : location || undefined,
      city: city.trim() || undefined,
      state: state || undefined,
      country: country || "US",
      bio: bio || undefined,
      genre: genres.length > 0 ? genres : undefined,
      feeRangeMin: feeRangeMin ? parseInt(feeRangeMin) : undefined,
      feeRangeMax: feeRangeMax ? parseInt(feeRangeMax) : undefined,
      touringPartySize: parseInt(touringPartySize) || 1,
      sportCategory: sportCategory || undefined,
      sportPosition: sportPosition || undefined,
      sportTeam: sportTeam || undefined,
      athleteStats: athleteStats.length > 0 ? athleteStats : undefined,
      athleteAchievements: athleteAchievements.length > 0 ? athleteAchievements : undefined,
      websiteUrl: websiteUrl || undefined,
      profilePhotoUrl: photoUrl || undefined,
      socialLinks: {
        instagram: instagram || undefined,
        facebook: facebook || undefined,
        youtube: youtube || undefined,
        spotify: spotify || undefined,
        appleMusic: appleMusic || undefined,
        tidal: tidal || undefined,
        soundcloud: soundcloud || undefined,
        otherStreaming: otherStreaming || undefined,
      },
    });
  };

  const progress = (currentStep / totalSteps) * 100;

  const isSubmitting = uploadPhoto.isPending || createProfile.isPending || saveNilComplianceProfile.isPending;

  return (
    <div className="min-h-screen bg-gradient-to-br from-primary/5 to-accent/5 flex items-center justify-center p-4">
      <Card className="w-full max-w-2xl">
        <CardHeader>
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-2">
              <img src="/logo-sm.png" alt="Ologywood" className="h-8 w-8 rounded" />
              <div>
                <CardTitle>Create Your Profile</CardTitle>
                <CardDescription>Step {currentStep} of {totalSteps}</CardDescription>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span aria-live="polite" className="hidden sm:inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                {draftStatus === 'saving' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5 text-emerald-600" />}
                {draftStatus === 'saving' ? 'Auto-saving...' : draftStatus === 'saved' ? 'Saved securely' : 'Ready to save'}
              </span>
              <Badge variant="secondary">{user?.name}</Badge>
            </div>
          </div>
          <Progress value={progress} className="h-2" />
        </CardHeader>

        <CardContent className="space-y-6">
          {showResumePrompt && (
            <div className="rounded-lg border border-primary/25 bg-primary/5 p-4" role="status">
              <div className="flex items-start gap-3">
                <RotateCcw className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
                <div className="min-w-0 flex-1">
                  <h3 className="font-semibold text-sm">Welcome back — resume your setup</h3>
                  <p className="mt-1 text-sm text-muted-foreground">Your saved profile details have been restored. Continue where you left off, or start over if you want a clean profile.</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button type="button" size="sm" onClick={() => setShowResumePrompt(false)}>Continue setup</Button>
                    <Button type="button" size="sm" variant="outline" onClick={startOver}>Start over</Button>
                  </div>
                </div>
              </div>
            </div>
          )}
          {/* Step 1: Basic Information */}
          {currentStep === 1 && (
            <div className="space-y-4 animate-fade-in">
              {/* Creator Bill of Rights Accordion */}
              <Collapsible>
                <div className="bg-gradient-to-r from-primary/10 to-purple-500/10 border border-primary/20 rounded-lg p-4">
                  <CollapsibleTrigger className="w-full">
                    <div className="flex items-center gap-3">
                      <Shield className="h-5 w-5 text-primary flex-shrink-0" />
                      <div className="flex-1 text-left">
                        <h4 className="font-semibold text-sm text-foreground">Our Creator-First Promise</h4>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          You own your work, control your brand, earn fairly, and build your community — on your terms.
                        </p>
                      </div>
                      <ChevronDown className="h-4 w-4 text-muted-foreground transition-transform duration-200 group-data-[state=open]:rotate-180" />
                    </div>
                  </CollapsibleTrigger>
                  <CollapsibleContent className="mt-3 pt-3 border-t border-primary/10">
                    <ul className="space-y-2.5 text-xs text-muted-foreground">
                      <li className="flex items-start gap-2">
                        <Copyright className="h-3.5 w-3.5 text-purple-500 mt-0.5 flex-shrink-0" />
                        <span><strong className="text-foreground">Ownership:</strong> Your content, your IP — always.</span>
                      </li>
                      <li className="flex items-start gap-2">
                        <DollarSign className="h-3.5 w-3.5 text-emerald-500 mt-0.5 flex-shrink-0" />
                        <span><strong className="text-foreground">Fair Earnings:</strong> Transparent pricing, no hidden fees.</span>
                      </li>
                      <li className="flex items-start gap-2">
                        <Palette className="h-3.5 w-3.5 text-orange-500 mt-0.5 flex-shrink-0" />
                        <span><strong className="text-foreground">Brand Control:</strong> You decide how you're represented.</span>
                      </li>
                      <li className="flex items-start gap-2">
                        <Users className="h-3.5 w-3.5 text-blue-500 mt-0.5 flex-shrink-0" />
                        <span><strong className="text-foreground">Community:</strong> Direct fan relationships you own.</span>
                      </li>
                      <li className="flex items-start gap-2">
                        <ShieldCheck className="h-3.5 w-3.5 text-green-500 mt-0.5 flex-shrink-0" />
                        <span><strong className="text-foreground">Safety:</strong> Verified community with zero tolerance for abuse.</span>
                      </li>
                    </ul>
                    <div className="mt-3 pt-3 border-t border-primary/10">
                      <div className="flex items-start gap-2">
                        <input
                          id="creator-rights-acknowledgement"
                          type="checkbox"
                          checked={creatorRightsAcknowledged}
                          onChange={(e) => setCreatorRightsAcknowledged(e.target.checked)}
                          className="mt-0.5 h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary"
                        />
                        <label htmlFor="creator-rights-acknowledgement" className="text-xs text-muted-foreground cursor-pointer">
                          I acknowledge and agree to OlogyWood's{' '}
                          <a href="/creator-rights" target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()} className="text-primary hover:underline">Creator Bill of Rights</a>{' '}
                          and{' '}
                          <a href="/terms-of-service" target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()} className="text-primary hover:underline">Terms of Service</a>.
                        </label>
                      </div>
                      <p className="mt-2 text-[11px] text-muted-foreground">Open the documents in a new tab; your profile setup stays saved on this device.</p>
                    </div>
                    <a href="/creator-rights" target="_blank" rel="noreferrer" className="text-xs text-primary hover:underline mt-2 inline-block">
                      Read the full Creator Bill of Rights →
                    </a>
                  </CollapsibleContent>
                </div>
              </Collapsible>

              <div>
                <h3 className="text-lg font-semibold mb-4">Basic Information</h3>
                <p className="text-sm text-muted-foreground mb-6">
                  Let's start with the basics. Tell us about yourself.
                </p>
              </div>

              {/* Talent Type Selector */}
              <div>
                <Label className="mb-2 block">I am a... *</Label>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                  {TALENT_TYPE_OPTIONS.map((option) => {
                    const TalentIcon = TALENT_TYPE_ICONS[option.value];
                    const selected = talentType === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        onClick={() => setTalentType(option.value)}
                        className={`flex flex-col items-center gap-2 p-4 rounded-lg border-2 transition-all ${
                          selected ? 'border-primary bg-primary/5 shadow-sm' : 'border-muted hover:border-primary/50'
                        }`}
                      >
                        <TalentIcon className={`h-6 w-6 ${selected ? 'text-primary' : 'text-muted-foreground'}`} />
                        <span className={`text-sm font-medium text-center ${selected ? 'text-primary' : 'text-muted-foreground'}`}>{option.label}</span>
                      </button>
                    );
                  })}
                </div>
                <p className="text-xs text-muted-foreground mt-2">
                  {getTalentTypeOption(talentType).description}
                </p>
              </div>

              <ProducerRoleSelector value={producerRoles} onChange={setProducerRoles} />

              <div>
                <Label htmlFor="artistName">{profileNameLabel} *</Label>
                <Input
                  id="artistName"
                  value={artistName}
                  onChange={(e) => setArtistName(e.target.value)}
                  placeholder={profileNamePlaceholder}
                  autoCapitalize="words"
                  className="mt-1"
                />
              </div>

              <div>
                <LocationInput
                  city={city}
                  state={state}
                  country={country}
                  onChange={({ city: c, state: s, country: co }) => {
                    setCity(c);
                    setState(s);
                    setCountry(co);
                  }}
                />
                <p className="text-xs text-muted-foreground mt-1">
                  {isAuthorWriter ? 'Helps readers, bookstores, schools, and event organizers find authors in their area' : 'Helps venues and promoters find local talent in their area'}
                </p>
              </div>

              <div>
                <Label htmlFor="bio">{isAuthorWriter ? 'Author Bio' : 'Bio'}</Label>
                <Textarea
                  id="bio"
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder={isVisualArtist ? 'Tell fans and bookers about your work, creative practice, and what makes it distinctive...' : isAuthorWriter ? 'Tell readers and bookers about your writing, published work, perspective, and what makes your voice distinctive...' : 'Tell fans and bookers about your experience and what makes you unique...'}
                  rows={5}
                  className="mt-1"
                />
                <p className="text-xs text-muted-foreground mt-1">
                  This will be displayed on your public profile
                </p>
              </div>

              <div>
                <Label htmlFor="photo">Profile Photo</Label>
                <div className="mt-2 flex items-center gap-4">
                  {profilePhotoPreview ? (
                    <div className="relative">
                      <img 
                        src={profilePhotoPreview} 
                        alt="Profile preview" 
                        className={`h-24 w-24 rounded-full object-cover border-2 border-primary transition-opacity ${uploadPhoto.isPending ? 'opacity-40' : ''}`}
                      />
                      {uploadPhoto.isPending && (
                        <div className="absolute inset-0 h-24 w-24 rounded-full bg-black/50 flex flex-col items-center justify-center">
                          <Loader2 className="h-6 w-6 text-white animate-spin" />
                          <span className="text-[10px] text-white font-medium mt-1">Uploading</span>
                        </div>
                      )}
                      {profilePhotoUrl && !uploadPhoto.isPending && (
                        <div className="absolute -top-1 -right-1 bg-green-500 rounded-full p-1">
                          <Check className="h-3 w-3 text-white" />
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="h-24 w-24 rounded-full bg-muted flex items-center justify-center">
                      {isAuthorWriter ? <BookOpen className="h-8 w-8 text-muted-foreground" /> : <Music className="h-8 w-8 text-muted-foreground" />}
                    </div>
                  )}
                  <div className="flex-1">
                    <Input
                      id="photo"
                      type="file"
                      accept="image/*"
                      onChange={handlePhotoChange}
                      className="mt-1"
                    />
                    <p className="text-xs text-muted-foreground mt-1">
                      Max 5MB. JPG, PNG, or GIF.
                    </p>
                    {profilePhoto && !profilePhotoUrl && (
                      <Button 
                        type="button"
                        size="sm" 
                        onClick={handleUploadPhoto}
                        disabled={uploadPhoto.isPending}
                        className="mt-2 gap-2"
                      >
                        {uploadPhoto.isPending ? (
                          <><Loader2 className="h-3 w-3 animate-spin" /> Uploading...</>
                        ) : (
                          "Upload Photo"
                        )}
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Step 2: Details (conditional based on talent type) */}
          {currentStep === 2 && talentType === 'athlete' && (
            <div className="space-y-4 animate-fade-in">
              <div>
                <h3 className="text-lg font-semibold mb-4">Athlete Details</h3>
                <p className="text-sm text-muted-foreground mb-6">
                  Tell us about your sport and accomplishments. This helps brands and event organizers find you.
                </p>
                <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 mb-4">
                  <p className="text-xs text-amber-800">
                    <strong>NIL Compliance Notice:</strong> You are responsible for ensuring your use of OlogyWood complies with applicable NCAA, NAIA, conference, institutional, and state-level NIL regulations. Consult your compliance office or a qualified attorney before entering into NIL agreements.{' '}
                    <a href="/disclaimer" className="text-purple-600 hover:underline">Learn more</a>
                  </p>
                </div>
              </div>

              <div>
                <Label>Sport *</Label>
                <div className="flex flex-wrap gap-2 mt-2">
                  {SPORT_OPTIONS.map((sport) => (
                    <Badge
                      key={sport}
                      variant={sportCategory === sport ? "default" : "outline"}
                      className="cursor-pointer select-none"
                      onClick={() => setSportCategory(sport)}
                    >
                      {sport}
                      {sportCategory === sport && <Check className="h-3 w-3 ml-1" />}
                    </Badge>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label htmlFor="sportPosition">Position</Label>
                  <Input
                    id="sportPosition"
                    value={sportPosition}
                    onChange={(e) => setSportPosition(e.target.value)}
                    placeholder="e.g., Point Guard, Wide Receiver"
                    className="mt-1"
                  />
                </div>
                <div>
                  <Label htmlFor="sportTeam">Team / School</Label>
                  <Input
                    id="sportTeam"
                    value={sportTeam}
                    onChange={(e) => setSportTeam(e.target.value)}
                    placeholder="e.g., Duke Blue Devils"
                    className="mt-1"
                  />
                </div>
              </div>

              <div className="rounded-lg border border-violet-200 bg-violet-50/60 p-4 space-y-4">
                <div>
                  <h4 className="font-semibold text-violet-950">Private NIL readiness profile</h4>
                  <p className="text-xs text-violet-800 mt-1">Used only for contracts and in-app deadline reminders—not your public profile. OlogyWood does not determine eligibility or certify compliance.</p>
                </div>
                <div>
                  <Label htmlFor="nilAthleticStatus">Athletic status *</Label>
                  <select id="nilAthleticStatus" className="mt-1 h-10 w-full rounded-md border bg-white px-3" value={nilAthleticStatus} onChange={(e) => setNilAthleticStatus(e.target.value as NilAthleticStatus)}>
                    {NIL_ATHLETIC_STATUS_VALUES.map((value) => <option key={value} value={value}>{NIL_ATHLETIC_STATUS_LABELS[value]}</option>)}
                  </select>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div><Label htmlFor="nilInstitutionName">Institution</Label><Input id="nilInstitutionName" className="mt-1 bg-white" value={nilInstitutionName} onChange={(e) => setNilInstitutionName(e.target.value)} placeholder="College or university" /></div>
                  <div><Label htmlFor="nilInstitutionState">Institution state</Label><Input id="nilInstitutionState" className="mt-1 bg-white" value={nilInstitutionState} onChange={(e) => setNilInstitutionState(e.target.value)} /></div>
                  <div><Label htmlFor="nilAssociationName">Association</Label><Input id="nilAssociationName" className="mt-1 bg-white" value={nilAssociationName} onChange={(e) => setNilAssociationName(e.target.value)} placeholder="NCAA, NAIA, conference, or other" /></div>
                  <div><Label htmlFor="nilDivisionLevel">Division / level</Label><Input id="nilDivisionLevel" className="mt-1 bg-white" value={nilDivisionLevel} onChange={(e) => setNilDivisionLevel(e.target.value)} placeholder="Division I, Division II, NAIA…" /></div>
                  <div><Label htmlFor="nilEligibilityEndsAt">Eligibility end date</Label><Input id="nilEligibilityEndsAt" type="date" className="mt-1 bg-white" value={nilEligibilityEndsAt} onChange={(e) => setNilEligibilityEndsAt(e.target.value)} /></div>
                  <div><Label htmlFor="nilComplianceContactName">Compliance contact</Label><Input id="nilComplianceContactName" className="mt-1 bg-white" value={nilComplianceContactName} onChange={(e) => setNilComplianceContactName(e.target.value)} placeholder="Name" /></div>
                  <div><Label htmlFor="nilComplianceContactEmail">Compliance email</Label><Input id="nilComplianceContactEmail" type="email" className="mt-1 bg-white" value={nilComplianceContactEmail} onChange={(e) => setNilComplianceContactEmail(e.target.value)} /></div>
                  <div><Label htmlFor="nilComplianceContactPhone">Compliance phone</Label><Input id="nilComplianceContactPhone" className="mt-1 bg-white" value={nilComplianceContactPhone} onChange={(e) => setNilComplianceContactPhone(e.target.value)} /></div>
                </div>
                <div className="space-y-3 text-sm">
                  <label className="flex items-center gap-2"><input type="checkbox" checked={nilRepresentativeInvolved} onChange={(e) => setNilRepresentativeInvolved(e.target.checked)} />I currently use an athlete representative or agent</label>
                  <label className="flex items-center gap-2"><input type="checkbox" checked={nilIsMinor} onChange={(e) => setNilIsMinor(e.target.checked)} />I am under 18</label>
                </div>
                {nilIsMinor && <div className="grid gap-4 sm:grid-cols-2"><div><Label htmlFor="nilGuardianName">Guardian name *</Label><Input id="nilGuardianName" className="mt-1 bg-white" value={nilGuardianName} onChange={(e) => setNilGuardianName(e.target.value)} /></div><div><Label htmlFor="nilGuardianEmail">Guardian email *</Label><Input id="nilGuardianEmail" type="email" className="mt-1 bg-white" value={nilGuardianEmail} onChange={(e) => setNilGuardianEmail(e.target.value)} /></div></div>}
                <label className="flex items-start gap-2 rounded-md bg-white p-3 text-xs"><input type="checkbox" className="mt-0.5" checked={nilAttested} onChange={(e) => setNilAttested(e.target.checked)} /><span>I confirm this private information is accurate to the best of my knowledge. I understand institutional or legal review may still be required.</span></label>
              </div>

              {/* Key Stats */}
              <div>
                <Label>Key Stats <span className="text-xs text-muted-foreground font-normal">(optional — add your top numbers)</span></Label>
                {athleteStats.length > 0 && (
                  <div className="flex flex-wrap gap-2 mt-2 mb-2">
                    {athleteStats.map((stat, idx) => (
                      <Badge key={idx} variant="secondary" className="gap-1">
                        {stat.label}: {stat.value}
                        <button type="button" onClick={() => removeStat(idx)} className="ml-1 hover:text-destructive">
                          <X className="h-3 w-3" />
                        </button>
                      </Badge>
                    ))}
                  </div>
                )}
                <div className="flex gap-2 mt-2">
                  <Input
                    value={newStatLabel}
                    onChange={(e) => setNewStatLabel(e.target.value)}
                    placeholder="Stat name (e.g., PPG)"
                    className="flex-1"
                    onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addStat())}
                  />
                  <Input
                    value={newStatValue}
                    onChange={(e) => setNewStatValue(e.target.value)}
                    placeholder="Value (e.g., 22.5)"
                    className="flex-1"
                    onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addStat())}
                  />
                  <Button type="button" variant="outline" size="icon" onClick={addStat} disabled={!newStatLabel.trim() || !newStatValue.trim()}>
                    <Plus className="h-4 w-4" />
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground mt-1">Add stats that showcase your talent — these appear on your public profile.</p>
              </div>

              {/* Achievements */}
              <div>
                <Label>Achievements <span className="text-xs text-muted-foreground font-normal">(optional — awards, records, honors)</span></Label>
                {athleteAchievements.length > 0 && (
                  <div className="space-y-1 mt-2 mb-2">
                    {athleteAchievements.map((ach, idx) => (
                      <div key={idx} className="flex items-center gap-2 text-sm">
                        <Trophy className="h-3 w-3 text-amber-500 flex-shrink-0" />
                        <span>{ach.title}{ach.year ? ` (${ach.year})` : ''}</span>
                        <button type="button" onClick={() => removeAchievement(idx)} className="ml-auto hover:text-destructive">
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex gap-2 mt-2">
                  <Input
                    value={newAchievement}
                    onChange={(e) => setNewAchievement(e.target.value)}
                    placeholder="Achievement title"
                    className="flex-[2]"
                    onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addAchievement())}
                  />
                  <Input
                    value={newAchievementYear}
                    onChange={(e) => setNewAchievementYear(e.target.value)}
                    placeholder="Year"
                    className="flex-1 max-w-[80px]"
                    onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addAchievement())}
                  />
                  <Button type="button" variant="outline" size="icon" onClick={addAchievement} disabled={!newAchievement.trim()}>
                    <Plus className="h-4 w-4" />
                  </Button>
                </div>
              </div>

              {/* Fee Range (same for athletes) */}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label htmlFor="feeMin">Appearance Fee Min ($)</Label>
                  <Input
                    id="feeMin"
                    type="number"
                    value={feeRangeMin}
                    onChange={(e) => setFeeRangeMin(e.target.value)}
                    placeholder="Min ($)"
                    className="mt-1"
                    min="0"
                  />
                </div>
                <div>
                  <Label htmlFor="feeMax">Appearance Fee Max ($)</Label>
                  <Input
                    id="feeMax"
                    type="number"
                    value={feeRangeMax}
                    onChange={(e) => setFeeRangeMax(e.target.value)}
                    placeholder="Max ($)"
                    className="mt-1"
                    min="0"
                  />
                </div>
              </div>
              <p className="text-xs text-muted-foreground -mt-2">Private booking estimate for appearances, signings and events. Only signed-in booking flows show this range; confirm each final quote.</p>
            </div>
          )}

          {currentStep === 2 && talentType !== 'athlete' && (
            <div className="space-y-4 animate-fade-in">
              <div>
                <h3 className="text-lg font-semibold mb-4">{detailHeading}</h3>
                <p className="text-sm text-muted-foreground mb-6">
                  {talentType === 'filmmaker' ? 'Help clients understand your specializations and production style.' : isVisualArtist ? 'Help fans, collectors, and bookers understand your mediums and creative focus.' : isAuthorWriter ? 'Help readers, bookstores, schools, and event organizers discover your writing.' : 'Help venues understand your style and requirements.'}
                </p>
              </div>

              <div>
                <Label>{detailLabel} * <span className="text-xs text-muted-foreground font-normal">(select all that apply)</span></Label>
                <div className="flex flex-wrap gap-2 mt-2">
                  {GENRE_OPTIONS.map((genre) => (
                    <Badge
                      key={genre}
                      variant={genres.includes(genre) ? "default" : "outline"}
                      className="cursor-pointer select-none"
                      onClick={() => toggleGenre(genre)}
                    >
                      {genre}
                      {genres.includes(genre) && <X className="h-3 w-3 ml-1" />}
                    </Badge>
                  ))}
                </div>
                {/* Custom genre */}
                <div className="flex gap-2 mt-3">
                  <Input
                    value={customGenre}
                    onChange={(e) => setCustomGenre(e.target.value)}
                    placeholder={`Add custom ${detailNoun}...`}
                    autoCapitalize="words"
                    onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addCustomGenre())}
                  />
                  <Button type="button" variant="outline" onClick={addCustomGenre} disabled={!customGenre.trim()}>
                    Add
                  </Button>
                </div>
                {genres.length > 0 && (
                  <p className="text-sm text-muted-foreground mt-2">Selected: {genres.join(", ")}</p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label htmlFor="feeMin">{isAuthorWriter ? 'Speaking / Appearance Fee Min ($)' : 'Fee Range Min ($)'}</Label>
                  <Input
                    id="feeMin"
                    type="number"
                    value={feeRangeMin}
                    onChange={(e) => setFeeRangeMin(e.target.value)}
                    placeholder="Min ($)"
                    className="mt-1"
                    min="0"
                  />
                </div>
                <div>
                  <Label htmlFor="feeMax">{isAuthorWriter ? 'Speaking / Appearance Fee Max ($)' : 'Fee Range Max ($)'}</Label>
                  <Input
                    id="feeMax"
                    type="number"
                    value={feeRangeMax}
                    onChange={(e) => setFeeRangeMax(e.target.value)}
                    placeholder="Max ($)"
                    className="mt-1"
                    min="0"
                  />
                </div>
              </div>
              <p className="text-xs text-muted-foreground -mt-2">Private booking estimate. Only signed-in booking flows show this range; confirm the final quote for each event.</p>

              <div>
                <Label htmlFor="partySize">{isVisualArtist ? 'Team Size' : isAuthorWriter ? 'Appearance Team Size' : 'Touring Party Size'}</Label>
                <Input
                  id="partySize"
                  type="number"
                  value={touringPartySize}
                  onChange={(e) => setTouringPartySize(e.target.value)}
                  min="1"
                  className="mt-1"
                />
                <p className="text-xs text-muted-foreground mt-1">
                  Typical performers and crew—confirm per event. This default is not an agreed event lineup.
                </p>
              </div>
            </div>
          )}

          {/* Step 3: Social Links */}
          {currentStep === 3 && (
            <div className="space-y-4 animate-fade-in">
              <div>
                <h3 className="text-lg font-semibold mb-4">Connect Your Socials</h3>
                <p className="text-sm text-muted-foreground mb-6">
                  Add your website and social channels so fans and bookers can learn more about your work.
                </p>
              </div>

              <div>
                <Label htmlFor="website">Website</Label>
                <Input
                  id="website"
                  type="url"
                  value={websiteUrl}
                  onChange={(e) => setWebsiteUrl(e.target.value)}
                  placeholder="https://yourwebsite.com"
                  className="mt-1"
                />
              </div>

              <div>
                <Label htmlFor="instagram">Instagram</Label>
                <Input
                  id="instagram"
                  type="url"
                  value={instagram}
                  onChange={(e) => setInstagram(e.target.value)}
                  placeholder="https://instagram.com/yourusername"
                  className="mt-1"
                />
              </div>

              <div>
                <Label htmlFor="facebook">Facebook</Label>
                <Input
                  id="facebook"
                  type="url"
                  value={facebook}
                  onChange={(e) => setFacebook(e.target.value)}
                  placeholder="https://facebook.com/yourpage"
                  className="mt-1"
                />
              </div>

              <div>
                <Label htmlFor="youtube">YouTube</Label>
                <Input
                  id="youtube"
                  type="url"
                  value={youtube}
                  onChange={(e) => setYoutube(e.target.value)}
                  placeholder="https://youtube.com/@yourchannel"
                  className="mt-1"
                />
              </div>

              <div className="pt-4 border-t">
                <h4 className="text-sm font-medium mb-3">{isAuthorWriter ? 'Optional Media & Retail Links' : 'Streaming Services'}</h4>
              </div>

              <div>
                <Label htmlFor="spotify">Spotify</Label>
                <Input
                  id="spotify"
                  type="url"
                  value={spotify}
                  onChange={(e) => setSpotify(e.target.value)}
                  placeholder="https://open.spotify.com/artist/..."
                  className="mt-1"
                />
              </div>

              <div>
                <Label htmlFor="appleMusic">Apple Music</Label>
                <Input
                  id="appleMusic"
                  type="url"
                  value={appleMusic}
                  onChange={(e) => setAppleMusic(e.target.value)}
                  placeholder="https://music.apple.com/artist/..."
                  className="mt-1"
                />
              </div>

              <div>
                <Label htmlFor="tidal">Tidal</Label>
                <Input
                  id="tidal"
                  type="url"
                  value={tidal}
                  onChange={(e) => setTidal(e.target.value)}
                  placeholder="https://tidal.com/artist/..."
                  className="mt-1"
                />
              </div>

              <div>
                <Label htmlFor="soundcloud">SoundCloud</Label>
                <Input
                  id="soundcloud"
                  type="url"
                  value={soundcloud}
                  onChange={(e) => setSoundcloud(e.target.value)}
                  placeholder="https://soundcloud.com/yourprofile"
                  className="mt-1"
                />
              </div>

              <div>
                <Label htmlFor="otherStreaming">Other Streaming Link</Label>
                <Input
                  id="otherStreaming"
                  type="url"
                  value={otherStreaming}
                  onChange={(e) => setOtherStreaming(e.target.value)}
                  placeholder="https://bandcamp.com/... or any other streaming URL"
                  className="mt-1"
                />
              </div>
            </div>
          )}

          {/* Navigation Buttons */}
          <div className="flex justify-between pt-6 border-t">
            <Button
              variant="outline"
              onClick={handleBack}
              disabled={currentStep === 1}
            >
              <ArrowLeft className="h-4 w-4 mr-2" />
              Back
            </Button>

            {currentStep < totalSteps ? (
              <Button onClick={handleNext}>
                Next
                <ArrowRight className="h-4 w-4 ml-2" />
              </Button>
            ) : (
              <Button onClick={handleSubmit} disabled={isSubmitting}>
                {isSubmitting ? (
                  <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> {uploadPhoto.isPending ? 'Uploading Photo...' : 'Creating Profile...'}</>
                ) : (
                  <>
                    <Check className="h-4 w-4 mr-2" />
                    Complete Setup
                  </>
                )}
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
      <div className="fixed bottom-5 right-5 z-40 flex flex-col items-end gap-3">
        {showOnboardingHelp && (
          <div className="w-[min(20rem,calc(100vw-2rem))] rounded-xl border border-border bg-card p-4 text-card-foreground shadow-xl" role="dialog" aria-label="Onboarding help">
            <div className="flex items-start gap-3">
              <HelpCircle className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
              <div>
                <h2 className="font-semibold">Need help setting up?</h2>
                <p className="mt-1 text-sm text-muted-foreground">Your progress is auto-saved. You can get help without leaving this setup.</p>
              </div>
            </div>
            <div className="mt-3 grid gap-2">
              <a href={getBugReportHref()} className="inline-flex items-center justify-center gap-2 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground hover:opacity-90">
                <Bug className="h-4 w-4" /> Report a bug
              </a>
              <a href="/help?article=support-3" target="_blank" rel="noreferrer" className="inline-flex items-center justify-center gap-2 rounded-md border border-border px-3 py-2 text-sm font-medium hover:bg-muted">
                <ExternalLink className="h-4 w-4" /> Open Help Center
              </a>
            </div>
            <div className="mt-4 border-t border-border pt-3">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Quick setup answers</h3>
              <div className="mt-2 space-y-2 text-sm">
                <details className="rounded-md border border-border px-3 py-2">
                  <summary className="cursor-pointer font-medium">Why can’t I continue past the Bill of Rights?</summary>
                  <p className="mt-2 text-xs text-muted-foreground">Expand “Our Creator-First Promise,” check the acknowledgement box, and then select Next. The links open in a new tab so your saved setup stays here.</p>
                </details>
                <details className="rounded-md border border-border px-3 py-2">
                  <summary className="cursor-pointer font-medium">What if I leave or refresh this page?</summary>
                  <p className="mt-2 text-xs text-muted-foreground">Your text selections and current step are saved to this device for your account. Return to onboarding and choose Continue setup when prompted.</p>
                </details>
                <details className="rounded-md border border-border px-3 py-2">
                  <summary className="cursor-pointer font-medium">Why am I being asked to verify my email?</summary>
                  <p className="mt-2 text-xs text-muted-foreground">Email verification protects your profile and booking messages. Complete the verification email, then return to onboarding; your saved draft will remain available.</p>
                </details>
              </div>
            </div>
            <p className="mt-3 text-[11px] text-muted-foreground">Please include what you clicked and any error message. Screenshots are helpful.</p>
          </div>
        )}
        <Button
          type="button"
          size="icon"
          className="h-12 w-12 rounded-full shadow-lg"
          aria-label={showOnboardingHelp ? 'Close onboarding help' : 'Get onboarding help'}
          aria-expanded={showOnboardingHelp}
          onClick={() => setShowOnboardingHelp((open) => !open)}
        >
          {showOnboardingHelp ? <X className="h-5 w-5" /> : <HelpCircle className="h-5 w-5" />}
        </Button>
      </div>
      {/* Image Cropper Modal */}
      {showCropper && cropperImage && (
        <ImageCropper
          imageSrc={cropperImage}
          onCropComplete={handleCropComplete}
          onCancel={handleCropCancel}
          aspectRatio={1}
          cropShape="round"
        />
      )}
    </div>
  );
}
