import React, { useDeferredValue, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Search } from 'lucide-react';
import { usePanel } from '../context/PanelContext';
import { BLOG_ARTICLES } from '../data/siteContent';

const TOPICS = ['All articles', 'Instagram', 'Reselling', 'Payments'] as const;

export const BlogIndexPage: React.FC = () => {
  const { navigate, user } = usePanel();
  const [topic, setTopic] = useState<(typeof TOPICS)[number]>('All articles');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<'newest' | 'oldest'>('newest');

  const deferredQuery = useDeferredValue(query);

  const articles = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    const list = BLOG_ARTICLES.filter((a) => {
      if (topic !== 'All articles' && a.category !== topic) return false;
      if (q && !`${a.title} ${a.excerpt} ${a.category}`.toLowerCase().includes(q)) return false;
      return true;
    });
    return [...list].sort((a, b) =>
      sort === 'newest' ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date)
    );
  }, [topic, deferredQuery, sort]);

  const featured = articles[0];
  const rest = articles.slice(1);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-10 space-y-8">
      <div>
        <div className="text-xs font-semibold text-slate-500 mb-2">
          <button
            type="button"
            onClick={() => navigate(user ? '/dashboard' : '/')}
            className="hover:text-violet-700 cursor-pointer"
          >
            {user ? 'Dashboard' : 'Home'}
          </button>{' '}
          / Blog
        </div>
        <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-slate-900">
          SMM Insights, Guides &amp; Industry Research
        </h1>
      </div>

      {/* Intro Box */}
      <div className="rounded-2xl border border-slate-200 bg-white p-6">
        <h2 className="text-lg font-extrabold text-slate-900">
          PulseSMM Blog – Expert Tips, Tutorials &amp; Insights on SMM Panels
        </h2>
        <p className="text-sm text-slate-600 mt-2 leading-relaxed max-w-4xl">
          Practical guides to scale Instagram cleanly—from spotting direct wholesale providers and automating reseller REST APIs to passing engagement benchmarks and funding wallets via instant UPI QR.
        </p>
      </div>

      {/* Search & Filters */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
          <div className="sm:col-span-9 relative">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search articles..."
              aria-label="Search blog articles"
              className="w-full pl-9 pr-3 py-2.5 text-sm rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-violet-500"
            />
          </div>
          <div className="sm:col-span-3">
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as 'newest' | 'oldest')}
              aria-label="Sort articles"
              className="w-full px-3 py-2.5 text-sm rounded-lg border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-violet-500"
            >
              <option value="newest">Newest First</option>
              <option value="oldest">Oldest First</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {TOPICS.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTopic(t)}
              className={`px-4 py-1.5 rounded-full text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                topic === t
                  ? 'bg-violet-600 text-white'
                  : 'bg-white border border-slate-200 text-slate-700 hover:border-violet-300'
              }`}
            >
              {t}
            </button>
          ))}
        </div>
      </div>

      {/* Articles */}
      {articles.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-12 text-center">
          <p className="text-base font-bold text-slate-900">No articles found</p>
          <p className="text-sm text-slate-500 mt-1">Try a different keyword or select &ldquo;All articles&rdquo;.</p>
        </div>
      ) : (
        <div className="space-y-6">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <h2 className="text-base font-extrabold text-slate-900">Latest Articles</h2>
            <span>{articles.length} articles</span>
          </div>

          {featured && (
            <button
              type="button"
              onClick={() => navigate(`/blog/${featured.slug}`)}
              className="w-full text-left rounded-2xl border border-slate-200 bg-white overflow-hidden grid grid-cols-1 lg:grid-cols-12 hover:border-violet-300 transition-colors cursor-pointer group"
            >
              <div className="lg:col-span-6 bg-slate-100">
                {featured.coverImage ? (
                  <img
                    src={featured.coverImage}
                    alt={featured.title}
                    width={800}
                    height={520}
                    decoding="async"
                    referrerPolicy="no-referrer"
                    className="w-full h-64 lg:h-full object-cover"
                  />
                ) : (
                  <div className="w-full h-64 lg:h-full bg-gradient-to-br from-violet-600 to-indigo-700 flex items-center justify-center p-8 text-white font-extrabold text-2xl">
                    {featured.category} Guide
                  </div>
                )}
              </div>
              <div className="lg:col-span-6 p-7 sm:p-9 flex flex-col justify-center">
                <div className="text-xs text-slate-500 mb-2">
                  {featured.category} · {featured.date} · {featured.readTime}
                </div>
                <h3 className="text-2xl sm:text-3xl font-extrabold text-slate-900 group-hover:text-violet-700 transition-colors">
                  {featured.title}
                </h3>
                <p className="text-sm sm:text-base text-slate-600 mt-3 leading-relaxed">
                  {featured.excerpt}
                </p>
                <span className="mt-5 inline-flex items-center gap-1.5 text-sm font-bold text-violet-700">
                  Read Full Guide <ArrowRight className="h-4 w-4" />
                </span>
              </div>
            </button>
          )}

          {rest.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {rest.map((art) => (
                <button
                  key={art.slug}
                  type="button"
                  onClick={() => navigate(`/blog/${art.slug}`)}
                  className="text-left rounded-2xl border border-slate-200 bg-white overflow-hidden flex flex-col hover:border-violet-300 transition-colors cursor-pointer group"
                >
                  {art.coverImage ? (
                    <img
                      src={art.coverImage}
                      alt={art.title}
                      width={600}
                      height={352}
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      className="w-full h-44 object-cover"
                    />
                  ) : (
                    <div className="w-full h-44 bg-gradient-to-br from-violet-50 via-indigo-50 to-slate-100 flex items-center justify-center px-6 text-center">
                      <span className="text-lg font-extrabold text-violet-800">{art.category} Strategy Guide</span>
                    </div>
                  )}
                  <div className="p-5 flex-1 flex flex-col justify-between">
                    <div>
                      <div className="text-xs text-slate-500 mb-2">
                        {art.category} · {art.date} · {art.readTime}
                      </div>
                      <h3 className="text-base font-extrabold text-slate-900 group-hover:text-violet-700 leading-snug">
                        {art.title}
                      </h3>
                      <p className="text-xs sm:text-sm text-slate-600 mt-2 line-clamp-3">{art.excerpt}</p>
                    </div>
                    <span className="mt-4 inline-flex items-center gap-1 text-xs font-bold text-violet-700">
                      Read article <ArrowRight className="h-3.5 w-3.5" />
                    </span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const BlogArticlePage: React.FC<{ slug: string }> = ({ slug }) => {
  const { navigate } = usePanel();
  const article = BLOG_ARTICLES.find((a) => a.slug === slug) ?? BLOG_ARTICLES[0];
  const related = BLOG_ARTICLES.filter((a) => a.slug !== article.slug).slice(0, 3);

  return (
    <article className="max-w-4xl mx-auto px-4 sm:px-6 py-10 space-y-8">
      <button
        type="button"
        onClick={() => navigate('/blog')}
        className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600 hover:text-violet-700 cursor-pointer"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        <span>Back to Blog</span>
      </button>

      <header className="space-y-4">
        <div className="text-xs font-semibold text-violet-700">
          {article.category} · {article.date} · {article.readTime}
        </div>
        <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-slate-900 leading-tight">
          {article.title}
        </h1>
        <p className="text-base sm:text-lg text-slate-600 leading-relaxed">{article.excerpt}</p>
        <div className="text-xs text-slate-500">
          Written by{' '}
          <button
            type="button"
            onClick={() => navigate('/author-sarthak-singla')}
            className="font-bold text-slate-900 hover:text-violet-700 hover:underline cursor-pointer"
          >
            {article.author}
          </button>
        </div>
      </header>

      {article.coverImage && (
        <div className="rounded-2xl overflow-hidden border border-slate-200">
          <img
            src={article.coverImage}
            alt={article.title}
            width={1200}
            height={630}
            decoding="async"
            referrerPolicy="no-referrer"
            className="w-full h-auto max-h-[420px] object-cover"
          />
        </div>
      )}

      <div className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-10 space-y-8">
        {article.sections.map((sec) => (
          <section key={sec.heading} className="space-y-3">
            <h2 className="text-xl sm:text-2xl font-extrabold text-slate-900">{sec.heading}</h2>
            {sec.body.map((p, idx) => (
              <p key={idx} className="text-sm sm:text-base text-slate-700 leading-relaxed">
                {p}
              </p>
            ))}
            {sec.bullets && (
              <ul className="list-disc pl-5 space-y-1.5 text-sm sm:text-base text-slate-700">
                {sec.bullets.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            )}
          </section>
        ))}

        <div className="pt-6 border-t border-slate-100 flex flex-wrap items-center justify-between gap-4">
          <p className="text-sm font-semibold text-slate-700">
            Ready to test wholesale {article.category.toLowerCase()} rates?
          </p>
          <button
            type="button"
            onClick={() => navigate('/services')}
            className="px-5 py-2.5 rounded-lg bg-violet-600 text-white text-xs font-bold hover:bg-violet-700 cursor-pointer"
          >
            Browse Live Services
          </button>
        </div>
      </div>

      <section className="space-y-4">
        <h3 className="text-lg font-extrabold text-slate-900">More Guides</h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {related.map((r) => (
            <button
              key={r.slug}
              type="button"
              onClick={() => navigate(`/blog/${r.slug}`)}
              className="text-left rounded-xl border border-slate-200 bg-white p-4 hover:border-violet-300 transition-colors cursor-pointer"
            >
              <div className="text-[11px] font-semibold text-violet-700">{r.category}</div>
              <div className="text-sm font-bold text-slate-900 mt-1 line-clamp-2">{r.title}</div>
            </button>
          ))}
        </div>
      </section>
    </article>
  );
};
