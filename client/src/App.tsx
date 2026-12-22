import { Suspense, lazy } from "react";
import { Toaster } from "sonner";
import CookieConsent from "./components/CookieConsent";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Route, Switch, Redirect, useLocation } from 'wouter';
import ErrorBoundary, { PageErrorBoundary } from "./components/ErrorBoundary";
import { CanonicalUpdater } from "./components/CanonicalUpdater";
import { RobotsMetaTag } from "./components/RobotsMetaTag";
import { ThemeProvider } from "./contexts/ThemeContext";
import { HelperNotesProvider } from "./contexts/HelperNotesContext";
import { AIChatProvider, AIChatWidget } from "./components/AIChatWidget";
import { OnboardingTour } from "./components/OnboardingTour";
import OfflineBanner from "./components/OfflineBanner";
import Footer from "./components/Footer";
import { ScrollToTop } from "./components/ScrollToTop";
import { TermsConsentBanner } from "./components/TermsConsentBanner";
import { SiteHeader } from "./components/SiteHeader";

// ============================================
// LAZY LOADED — Code-split for smaller initial bundle
// ============================================
const Home = lazy(() => import("./pages/Home"));
const NotFound = lazy(() => import("./pages/NotFound"));
const ArtistDashboardV3 = lazy(() => import('@/pages/ArtistDashboardV3').then(m => ({ default: m.ArtistDashboardV3 })));
const Browse = lazy(() => import("./pages/Browse"));
const ArtistProfile = lazy(() => import("./pages/ArtistProfile"));
const SandboxPostPage = lazy(() => import("./pages/SandboxPostPage"));
const NilComplianceCenter = lazy(() => import('@/pages/NilComplianceCenter'));
const VenueDashboard = lazy(() => import('@/pages/VenueDashboard').then(m => ({ default: m.VenueDashboard })));
const RoleSelection = lazy(() => import("./pages/RoleSelection"));
const ArtistOnboarding = lazy(() => import("./pages/ArtistOnboarding"));
const VenueOnboarding = lazy(() => import("./pages/VenueOnboarding"));
const Availability = lazy(() => import("./pages/Availability"));
const RiderBuilder = lazy(() => import("./pages/RiderBuilder"));
const SavedRiders = lazy(() => import("./pages/SavedRiders"));
const Favorites = lazy(() => import("./pages/Favorites"));
const BookingDetail = lazy(() => import("./pages/BookingDetail"));
const BookingCreate = lazy(() => import("./pages/BookingCreate"));
const BookingsList = lazy(() => import("./pages/BookingsList"));
const BookingConfirmation = lazy(() => import("./pages/BookingConfirmation"));
const VenueProfile = lazy(() => import("./pages/VenueProfile"));
const VenueBrowse = lazy(() => import("./pages/VenueBrowse"));
const VenueProfileDetail = lazy(() => import("./pages/VenueProfileDetail"));
const Messages = lazy(() => import("./pages/Messages"));
const MessagesDetail = lazy(() => import("./pages/MessagesDetail"));
const LegacyMessageRedirect = lazy(() => import("./pages/MessagesDetail").then(m => ({default:m.LegacyMessageRedirect})));
const MessageRequestNew = lazy(() => import("./pages/MessageRequestNew"));
const MessagingTeam = lazy(() => import("./pages/MessagingTeam"));
const MessagingInvite = lazy(() => import("./pages/MessagingInvite"));
const MessagingSettings = lazy(() => import("./pages/MessagingSettings"));
const Riders = lazy(() => import("./pages/Riders"));
const RiderTemplates = lazy(() => import("./pages/RiderTemplates").then(m => ({ default: m.RiderTemplates })));
const EventCreate = lazy(() => import("./pages/EventCreate"));
const VenueEventCreate = lazy(() => import("./pages/VenueEventCreate"));
const EventDiscovery = lazy(() => import("./pages/EventDiscovery"));
const EventDetail = lazy(() => import("./pages/EventDetail"));
const EventEdit = lazy(() => import("./pages/EventEdit"));
const HowItWorks = lazy(() => import("./pages/HowItWorks"));
const Contact = lazy(() => import("./pages/Contact"));
const FAQ = lazy(() => import("./pages/FAQ"));
const Pricing = lazy(() => import("./pages/Pricing"));
const Edu = lazy(() => import("./pages/Edu"));
const EduApply = lazy(() => import("./pages/EduApply"));
const EduVerification = lazy(() => import("./pages/EduVerification"));
const EduAdmin = lazy(() => import("./pages/EduAdmin"));
const SponsorAnalytics = lazy(() => import("./pages/SponsorAnalytics"));
const SponsorOpportunities = lazy(() => import("./pages/SponsorOpportunities"));
const SponsorDashboard = lazy(() => import("./pages/SponsorDashboard"));
const MediaKit = lazy(() => import("./pages/MediaKit"));
const Unsubscribe = lazy(() => import("./pages/Unsubscribe").then(m => ({ default: m.Unsubscribe })));
const VerifyEmail = lazy(() => import("./pages/VerifyEmail"));
const RevertEmail = lazy(() => import("./pages/RevertEmail"));
const ArtistEarnings = lazy(() => import("./pages/ArtistEarnings"));
const EarningsBreakdown = lazy(() => import("./pages/EarningsBreakdown"));
const VenueInvoiceDashboard = lazy(() => import("./pages/VenueInvoiceDashboard"));
const Help = lazy(() => import("./pages/Help"));
const ProfessionalGuide = lazy(() => import("./pages/ProfessionalGuide"));
const Following = lazy(() => import("./pages/Following"));
const AdminPayouts = lazy(() => import("./pages/AdminPayouts"));
const ArtistTaxReporting = lazy(() => import("./pages/ArtistTaxReporting"));
const MusicSingle = lazy(() => import("./pages/MusicSingle"));
const ReleaseManager = lazy(() => import("./pages/ReleaseManager"));
const ContentReleases = lazy(() => import("./pages/ContentReleases"));
const MyPurchases = lazy(() => import("./pages/MyPurchases"));
const MyMusic = lazy(() => import("./pages/MyMusic"));
const PurchaseSuccess = lazy(() => import("./pages/PurchaseSuccess"));
const ClientBooking = lazy(() => import("./pages/ClientBooking"));
const MyBookings = lazy(() => import("./pages/MyBookings"));
const AdminDashboard = lazy(() => import("./pages/AdminDashboard").then(m => ({ default: m.AdminDashboard })));
const BlogAdmin = lazy(() => import("./pages/BlogAdmin"));
const BloggerDashboard = lazy(() => import("./pages/BloggerDashboard"));
const Workspace = lazy(() => import("./pages/Workspace"));
const MyOlogy = lazy(() => import("./pages/MyOlogy"));
const DiscoverHub = lazy(() => import("./pages/CoreDestinationHub").then(m => ({ default: m.DiscoverHub })));
const ExperiencesHub = lazy(() => import("./pages/CoreDestinationHub").then(m => ({ default: m.ExperiencesHub })));
const ShopHub = lazy(() => import("./pages/CoreDestinationHub").then(m => ({ default: m.ShopHub })));
const CommunityHub = lazy(() => import("./pages/CoreDestinationHub").then(m => ({ default: m.CommunityHub })));

