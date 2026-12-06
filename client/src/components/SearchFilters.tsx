import { useEffect, useRef, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Slider } from '@/components/ui/slider';
import { X, Search, CalendarCheck, ShieldCheck, Plane } from 'lucide-react';
import { ClearableInput } from '@/components/ui/clearable-input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { US_STATES, US_REGIONS } from '../../../shared/locationData';
import { CityAutocomplete } from '@/components/CityAutocomplete';
import { AUTHOR_GENRES, VISUAL_ART_DISCIPLINES } from '@shared/talentTypes';

interface SearchFilterValues {
  genre?: string[];
  location?: string;
  state?: string;
  region?: string;
  minFee?: number;
  maxFee?: number;
  availableFrom?: string;
  availableTo?: string;
  availableDate?: string;
  verifiedOnly?: boolean;
  touringOnly?: boolean;
  eventType?: string[];
  minCapacity?: number;
  maxCapacity?: number;
  minRate?: number;
  maxRate?: number;
}

interface SearchFiltersProps {
  filterType?: 'artists' | 'events';
  talentType?: string;
  /** Applied state, not the in-progress draft; omitted values use the existing defaults. */
  appliedValues?: SearchFilterValues;
  onFilterChange: (filters: SearchFilterValues) => void;
}

const GENRES = [
  'Blues', 'Classical', 'Country', 'Electronic', 'Folk', 'Gospel', 'Hip-Hop',
  'Indie', 'Jazz', 'Latin', 'Pop', 'Punk', 'R&B', 'Reggae', 'Rock', 'Soul', 'Other'
];

const EVENT_TYPES = [
  'Bar', 'Birthday', 'Club', 'Concert', 'Conference', 'Corporate',
  'Festival', 'Gala', 'Private Party', 'Restaurant', 'Wedding', 'Other'
];

function filterDraft(values: SearchFilterValues = {}) {
  return {
    selectedGenres: values.genre ?? [],
    selectedEventTypes: values.eventType ?? [],
    location: values.location ?? '',
    stateFilter: values.state ?? '',
    regionFilter: values.region ?? '',
    priceRange: [values.minFee ?? 0, values.maxFee ?? 10000],
    capacityRange: [values.minCapacity ?? 1, values.maxCapacity ?? 1000],
    rateRange: [values.minRate ?? 0, values.maxRate ?? 5000],
    // The UI represents a single date as matching From/To controls.
    availableFrom: values.availableDate || values.availableFrom || '',
    availableTo: values.availableDate || values.availableTo || '',
    verifiedOnly: values.verifiedOnly ?? false,
    touringOnly: values.touringOnly ?? false,
  };
}

