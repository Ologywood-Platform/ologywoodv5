import { useState, useRef, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Check, X, Loader2, ChevronDown, ArrowRight } from "lucide-react";
import { useLocation } from "wouter";
import { useAuth } from "@/_core/hooks/useAuth";
import { trpc } from "@/lib/trpc";
import { JsonLd, buildBreadcrumbJsonLd } from "@/components/JsonLd";
import SiteHeader from "@/components/SiteHeader";
import { useToast } from "@/components/ErrorToast";
import { setMetaTags, pageMetaTags } from "@/utils/seoMeta";
import { StripeTestModeBanner } from '@/components/StripeTestModeBanner';
import TestModeBadge from '@/components/TestModeBadge';
import { UpgradeComparisonModal } from '@/components/UpgradeComparisonModal';
import { AcceptedPaymentMethods } from '@/components/AcceptedPaymentMethods';

const PRICING_FAQS = [
  {
    question: 'Can I change my plan anytime?',
    answer: 'Yes! You can upgrade or downgrade your plan at any time. Changes take effect immediately.',
  },
  {
    question: 'What payment methods do you accept?',
    answer: 'We accept Visa, Mastercard, American Express, Discover, Apple Pay, and Google Pay. All payments are processed securely through Stripe with industry-standard encryption.',
  },
  {
    question: 'Is my payment information secure?',
    answer: 'Absolutely. We use Stripe for payment processing, which is PCI DSS Level 1 certified — the highest level of security in the payments industry. Your card details are never stored on our servers. All transactions are encrypted with 256-bit SSL.',
  },
  {
    question: 'What is your refund policy?',
    answer: 'Subscription fees are refundable within 7 days of purchase if you have not used any premium features. For booking payments, refunds are handled between the parties involved per the terms of the booking agreement. Contact support for any billing disputes.',
  },
  {
    question: 'Can I cancel anytime?',
    answer: 'Absolutely! Cancel your subscription anytime with no penalties or hidden fees. You will retain access to your paid features until the end of your current billing period.',
  },
  {
    question: 'How does the booking limit work on the Free plan?',
    answer: 'Free plan users can send up to 2 booking requests per month. Upgrade to Starter or Professional for unlimited bookings.',
  },
  {
    question: 'What is the Rider Builder?',
    answer: 'The Rider Builder lets talent create professional riders. Artists use it for technical specs, hospitality, and stage requirements. Athletes have specialized templates for Appearances, Autograph Signings, Speaking Engagements, and Camps/Clinics. Available on Starter and Professional plans.',
  },
  {
    question: 'Can I send email updates to my fans?',
    answer: 'Yes! All talent (artists, athletes, creators) on Starter and Professional plans can send branded email updates to all their followers, up to once per day.',
  },
  {
    question: 'What are White Label Releases?',
    answer: 'White Label Releases let artists sell singles directly from their Ologywood profile. Starter plans include up to 2 active singles with pay-what-you-want pricing. Professional plans get unlimited releases. Ologywood takes just a 1% platform fee on each sale.',
  },
  {
    question: 'Do athletes need a paid plan for NIL contracts?',
    answer: 'NIL Engagement Contracts with digital signatures are available on the Professional plan ($29/month). Free and Starter plans can still receive bookings and use basic rider templates.',
  },
];

type PlanSlug = 'starter' | 'professional' | 'enterprise';
type BillingInterval = 'month' | 'year';

interface Tier {
  name: string;
  description: string;
  monthlyPrice: string;
  yearlyPrice: string;
  yearlyMonthly: string;
  yearlySavings: string;
  period: string;
  cta: string;
  highlight: boolean;
  badge?: string;
  planSlug?: PlanSlug;
  features: { name: string; included: boolean }[];
}

