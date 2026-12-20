import { useEffect } from 'react';
import { Link, useParams } from 'wouter';
import SiteHeader from '@/components/SiteHeader';
import NotFound from '@/pages/NotFound';
import { setMetaTags } from '@/utils/seoMeta';
import { PROFESSIONAL_GUIDES, PROFESSIONAL_GUIDE_DISCLAIMER } from '@shared/professionalGuides';

export default function ProfessionalGuide() {
  const { slug } = useParams<{ slug: string }>();
  const guide = PROFESSIONAL_GUIDES.find(item => item.slug === slug);
  const relatedSlug = slug === 'ascap-soundexchange-registration'
    ? 'music-royalty-checklist'
    : slug === 'music-royalty-checklist' ? 'ascap-soundexchange-registration' : undefined;
  const relatedGuide = PROFESSIONAL_GUIDES.find(item => item.slug === relatedSlug);

  useEffect(() => {
    if (!guide) return;
    setMetaTags({
      title: `${guide.title} | OlogyWood`,
      description: guide.description,
      ogType: 'article',
      ogUrl: `https://www.ologywood.com/guides/${guide.slug}`,
    });
  }, [guide]);

  if (!guide) return <><SiteHeader /><NotFound /></>;

  return (
    <div className="min-h-screen bg-background text-foreground">
      <SiteHeader />
      <main className="container max-w-6xl py-8 sm:py-12">
        <nav aria-label="Breadcrumb" className="mb-6 flex flex-wrap gap-2 text-sm text-muted-foreground">
          <Link href="/" className="hover:underline">Home</Link><span aria-hidden="true">/</span>
          <Link href="/help?article=toolbelt-know-your-rights" className="hover:underline">Professional Toolbelt</Link><span aria-hidden="true">/</span>
          <span aria-current="page">Guide</span>
        </nav>
        <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_17rem]">
          <article aria-labelledby="guide-title">
            <header className="mb-8 border-b pb-6">
              <p className="mb-3 text-sm font-semibold uppercase tracking-wide text-primary">Professional Toolbelt · Music rights education</p>
              <h1 id="guide-title" className="text-3xl sm:text-4xl font-bold leading-tight">{guide.title}</h1>
              <p className="mt-4 text-lg text-muted-foreground">{guide.description}</p>
              {relatedGuide && <p className="mt-4 text-sm leading-6">Related guide: <Link href={`/guides/${relatedGuide.slug}`} className="text-primary underline underline-offset-2">{relatedGuide.title}</Link></p>}
              <p className="mt-4 text-sm text-muted-foreground">Guide reviewed: <time dateTime={guide.reviewedAt}>{guide.reviewedAt}</time></p>
              <p className="mt-2 text-xs text-muted-foreground">Adapted from OlogyWood’s existing source-linked Toolbelt modules. Follow official sources for current procedures and rules.</p>
            </header>
            <aside className="mb-8 rounded-lg border bg-muted/50 p-4 text-sm leading-6" aria-label="Education disclaimer">{PROFESSIONAL_GUIDE_DISCLAIMER}</aside>
            <div className="space-y-8">
              {guide.sections.map((section, index) => (
                <section key={section.heading} id={`section-${index + 1}`} className="scroll-mt-24">
                  <h2 className="text-xl sm:text-2xl font-semibold mb-3">{section.heading}</h2>
                  {section.paragraphs.map((paragraph, paragraphIndex) => <p key={paragraphIndex} className="mb-4 leading-7 text-foreground/90">{paragraph}</p>)}
                </section>
              ))}
            </div>
            <section className="mt-10 border-t pt-6" aria-labelledby="guide-sources">
              <h2 id="guide-sources" className="text-xl font-semibold">Official sources and next checks</h2>
              <p className="mt-2 text-sm text-muted-foreground">Use the organization’s current instructions for forms, eligibility, fees and reporting. Follow the official sources linked for this guide.</p>
              <ul className="mt-4 list-disc space-y-3 pl-5">
                {guide.sources.map(source => <li key={source.url}><a href={source.url} target="_blank" rel="noopener noreferrer" className="text-primary underline underline-offset-2">{source.label}<span className="sr-only"> (opens in a new tab)</span></a></li>)}
              </ul>
            </section>
            <div className="mt-8 rounded-lg border p-5">
              <h2 className="font-semibold">Put the preparation into practice</h2>
              <p className="mt-2 text-sm leading-6">Use the <Link href="/help?article=toolbelt-release-checklist" className="text-primary underline">local Creator Readiness Checklist</Link> to track your own learning. It is not an assessment of your ownership or legal compliance.</p>
              <p className="mt-3 text-sm"><Link href="/browse" className="text-primary underline">Explore public talent profiles</Link> · <Link href="/edu" className="text-primary underline">OlogyWood EDU</Link></p>
            </div>
          </article>
          <aside className="space-y-8">
            <nav aria-label="In this guide" className="rounded-xl border bg-card p-5 text-card-foreground">
              <h2 className="font-semibold mb-3">In this guide</h2>
              <ol className="space-y-3 text-sm">{guide.sections.map((section, index) => <li key={section.heading}><a href={`#section-${index + 1}`} className="hover:underline">{section.heading}</a></li>)}</ol>
            </nav>
            <nav aria-label="Related Professional Toolbelt guides" className="rounded-xl border bg-card p-5 text-card-foreground">
              <h2 className="font-semibold mb-3">Continue learning</h2>
              <ul className="space-y-4 text-sm">{PROFESSIONAL_GUIDES.filter(item => item.slug !== slug).map(item => <li key={item.slug}><Link href={`/guides/${item.slug}`} className="text-primary underline underline-offset-2">{item.title}</Link></li>)}</ul>
              <Link href="/help" className="inline-block mt-5 text-sm text-primary underline">Return to Help Center</Link>
            </nav>
          </aside>
        </div>
      </main>
      {/* App.tsx supplies the shared site footer on this public route. */}
    </div>
  );
}