// Legal & marketing pages
const PrivacyPolicy = lazy(() => import("./pages/PrivacyPolicy"));
const TermsOfService = lazy(() => import("./pages/TermsOfService"));
const Cookies = lazy(() => import("./pages/Cookies"));
const Accessibility = lazy(() => import("./pages/Accessibility"));
const DMCAPolicy = lazy(() => import("./pages/DMCAPolicy"));
const Disclaimer = lazy(() => import("./pages/Disclaimer"));
const CreatorRights = lazy(() => import("./pages/CreatorRights"));
const CommunityGuidelines = lazy(() => import("./pages/CommunityGuidelines"));
const About = lazy(() => import("./pages/About"));
const SellMusic = lazy(() => import("./pages/SellMusic"));
const Blog = lazy(() => import("./pages/Blog"));
const BlogPost = lazy(() => import("./pages/BlogPost"));
const ArtistHistory = lazy(() => import("./pages/ArtistHistory"));
const Contracts = lazy(() => import("./pages/Contracts"));
const ArtistEditProfile = lazy(() => import("./pages/ArtistEditProfile"));
const ResetPassword = lazy(() => import("./pages/ResetPassword"));
const Settings = lazy(() => import("./pages/Settings"));
const MyDisputes = lazy(() => import("./pages/MyDisputes"));
const Notifications = lazy(() => import("./pages/Notifications"));
const TicketConfirmation = lazy(() => import("./pages/TicketConfirmation"));
const MyTickets = lazy(() => import("./pages/MyTickets"));
const EventTickets = lazy(() => import("./pages/EventTickets"));
const EventCheckIn = lazy(() => import("./pages/EventCheckIn"));
const AcceptTransfer = lazy(() => import("./pages/AcceptTransfer"));
const MerchPage = lazy(() => import("./pages/MerchPage"));
const MerchItem = lazy(() => import("./pages/MerchItem"));
const PortfolioVideo = lazy(() => import("./pages/PortfolioVideo"));
const MerchOrders = lazy(() => import("./pages/MerchOrders"));
const MerchOrderSuccess = lazy(() => import("./pages/MerchOrderSuccess"));
const ProjectsPage = lazy(() => import("./pages/ProjectsPage"));
const Promote = lazy(() => import("./pages/Promote"));
const TeamManagement = lazy(() => import("./pages/TeamManagement").then(m => ({ default: m.TeamManagement })));
const AcceptTeamInvite = lazy(() => import("./pages/AcceptTeamInvite").then(m => ({ default: m.AcceptTeamInvite })));
const FanClubManager = lazy(() => import("./pages/FanClubManager"));
const FanClubDiscovery = lazy(() => import("./pages/FanClubDiscovery"));
const FanClubCheckoutResult = lazy(() => import("./pages/FanClubCheckoutResult"));
const OlogyLiveDashboard = lazy(() => import("./pages/OlogyLiveDashboard"));
const OlogyLiveBrowse = lazy(() => import("./pages/OlogyLiveBrowse"));
const OlogyLiveExperience = lazy(() => import("./pages/OlogyLiveExperience"));
const OlogyLiveMySessions = lazy(() => import("./pages/OlogyLiveMySessions"));
const OlogyLiveEarnings = lazy(() => import("./pages/OlogyLiveEarnings"));