const tiers: Tier[] = [
  {
    name: "Free",
    description: "Get started and explore the platform",
    monthlyPrice: "$0",
    yearlyPrice: "$0",
    yearlyMonthly: "$0",
    yearlySavings: "",
    period: "forever",
    cta: "Get Started",
    highlight: false,
    features: [
      { name: "Talent or venue profile", included: true },
      { name: "Browse talent and venues", included: true },
      { name: "In-platform messaging", included: true },
      { name: "Availability calendar", included: true },
      { name: "Follow artists & event discovery", included: true },
      { name: "AI Ad Assistant & Promote tools", included: true },
      { name: "2 booking requests per month", included: true },
      { name: "Rider Builder & templates", included: false },
      { name: "Contract management & e-signatures", included: false },
      { name: "Fan email list & Send Update", included: false },
      { name: "White Label Releases (sell music)", included: false },
      { name: "Analytics & payment history", included: false },
      { name: "Priority support", included: false },
      { name: "Featured profile & custom branding", included: false },
    ],
  },
  {
    name: "Starter",
    description: "For active talent and bookers",
    monthlyPrice: "$9",
    yearlyPrice: "$90",
    yearlyMonthly: "$7.50",
    yearlySavings: "Save $18",
    period: "month",
    cta: "Upgrade to Starter",
    highlight: true,
    badge: "Most Popular",
    planSlug: "starter",
    features: [
      { name: "Everything in Free, plus:", included: true },
      { name: "Unlimited booking requests", included: true },
      { name: "Rider Builder & saved templates", included: true },
      { name: "Fan email list & Send Update", included: true },
      { name: "AI Ad Assistant & Promote tools", included: true },
      { name: "Follow artists & event discovery", included: true },
      { name: "In-platform messaging", included: true },
      { name: "Availability calendar", included: true },
      { name: "White Label Releases — 2 singles + pay-what-you-want", included: true },
      { name: "Contract management & e-signatures", included: false },
      { name: "Analytics & payment history", included: false },
      { name: "Priority support", included: false },
      { name: "Featured profile & custom branding", included: false },
      { name: "Bulk messaging", included: false },
    ],
  },
  {
    name: "Professional",
    description: "Full-featured for serious talent",
    monthlyPrice: "$29",
    yearlyPrice: "$290",
    yearlyMonthly: "$24.17",
    yearlySavings: "Save $58",
    period: "month",
    cta: "Go Professional",
    highlight: false,
    planSlug: "professional",
    features: [
      { name: "Everything in Starter, plus:", included: true },
      { name: "Contract management & e-signatures", included: true },
      { name: "Advanced analytics dashboard", included: true },
      { name: "Payment history & earnings tracking", included: true },
      { name: "Priority support", included: true },
      { name: "Featured profile listing", included: true },
      { name: "Custom branding", included: true },
      { name: "Bulk messaging", included: true },
      { name: "Advanced profile customization", included: true },
      { name: "Unlimited booking requests", included: true },
      { name: "Rider Builder & saved templates", included: true },
      { name: "Fan email list & Send Update", included: true },
      { name: "AI Ad Assistant & Promote tools", included: true },
      { name: "White Label Releases — unlimited singles", included: true },
      { name: "Sponsor Showcase (5 slots)", included: false },
      { name: "Sponsor Analytics & CTR tracking", included: false },
      { name: "Auto-generated Media Kit", included: false },
    ],
  },
  {
    name: "Enterprise",
    description: "For teams coordinating bookings & conversations",
    monthlyPrice: "$79",
    yearlyPrice: "$790",
    yearlyMonthly: "$65.83",
    yearlySavings: "Save $158",
    period: "month",
    cta: "Go Enterprise",
    highlight: false,
    badge: "New",
    planSlug: "enterprise",
    features: [
      { name: "Everything in Professional, plus:", included: true },
      { name: "3 total workspace seats — owner + 2 teammates", included: true },
      { name: "Scoped team messaging & assignments", included: true },
      { name: "Private workspace notes & explicit staff grants", included: true },
      { name: "Sponsor Showcase — 5 sponsor slots on profile", included: true },
      { name: "Sponsor Analytics — impressions, clicks, CTR", included: true },
      { name: "Auto-generated Media Kit", included: true },
      { name: "Branded event pages with sponsor logos", included: true },
      { name: "Public shareable media kit link", included: true },
      { name: "Contract management & e-signatures", included: true },
      { name: "Advanced analytics dashboard", included: true },
      { name: "AI Ad Assistant & Promote tools", included: true },
      { name: "Priority support", included: true },
      { name: "Unlimited booking requests", included: true },
      { name: "Rider Builder & saved templates", included: true },
      { name: "White Label Releases — unlimited singles", included: true },
    ],
  },
];

