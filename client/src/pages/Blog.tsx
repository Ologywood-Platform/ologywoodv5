/**
 * Blog — public listing page showing published blog posts.
 */
import { useEffect } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { discoveryPath, readBlogCategory, readPage, paginationWindow } from "@shared/discoveryParams";
import { PROFESSIONAL_GUIDES } from "@shared/professionalGuides";
import { Calendar, Tag, ChevronRight, BookOpen, ArrowLeft } from "lucide-react";
import { trpc } from "@/lib/trpc";
import SiteHeader from "@/components/SiteHeader";
import { setMetaTags, pageMetaTags } from "@/utils/seoMeta";

const CATEGORIES = [
  { value: undefined, label: "All" },
  { value: "announcement" as const, label: "Announcements" },
  { value: "guide" as const, label: "Guides" },
  { value: "news" as const, label: "News" },
  { value: "update" as const, label: "Updates" },
  { value: "tutorial" as const, label: "Tutorials" },
];

const POSTS_PER_PAGE = 9;

export default function Blog() {
  const search = useSearch();
  const [, navigate] = useLocation();
  const params = new URLSearchParams(search);
  const category = readBlogCategory(params);
  // Keep the RPC offset within its validated 1,000,000 limit.
  const page = Math.min(readPage(params.get('page')), 111112);
  const pageHref = (value: number) => discoveryPath('/blog', search, { page: value });

  useEffect(() => {
    setMetaTags(pageMetaTags.blog);
  }, []);

  const { data, isLoading, isError, refetch } = trpc.blog.list.useQuery({
    limit: POSTS_PER_PAGE,
    offset: (page - 1) * POSTS_PER_PAGE,
    category,
  });

  const posts = data?.posts ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / POSTS_PER_PAGE));
  useEffect(() => {
    if (data && !isLoading && page > totalPages) navigate(pageHref(totalPages), { replace: true });
  }, [data, isLoading, page, totalPages, search, navigate]);

  const formatDate = (date: string | Date | null) => {
    if (!date) return "";
    return new Date(date).toLocaleDateString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
    });
  };

  const categoryColor = (cat: string) => {
    const colors: Record<string, string> = {
      announcement: "bg-purple-100 text-purple-700",
      guide: "bg-blue-100 text-blue-700",
      news: "bg-green-100 text-green-700",
      update: "bg-amber-100 text-amber-700",
      tutorial: "bg-cyan-100 text-cyan-700",
    };
    return colors[cat] || "bg-gray-100 text-gray-700";
  };

  return (
    <div className="min-h-screen flex flex-col">
      <SiteHeader />

      {/* Back Button */}
      <div className="container mx-auto px-4 pt-4">
        <button
          onClick={() => window.history.length > 1 ? window.history.back() : window.location.href = '/'}
          className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground transition-colors"
        >
          <ArrowLeft className="h-4 w-4" />
          Back
        </button>
      </div>

      {/* Hero */}
      <section className="bg-gradient-to-r from-purple-600 to-blue-600 text-white py-14 px-4">
        <div className="max-w-4xl mx-auto text-center">
          <h1 className="text-3xl sm:text-4xl font-bold mb-3">OlogyWood blog: news and creator guides</h1>
          <p className="text-lg text-purple-200">
            Announcements, guides, and news from the Ologywood team.
          </p>
        </div>
      </section>

      {/* Category Filter */}
      <div className="max-w-5xl mx-auto px-4 pt-8">
        <div className="flex flex-wrap gap-2">
          {CATEGORIES.map((cat) => (
            <Link
              key={cat.label}
              href={discoveryPath('/blog', search, { category: cat.value, page: 1 })}
              aria-current={category === cat.value ? 'page' : undefined}
              className={`px-4 py-1.5 rounded-full text-sm font-medium transition-colors ${
                category === cat.value
                  ? "bg-purple-600 text-white"
                  : "bg-gray-100 text-gray-600 hover:bg-gray-200"
              }`}
            >
              {cat.label}
            </Link>
          ))}
        </div>
      </div>

      {/* Posts Grid */}
      <section className="max-w-5xl mx-auto px-4 py-8 flex-1">
        {isLoading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {[1, 2, 3].map((i) => (
              <div key={i} className="border rounded-lg overflow-hidden animate-pulse">
                <div className="h-44 bg-gray-200" />
                <div className="p-5 space-y-3">
                  <div className="h-4 bg-gray-200 rounded w-1/3" />
                  <div className="h-5 bg-gray-200 rounded w-3/4" />
                  <div className="h-3 bg-gray-200 rounded w-full" />
                  <div className="h-3 bg-gray-200 rounded w-2/3" />
                </div>
              </div>
            ))}
          </div>
        ) : isError ? (
          <p role="alert" className="py-12">Posts could not be loaded. <button onClick={() => refetch()} className="underline">Try again</button>.</p>
        ) : posts.length === 0 ? (
          <div className="text-center py-20">
            <BookOpen className="w-12 h-12 text-gray-300 mx-auto mb-4" />
            <p className="text-gray-500 text-lg">No posts yet. Check back soon!</p>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {posts.map((post) => (
                <Link
                  key={post.id}
                  href={`/blog/${post.slug}`}
                  className="group border rounded-lg overflow-hidden hover:shadow-lg transition-shadow bg-white"
                >
                  {/* Cover Image */}
                  {post.coverImageUrl ? (
                    <div className="h-48 overflow-hidden bg-gray-900">
                      <img
                        src={post.coverImageUrl}
                        alt={post.title}
                        className="w-full h-full object-contain group-hover:scale-105 transition-transform duration-300"
                      />
                    </div>
                  ) : (
                    <div className="h-48 bg-gradient-to-br from-purple-100 to-blue-100 flex items-center justify-center">
                      <BookOpen className="w-10 h-10 text-purple-300" />
                    </div>
                  )}

                  <div className="p-5">
                    {/* Category + Date */}
                    <div className="flex items-center gap-2 mb-2">
                      <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${categoryColor(post.category)}`}>
                        {post.category}
                      </span>
                      <span className="text-xs text-gray-400 flex items-center gap-1">
                        <Calendar className="w-3 h-3" />
                        {formatDate(post.publishedAt)}
                      </span>
                    </div>

                    {/* Title */}
                    <h2 className="text-lg font-semibold text-gray-900 group-hover:text-purple-600 transition-colors mb-2 line-clamp-2">
                      {post.title}
                    </h2>

                    {/* Excerpt */}
                    <p className="text-sm text-gray-600 line-clamp-3 mb-3">
                      {post.excerpt}
                    </p>

                    {/* Tags */}
                    {post.tags && (post.tags as string[]).length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {(post.tags as string[]).slice(0, 3).map((tag) => (
                          <span key={tag} className="text-xs text-gray-400 flex items-center gap-0.5">
                            <Tag className="w-3 h-3" />
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Read More */}
                    <div className="mt-3 text-sm font-medium text-purple-600 flex items-center gap-1 group-hover:gap-2 transition-all">
                      Read more <ChevronRight className="w-4 h-4" />
                    </div>
                  </div>
                </Link>
              ))}
            </div>

            {/* Pagination */}
            {totalPages > 1 && (
              <nav className="flex items-center justify-center gap-2 mt-10 flex-wrap" aria-label="Blog pagination">
                {page > 1 ? <Link rel="prev" href={pageHref(page - 1)} className="px-3 py-1.5 text-sm rounded-lg border hover:bg-gray-50">Previous</Link> : <span aria-disabled="true" className="px-3 py-1.5 text-sm opacity-40">Previous</span>}
                {paginationWindow(page, totalPages).map((value, index, values) => (
                  <span key={value} className="inline-flex items-center gap-2">
                    {index > 0 && value > values[index - 1] + 1 && <span aria-hidden="true">…</span>}
                    <Link href={pageHref(value)} aria-current={page === value ? 'page' : undefined} className={`px-3 py-1.5 text-sm rounded-lg ${page === value ? 'bg-purple-600 text-white' : 'border hover:bg-gray-50'}`}>{value}</Link>
                  </span>
                ))}
                {page < totalPages ? <Link rel="next" href={pageHref(page + 1)} className="px-3 py-1.5 text-sm rounded-lg border hover:bg-gray-50">Next</Link> : <span aria-disabled="true" className="px-3 py-1.5 text-sm opacity-40">Next</span>}
              </nav>
            )}
          </>
        )}
      </section>
      <section className="container max-w-5xl border-t py-8" aria-labelledby="toolbelt-guides">
        <h2 id="toolbelt-guides" className="text-xl font-semibold mb-3">Professional Toolbelt reading guides</h2>
        <p className="text-sm text-muted-foreground mb-4">Practical music-rights preparation adapted from our existing education modules.</p>
        <ul className="grid gap-4 md:grid-cols-3">{PROFESSIONAL_GUIDES.map(guide => <li key={guide.slug} className="rounded-lg border p-4"><Link href={`/guides/${guide.slug}`} className="font-semibold text-primary underline">{guide.title}</Link><p className="mt-2 text-sm text-muted-foreground">{guide.description}</p></li>)}</ul>
      </section>
    </div>
  );
}