function HomePageSkeleton() {
  return (
    <div
      className="min-h-[calc(100vh-5rem)] bg-[#080b14] px-4 py-8 text-white sm:px-8"
      aria-busy="true"
      aria-label="Loading OlogyWood homepage"
      data-testid="home-page-skeleton"
    >
      <div className="mx-auto max-w-7xl animate-pulse space-y-8">
        <div className="grid min-h-[28rem] items-center gap-8 overflow-hidden rounded-3xl border border-white/10 bg-gradient-to-br from-[#11182a] via-[#111426] to-[#24114a] p-6 sm:p-12 lg:grid-cols-2">
          <div className="space-y-5">
            <div className="h-3 w-44 rounded-full bg-violet-300/30" />
            <div className="h-12 max-w-xl rounded-xl bg-white/20 sm:h-16" />
            <div className="h-12 max-w-lg rounded-xl bg-violet-300/25 sm:h-16" />
            <div className="h-4 max-w-md rounded-full bg-white/10" />
            <div className="h-4 max-w-sm rounded-full bg-white/10" />
            <div className="flex gap-3 pt-3">
              <div className="h-11 w-32 rounded-xl bg-violet-400/40" />
              <div className="h-11 w-36 rounded-xl bg-white/10" />
            </div>
          </div>
          <div className="hidden h-80 rounded-3xl bg-white/10 lg:block" />
        </div>
        <div className="h-28 rounded-2xl border border-white/10 bg-white/5" />
        <div className="grid gap-4 sm:grid-cols-3">
          {[1, 2, 3].map((item) => <div key={item} className="h-40 rounded-2xl border border-white/10 bg-white/5" />)}
        </div>
      </div>
    </div>
  );
}

function HomeRoute() {
  return (
    <Suspense fallback={<HomePageSkeleton />}>
      <Home />
    </Suspense>
  );
}