/** Renders a single pricing card */
function PricingCard({ tier, loadingPlan, onCTA, billingInterval, currentTier, complimentaryAccess = false }: { tier: Tier; loadingPlan: string | null; onCTA: (tier: Tier) => void; billingInterval: BillingInterval; currentTier?: string | null; complimentaryAccess?: boolean }) {
  const isCurrentPlan = currentTier && (
    (currentTier === 'starter' && tier.planSlug === 'starter') ||
    (currentTier === 'professional' && tier.planSlug === 'professional') ||
    (currentTier === 'enterprise' && tier.planSlug === 'enterprise') ||
    (currentTier === 'free' && !tier.planSlug)
  );
  const isYearly = billingInterval === 'year';
  const displayPrice = tier.period === 'forever' ? tier.monthlyPrice : (isYearly ? tier.yearlyMonthly : tier.monthlyPrice);
  const displayPeriod = tier.period === 'forever' ? '' : '/mo';

  return (
    <Card
      className={`relative flex flex-col h-full ${
        tier.highlight
          ? "ring-2 ring-indigo-600 shadow-xl md:scale-105"
          : "shadow-lg"
      }`}
    >
      {isCurrentPlan ? (
        <div className="absolute -top-4 left-1/2 transform -translate-x-1/2">
          <span className="bg-green-600 text-white px-4 py-1 rounded-full text-sm font-semibold">
            Current Plan
          </span>
        </div>
      ) : tier.badge ? (
        <div className="absolute -top-4 left-1/2 transform -translate-x-1/2">
          <span className="bg-indigo-600 text-white px-4 py-1 rounded-full text-sm font-semibold">
            {tier.badge}
          </span>
        </div>
      ) : null}

      <CardHeader>
        <CardTitle className="text-2xl">{tier.name}</CardTitle>
        <CardDescription>{tier.description}</CardDescription>
      </CardHeader>

      <CardContent className="flex-1 flex flex-col">
        {/* Price */}
        <div className="mb-6">
          <div className="flex items-baseline gap-2">
            <span className="text-4xl font-bold text-gray-900">{displayPrice}</span>
            {tier.period !== "forever" && (
              <span className="text-gray-600">{displayPeriod}</span>
            )}
          </div>
          {isYearly && tier.planSlug && (
            <div className="mt-1">
              <span className="text-xs text-gray-500">Billed {tier.yearlyPrice}/year</span>
              {tier.yearlySavings && (
                <span className="ml-2 text-xs font-semibold text-green-600 bg-green-50 px-2 py-0.5 rounded-full">
                  {tier.yearlySavings}
                </span>
              )}
            </div>
          )}
          {!isYearly && tier.planSlug === 'professional' && (
            <p className="text-xs text-indigo-600 mt-1 font-medium">14-day free trial included</p>
          )}
        </div>

        {/* CTA Button */}
        <Button
          onClick={() => !isCurrentPlan && !complimentaryAccess && onCTA(tier)}
          disabled={!!isCurrentPlan || complimentaryAccess || loadingPlan === tier.name}
          className={`w-full mb-8 ${
            isCurrentPlan
              ? "bg-green-100 text-green-800 cursor-default border border-green-200"
              : complimentaryAccess
                ? "bg-amber-100 text-amber-900 cursor-default border border-amber-200"
              : tier.highlight
                ? "bg-indigo-600 hover:bg-indigo-700"
                : tier.planSlug
                  ? "bg-gray-900 hover:bg-gray-800 text-white"
                  : "bg-gray-200 hover:bg-gray-300 text-gray-900"
          }`}
        >
          {isCurrentPlan ? (
            <>
              <Check className="h-4 w-4 mr-2" />
              Your Current Plan
            </>
          ) : complimentaryAccess ? (
            'Complimentary access active'
          ) : loadingPlan === tier.name ? (
            <>
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              Redirecting...
            </>
          ) : (
            tier.cta
          )}
        </Button>

        {/* Features List */}
        <div className="space-y-3 flex-1">
          {tier.features.map((feature) => (
            <div key={feature.name} className="flex items-start gap-3">
              {feature.included ? (
                <Check className="w-5 h-5 text-green-600 flex-shrink-0 mt-0.5" />
              ) : (
                <X className="w-5 h-5 text-gray-300 flex-shrink-0 mt-0.5" />
              )}
              <span className={feature.included ? "text-gray-900 text-sm" : "text-gray-400 text-sm"}>
                {feature.name === "AI Ad Assistant & Promote tools" ? (
                  <span className="group relative cursor-help">
                    {feature.name}
                    <span className="invisible group-hover:visible absolute left-0 top-full mt-1 z-50 w-64 rounded-md bg-gray-900 px-3 py-2 text-xs text-white shadow-lg">
                      Generates professional ad copy, hashtags, and targeting suggestions for your events, releases, or profile. Includes platform-specific templates for Instagram, Facebook, TikTok, and more.
                    </span>
                  </span>
                ) : (
                  feature.name
                )}
              </span>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

export default function Pricing() {
  const [, navigate] = useLocation();
  const { isAuthenticated } = useAuth();
  const toastCtx = useToast();
  const [loadingPlan, setLoadingPlan] = useState<string | null>(null);
  const [billingInterval, setBillingInterval] = useState<BillingInterval>('month');
  const [showCompareModal, setShowCompareModal] = useState(false);
  const [pendingPlan, setPendingPlan] = useState<PlanSlug | null>(null);
  const [useCredits, setUseCredits] = useState(true); // default to applying credits

  // Fetch user's current subscription to show "Current Plan" badge
  const { data: subscription } = (trpc.subscription as any).getMy.useQuery(undefined, {
    retry: false,
    enabled: isAuthenticated,
  });
  const currentTier: string | null = subscription?.tier || (isAuthenticated ? 'free' : null);
  const isComplimentary = subscription?.isComplimentary === true;
  const isComplimentaryGrant = isComplimentary && subscription?.accessSource === 'complimentary_grant';
  const isComplimentaryOwner = isComplimentary && !isComplimentaryGrant;
  const complimentaryTier = ['starter', 'professional', 'enterprise'].includes(subscription?.tier)
    ? subscription.tier
    : 'enterprise';
  const complimentaryExpiresAt = subscription?.complimentaryExpiresAt
    ? new Date(subscription.complimentaryExpiresAt)
    : null;

  // Fetch referral credit balance
  const { data: creditStats } = (trpc.referral as any).getMyStats.useQuery(undefined, {
    retry: false,
    enabled: isAuthenticated,
  });
  const creditBalance = creditStats?.creditBalance || 0;
  const [activeSlide, setActiveSlide] = useState(1); // Start on Starter (Most Popular)
  const [openFaqIndex, setOpenFaqIndex] = useState<number | null>(null);
  const carouselRef = useRef<HTMLDivElement>(null);
  const touchStartX = useRef(0);
  const touchDeltaX = useRef(0);

  // Set SEO meta tags
  useEffect(() => {
    setMetaTags(pageMetaTags.pricing);
  }, []);

  const checkoutMutation = (trpc.subscription as any).createCheckoutSession.useMutation({
    onSuccess: (data: { checkoutUrl: string }) => {
      toastCtx.addInfo("Redirecting to checkout", "You'll be taken to Stripe to complete your subscription.");
      window.open(data.checkoutUrl, '_blank');
      setLoadingPlan(null);
      setShowCompareModal(false);
      setPendingPlan(null);
    },
    onError: (err: any) => {
      toastCtx.addError("Checkout error", err?.message || "Could not create checkout session. Please try again.");
      setLoadingPlan(null);
    },
  });

  const handleCTA = (tier: Tier) => {
    if (isComplimentary) {
      toastCtx.addInfo(
        isComplimentaryGrant ? `Complimentary ${complimentaryTier} access is active` : 'Complimentary Enterprise access is active',
        isComplimentaryGrant
          ? 'Your complimentary grant is active, so no paid upgrade or checkout is available.'
          : 'Your verified owner entitlement already includes Enterprise features, so no checkout is needed.'
      );
      return;
    }
    if (!tier.planSlug) {
      // Free plan: go to home where they can sign up
      if (!isAuthenticated) {
        navigate("/");
      } else {
        navigate("/get-started");
      }
      return;
    }
    if (!isAuthenticated) {
      toastCtx.addInfo("Sign in required", "Create an account or sign in first, then you can upgrade your plan.");
      navigate("/");
      return;
    }
    if (subscription?.stripeSubscriptionId && !(
      subscription?.status === 'cancelled' && subscription?.currentPeriodEnd && new Date(subscription.currentPeriodEnd).getTime() <= Date.now()
    )) {
      toastCtx.addInfo('Review your existing subscription', 'Use Subscription settings to preview the exact amount and effective date. No new checkout has been opened.');
      navigate('/settings');
      return;
    }
    // Show comparison modal before checkout
    setPendingPlan(tier.planSlug);
    setShowCompareModal(true);
  };

  const handleConfirmUpgrade = () => {
    if (isComplimentary) {
      toastCtx.addInfo(
        isComplimentaryGrant ? `Complimentary ${complimentaryTier} access is active` : 'Complimentary Enterprise access is active',
        isComplimentaryGrant
          ? 'Your complimentary grant is active, so no paid upgrade or checkout is available.'
          : 'Your verified owner entitlement already includes Enterprise features, so no checkout is needed.'
      );
      setShowCompareModal(false);
      setPendingPlan(null);
      setLoadingPlan(null);
      return;
    }
    if (subscription?.stripeSubscriptionId && !(subscription?.status === 'cancelled' && subscription?.currentPeriodEnd && new Date(subscription.currentPeriodEnd).getTime() <= Date.now())) { navigate('/settings'); return; }
    if (!pendingPlan) return;
    const tierObj = tiers.find(t => t.planSlug === pendingPlan);
    if (tierObj) setLoadingPlan(tierObj.name);
    const origin = window.location.origin;
    checkoutMutation.mutate({
      plan: pendingPlan,
      interval: billingInterval,
      successUrl: `${origin}/dashboard?subscription=success`,
      cancelUrl: `${origin}/pricing`,
      useCredits: useCredits && creditBalance > 0,
    });
  };

  const goToSlide = useCallback((index: number) => {
    const clamped = Math.max(0, Math.min(tiers.length - 1, index));
    setActiveSlide(clamped);
  }, []);

  // Touch swipe handlers
  const handleTouchStart = (e: React.TouchEvent) => {
    touchStartX.current = e.touches[0].clientX;
    touchDeltaX.current = 0;
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    touchDeltaX.current = e.touches[0].clientX - touchStartX.current;
  };

  const handleTouchEnd = () => {
    const threshold = 50;
    if (touchDeltaX.current < -threshold) {
      goToSlide(activeSlide + 1);
    } else if (touchDeltaX.current > threshold) {
      goToSlide(activeSlide - 1);
    }
    touchDeltaX.current = 0;
  };

  return (
    <div className="min-h-screen flex flex-col">
      <SiteHeader />
      <div className="flex-1 bg-gradient-to-br from-purple-50 via-blue-50 to-cyan-50 py-12 px-4 sm:px-6 lg:px-8">
        {/* Breadcrumb JSON-LD only — FAQPage schema is injected server-side by ogTags middleware to avoid duplicate structured data */}
        <JsonLd
          id="pricing"
          data={[
            buildBreadcrumbJsonLd([
              { name: 'Home', url: '/' },
              { name: 'Pricing', url: '/pricing' },
            ]),
          ]}
        />
        <div className="max-w-7xl mx-auto">
          <StripeTestModeBanner />
          {isComplimentary && (
            <div className="mx-auto mb-8 max-w-2xl rounded-xl border border-amber-200 bg-amber-50 px-5 py-4 text-center shadow-sm" role="status">
              {isComplimentaryOwner ? (
                <>
                  <p className="font-semibold text-amber-900">Enterprise — Complimentary Owner Access</p>
                  <p className="mt-1 text-sm text-amber-800">$0 subscription fee — no payment needed. Regular plan pricing remains available to everyone else.</p>
                </>
              ) : (
                <>
                  <p className="font-semibold text-amber-900">{complimentaryTier.charAt(0).toUpperCase() + complimentaryTier.slice(1)} — Complimentary Access</p>
                  <p className="mt-1 text-sm text-amber-800">
                    $0 subscription fee — no payment needed. {complimentaryExpiresAt
                      ? `Your access expires ${complimentaryExpiresAt.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}.`
                      : 'Your access has no scheduled expiry.'}
                  </p>
                  {subscription?.billingStatus && (
                    <p className="mt-2 text-xs text-amber-800">
                      Prior billing status: {subscription.billingStatus}. This grant does not cancel Stripe billing or change invoices.
                    </p>
                  )}
                  <p className="mt-2 text-xs text-amber-800">Transaction fees, Stripe processing fees, fan purchase charges, and standard role requirements still apply.</p>
                </>
              )}
            </div>
          )}
          {/* Header */}
          <div className="text-center mb-12">
            <h1 className="text-3xl sm:text-4xl font-bold text-gray-900 mb-4">
              Simple, Transparent Pricing
            </h1>
            <p className="text-lg sm:text-xl text-gray-600 max-w-2xl mx-auto">
              Choose the plan that fits your needs. Start free, upgrade anytime.
            </p>

            {/* Monthly / Yearly Toggle */}
            {!isComplimentary && <div className="mt-8 inline-flex items-center bg-gray-100 rounded-full p-1">
              <button
                onClick={() => setBillingInterval('month')}
                className={`px-5 py-2 rounded-full text-sm font-medium transition-all ${
                  billingInterval === 'month'
                    ? 'bg-white text-gray-900 shadow-sm'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                Monthly
              </button>
              <button
                onClick={() => setBillingInterval('year')}
                className={`px-5 py-2 rounded-full text-sm font-medium transition-all ${
                  billingInterval === 'year'
                    ? 'bg-white text-gray-900 shadow-sm'
                    : 'text-gray-600 hover:text-gray-900'
                }`}
              >
                Yearly
                <span className="ml-1.5 text-xs font-semibold text-green-600">2 months free</span>
              </button>
            </div>}

            {/* Manage Subscription link for active subscribers */}
            {currentTier && currentTier !== 'free' && (
              <div className="mt-4">
                <a
                  href="/dashboard/subscription"
                  className="inline-flex items-center gap-1.5 text-sm text-indigo-600 hover:text-indigo-800 font-medium transition-colors"
                >
                  {isComplimentary
                    ? isComplimentaryGrant
                      ? `View complimentary ${complimentaryTier} access`
                      : 'View complimentary Enterprise access'
                    : `Manage your ${currentTier === 'starter' ? 'Starter' : currentTier === 'enterprise' ? 'Enterprise' : 'Professional'} subscription`}
                  <ArrowRight className="w-3.5 h-3.5" />
                </a>
              </div>
            )}
          </div>

          {/* Desktop: 3-column grid */}
          <div className="hidden md:grid md:grid-cols-3 gap-8 mb-12">
            {tiers.map((tier) => (
              <PricingCard key={tier.name} tier={tier} loadingPlan={loadingPlan} onCTA={handleCTA} billingInterval={billingInterval} currentTier={currentTier} complimentaryAccess={isComplimentary} />
            ))}
          </div>

          {/* Mobile: Swipeable carousel */}
          <div className="md:hidden mb-12">
            {/* Plan tabs */}
            <div className="flex justify-center gap-1 mb-8">
              {tiers.map((tier, i) => (
                <button
                  key={tier.name}
                  onClick={() => goToSlide(i)}
                  className={`px-4 py-2 rounded-full text-sm font-medium transition-all ${
                    activeSlide === i
                      ? 'bg-indigo-600 text-white shadow-md'
                      : 'bg-white text-gray-600 hover:bg-gray-100'
                  }`}
                >
                  {tier.name}
                </button>
              ))}
            </div>

            {/* Carousel container — no arrows, swipe only */}
            <div
              ref={carouselRef}
              className="relative overflow-hidden pt-6"
              onTouchStart={handleTouchStart}
              onTouchMove={handleTouchMove}
              onTouchEnd={handleTouchEnd}
            >
              <div
                className="flex transition-transform duration-300 ease-out"
                style={{ transform: `translateX(-${activeSlide * 100}%)` }}
              >
                {tiers.map((tier) => (
                  <div key={tier.name} className="w-full flex-shrink-0 px-4">
                    <PricingCard tier={tier} loadingPlan={loadingPlan} onCTA={handleCTA} billingInterval={billingInterval} currentTier={currentTier} complimentaryAccess={isComplimentary} />
                  </div>
                ))}
              </div>
            </div>

            {/* Dot indicators */}
            <div className="flex justify-center gap-2 mt-4">
              {tiers.map((_, i) => (
                <button
                  key={i}
                  onClick={() => goToSlide(i)}
                  className={`w-2.5 h-2.5 rounded-full transition-all ${
                    activeSlide === i ? 'bg-indigo-600 w-6' : 'bg-gray-300'
                  }`}
                  aria-label={`Go to plan ${i + 1}`}
                />
              ))}
            </div>

            {/* Swipe hint */}
            <p className="text-center text-xs text-gray-400 mt-2">Swipe or tap tabs to compare plans</p>
          </div>

          {/* Accepted Payment Methods */}
          <div className="max-w-3xl mx-auto mb-8">
            <AcceptedPaymentMethods size="md" labelText="Secure Checkout — We Accept" showLockIcon />
          </div>

          {/* Test Mode Notice */}
          <div className="max-w-3xl mx-auto mb-6">
            <TestModeBadge showTestCard />
          </div>

          {/* FAQ Section */}
          <div id="faq" className="bg-white rounded-lg shadow-lg p-6 sm:p-8 max-w-3xl mx-auto scroll-mt-20">
            <h2 className="text-2xl font-bold text-gray-900 mb-8 text-center">
              Frequently Asked Questions
            </h2>

            <div className="space-y-3">
              {PRICING_FAQS.map((faq, index) => (
                <div key={index} className="bg-gray-50 rounded-lg">
                  <button
                    onClick={() => setOpenFaqIndex(openFaqIndex === index ? null : index)}
                    className="w-full px-6 py-4 flex items-center justify-between hover:bg-gray-100 rounded-lg"
                  >
                    <h3 className="font-semibold text-gray-900 text-left">{faq.question}</h3>
                    <ChevronDown className={`w-5 h-5 text-gray-600 flex-shrink-0 ml-4 transition-transform ${openFaqIndex === index ? 'rotate-180' : ''}`} />
                  </button>
                  {openFaqIndex === index && (
                    <div className="px-6 py-4 border-t border-gray-200">
                      <p className="text-gray-600">{faq.answer}</p>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* CTA Section */}
          <div className="mt-12 text-center">
            <p className="text-gray-600 mb-4">
              Have questions? We're here to help!
            </p>
            <Button
              onClick={() => navigate("/contact")}
              className="bg-indigo-600 hover:bg-indigo-700"
            >
              Contact Us
            </Button>
          </div>
        </div>
      </div>

      {/* Upgrade Comparison Modal */}
      {pendingPlan && (
        <UpgradeComparisonModal
          isOpen={showCompareModal}
          onClose={() => {
            setShowCompareModal(false);
            setPendingPlan(null);
            setLoadingPlan(null);
          }}
          onConfirm={handleConfirmUpgrade}
          onSwitchToYearly={() => setBillingInterval('year')}
          isLoading={!!loadingPlan}
          targetPlan={pendingPlan}
          currentTier={currentTier || 'free'}
          billingInterval={billingInterval}
          creditBalance={creditBalance}
          useCredits={useCredits}
          onToggleCredits={setUseCredits}
        />
      )}
    </div>
  );
}