export function SearchFilters({ filterType = 'artists', talentType = 'all', appliedValues, onFilterChange }: SearchFiltersProps) {
  const isArtistFilter = filterType === 'artists';
  const showGenreFilter = isArtistFilter && (talentType === 'all' || talentType === 'artist' || talentType === 'visual_artist' || talentType === 'author_writer');
  const specialtyOptions = talentType === 'visual_artist' ? [...VISUAL_ART_DISCIPLINES] : talentType === 'author_writer' ? [...AUTHOR_GENRES] : GENRES;
  const specialtyLabel = talentType === 'visual_artist' ? 'Disciplines' : talentType === 'author_writer' ? 'Writing Genres' : 'Genres';

  const appliedDraft = filterDraft(appliedValues);
  // Compare normalized values, not object identity: URL pagination/search and parent
  // rerenders may recreate appliedValues without changing any filter control.
  const appliedKey = JSON.stringify(appliedDraft);
  const previousAppliedKey = useRef(appliedKey);
  const previousTalentType = useRef(talentType);
  const [selectedGenres, setSelectedGenres] = useState<string[]>(appliedDraft.selectedGenres);
  const [selectedEventTypes, setSelectedEventTypes] = useState<string[]>(appliedDraft.selectedEventTypes);
  const [location, setLocation] = useState(appliedDraft.location);
  const [stateFilter, setStateFilter] = useState(appliedDraft.stateFilter);
  const [regionFilter, setRegionFilter] = useState(appliedDraft.regionFilter);
  const [priceRange, setPriceRange] = useState(appliedDraft.priceRange);
  const [capacityRange, setCapacityRange] = useState(appliedDraft.capacityRange);
  const [rateRange, setRateRange] = useState(appliedDraft.rateRange);
  const [availableFrom, setAvailableFrom] = useState(appliedDraft.availableFrom);
  const [availableTo, setAvailableTo] = useState(appliedDraft.availableTo);
  const [verifiedOnly, setVerifiedOnly] = useState(appliedDraft.verifiedOnly);
  const [touringOnly, setTouringOnly] = useState(appliedDraft.touringOnly);
  const [dateError, setDateError] = useState('');

  useEffect(() => {
    if (previousAppliedKey.current !== appliedKey) {
      const next = JSON.parse(appliedKey) as ReturnType<typeof filterDraft>;
      setSelectedGenres(next.selectedGenres);
      setSelectedEventTypes(next.selectedEventTypes);
      setLocation(next.location);
      setStateFilter(next.stateFilter);
      setRegionFilter(next.regionFilter);
      setPriceRange(next.priceRange);
      setCapacityRange(next.capacityRange);
      setRateRange(next.rateRange);
      setAvailableFrom(next.availableFrom);
      setAvailableTo(next.availableTo);
      setVerifiedOnly(next.verifiedOnly);
      setTouringOnly(next.touringOnly);
      setDateError('');
    } else if (appliedValues === undefined && previousTalentType.current !== talentType) {
      // Retain the legacy uncontrolled talent-switch reset. Applied specialties
      // stay authoritative even when a URL changes only its talent type.
      setSelectedGenres([]);
    }
    previousAppliedKey.current = appliedKey;
    previousTalentType.current = talentType;
  }, [appliedKey, talentType, appliedValues === undefined]);

  // Validate date range
  const validateDates = (from: string, to: string) => {
    if (from && to && new Date(from) > new Date(to)) {
      setDateError('Start Date cannot be later than End Date.');
    } else {
      setDateError('');
    }
  };

  const handleGenreToggle = (genre: string) => {
    const newGenres = selectedGenres.includes(genre)
      ? selectedGenres.filter(g => g !== genre)
      : [...selectedGenres, genre];
    setSelectedGenres(newGenres);
  };

  const handleEventTypeToggle = (eventType: string) => {
    const newTypes = selectedEventTypes.includes(eventType)
      ? selectedEventTypes.filter(t => t !== eventType)
      : [...selectedEventTypes, eventType];
    setSelectedEventTypes(newTypes);
  };

  const handleApplyFilters = () => {
    if (dateError) return;
    // If both dates are the same, treat as single date filter for backend compatibility
    const isSingleDate = availableFrom && availableTo && availableFrom === availableTo;
    onFilterChange({
      genre: selectedGenres.length > 0 ? selectedGenres : undefined,
      eventType: selectedEventTypes.length > 0 ? selectedEventTypes : undefined,
      location: location || undefined,
      state: stateFilter || undefined,
      region: regionFilter || undefined,
      minFee: priceRange[0] > 0 ? priceRange[0] : undefined,
      maxFee: priceRange[1] < 10000 ? priceRange[1] : undefined,
      minCapacity: capacityRange[0] > 1 ? capacityRange[0] : undefined,
      maxCapacity: capacityRange[1] < 1000 ? capacityRange[1] : undefined,
      minRate: rateRange[0] > 0 ? rateRange[0] : undefined,
      maxRate: rateRange[1] < 5000 ? rateRange[1] : undefined,
      availableFrom: !isSingleDate && availableFrom ? availableFrom : undefined,
      availableTo: !isSingleDate && availableTo ? availableTo : undefined,
      availableDate: isSingleDate ? availableFrom : undefined,
      verifiedOnly: verifiedOnly || undefined,
      touringOnly: touringOnly || undefined,
    });
  };

  const handleReset = () => {
    setSelectedGenres([]);
    setSelectedEventTypes([]);
    setLocation('');
    setStateFilter('');
    setRegionFilter('');
    setPriceRange([0, 10000]);
    setCapacityRange([1, 1000]);
    setRateRange([0, 5000]);
    setAvailableFrom('');
    setAvailableTo('');
    setVerifiedOnly(false);
    setTouringOnly(false);
    setDateError('');
    onFilterChange({});
  };

  const activeFilterCount = [
    selectedGenres.length > 0,
    selectedEventTypes.length > 0,
    location,
    stateFilter,
    regionFilter,
    priceRange[0] > 0 || priceRange[1] < 10000,
    capacityRange[0] > 1 || capacityRange[1] < 1000,
    rateRange[0] > 0 || rateRange[1] < 5000,
    availableFrom || availableTo,
    verifiedOnly,
    touringOnly,
  ].filter(Boolean).length;

  // Get today's date in YYYY-MM-DD format for min date
  const today = new Date().toISOString().split('T')[0];

  return (
    <Card className="mb-6 sm:mb-8">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Search className="h-5 w-5" />
          Search Filters
          {activeFilterCount > 0 && (
            <span className="ml-auto text-sm font-normal text-muted-foreground">
              {activeFilterCount} active
            </span>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        {/* Availability - Unified date section for single date or date range */}
        {isArtistFilter && (
        <div className="space-y-3 p-4 rounded-lg bg-primary/5 border border-primary/10">
          <Label className="flex items-center gap-2 font-semibold">
            <CalendarCheck className="h-4 w-4 text-primary" />
            Availability
          </Label>
          <p className="text-xs text-muted-foreground">
            Find artists available on a specific date or within a date range. For a single date, enter the same date in both fields.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="avail-from" className="text-xs text-muted-foreground font-medium">
                From
              </Label>
              <div className="flex items-center gap-1">
                <Input
                  id="avail-from"
                  type="date"
                  value={availableFrom}
                  onChange={(e) => {
                    setAvailableFrom(e.target.value);
                    validateDates(e.target.value, availableTo);
                    // If no To date set yet, auto-fill with same date (single date mode)
                    if (e.target.value && !availableTo) {
                      setAvailableTo(e.target.value);
                    }
                  }}
                  min={today}
                  className="bg-background flex-1 min-w-0 text-sm"
                  style={{ minWidth: '140px' }}
                />
                {availableFrom && (
                  <button
                    type="button"
                    onClick={() => { setAvailableFrom(''); setDateError(''); }}
                    className="shrink-0 p-1.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground"
                    title="Clear start date"
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="avail-to" className="text-xs text-muted-foreground font-medium">
                To
              </Label>
              <div className="flex items-center gap-1">
                <Input
                  id="avail-to"
                  type="date"
                  value={availableTo}
                  onChange={(e) => {
                    setAvailableTo(e.target.value);
                    validateDates(availableFrom, e.target.value);
                  }}
                  min={availableFrom || today}
                  className="bg-background flex-1 min-w-0 text-sm"
                  style={{ minWidth: '140px' }}
                />
                {availableTo && (
                  <button
                    type="button"
                    onClick={() => { setAvailableTo(''); setDateError(''); }}
                    className="shrink-0 p-1.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground"
                    title="Clear end date"
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
            </div>
          </div>
          {availableFrom && availableTo && availableFrom === availableTo && (
            <p className="text-xs text-primary font-medium mt-1">
              Showing artists available on {new Date(availableFrom + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}
            </p>
          )}
          {availableFrom && availableTo && availableFrom !== availableTo && (
            <p className="text-xs text-primary font-medium mt-1">
              Showing artists available between {new Date(availableFrom + 'T00:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – {new Date(availableTo + 'T00:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
            </p>
          )}
        </div>
        )}

        {/* On Tour Toggle */}
        {isArtistFilter && (
        <div className="flex items-center justify-between p-3 rounded-lg border">
          <div className="flex items-center gap-2">
            <Plane className="h-4 w-4 text-purple-600" />
            <div>
              <Label htmlFor="touring-toggle" className="text-sm font-medium cursor-pointer">
                On Tour Only
              </Label>
              <p className="text-xs text-muted-foreground">
                Show only artists available for touring
              </p>
            </div>
          </div>
          <button
            id="touring-toggle"
            role="switch"
            aria-checked={touringOnly}
            onClick={() => setTouringOnly(!touringOnly)}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
              touringOnly ? 'bg-purple-600' : 'bg-muted'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                touringOnly ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>
        )}

        {/* Verified Artists Toggle */}
        {isArtistFilter && (
        <div className="flex items-center justify-between p-3 rounded-lg border">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-primary" />
            <div>
              <Label htmlFor="verified-toggle" className="text-sm font-medium cursor-pointer">
                Verified Artists Only
              </Label>
              <p className="text-xs text-muted-foreground">
                Show only artists with Silver+ verification
              </p>
            </div>
          </div>
          <button
            id="verified-toggle"
            role="switch"
            aria-checked={verifiedOnly}
            onClick={() => setVerifiedOnly(!verifiedOnly)}
            className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
              verifiedOnly ? 'bg-primary' : 'bg-muted'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                verifiedOnly ? 'translate-x-6' : 'translate-x-1'
              }`}
            />
          </button>
        </div>
        )}

        {/* Genre Filter (Music Artists Only) */}
        {showGenreFilter && (
        <div className="space-y-3">
          <Label>{specialtyLabel}</Label>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {specialtyOptions.map(genre => (
              <label key={genre} className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={selectedGenres.includes(genre)}
                  onChange={() => handleGenreToggle(genre)}
                  className="w-4 h-4 text-primary rounded"
                />
                <span className="text-sm text-foreground">{genre}</span>
              </label>
            ))}
          </div>
          {selectedGenres.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-2">
              {selectedGenres.map(genre => (
                <span
                  key={genre}
                  className="inline-flex items-center gap-1 bg-primary/10 text-primary px-2 py-1 rounded-full text-xs"
                >
                  {genre}
                  <button
                    onClick={() => handleGenreToggle(genre)}
                    className="hover:text-primary/70"
                  >
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
        )}

        {/* Event Type Filter (Events Only) */}
        {!isArtistFilter && (
        <div className="space-y-3">
          <Label>Event Types</Label>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {EVENT_TYPES.map(type => (
              <label key={type} className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={selectedEventTypes.includes(type)}
                  onChange={() => handleEventTypeToggle(type)}
                  className="w-4 h-4 text-primary rounded"
                />
                <span className="text-sm text-foreground">{type}</span>
              </label>
            ))}
          </div>
          {selectedEventTypes.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-2">
              {selectedEventTypes.map(type => (
                <span
                  key={type}
                  className="inline-flex items-center gap-1 bg-primary/10 text-primary px-2 py-1 rounded-full text-xs"
                >
                  {type}
                  <button
                    onClick={() => handleEventTypeToggle(type)}
                    className="hover:text-primary/70"
                  >
                    <X size={12} />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
        )}

        {/* Location Filter */}
        <div className="space-y-2">
          <Label htmlFor="location">City</Label>
          <CityAutocomplete
            id="location"
            value={location}
            onChange={(city) => setLocation(city)}
            placeholder="Enter city name..."
          />
        </div>

        {/* State Filter */}
        {isArtistFilter && (
        <div className="space-y-2">
          <Label>State</Label>
          <Select value={stateFilter} onValueChange={(val) => { setStateFilter(val === '__all__' ? '' : val); setRegionFilter(''); }}>
            <SelectTrigger>
              <SelectValue placeholder="All States" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">All States</SelectItem>
              {US_STATES.map(s => (
                <SelectItem key={s.code} value={s.code}>{s.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        )}

        {/* Region Filter */}
        {isArtistFilter && (
        <div className="space-y-2">
          <Label>Region</Label>
          <Select value={regionFilter} onValueChange={(val) => { setRegionFilter(val === '__all__' ? '' : val); setStateFilter(''); }}>
            <SelectTrigger>
              <SelectValue placeholder="All Regions" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__all__">All Regions</SelectItem>
              {US_REGIONS.map(r => (
                <SelectItem key={r.code} value={r.code}>{r.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        )}

        {/* Price Range Slider (Artists Only) */}
        {isArtistFilter && (
        <div className="space-y-4">
          <Label>Price Range (per event)</Label>
          <div className="px-2">
            <Slider
              value={priceRange}
              onValueChange={setPriceRange}
              min={0}
              max={10000}
              step={100}
              className="w-full"
            />
          </div>
          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <span>${priceRange[0].toLocaleString()}</span>
            <span>${priceRange[1].toLocaleString()}</span>
          </div>
        </div>
        )}

        {/* Event Capacity Range (Events Only) */}
        {!isArtistFilter && (
        <div className="space-y-4">
          <Label>Venue Capacity</Label>
          <div className="px-2">
            <Slider
              value={capacityRange}
              onValueChange={setCapacityRange}
              min={1}
              max={1000}
              step={10}
              className="w-full"
            />
          </div>
          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <span>{capacityRange[0]} people</span>
            <span>{capacityRange[1]} people</span>
          </div>
        </div>
        )}

        {/* Event Rate Range (Events Only) */}
        {!isArtistFilter && (
        <div className="space-y-4">
          <Label>Artist Rate (per event)</Label>
          <div className="px-2">
            <Slider
              value={rateRange}
              onValueChange={setRateRange}
              min={0}
              max={5000}
              step={100}
              className="w-full"
            />
          </div>
          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <span>${rateRange[0].toLocaleString()}</span>
            <span>${rateRange[1].toLocaleString()}</span>
          </div>
        </div>
        )}

        {/* Event Date Range (Events Only) */}
        {!isArtistFilter && (
        <div className="space-y-4">
          <Label>Event Dates</Label>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="event-date-from" className="text-xs text-muted-foreground">
                From
              </Label>
              <Input
                id="event-date-from"
                type="date"
                value={availableFrom}
                onChange={(e) => setAvailableFrom(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="event-date-to" className="text-xs text-muted-foreground">
                To
              </Label>
              <Input
                id="event-date-to"
                type="date"
                value={availableTo}
                onChange={(e) => setAvailableTo(e.target.value)}
                min={availableFrom}
              />
            </div>
          </div>
        </div>
        )}



        {/* Date Validation Error */}
        {dateError && (
          <div className="bg-red-50 border border-red-200 rounded-lg p-3 flex items-center gap-2">
            <span className="text-red-600 text-sm font-medium">{dateError}</span>
          </div>
        )}

        {/* Action Buttons */}
        <div className="flex gap-2 pt-4">
          <Button type="button" onClick={handleApplyFilters} className="flex-1" disabled={!!dateError}>
            <Search className="h-4 w-4 mr-2" />
            Apply Filters
          </Button>
          {activeFilterCount > 0 && (
            <Button type="button" onClick={handleReset} variant="outline">
              <X className="h-4 w-4 mr-2" />
              Reset
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