// Loading fallback for lazy-loaded pages
function PageLoader() {
  return (
    <div className="flex items-center justify-center min-h-[50vh]">
      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-purple-600" />
    </div>
  );
}

// A small set of account, invitation, and management pages intentionally use
// specialized page headers. Keep the global OlogyWood escape hatch visible on
// those pages too so users can always return to the platform navigation.
const GLOBAL_HEADER_FALLBACK_PATHS = new Set([
  '/get-started',
  '/onboarding/artist',
  '/onboarding/venue',
  '/verify-email',
  '/revert-email',
  '/reset-password',
  '/admin',
  '/admin/payouts',
  '/admin/blog',
  '/blogger-dashboard',
  '/team/accept',
]);

function GlobalHeaderFallback() {
  const [location] = useLocation();
  const pathname = location.split('?')[0].replace(/\/$/, '') || '/';

  if (!GLOBAL_HEADER_FALLBACK_PATHS.has(pathname)) return null;
  return <SiteHeader />;
}

function Router() {
  return (
    <div className="flex flex-col min-h-screen bg-gradient-to-br from-purple-50 via-blue-50 to-cyan-50">
      <ScrollToTop />
      <GlobalHeaderFallback />
      <div className="flex-1">
        <Suspense fallback={<PageLoader />}>
        <Switch>
          {/* ============================================
              MVP CORE ROUTES ONLY - PRODUCTION PATHS
              ============================================ */}
          
          {/* Authentication & Accounts */}
          <Route path="/" component={HomeRoute} />
          <Route path="/home" component={HomeRoute} />
          <Route path="/get-started" component={RoleSelection} />
          <Route path="/onboarding/artist" component={ArtistOnboarding} />
          <Route path="/profile/edit" component={ArtistEditProfile} />
          <Route path="/onboarding/venue" component={VenueOnboarding} />
          <Route path="/dashboard">{() => <PageErrorBoundary><ArtistDashboardV3 /></PageErrorBoundary>}</Route>
          <Route path="/nil-compliance">{() => <PageErrorBoundary><NilComplianceCenter /></PageErrorBoundary>}</Route>
          <Route path="/venue-dashboard">{() => <PageErrorBoundary><VenueDashboard /></PageErrorBoundary>}</Route>
          <Route path="/verify-email" component={VerifyEmail} />
          <Route path="/revert-email" component={RevertEmail} />
          <Route path="/reset-password" component={ResetPassword} />
          <Route path="/earnings" component={ArtistEarnings} />
          <Route path="/earnings/breakdown" component={EarningsBreakdown} />
          <Route path="/merch/:slug" component={MerchItem} />
          <Route path="/portfolio-video/:slug" component={PortfolioVideo} />
          <Route path="/merch" component={MerchPage} />
          <Route path="/merch-orders/success" component={MerchOrderSuccess} />
          <Route path="/merch-orders" component={MerchOrders} />
          <Route path="/projects" component={ProjectsPage} />
          <Route path="/earnings-dashboard">{() => <Redirect to="/earnings" />}</Route>
          <Route path="/venue-invoices" component={VenueInvoiceDashboard} />
          <Route path="/help" component={Help} />
          <Route path="/guides/:slug" component={ProfessionalGuide} />
          <Route path="/admin" component={AdminDashboard} />
          <Route path="/admin/payouts" component={AdminPayouts} />
          <Route path="/admin/edu" component={EduAdmin} />
          <Route path="/admin/blog" component={BlogAdmin} />
          <Route path="/blogger-dashboard" component={BloggerDashboard} />
          <Route path="/workspace">{() => <PageErrorBoundary><Workspace /></PageErrorBoundary>}</Route>
          <Route path="/my-ology">{() => <PageErrorBoundary><MyOlogy /></PageErrorBoundary>}</Route>
          <Route path="/artist-tax-reporting" component={ArtistTaxReporting} />
          
          {/* Discovery */}
          <Route path="/discover">{() => <PageErrorBoundary><DiscoverHub /></PageErrorBoundary>}</Route>
          <Route path="/experiences">{() => <PageErrorBoundary><ExperiencesHub /></PageErrorBoundary>}</Route>
          <Route path="/shop">{() => <PageErrorBoundary><ShopHub /></PageErrorBoundary>}</Route>
          <Route path="/community">{() => <PageErrorBoundary><CommunityHub /></PageErrorBoundary>}</Route>
          <Route path="/browse">{() => <PageErrorBoundary><Browse /></PageErrorBoundary>}</Route>
          <Route path="/artist/:slug/portfolio">{() => <PageErrorBoundary><ArtistHistory /></PageErrorBoundary>}</Route>
          <Route path="/artist/:slug/sandbox">{() => <PageErrorBoundary><SandboxPostPage /></PageErrorBoundary>}</Route>
          <Route path="/artist/:id">{(params: any) => <PageErrorBoundary><ArtistProfile {...params} /></PageErrorBoundary>}</Route>
          <Route path="/artists/:id/history" component={ArtistHistory} />
          <Route path="/venues" component={VenueBrowse} />
          <Route path="/venue/:id" component={VenueProfile} />
          <Route path="/venues/:id" component={VenueProfile} />
          
          {/* Core Booking Flow */}
          <Route path="/booking/create">{() => <PageErrorBoundary><BookingCreate /></PageErrorBoundary>}</Route>
          <Route path="/booking/:id">{(params: any) => <PageErrorBoundary><BookingDetail {...params} /></PageErrorBoundary>}</Route>
          <Route path="/booking-confirmation/:id" component={BookingConfirmation} />
          <Route path="/bookings" component={BookingsList} />
          <Route path="/contracts">{() => <PageErrorBoundary><Contracts /></PageErrorBoundary>}</Route>
          
          {/* Event Management */}
          <Route path="/events" component={EventDiscovery} />
          <Route path="/events/create" component={EventCreate} />
          <Route path="/venue/events/create" component={VenueEventCreate} />
          <Route path="/events/:id/edit" component={EventEdit} />
          <Route path="/events/:id" component={EventDetail} />
          <Route path="/events/:id/tickets" component={EventTickets} />
          <Route path="/events/:id/check-in" component={EventCheckIn} />
          <Route path="/tickets/confirmation/:orderNumber" component={TicketConfirmation} />
          <Route path="/my-tickets" component={MyTickets} />
          <Route path="/tickets/accept/:code" component={AcceptTransfer} />
          
          {/* White Label Release */}
          <Route path="/music/:slug">{() => <PageErrorBoundary><MusicSingle /></PageErrorBoundary>}</Route>
          <Route path="/releases">{() => <PageErrorBoundary><ReleaseManager /></PageErrorBoundary>}</Route>
          <Route path="/content-releases">{() => <PageErrorBoundary><ContentReleases /></PageErrorBoundary>}</Route>
          <Route path="/book/:artistId">{(params: any) => <PageErrorBoundary><ClientBooking {...params} /></PageErrorBoundary>}</Route>
          <Route path="/my-bookings" component={MyBookings} />
          <Route path="/my-purchases" component={MyPurchases} />
          <Route path="/my-music" component={MyMusic} />
          <Route path="/fan-club/success">{() => <PageErrorBoundary><FanClubCheckoutResult /></PageErrorBoundary>}</Route>
          <Route path="/fan-club/cancelled">{() => <PageErrorBoundary><FanClubCheckoutResult cancelled /></PageErrorBoundary>}</Route>
          <Route path="/fan-club-discovery">{() => <PageErrorBoundary><FanClubDiscovery /></PageErrorBoundary>}</Route>
          <Route path="/fan-club" component={FanClubManager} />
          
          {/* Ology Live */}
          <Route path="/ology-live">{() => <PageErrorBoundary><OlogyLiveBrowse /></PageErrorBoundary>}</Route>
          <Route path="/ology-live/dashboard">{() => <PageErrorBoundary><OlogyLiveDashboard /></PageErrorBoundary>}</Route>
          <Route path="/ology-live/my-sessions">{() => <PageErrorBoundary><OlogyLiveMySessions /></PageErrorBoundary>}</Route>
          <Route path="/ology-live/earnings">{() => <PageErrorBoundary><OlogyLiveEarnings /></PageErrorBoundary>}</Route>
          <Route path="/ology-live/:id">{(params: any) => <PageErrorBoundary><OlogyLiveExperience {...params} /></PageErrorBoundary>}</Route>
          <Route path="/purchase-success" component={PurchaseSuccess} />
          
          {/* Rider System */}
          <Route path="/rider-builder">{() => <PageErrorBoundary><RiderBuilder /></PageErrorBoundary>}</Route>
          <Route path="/rider-templates" component={RiderTemplates} />
          <Route path="/saved-riders" component={SavedRiders} />
          <Route path="/favorites" component={Favorites} />
          <Route path="/riders" component={Riders} />
          
          {/* Communication */}
          <Route path="/messages">{() => <PageErrorBoundary><Messages /></PageErrorBoundary>}</Route>
          <Route path="/messages/team/invite" component={MessagingInvite} />
          <Route path="/messages/team" component={MessagingTeam} />
          <Route path="/messages/settings" component={MessagingSettings} />
          <Route path="/messages/new" component={MessageRequestNew} />
          <Route path="/messages/thread/:threadId" component={MessagesDetail} />
          <Route path="/messages/:id" component={LegacyMessageRedirect} />
          <Route path="/notifications" component={Notifications} />
          
          {/* Following */}
          <Route path="/following" component={Following} />

          {/* Availability Management */}
          <Route path="/availability" component={Availability} />
          
          {/* How It Works */}
          <Route path="/how-it-works" component={HowItWorks} />
          <Route path="/pricing" component={Pricing} />
          <Route path="/edu" component={Edu} />
          <Route path="/edu/apply" component={EduApply} />
          <Route path="/edu/verify" component={EduVerification} />
          <Route path="/sponsor-opportunities" component={SponsorOpportunities} />
          <Route path="/sponsor-dashboard" component={SponsorDashboard} />
          <Route path="/sponsor-analytics" component={SponsorAnalytics} />
          <Route path="/media-kit" component={MediaKit} />
          <Route path="/contact" component={Contact} />
          <Route path="/faq" component={FAQ} />
          <Route path="/unsubscribe" component={Unsubscribe} />
          <Route path="/settings" component={Settings} />
          <Route path="/team" component={TeamManagement} />
          <Route path="/team/accept" component={AcceptTeamInvite} />
          <Route path="/disputes" component={MyDisputes} />
          
          {/* Legal Pages (compliance only) */}
          <Route path="/privacy-policy" component={PrivacyPolicy} />
          <Route path="/privacy" component={PrivacyPolicy} />
          <Route path="/terms-of-service" component={TermsOfService} />
          <Route path="/terms" component={TermsOfService} />
          <Route path="/cookies" component={Cookies} />
          <Route path="/accessibility" component={Accessibility} />
          <Route path="/dmca" component={DMCAPolicy} />
          <Route path="/disclaimer" component={Disclaimer} />
          <Route path="/creator-rights" component={CreatorRights} />
          <Route path="/community-guidelines" component={CommunityGuidelines} />
          <Route path="/about" component={About} />
          <Route path="/sell-music" component={SellMusic} />
          <Route path="/promote" component={Promote} />
          <Route path="/blog" component={Blog} />
          <Route path="/blog/:slug">{(params: any) => <BlogPost {...params} />}</Route>
          
          {/* ============================================
              HARD 404 - ALL OTHER ROUTES SILENCED
              ============================================ */}
          <Route path="/404" component={NotFound} />
          <Route component={NotFound} />
        </Switch>
        </Suspense>
      </div>
      <Footer />
    </div>
  );
}

function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider defaultTheme="light" switchable={true}>
        <AIChatProvider>
          <HelperNotesProvider>
            <TooltipProvider>
              <OfflineBanner />
              <Toaster />
              <CanonicalUpdater />
              <RobotsMetaTag />
              <Router />
              <AIChatWidget />
              <OnboardingTour />
              <CookieConsent />
              <TermsConsentBanner />
            </TooltipProvider>
          </HelperNotesProvider>
        </AIChatProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export default App;
