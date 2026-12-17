import { toSlug } from '@/lib/slugify';
import { ARTIST_FILTER_KEYS, discoveryPath, matchesArtistDiscoverySearch, readArtistFilters, readPage, readTalentType, readText, type ArtistDiscoveryFilters } from '@shared/discoveryParams';
import { isProducerRole, PRODUCER_ROLE_OPTIONS, getProducerRoleLabel } from '@shared/producerRoles';
import { ProducerRoleBadges } from '@/components/ProducerRoleBadges';
import { useState, useEffect, useRef, useMemo } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Music, Palette, BookOpen, Search, MapPin, MessageSquare, Calendar, Heart, SlidersHorizontal, X, RotateCcw, Plane, Building2, Users, Filter, Wine, Disc3, Mic2, Theater, Trophy, TreePine, UtensilsCrossed, Sofa, Tent, Lock, HelpCircle, ArrowUpDown, Send, Loader2 } from "lucide-react";
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import SiteHeader from "@/components/SiteHeader";
import { ClearableInput } from "@/components/ui/clearable-input";
import { SearchFilters } from "@/components/SearchFilters";
import { FavoriteButton } from "@/components/FavoriteButton";
import { QuickSignupModal } from "@/components/QuickSignupModal";
import { LazyImage } from "@/components/LazyImage";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { setMetaTags, pageMetaTags } from "@/utils/seoMeta";
import { JsonLd, buildBreadcrumbJsonLd } from "@/components/JsonLd";
import { usePullToRefresh } from "@/hooks/usePullToRefresh";
import { TouringBadge } from '@/components/TouringDisplay';
import { CrmBadge } from '@/components/CrmBadge';
import { formatLocation } from '../../../shared/locationData';
import { US_STATES, US_REGIONS } from '../../../shared/locationData';
import { TALENT_TYPE_OPTIONS, getTalentTypeLabel, getTalentTypePluralLabel } from '@shared/talentTypes';

export default function Browse() {
  const { user, isAuthenticated } = useAuth();
  const [, navigate] = useLocation();

  // Set SEO meta tags
  useEffect(() => {
    setMetaTags(pageMetaTags.browse);
  }, []);

  const searchParams = useSearch();
  const params = new URLSearchParams(searchParams);
  // Preserve typing spaces in controlled fields; trim only when matching/querying.
  const searchQuery = (params.get('q') ?? params.get('search') ?? '').slice(0, 200);
  const filters = useMemo(() => readArtistFilters(new URLSearchParams(searchParams)), [searchParams]);
  const hasAppliedFilters = Object.keys(filters).length > 0;
  const requestedPage = readPage(params.get('page'));
  const setSearchQuery = (value: string) => navigate(discoveryPath('/browse', searchParams, { q: value, search: undefined, page: 1 }), { replace: true });
  const setFilters = (value: ArtistDiscoveryFilters | ((previous: ArtistDiscoveryFilters) => ArtistDiscoveryFilters)) => {
    const next = typeof value === 'function' ? value(filters) : value;
    const updates = Object.fromEntries(ARTIST_FILTER_KEYS.map(key => [key, next[key]]));
    navigate(discoveryPath('/browse', searchParams, { ...updates, page: 1 }));
  };
  const updateParam = (key: string, value: string) => navigate(discoveryPath('/browse', searchParams, { [key]: value, page: 1 }));
  const artistPageSize = 12;
  
  // Collapsible filters state
  const [showFilters, setShowFilters] = useState(false);
  
  // Modal state
  const [showSignupModal, setShowSignupModal] = useState(false);
  const [modalConfig, setModalConfig] = useState<{
    actionType: 'book' | 'message';
    targetType: 'artist' | 'venue';
    artistId?: number;
  }>({
    actionType: 'book',
    targetType: 'artist',
  });
  
  // Tab state for Artists/Events/Venues - read from URL ?tab= param
  const tab = params.get('tab');
  const activeTab = tab === 'venues' || tab === 'events' ? tab : 'artists';
  const setActiveTab = (value: string) => updateParam('tab', value);

  const talentTypeFilter = readTalentType(params);
  const setTalentTypeFilter = (value: string) => updateParam('talentType', value === 'all' ? '' : value);

  const setProducerRoleFilter = (value: string) => setFilters(previous => ({
    ...previous,
    producerRole: isProducerRole(value) ? value : undefined,
  }));

  const venueLocation = (params.get('venueLocation') || '').slice(0, 200);
  const venueType = readText(params, 'venueType');
  const venueCapacityRange = ['small', 'medium', 'large', 'xlarge'].includes(params.get('venueCapacity') || '') ? params.get('venueCapacity')! : '';
  const setVenueLocation = (value: string) => updateParam('venueLocation', value);
  const setVenueType = (value: string) => updateParam('venueType', value);
  const setVenueCapacityRange = (value: string) => updateParam('venueCapacity', value);
  const [showVenueFilters, setShowVenueFilters] = useState(false);

  // Parse capacity range into min/max
  const getCapacityFilter = () => {
    switch (venueCapacityRange) {
      case 'small': return { minCapacity: 1, maxCapacity: 100 };
      case 'medium': return { minCapacity: 101, maxCapacity: 500 };
      case 'large': return { minCapacity: 501, maxCapacity: 1500 };
      case 'xlarge': return { minCapacity: 1501, maxCapacity: undefined };
      default: return { minCapacity: undefined, maxCapacity: undefined };
    }
  };

  const capacityFilter = getCapacityFilter();

  // Fetch venues for the venues tab
  const { data: venuesList, isLoading: venuesLoading, isError: venuesError, refetch: refetchVenues } = trpc.venue.search.useQuery(
    {
      searchQuery: searchQuery || undefined,
      location: venueLocation || undefined,
      venueType: venueType || undefined,
      minCapacity: capacityFilter.minCapacity,
      maxCapacity: capacityFilter.maxCapacity,
      limit: 50,
    },
    { enabled: activeTab === 'venues' }
  );

  const venueSort = readText(params, 'venueSort') || 'newest';
  const setVenueSort = (value: string) => updateParam('venueSort', value);

  const hasVenueFilters = venueType || venueCapacityRange;
  const clearVenueFilters = () => {
    navigate(discoveryPath('/browse', searchParams, { venueType: undefined, venueCapacity: undefined, page: 1 }));
  };

  // Venue type icon mapping
  const getVenueTypeIcon = (type: string) => {
    const t = type?.toLowerCase() || '';
    if (t.includes('bar') || t.includes('lounge')) return <Wine className="h-3.5 w-3.5" />;
    if (t.includes('nightclub') || t.includes('club')) return <Disc3 className="h-3.5 w-3.5" />;
    if (t.includes('concert')) return <Mic2 className="h-3.5 w-3.5" />;
    if (t.includes('theater')) return <Theater className="h-3.5 w-3.5" />;
    if (t.includes('arena') || t.includes('stadium')) return <Trophy className="h-3.5 w-3.5" />;
    if (t.includes('outdoor') || t.includes('amphitheater')) return <TreePine className="h-3.5 w-3.5" />;
    if (t.includes('restaurant')) return <UtensilsCrossed className="h-3.5 w-3.5" />;
    if (t.includes('rooftop')) return <Sofa className="h-3.5 w-3.5" />;
    if (t.includes('festival')) return <Tent className="h-3.5 w-3.5" />;
    if (t.includes('private') || t.includes('estate')) return <Lock className="h-3.5 w-3.5" />;
    if (t.includes('warehouse')) return <Building2 className="h-3.5 w-3.5" />;
    if (t.includes('hotel') || t.includes('ballroom')) return <Building2 className="h-3.5 w-3.5" />;
    if (t.includes('church') || t.includes('worship')) return <Building2 className="h-3.5 w-3.5" />;
    if (t.includes('community')) return <Building2 className="h-3.5 w-3.5" />;
    if (t.includes('banquet')) return <Building2 className="h-3.5 w-3.5" />;
    if (t.includes('event space')) return <Building2 className="h-3.5 w-3.5" />;
    return <Building2 className="h-3.5 w-3.5" />;
  };

  // Format venue type label
  const formatVenueType = (type: string) => {
    return type?.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase()) || 'Venue';
  };

  // Sort venues
  const sortedVenues = (() => {
    if (!venuesList) return [];
    const venues = (venuesList as any[]).filter(venue => venue.isListed !== false && venue.isListed !== 0);
    switch (venueSort) {
      case 'capacity_desc':
        return venues.sort((a, b) => (b.capacity || 0) - (a.capacity || 0));
      case 'capacity_asc':
        return venues.sort((a, b) => (a.capacity || 0) - (b.capacity || 0));
      case 'alphabetical':
        return venues.sort((a, b) => (a.organizationName || '').localeCompare(b.organizationName || ''));
      case 'alphabetical_desc':
        return venues.sort((a, b) => (b.organizationName || '').localeCompare(a.organizationName || ''));
      case 'newest':
      default:
        return venues.sort((a, b) => (b.id || 0) - (a.id || 0));
    }
  })();

  // Venue availability indicator
  const venueIds = sortedVenues.map((v: any) => v.id);
  const { data: availabilityData } = trpc.venue.getAvailabilitySummary.useQuery(
    { venueIds },
    { enabled: activeTab === 'venues' && venueIds.length > 0 }
  );

  // Save/follow venue mutations
  const utils = trpc.useUtils();
  const followVenue = trpc.follows.follow.useMutation({
    onSuccess: () => {
      utils.follows.isFollowing.invalidate();
      toast.success('Venue saved!');
    },
    onError: (err) => toast.error(err.message || 'Failed to save venue'),
  });
  const unfollowVenue = trpc.follows.unfollow.useMutation({
    onSuccess: () => {
      utils.follows.isFollowing.invalidate();
      toast.success('Venue removed from saved');
    },
    onError: (err) => toast.error(err.message || 'Failed to remove venue'),
  });

  const handleSaveVenue = (e: React.MouseEvent, venueUserId: number, isCurrentlySaved: boolean) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isAuthenticated) {
      toast.error('Please sign in to save venues.');
      return;
    }
    if (isCurrentlySaved) {
      unfollowVenue.mutate({ followingId: venueUserId, followingType: 'venue' });
    } else {
      followVenue.mutate({ followingId: venueUserId, followingType: 'venue' });
    }
  };

  // Request to Perform modal state
  const [showPerformModal, setShowPerformModal] = useState(false);
  const [performVenue, setPerformVenue] = useState<any>(null);
  const [performEventName, setPerformEventName] = useState('');
  const [performDate, setPerformDate] = useState('');
  const [performMessage, setPerformMessage] = useState('');

  const requestToPerform = trpc.booking.requestToPerform.useMutation({
    onSuccess: () => {
      toast.success('Performance request sent! The venue will be notified.');
      setShowPerformModal(false);
      setPerformEventName('');
      setPerformDate('');
      setPerformMessage('');
      setPerformVenue(null);
    },
    onError: (err) => {
      toast.error(err.message || 'Failed to send request');
    },
  });

  const handleRequestToPerform = (e: React.MouseEvent, venue: any) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isAuthenticated) {
      toast.error('Please sign up or log in to request a performance.');
      return;
    }
    if (user?.role !== 'artist') {
      toast.error('Only artists can request to perform at venues.');
      return;
    }
    setPerformVenue(venue);
    setShowPerformModal(true);
  };

  const submitPerformRequest = () => {
    if (!performVenue || !performEventName || !performDate) {
      toast.error('Please fill in the event name and date.');
      return;
    }
    requestToPerform.mutate({
      venueId: performVenue.id,
      eventName: performEventName,
      eventDate: performDate,
      message: performMessage || undefined,
    });
  };

  // These two filters are client-side only; the public RPC rejects unknown keys.
  const { touringOnly, crmOnly, ...artistQueryFilters } = filters;
  const { data: artists, isLoading: artistsLoading, isError: artistsError, refetch: refetchArtists } = trpc.artist.search.useQuery(artistQueryFilters);

  // Fetch touring status for all artists to show badges
  const artistIds = artists?.map(a => a.id) || [];
  const { data: touringStatus } = trpc.touring.getTouringStatus.useQuery(
    { artistProfileIds: artistIds },
    { enabled: artistIds.length > 0 }
  );

  // Pull-to-refresh
  const { PullIndicator } = usePullToRefresh({
    onRefresh: async () => {
      await refetchArtists();
    },
  });

  const noResultsRef = useRef<HTMLDivElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);

  const filteredArtists = artists?.filter(artist => {
    const q = searchQuery.toLowerCase().trim();
    const name = artist.artistName.toLowerCase();
    const matchesSearch = q && q.length <= 2
      ? name.startsWith(q)
      : matchesArtistDiscoverySearch(artist, q);
    
    // Apply talent type filter
    if (talentTypeFilter !== 'all') {
      const artistTalentType = (artist as any).talentType || 'artist';
      if (artistTalentType !== talentTypeFilter) return false;
    }
    
    // Apply touring filter client-side
    if (filters.touringOnly && touringStatus) {
      if (!touringStatus[artist.id]) return false;
    }
    
    // Apply CRM supporter filter
    if (filters.crmOnly) {
      if (!(artist as any).crmSupporter) return false;
    }
    
    return matchesSearch;
  });

  const artistTotalPages = Math.max(1, Math.ceil((filteredArtists?.length || 0) / artistPageSize));
  const artistPage = artistsLoading ? requestedPage : Math.min(requestedPage, artistTotalPages);
  const artistPageHref = (page: number) => discoveryPath('/browse', searchParams, { page });
  useEffect(() => {
    if (artists && !artistsLoading && requestedPage > artistTotalPages) navigate(artistPageHref(artistTotalPages), { replace: true });
  }, [artists, artistsLoading, requestedPage, artistTotalPages, searchParams, navigate]);
  const paginatedArtists = filteredArtists?.slice(
    (artistPage - 1) * artistPageSize,
    artistPage * artistPageSize,
  );


  // Auto-scroll to no-results message when search yields zero results
  useEffect(() => {
    if (filteredArtists && filteredArtists.length === 0 && searchQuery && noResultsRef.current) {
      noResultsRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [filteredArtists, searchQuery]);

  // Count active filters
  const activeFilterCount = Object.values(filters).filter(v => v !== undefined && v !== '').length;

  const handleBookClick = (artistId: number) => {
    if (!isAuthenticated) {
      setModalConfig({
        actionType: 'book',
        targetType: 'artist',
        artistId,
      });
      setShowSignupModal(true);
    } else {
      navigate(`/bookings/create?artistId=${artistId}`);
    }
  };

  const handleMessageClick = (artistId: number) => {
    if (!isAuthenticated) {
      setModalConfig({
        actionType: 'message',
        targetType: 'artist',
        artistId,
      });
      setShowSignupModal(true);
    } else {
      navigate(`/messages?artistId=${artistId}`);
    }
  };

  const handleSignupSuccess = () => {
    if (modalConfig.actionType === 'book' && modalConfig.artistId) {
      navigate(`/bookings/create?artistId=${modalConfig.artistId}`);
    } else if (modalConfig.actionType === 'message' && modalConfig.artistId) {
      navigate(`/messages?artistId=${modalConfig.artistId}`);
    }
  };

  const handleResetAll = () => {
    navigate(discoveryPath('/browse', searchParams, { ...Object.fromEntries(ARTIST_FILTER_KEYS.map(key => [key, undefined])), q: undefined, search: undefined, talentType: undefined, page: 1 }));
    // Keep the filter panel open so user can select new criteria (UX fix)
    setShowFilters(true);
  };

  return (
    <div className="min-h-screen bg-background">
      <JsonLd data={buildBreadcrumbJsonLd([{ name: 'Home', url: '/' }, { name: 'Browse Artists', url: '/browse' }])} id="browse-breadcrumb" />
      <SiteHeader />
      <PullIndicator />

      <div className="container mx-auto px-3 sm:px-4 py-4 sm:py-8">
        <h1 className="text-2xl sm:text-3xl font-bold mb-2">Discover talent, venues and events</h1>
        <p className="text-sm text-muted-foreground mb-4">Explore public profiles, then refine by location, specialty or availability. Confirm event and booking details with the creator or venue.</p>
        <nav aria-label="Public directories" className="flex flex-wrap gap-4 text-sm text-primary mb-5">
          <Link href="/browse">Talent directory</Link><Link href="/venues">Venue directory</Link><Link href="/events">Upcoming events</Link>
        </nav>
        {/* Tabs for Artists/Events/Venues - at the top */}
        <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as 'artists' | 'events' | 'venues')} className="w-full">
          <TabsList className="grid w-full grid-cols-3 max-w-sm mb-4 sm:mb-6">
            <TabsTrigger value="artists">Talent</TabsTrigger>
            <TabsTrigger value="venues">Venues</TabsTrigger>
            <TabsTrigger value="events">Events</TabsTrigger>
          </TabsList>

          {/* Talent Type Filter Chips - below tabs, above search (only on Talent tab) */}
          {activeTab === 'artists' && (
            <div className="flex flex-wrap gap-2 mb-4">
              {[{ value: 'all', label: 'All' }, ...TALENT_TYPE_OPTIONS.map((option) => ({ value: option.value, label: option.pluralLabel }))].map((chip) => (
                <button
                  key={chip.value}
                  onClick={() => setTalentTypeFilter(chip.value)}
                  className={`inline-flex items-center px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${
                    talentTypeFilter === chip.value
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-background border-border text-muted-foreground hover:bg-muted'
                  }`}
                >
                  {chip.label}
                </button>
              ))}
              <button
                onClick={() => setFilters(f => ({ ...f, crmOnly: !f.crmOnly }))}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${
                  filters.crmOnly
                    ? 'bg-amber-100 border-amber-300 text-amber-800 dark:bg-amber-900/30 dark:border-amber-700 dark:text-amber-300'
                    : 'bg-background border-border text-muted-foreground hover:bg-muted'
                }`}
              >
                <img src="/images/creators-rights-movement-badge.png" alt="Creators' Rights Movement supporter badge" className="w-4 h-4 object-contain" />
                CRM Supporters
              </button>
            </div>
          )}

          {/* Search Bar + Filter Toggle */}
          <div className="mb-4 sm:mb-6">
            <div className="flex gap-2 sm:gap-3">
              <ClearableInput
                placeholder={activeTab === 'venues' ? 'Search venues by name or location...' : activeTab === 'events' ? 'Search events...' : talentTypeFilter === 'all' ? 'Search talent...' : `Search ${getTalentTypePluralLabel(talentTypeFilter).toLowerCase()}...`}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onClear={() => setSearchQuery("")}
                leftIcon={<Search className="h-4 w-4" />}
                className="text-xs sm:text-sm"
                wrapperClassName="flex-1"
              />
              {activeTab !== 'venues' && (
                <Button
                  variant={showFilters ? "default" : "outline"}
                  size="sm"
                  className="gap-1.5 shrink-0"
                  onClick={() => setShowFilters(!showFilters)}
                >
                  <SlidersHorizontal className="h-4 w-4" />
                  <span className="hidden sm:inline">Filters</span>
                  {activeFilterCount > 0 && (
                    <span className="bg-primary-foreground text-primary text-xs rounded-full h-5 w-5 flex items-center justify-center font-medium">
                      {activeFilterCount}
                    </span>
                  )}
                </Button>
              )}
              {(searchQuery || activeFilterCount > 0) && activeTab !== 'venues' && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="gap-1.5 shrink-0 text-muted-foreground"
                  onClick={handleResetAll}
                >
                  <RotateCcw className="h-4 w-4" />
                  <span className="hidden sm:inline">Reset</span>
                </Button>
              )}
            </div>
          </div>
          
          {/* Artists Tab */}
          <TabsContent value="artists" className="mt-0">
            {/* Producer specialties are independent of the talent category. */}
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 mb-4">
              <Label htmlFor="producer-role-filter" className="text-sm shrink-0">Producer specialty</Label>
              <Select value={filters.producerRole || 'all'} onValueChange={setProducerRoleFilter}>
                <SelectTrigger id="producer-role-filter" className="w-full sm:w-64 min-w-0">
                  <SelectValue placeholder="All producer specialties" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All producer specialties</SelectItem>
                  {PRODUCER_ROLE_OPTIONS.map(option => (
                    <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Collapsible Filters */}
            {showFilters && (
              <SearchFilters filterType="artists" talentType={talentTypeFilter} appliedValues={filters} onFilterChange={(newFilters) => {
                // The shared panel does not own producer specialty or CRM state.
                setFilters({ ...newFilters, producerRole: filters.producerRole, crmOnly: filters.crmOnly });
                // Keep filter panel open so user can refine (UX consistency)
                // Scroll to results count so user sees "X artists found" first
                setTimeout(() => {
                  if (resultsRef.current) {
                    resultsRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }
                }, 100);
              }} />
            )}

            {/* Active Filter Tags */}
            {(hasAppliedFilters || searchQuery.length > 0) && activeFilterCount > 0 && (
              <div className="flex flex-wrap items-center gap-2 mb-4">
                {filters.producerRole && (
                  <Badge variant="secondary" className="gap-1 pl-2 pr-1 py-1 whitespace-normal">
                    {getProducerRoleLabel(filters.producerRole)}
                    <button type="button" aria-label="Clear producer specialty filter" onClick={() => setProducerRoleFilter('all')} className="ml-1 hover:bg-muted rounded-full p-0.5"><X className="h-3 w-3" /></button>
                  </Badge>
                )}
                {filters.location && (
                  <Badge variant="secondary" className="gap-1 pl-2 pr-1 py-1">
                    City: {filters.location}
                    <button onClick={() => setFilters(f => ({ ...f, location: undefined }))} className="ml-1 hover:bg-muted rounded-full p-0.5"><X className="h-3 w-3" /></button>
                  </Badge>
                )}
                {filters.state && (
                  <Badge variant="secondary" className="gap-1 pl-2 pr-1 py-1">
                    State: {US_STATES.find(s => s.code === filters.state)?.name || filters.state}
                    <button onClick={() => setFilters(f => ({ ...f, state: undefined }))} className="ml-1 hover:bg-muted rounded-full p-0.5"><X className="h-3 w-3" /></button>
                  </Badge>
                )}
                {filters.region && (
                  <Badge variant="secondary" className="gap-1 pl-2 pr-1 py-1">
                    Region: {US_REGIONS.find(r => r.code === filters.region)?.name || filters.region}
                    <button onClick={() => setFilters(f => ({ ...f, region: undefined }))} className="ml-1 hover:bg-muted rounded-full p-0.5"><X className="h-3 w-3" /></button>
                  </Badge>
                )}
                {(filters.availableFrom || filters.availableTo) && (
                  <Badge variant="secondary" className="gap-1 pl-2 pr-1 py-1">
                    Dates: {filters.availableFrom || '...'} to {filters.availableTo || '...'}
                    <button onClick={() => setFilters(f => ({ ...f, availableFrom: undefined, availableTo: undefined }))} className="ml-1 hover:bg-muted rounded-full p-0.5"><X className="h-3 w-3" /></button>
                  </Badge>
                )}
                {filters.touringOnly && (
                  <Badge variant="secondary" className="gap-1 pl-2 pr-1 py-1">
                    Touring Only
                    <button onClick={() => setFilters(f => ({ ...f, touringOnly: undefined }))} className="ml-1 hover:bg-muted rounded-full p-0.5"><X className="h-3 w-3" /></button>
                  </Badge>
                )}
                {filters.crmOnly && (
                  <Badge variant="secondary" className="gap-1 pl-2 pr-1 py-1">
                    CRM Supporters
                    <button onClick={() => setFilters(f => ({ ...f, crmOnly: undefined }))} className="ml-1 hover:bg-muted rounded-full p-0.5"><X className="h-3 w-3" /></button>
                  </Badge>
                )}
                <Button variant="ghost" size="sm" className="text-xs text-muted-foreground h-7" onClick={handleResetAll}>
                  <X className="h-3 w-3 mr-1" />
                  Clear All
                </Button>
              </div>
            )}

            {/* Results Count */}
            {filteredArtists && filteredArtists.length > 0 && (
              <div ref={resultsRef} className="mb-4 scroll-mt-4">
                <p className="text-sm text-muted-foreground">
                  Showing <strong>{filteredArtists.length}</strong> profile{filteredArtists.length !== 1 ? "s" : ""}
                  {artistTotalPages > 1 && <span> · Page {artistPage} of {artistTotalPages}</span>}
                </p>
              </div>
            )}

            {/* Loading State */}
            {artistsLoading && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6">
                {[1, 2, 3, 4, 5, 6].map(i => (
                  <Card key={i} className="h-full animate-pulse">
                    <div className="aspect-[4/3] bg-muted rounded-t-lg" />
                    <CardContent className="p-3 sm:p-4">
                      <div className="space-y-2">
                        <div className="h-4 bg-muted rounded w-3/4" />
                        <div className="h-3 bg-muted rounded w-1/2" />
                        <div className="h-3 bg-muted rounded w-1/3" />
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}

            {/* Artists Grid */}
            {!artistsLoading && filteredArtists && filteredArtists.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6">
                {paginatedArtists?.map(artist => (
                  <Link key={artist.id} href={`/artist/${toSlug(artist.artistName || '')}`}>
                    <Card className="h-full hover:shadow-lg transition-shadow cursor-pointer group">
                      {/* Always show image area — with photo or placeholder */}
                      <div className="aspect-[4/3] overflow-hidden bg-gradient-to-br from-primary/10 to-primary/5 rounded-t-lg">
                        {artist.profilePhotoUrl ? (
                          <LazyImage
                            src={artist.profilePhotoUrl}
                            alt={artist.artistName}
                            containerClassName="w-full h-full"
                            imageClassName="w-full h-full object-cover object-top group-hover:scale-105 transition-transform duration-300"
                          />
                        ) : (
                          <div className="w-full h-full flex flex-col items-center justify-center gap-2">
                            {(artist as any).talentType === 'athlete' ? (
                              <>
                                <svg className="h-10 w-10 text-primary/30" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" /></svg>
                                <span className="text-xs text-muted-foreground/60">Athlete</span>
                              </>
                            ) : (artist as any).talentType === 'visual_artist' ? (
                              <>
                                <Palette className="h-10 w-10 text-primary/30" />
                                <span className="text-xs text-muted-foreground/60">Visual Artist</span>
                              </>
                            ) : (artist as any).talentType === 'author_writer' ? (
                              <>
                                <BookOpen className="h-10 w-10 text-primary/30" />
                                <span className="text-xs text-muted-foreground/60">Author / Writer</span>
                              </>
                            ) : (
                              <>
                                <Music className="h-10 w-10 text-primary/30" />
                                <span className="text-xs text-muted-foreground/60">No photo yet</span>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                      <CardContent className="p-3 sm:p-4">
                        <div className="space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-1.5">
                                <h3 className="font-semibold text-sm sm:text-base truncate">{artist.artistName}</h3>
                                {(artist as any).isVerified && (
                                  <span title="Verified Artist" className="inline-flex items-center justify-center w-4 h-4 bg-blue-500 rounded-full flex-shrink-0">
                                    <svg className="w-2.5 h-2.5 text-white" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" /></svg>
                                  </span>
                                )}
                                {(artist as any).crmSupporter && <CrmBadge size="md" />}
                                {touringStatus?.[artist.id] && <TouringBadge />}
                              </div>
                              <p className="text-[11px] font-medium text-primary/80 truncate">
                                {getTalentTypeLabel((artist as any).talentType)}
                              </p>
                              <ProducerRoleBadges producerRoles={artist.producerRoles} className="mt-1" />
                              {(artist as any).talentType === 'athlete' ? (
                                <p className="text-xs sm:text-sm text-muted-foreground truncate">
                                  {[(artist as any).sportCategory, (artist as any).sportPosition, (artist as any).sportTeam].filter(Boolean).join(' · ') || 'Athlete'}
                                </p>
                              ) : (
                                Array.isArray(artist.genre) && artist.genre.length > 0 && (
                                  <p className="text-xs sm:text-sm text-muted-foreground truncate">{[...new Set(artist.genre)].join(", ")}</p>
                                )
                              )}
                            </div>
                            <FavoriteButton artistId={artist.id} size="sm" />
                          </div>
                          
                          {((artist as any).city || (artist as any).state || artist.location) && (
                            <div className="flex items-center gap-1.5 text-xs sm:text-sm font-medium text-foreground/80">
                              <MapPin className="h-3.5 w-3.5 flex-shrink-0 text-purple-500" />
                              <span className="truncate">
                                {(artist as any).city || (artist as any).state
                                  ? formatLocation((artist as any).city, (artist as any).state, (artist as any).country)
                                  : artist.location}
                              </span>
                            </div>
                          )}
                          
                          <p className="text-xs text-muted-foreground">Request booking details and pricing</p>

                          <div className="flex gap-2 pt-2">
                            <Button
                              size="sm"
                              className="text-xs sm:text-sm h-8 sm:h-9 gap-1 flex-1"
                              onClick={(e) => {
                                e.preventDefault();
                                handleBookClick(artist.id);
                              }}
                            >
                              <Calendar className="h-3 w-3" />
                              <span className="hidden sm:inline">Book</span>
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              className="text-xs sm:text-sm h-8 sm:h-9 gap-1 flex-1"
                              onClick={(e) => {
                                e.preventDefault();
                                handleMessageClick(artist.id);
                              }}
                            >
                              <MessageSquare className="h-3 w-3" />
                              <span className="hidden sm:inline">Message</span>
                            </Button>
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  </Link>
                ))}
              </div>
            )}

            {!artistsLoading && artistTotalPages > 1 && (
              <nav className="flex items-center justify-center gap-3 mt-6" aria-label="Artist results pagination">
                {artistPage > 1 ? <Button variant="outline" size="sm" asChild><Link rel="prev" href={artistPageHref(artistPage - 1)}>Previous</Link></Button> : <span aria-disabled="true" className="text-sm text-muted-foreground">Previous</span>}
                <span className="text-sm text-muted-foreground" aria-live="polite">Page {artistPage} of {artistTotalPages}</span>
                {artistPage < artistTotalPages ? <Button variant="outline" size="sm" asChild><Link rel="next" href={artistPageHref(artistPage + 1)}>Next</Link></Button> : <span aria-disabled="true" className="text-sm text-muted-foreground">Next</span>}
              </nav>
            )}

            {artistsError && <p role="alert" className="py-8 text-center">Profiles could not be loaded. <button onClick={() => refetchArtists()} className="underline">Try again</button>.</p>}
            {/* No Results */}
            {!artistsError && !artistsLoading && filteredArtists && filteredArtists.length === 0 && (
              <div ref={noResultsRef} className="text-center py-16">
                <Music className="h-12 w-12 text-muted-foreground mx-auto mb-4 opacity-50" />
                <h3 className="text-lg font-semibold text-foreground mb-2">No Artists Found</h3>
                <p className="text-muted-foreground text-sm max-w-md mx-auto mb-6">
                  No artists found matching your criteria. Try adjusting your search or filters.
                </p>
                <div className="flex gap-3 justify-center">
                  {searchQuery && (
                    <Button variant="outline" size="sm" onClick={() => setSearchQuery('')}>
                      Clear Search
                    </Button>
                  )}
                  {activeFilterCount > 0 && (
                    <Button variant="outline" size="sm" onClick={handleResetAll}>
                      <RotateCcw className="h-3 w-3 mr-1.5" />
                      Reset All
                    </Button>
                  )}
                </div>
              </div>
            )}
          </TabsContent>
          
          {/* Venues Tab */}
          <TabsContent value="venues" className="mt-0">
            {/* Venue Filters */}
            <div className="mb-4 space-y-3">
              {/* Location filter */}
              <div className="flex flex-col sm:flex-row gap-2 sm:gap-3">
                <div className="relative flex-1 sm:max-w-[280px]">
                  <MapPin className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="Filter by city or state..."
                    value={venueLocation}
                    onChange={(e) => setVenueLocation(e.target.value)}
                    className="h-10 text-xs sm:text-sm pl-9"
                  />
                  {venueLocation && (
                    <button
                      onClick={() => setVenueLocation('')}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Additional filters row */}
              <div className="flex items-center gap-2">
                <Button
                  variant={showVenueFilters ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => setShowVenueFilters(!showVenueFilters)}
                  className="gap-1.5"
                >
                  <Filter className="h-3.5 w-3.5" />
                  More Filters
                  {hasVenueFilters && (
                    <Badge variant="secondary" className="ml-1 h-4 w-4 p-0 flex items-center justify-center text-[10px]">
                      {[venueType, venueCapacityRange].filter(Boolean).length}
                    </Badge>
                  )}
                </Button>
                <Button variant="ghost" size="sm" onClick={() => { clearVenueFilters(); }} className="gap-1 text-muted-foreground">
                  <X className="h-3.5 w-3.5" />
                  Clear Filters
                </Button>
                <div className="ml-auto flex items-center gap-1.5">
                  <span className="text-xs text-muted-foreground hidden sm:inline">Sort by</span>
                  <Select value={venueSort} onValueChange={(v) => setVenueSort(v as any)}>
                    <SelectTrigger className="h-8 w-[170px] text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="newest">Newest</SelectItem>
                      <SelectItem value="alphabetical">A to Z</SelectItem>
                      <SelectItem value="alphabetical_desc">Z to A</SelectItem>
                      <SelectItem value="capacity_desc">Largest capacity</SelectItem>
                      <SelectItem value="capacity_asc">Smallest capacity</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {showVenueFilters && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-4 bg-muted/50 rounded-lg border">
                  {/* Venue Type Filter */}
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-muted-foreground flex items-center gap-1 justify-between">
                      <span className="flex items-center gap-1"><Building2 className="h-3 w-3" /> Venue Type</span>
                      {venueType && (
                        <button onClick={() => setVenueType('')} className="text-[10px] text-muted-foreground hover:text-foreground underline">clear</button>
                      )}
                    </label>
                    <Select value={venueType || '__all__'} onValueChange={(v) => setVenueType(v === '__all__' ? '' : v)}>
                      <SelectTrigger className="h-9 text-sm">
                        <SelectValue placeholder="All types" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__all__">All types</SelectItem>
                        <SelectItem value="Arena">Arena / Stadium</SelectItem>
                        <SelectItem value="Banquet">Banquet Hall</SelectItem>
                        <SelectItem value="Bar">Bar / Lounge</SelectItem>
                        <SelectItem value="Church">Church / Place of Worship</SelectItem>
                        <SelectItem value="Community">Community Center</SelectItem>
                        <SelectItem value="Concert">Concert Hall</SelectItem>
                        <SelectItem value="Event Space">Event Space</SelectItem>
                        <SelectItem value="Hotel">Hotel Ballroom</SelectItem>
                        <SelectItem value="Nightclub">Nightclub</SelectItem>
                        <SelectItem value="Outdoor">Outdoor Amphitheater</SelectItem>
                        <SelectItem value="Private">Private Estate</SelectItem>
                        <SelectItem value="Restaurant">Restaurant</SelectItem>
                        <SelectItem value="Rooftop">Rooftop</SelectItem>
                        <SelectItem value="Theater">Theater</SelectItem>
                        <SelectItem value="Warehouse">Warehouse</SelectItem>
                        <SelectItem value="Other">Other</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  {/* Capacity Filter */}
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-muted-foreground flex items-center gap-1 justify-between">
                      <span className="flex items-center gap-1"><Users className="h-3 w-3" /> Capacity</span>
                      {venueCapacityRange && (
                        <button onClick={() => setVenueCapacityRange('')} className="text-[10px] text-muted-foreground hover:text-foreground underline">clear</button>
                      )}
                    </label>
                    <Select value={venueCapacityRange || '__all__'} onValueChange={(v) => setVenueCapacityRange(v === '__all__' ? '' : v)}>
                      <SelectTrigger className="h-9 text-sm">
                        <SelectValue placeholder="Any size" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__all__">Any size</SelectItem>
                        <SelectItem value="small">Small (1–100)</SelectItem>
                        <SelectItem value="medium">Medium (101–500)</SelectItem>
                        <SelectItem value="large">Large (501–1,500)</SelectItem>
                        <SelectItem value="xlarge">XL (1,500+)</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              )}
            </div>

            {venuesLoading && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6">
                {[1, 2, 3, 4, 5, 6].map(i => (
                  <Card key={i} className="h-full animate-pulse">
                    <div className="aspect-[4/3] bg-muted rounded-t-lg" />
                    <CardContent className="p-3 sm:p-4">
                      <div className="space-y-2">
                        <div className="h-4 bg-muted rounded w-3/4" />
                        <div className="h-3 bg-muted rounded w-1/2" />
                        <div className="h-3 bg-muted rounded w-1/3" />
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}

            {venuesError && <p role="alert" className="py-8 text-center">Venues could not be loaded. <button onClick={() => refetchVenues()} className="underline">Try again</button>.</p>}
            {!venuesError && !venuesLoading && sortedVenues.length > 0 && (
              <>
                <div className="mb-4">
                  <p className="text-sm text-muted-foreground">
                    Showing <strong>{sortedVenues.length}</strong> venue{sortedVenues.length !== 1 ? 's' : ''}
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-6">
                  {sortedVenues.map((venue: any) => (
                    <VenueCard
                      key={venue.id}
                      venue={venue}
                      availabilityData={availabilityData}
                      getVenueTypeIcon={getVenueTypeIcon}
                      formatVenueType={formatVenueType}
                      handleRequestToPerform={handleRequestToPerform}
                      handleSaveVenue={handleSaveVenue}
                      isAuthenticated={isAuthenticated}
                    />
                  ))}
                </div>
              </>
            )}

            {!venuesError && !venuesLoading && sortedVenues.length === 0 && (
              <div className="text-center py-16">
                <Building2 className="h-12 w-12 text-muted-foreground mx-auto mb-4 opacity-50" />
                <h3 className="text-lg font-semibold text-foreground mb-2">No Venues Found</h3>
                <p className="text-muted-foreground text-sm max-w-md mx-auto">
                  No venues match your search. Try a different query or check back as new venues join the platform.
                </p>
              </div>
            )}
          </TabsContent>

          <TabsContent value="events" className="mt-0">
            <div className="text-center py-16">
              <Calendar className="h-12 w-12 text-muted-foreground mx-auto mb-4 opacity-50" />
              <h2 className="text-lg font-semibold text-foreground mb-2">Explore upcoming events</h2>
              <p className="text-muted-foreground text-sm max-w-md mx-auto mb-4">See published events, dates, locations and ticket details in the public event directory.</p>
              <Button asChild><Link href="/events">Browse events</Link></Button>
            </div>
          </TabsContent>
        </Tabs>
      </div>

      {/* Quick Signup Modal */}
      <QuickSignupModal
        isOpen={showSignupModal}
        onClose={() => setShowSignupModal(false)}
        onSignupSuccess={handleSignupSuccess}
        actionType={modalConfig.actionType}
        targetType={modalConfig.targetType}
      />

      {/* Request to Perform Modal */}
      <Dialog open={showPerformModal} onOpenChange={setShowPerformModal}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Send className="h-4 w-4" />
              Request to Perform
            </DialogTitle>
            <DialogDescription>
              Send a performance request to <strong>{performVenue?.organizationName}</strong>. They'll receive a notification and can accept or decline.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2">
              <Label htmlFor="perform-event-name">Event / Show Name *</Label>
              <Input
                id="perform-event-name"
                placeholder="e.g., Friday Night Live, Album Release Party"
                value={performEventName}
                onChange={(e) => setPerformEventName(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="perform-date">Preferred Date *</Label>
              <Input
                id="perform-date"
                type="date"
                value={performDate}
                onChange={(e) => setPerformDate(e.target.value)}
                min={new Date().toISOString().split('T')[0]}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="perform-message">Message (optional)</Label>
              <Textarea
                id="perform-message"
                placeholder="Tell the venue about your act, set length, or any special requirements..."
                value={performMessage}
                onChange={(e) => setPerformMessage(e.target.value)}
                rows={3}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowPerformModal(false)}>
              Cancel
            </Button>
            <Button
              onClick={submitPerformRequest}
              disabled={requestToPerform.isPending || !performEventName || !performDate}
              className="gap-1.5"
            >
              {requestToPerform.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              Send Request
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

    </div>
  );
}


// VenueCard sub-component with save button and availability indicator
function VenueCard({ venue, availabilityData, getVenueTypeIcon, formatVenueType, handleRequestToPerform, handleSaveVenue, isAuthenticated }: any) {
  // Check if user has saved/followed this venue
  const { data: followData } = trpc.follows.isFollowing.useQuery(
    { followingId: venue.userId, followingType: 'venue' as const },
    { enabled: isAuthenticated }
  );
  const isSaved = followData?.isFollowing || false;
  const availability = availabilityData?.[venue.id];

  return (
    <Link href={`/venue/${toSlug(venue.organizationName || '')}`}>
      <Card className="h-full hover:shadow-lg transition-shadow cursor-pointer group">
        <div className="aspect-[4/3] overflow-hidden bg-gradient-to-br from-primary/10 to-primary/5 rounded-t-lg relative">
          {venue.profilePhotoUrl ? (
            <LazyImage
              src={venue.profilePhotoUrl}
              alt={venue.organizationName}
              containerClassName="w-full h-full"
              className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center">
              <Building2 className="h-16 w-16 text-muted-foreground/30" />
            </div>
          )}
          {/* Venue type icon overlay */}
          {venue.venueType && (
            <div className="absolute top-2 right-2 bg-background/90 backdrop-blur-sm rounded-full p-1.5 shadow-sm">
              {getVenueTypeIcon(venue.venueType)}
            </div>
          )}
          {/* Save/Heart button */}
          <button
            className="absolute top-2 left-2 bg-background/90 backdrop-blur-sm rounded-full p-1.5 shadow-sm hover:bg-background transition-colors"
            onClick={(e) => handleSaveVenue(e, venue.userId, isSaved)}
            title={isSaved ? 'Remove from saved' : 'Save venue'}
          >
            <Heart className={`h-4 w-4 ${isSaved ? 'fill-red-500 text-red-500' : 'text-muted-foreground'}`} />
          </button>
          {/* Availability indicator */}
          {availability && (
            <div className="absolute bottom-2 left-2 flex items-center gap-1 bg-background/90 backdrop-blur-sm rounded-full px-2 py-0.5 shadow-sm">
              <div className={`h-2 w-2 rounded-full ${availability.hasOpenDates ? 'bg-green-500' : 'bg-yellow-500'}`} />
              <span className="text-[10px] font-medium text-foreground">
                {availability.hasOpenDates ? 'Available' : 'Limited'}
              </span>
            </div>
          )}
        </div>
        <CardContent className="p-3 sm:p-4">
          <h3 className="font-semibold text-base sm:text-lg truncate">{venue.organizationName}</h3>
          {venue.location && (
            <p className="text-sm text-muted-foreground flex items-center gap-1 mt-1">
              <MapPin className="h-3 w-3" />
              {venue.location}
            </p>
          )}
          <div className="flex items-center gap-2 mt-2 flex-wrap">
            {venue.venueType && (
              <Badge variant="secondary" className="text-xs gap-1 flex items-center">
                {getVenueTypeIcon(venue.venueType)}
                {formatVenueType(venue.venueType)}
              </Badge>
            )}
            {venue.capacity && (
              <span className="text-xs text-muted-foreground flex items-center gap-0.5">
                <Users className="h-3 w-3" />
                {venue.capacity}
              </span>
            )}
          </div>
          {/* Request to Perform button - only for artists */}
          <Button
            size="sm"
            variant="outline"
            className="mt-3 w-full gap-1.5 text-xs"
            onClick={(e) => handleRequestToPerform(e, venue)}
          >
            <Send className="h-3 w-3" />
            Request to Perform
          </Button>
        </CardContent>
      </Card>
    </Link>
  );
}
