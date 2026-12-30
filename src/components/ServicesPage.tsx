import React, { useDeferredValue, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  LayoutGrid,
  List,
  Lock,
  RotateCcw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import { usePanel } from '../context/PanelContext';
import type { CurrencyCode, PlatformKey, SmmService } from '../types/smm';
import {
  CURRENCY_RATES,
  calculateCompareAtOriginalPrice,
  filterAndSortServices,
  formatCurrency,
  getLowestStarterPriceInr,
  getServicePricingSummary,
  groupServicesByCategory,
  type ServiceSortKey,
} from '../utils/panelLogic';
import { InstagramLogo, PlatformMark } from './BrandIcons';
import { OfferPrice } from './OfferPrice';
import { OrganicRatioAdvisor } from './OrganicRatioAdvisor';

export const ServicesPage: React.FC = () => {
  const { user, currency, detectedCountry, isManualCurrency, setCurrency, resetCurrencyToAuto, navigate, setLoginModalOpen, toast, catalogServices } = usePanel();
  const [platform, setPlatform] = useState<PlatformKey>('All');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('All Categories');
  const [sort, setSort] = useState<ServiceSortKey>('default');
  const [refillOnly, setRefillOnly] = useState(false);
  const [cancelOnly, setCancelOnly] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [activeService, setActiveService] = useState<SmmService | null>(null);
  const [viewMode, setViewMode] = useState<'cards' | 'table'>('cards');
  const [showOrganicGuide, setShowOrganicGuide] = useState(false);
  const [guideViewsQty, setGuideViewsQty] = useState<number>(1000);
  const viewsBaseService = useMemo(
    () => catalogServices.find((s) => s.id === 2068) ?? catalogServices[0],
    [catalogServices]
  );
  const starterPriceInr = useMemo(
    () => getLowestStarterPriceInr(catalogServices),
    [catalogServices]
  );

  const availablePlatforms = useMemo<PlatformKey[]>(() => {
    const distinct = Array.from(new Set(catalogServices.map((s) => s.platform)));
    return ['All', ...distinct];
  }, [catalogServices]);

  const availableCategories = useMemo(() => {
    const base = platform === 'All' ? catalogServices : catalogServices.filter((s) => s.platform === platform);
    return ['All Categories', ...Array.from(new Set(base.map((s) => s.category)))];
  }, [catalogServices, platform]);

  const deferredSearch = useDeferredValue(search);

  const filtered = useMemo(
    () =>
      filterAndSortServices(catalogServices, {
        platform,
        category,
        search: deferredSearch,
        refillOnly,
        cancelOnly,
        sort,
      }),
    [catalogServices, platform, category, deferredSearch, refillOnly, cancelOnly, sort]
  );

  const grouped = useMemo(() => groupServicesByCategory(filtered), [filtered]);

  const resetAll = () => {
    setPlatform('All');
    setSearch('');
    setCategory('All Categories');
    setSort('default');
    setRefillOnly(false);
    setCancelOnly(false);
  };

  const toggleCategory = (cat: string) => {
    setCollapsed((prev) => ({ ...prev, [cat]: !prev[cat] }));
  };

  const setAllCollapsed = (val: boolean) => {
    const next: Record<string, boolean> = {};
    for (const g of grouped) next[g.category] = val;
    setCollapsed(next);
  };

  const copyId = (id: number) => {
    navigator.clipboard?.writeText(String(id)).catch(() => {});
    toast(`Copied Service ID #${id}`, 'info');
  };

  const handleOrderClick = (svcId: number) => {
    if (!user) {
      setLoginModalOpen(true);
      return;
    }
    navigate(`/dashboard?tab=new&service=${svcId}`);
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 pt-4 pb-24 lg:py-10 space-y-4 lg:space-y-6">
      {/* Dark Obsidian Hero Banner */}
      <div className="anim-rise-in surface-dark-hero rounded-2xl lg:rounded-3xl p-4 sm:p-6 lg:p-8 text-white shadow-lg shadow-slate-950/12 flex flex-col lg:flex-row lg:items-center justify-between gap-4 lg:gap-6">
        <div className="flex flex-row items-center text-left gap-3.5 sm:gap-4">
          <div className="p-1.5 sm:p-2 rounded-xl sm:rounded-2xl bg-white/10 border border-white/15 shrink-0">
            <InstagramLogo size={36} title="Instagram" className="rounded-lg sm:rounded-xl sm:w-[44px] sm:h-[44px]" />
          </div>
          <div className="min-w-0">
            <h1 className="text-xl sm:text-3xl lg:text-4xl font-extrabold tracking-tight text-white">
              Instagram Services
            </h1>
            <p className="text-xs sm:text-sm text-slate-300 mt-0.5 sm:mt-1.5 max-w-xl">
              Starter orders from <strong className="text-white">{formatCurrency(starterPriceInr, currency)}</strong> ·{' '}
              <span className="text-emerald-300 font-semibold">50% OFF launch pricing</span> vs standard rates.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2.5 sm:gap-3 shrink-0 w-full lg:w-auto">
          <div className="surface-glass-dark rounded-xl sm:rounded-2xl px-3 sm:px-4 py-2 sm:py-3 text-center lg:text-left">
            <div className="flex items-center justify-center lg:justify-between gap-1.5">
              <label htmlFor="services-currency" className="block text-[10px] sm:text-[11px] font-semibold text-violet-200">
                {detectedCountry && !isManualCurrency ? `Currency · ${detectedCountry}` : 'Currency'}
              </label>
              {isManualCurrency && (
                <button
                  type="button"
                  onClick={resetCurrencyToAuto}
                  className="text-[10px] font-semibold text-emerald-300 hover:underline cursor-pointer"
                >
                  Auto
                </button>
              )}
            </div>
            <select
              id="services-currency"
              value={currency}
              onChange={(e) => setCurrency(e.target.value as CurrencyCode)}
              className="mt-0.5 bg-transparent text-xs sm:text-sm font-bold text-white focus:outline-none cursor-pointer [&>option]:text-slate-900"
            >
              {(Object.keys(CURRENCY_RATES) as CurrencyCode[]).map((c) => (
                <option key={c} value={c}>
                  {CURRENCY_RATES[c].label}
                </option>
              ))}
            </select>
          </div>
          <div className="surface-glass-dark rounded-xl sm:rounded-2xl px-3 sm:px-4 py-2 sm:py-3 text-center lg:text-left">
            <div className="text-[10px] sm:text-[11px] font-semibold text-violet-200">Services</div>
            <div className="text-sm sm:text-base font-extrabold text-white money-font tabular-nums mt-0.5">
              {catalogServices.length} Active
            </div>
          </div>
          <div className="surface-glass-dark rounded-xl sm:rounded-2xl px-3 sm:px-4 py-2 sm:py-3 text-center lg:text-left">
            <div className="text-[10px] sm:text-[11px] font-semibold text-violet-200">Categories</div>
            <div className="text-sm sm:text-base font-extrabold text-white money-font tabular-nums mt-0.5">
              {new Set(catalogServices.map((s) => s.category)).size} Active
            </div>
          </div>
        </div>
      </div>

      {/* Filters Panel */}
      <div className="surface-elevated rounded-2xl border border-slate-200/80 p-3 sm:p-5 space-y-3 sm:space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-slate-600">
          <div className="inline-flex items-center gap-2 min-w-0">
            <InstagramLogo size={18} title="Instagram" />
            <span className="font-bold text-slate-800 truncate">Active Catalog</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowOrganicGuide((v) => !v)}
              aria-expanded={showOrganicGuide}
              className={`anim-press inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border cursor-pointer whitespace-nowrap ${
                showOrganicGuide
                  ? 'border-violet-300 bg-violet-50 text-violet-700'
                  : 'border-slate-200 bg-white text-slate-700 hover:border-violet-300'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Organic Ratio Guide</span>
            </button>
            <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setViewMode('cards')}
                aria-pressed={viewMode === 'cards'}
                className={`anim-press inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-bold cursor-pointer ${
                  viewMode === 'cards' ? 'bg-white text-violet-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                <span>Cards</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('table')}
                aria-pressed={viewMode === 'table'}
                className={`anim-press inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-bold cursor-pointer ${
                  viewMode === 'table' ? 'bg-white text-violet-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <List className="h-3.5 w-3.5" />
                <span>Table</span>
              </button>
            </div>
          </div>
        </div>

        {availablePlatforms.length > 2 && (
          <div className="flex items-center justify-center sm:justify-start gap-2 overflow-x-auto sm:flex-wrap no-scrollbar pb-1">
            {availablePlatforms.map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => {
                  setPlatform(p);
                  setCategory('All Categories');
                }}
                className={`anim-press inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 cursor-pointer ${
                  platform === p
                    ? 'bg-violet-600 text-white'
                    : 'bg-white border border-slate-200 text-slate-700 hover:border-violet-300'
                }`}
              >
                {p !== 'All' && <PlatformMark platform={p} size={16} />}
                <span>{p === 'All' ? 'All Platforms' : p}</span>
              </button>
            ))}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5 sm:gap-3">
          <div className="md:col-span-5 flex items-center gap-2">
            <div className="relative flex-1 min-w-0">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search ID or service..."
                aria-label="Search services"
                className="w-full min-h-[44px] pl-9 pr-3 py-2 text-base sm:text-sm rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-violet-500"
              />
            </div>
            <button
              type="button"
              onClick={() => setShowFilters((v) => !v)}
              aria-expanded={showFilters}
              className={`md:hidden min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3.5 rounded-xl border text-xs font-bold cursor-pointer shrink-0 ${
                showFilters || refillOnly || cancelOnly || category !== 'All Categories' || sort !== 'default'
                  ? 'border-violet-300 bg-violet-50 text-violet-700'
                  : 'border-slate-200 text-slate-700 bg-white'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>Filter</span>
            </button>
          </div>

          <div className={`md:col-span-3 ${showFilters ? 'block' : 'hidden md:block'}`}>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              aria-label="Filter by category"
              className="w-full min-h-[44px] px-3 py-2 text-base sm:text-sm rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-violet-500"
            >
              {availableCategories.map((c) => (
                <option key={c} value={c}>{c.replace(/\s*\|\s*PROVIDER/gi, '')}</option>
              ))}
            </select>
          </div>

          <div className={`md:col-span-2 ${showFilters ? 'block' : 'hidden md:block'}`}>
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as ServiceSortKey)}
              aria-label="Sort services"
              className="w-full min-h-[44px] px-3 py-2 text-base sm:text-sm rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-violet-500"
            >
              <option value="default">Default Order</option>
              <option value="price_asc">Price: Low to High</option>
              <option value="price_desc">Price: High to Low</option>
              <option value="min_asc">Lowest Minimum</option>
              <option value="max_desc">Highest Maximum</option>
            </select>
          </div>

          <div className="hidden md:flex md:col-span-2 items-center gap-2">
            <button
              type="button"
              onClick={() => setShowFilters((v) => !v)}
              className={`flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg border text-xs font-bold cursor-pointer ${
                showFilters || refillOnly || cancelOnly
                  ? 'border-violet-300 bg-violet-50 text-violet-700'
                  : 'border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>Filters</span>
            </button>
            <button
              type="button"
              onClick={resetAll}
              className="inline-flex items-center justify-center h-10 w-10 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer"
              aria-label="Reset filters"
              title="Reset filters"
            >
              <RotateCcw className="h-4 w-4" />
            </button>
          </div>
        </div>

        {viewsBaseService && !showOrganicGuide && (
          <div className="pt-2 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <div className="flex items-start sm:items-center gap-2 text-slate-700 min-w-0">
              <Sparkles className="h-3.5 w-3.5 text-violet-600 shrink-0 mt-0.5 sm:mt-0" aria-hidden="true" />
              <span className="leading-snug">
                <strong className="text-slate-900">Organic Mix Tip:</strong> For{' '}
                <strong className="tabular-nums">1,000</strong> Views ({formatCurrency(viewsBaseService.ratePer1kInr, currency, currency === 'INR' ? 0 : 2)}), pair{' '}
                <strong className="tabular-nums">~60</strong> Likes +{' '}
                <strong className="tabular-nums">~10</strong> Reposts +{' '}
                <strong className="tabular-nums">10</strong> Comments to look 100% real.
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShowOrganicGuide(true)}
              className="self-start sm:self-auto shrink-0 text-xs font-bold text-violet-700 hover:underline cursor-pointer"
            >
              Open Ratio Calculator →
            </button>
          </div>
        )}

        {showOrganicGuide && viewsBaseService && (
          <div className="pt-2 border-t border-slate-100 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold text-slate-800">
                Planning views? Adjust Views target to see how many Likes, Reposts &amp; Comments look 100% real:
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {[1000, 2500, 5000, 10000, 25000].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setGuideViewsQty(preset)}
                    className={`min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-bold border tabular-nums cursor-pointer ${
                      guideViewsQty === preset
                        ? 'bg-violet-600 border-violet-600 text-white'
                        : 'bg-white border-slate-200 text-slate-700 hover:border-violet-300'
                    }`}
                  >
                    {preset >= 1000 ? `${preset / 1000}K Views` : preset}
                  </button>
                ))}
              </div>
            </div>
            <OrganicRatioAdvisor
              selectedService={viewsBaseService}
              quantity={guideViewsQty}
              catalogServices={catalogServices}
              currency={currency}
              onSelectCompanion={(svcId, qty) => {
                if (!user) {
                  setLoginModalOpen(true);
                  return;
                }
                navigate(`/dashboard?tab=new&service=${svcId}&qty=${qty}`);
              }}
            />
          </div>
        )}

        {showFilters && (
          <div className="flex flex-wrap items-center gap-5 pt-2 border-t border-slate-100 text-xs font-semibold text-slate-700">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={refillOnly}
                onChange={(e) => setRefillOnly(e.target.checked)}
                className="rounded border-slate-300 text-violet-600 focus:ring-violet-500"
              />
              <span>Refill Warranty Only</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={cancelOnly}
                onChange={(e) => setCancelOnly(e.target.checked)}
                className="rounded border-slate-300 text-violet-600 focus:ring-violet-500"
              />
              <span>Cancel Button Supported</span>
            </label>
          </div>
        )}

        <div className={`${showFilters ? 'flex' : 'hidden sm:flex'} flex-col sm:flex-row items-center justify-between gap-2.5 sm:gap-3 pt-2 border-t border-slate-100 text-xs text-slate-500 text-center sm:text-left`}>
          <span>
            Showing <strong className="text-slate-900 tabular-nums">{filtered.length}</strong> services across{' '}
            <strong className="text-slate-900 tabular-nums">{grouped.length}</strong> categories
          </span>
          <div className="flex items-center justify-center gap-2">
            <button
              type="button"
              onClick={resetAll}
              className="sm:hidden px-3 py-1.5 rounded-lg border border-slate-200 text-slate-700 font-semibold hover:bg-slate-50 cursor-pointer"
            >
              Reset
            </button>
            <button
              type="button"
              onClick={() => setAllCollapsed(false)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 text-slate-700 font-semibold hover:bg-slate-50 cursor-pointer"
            >
              Expand all
            </button>
            <button
              type="button"
              onClick={() => setAllCollapsed(true)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 text-slate-700 font-semibold hover:bg-slate-50 cursor-pointer"
            >
              Collapse all
            </button>
          </div>
        </div>
      </div>

      {/* Category Tables */}
      {grouped.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-12 text-center">
          <p className="text-base font-bold text-slate-900">No services matched your filter</p>
          <p className="text-sm text-slate-500 mt-1">Try clearing your search query or switching platform tabs.</p>
          <button
            type="button"
            onClick={resetAll}
            className="mt-4 px-5 py-2.5 rounded-lg bg-violet-600 text-white text-xs font-bold hover:bg-violet-700 cursor-pointer"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <div className="space-y-5">
          {grouped.map((group) => {
            const isCollapsed = !!collapsed[group.category];
            return (
              <div
                key={group.category}
                className="surface-elevated rounded-2xl lg:rounded-3xl border border-slate-200/80 overflow-hidden"
              >
                <button
                  type="button"
                  onClick={() => toggleCategory(group.category)}
                  aria-expanded={!isCollapsed}
                  className="w-full min-h-[52px] px-4 sm:px-6 py-3.5 sm:py-4 bg-gradient-to-r from-violet-600/[0.08] via-fuchsia-500/[0.04] to-slate-50 border-b border-slate-200/80 flex items-center justify-between gap-4 text-left cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <PlatformMark platform={group.platform} size={26} className="shadow-xs" />
                    <span className="text-sm sm:text-base font-extrabold text-slate-900 truncate">
                      {group.category.replace(/\s*\|\s*PROVIDER/gi, '')}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-xs font-bold text-violet-700 shrink-0">
                    <span className="tabular-nums">
                      {group.items.length} {group.items.length === 1 ? 'Service' : 'Services'}
                    </span>
                    {isCollapsed ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
                  </div>
                </button>

                {!isCollapsed && viewMode === 'cards' && (
                  <div className="p-3.5 sm:p-5 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 bg-slate-50/70">
                    {group.items.map((svc) => {
                      const pricing = getServicePricingSummary(svc);
                      return (
                      <article
                        key={svc.id}
                        className="anim-card-lift rounded-2xl border border-slate-200/90 bg-white p-5 flex flex-col justify-between gap-4 hover:border-violet-300"
                      >
                        <div className="space-y-3">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <button
                              type="button"
                              onClick={() => copyId(svc.id)}
                              className="inline-flex items-center gap-1 min-h-[36px] px-1 -ml-1 font-mono font-bold text-violet-700 hover:underline cursor-pointer"
                              title="Copy Service ID"
                            >
                              <span>#{svc.id}</span>
                              <Copy className="h-3 w-3 opacity-60" />
                            </button>
                            <span className="font-bold text-emerald-700 tabular-nums whitespace-nowrap">
                              {pricing.discountPercent}% OFF
                            </span>
                          </div>

                          <h3 className="text-sm sm:text-[15px] font-bold text-slate-900 leading-snug">
                            {svc.name}
                          </h3>

                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 tabular-nums">
                            <span>
                              Min <strong className="text-slate-700">{svc.min.toLocaleString()}</strong>–{svc.max.toLocaleString()}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-1">
                              <Clock className="h-3 w-3" aria-hidden="true" />
                              <span>{svc.avgTime}</span>
                            </span>
                          </div>

                          <div className="flex items-center justify-between text-xs text-slate-500 pt-1">
                            <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>{svc.refillLabel}</span>
                            </span>
                            <button
                              type="button"
                              onClick={() => setActiveService(svc)}
                              className="min-h-[36px] px-2 -mr-2 font-bold text-violet-700 hover:underline cursor-pointer"
                            >
                              Details
                            </button>
                          </div>
                        </div>

                        <div className="pt-3.5 border-t border-slate-100 flex items-end justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-[11px] font-semibold text-slate-500">
                              Starts at ({svc.min.toLocaleString()} min)
                            </div>
                            <OfferPrice
                              priceInr={pricing.minOrderPriceInr}
                              currency={currency}
                              size="lg"
                              layout="inline"
                              showPercentLabel={false}
                              priceClassName="text-violet-700"
                            />
                            <div className="text-[11px] text-slate-500 tabular-nums mt-0.5">
                              <span className="line-through text-slate-400">
                                {formatCurrency(pricing.originalRatePer1kInr, currency)}
                              </span>{' '}
                              <span className="font-semibold text-slate-700">
                                {formatCurrency(pricing.ratePer1kInr, currency)}
                              </span>{' '}
                              / 1,000
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleOrderClick(svc.id)}
                            className={`anim-press min-h-[44px] inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold cursor-pointer whitespace-nowrap shrink-0 ${
                              user
                                ? 'bg-slate-900 text-white hover:bg-violet-600'
                                : 'bg-violet-600 text-white hover:bg-violet-700'
                            }`}
                          >
                            <span>{user ? 'Order Now' : 'Sign In'}</span>
                            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </article>
                      );
                    })}
                  </div>
                )}

                {!isCollapsed && viewMode === 'table' && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-sm">
                      <thead>
                        <tr className="text-[11px] font-bold text-slate-500 border-b border-slate-100 bg-slate-50/70">
                          <th className="py-3 px-5 w-24">ID</th>
                          <th className="py-3 px-5">Service Name</th>
                          <th className="py-3 px-5 w-44 text-right">Starting Min Order</th>
                          <th className="py-3 px-5 w-40 text-right">Price / 1,000</th>
                          <th className="py-3 px-5 w-36 text-right">Min / Max</th>
                          <th className="py-3 px-5 w-32">Avg Time</th>
                          <th className="py-3 px-5 w-36 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {group.items.map((svc) => {
                          const pricing = getServicePricingSummary(svc);
                          return (
                          <tr key={svc.id} className="hover:bg-violet-50/40 transition-colors">
                            <td className="py-3.5 px-5 font-mono text-xs font-bold text-violet-700 tabular-nums">
                              <button
                                type="button"
                                onClick={() => copyId(svc.id)}
                                className="inline-flex items-center gap-1 hover:underline cursor-pointer"
                                title="Copy Service ID"
                              >
                                <span>{svc.id}</span>
                                <Copy className="h-3 w-3 opacity-60" />
                              </button>
                            </td>
                            <td className="py-3.5 px-5">
                              <div className="font-semibold text-slate-900">{svc.name}</div>
                              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-1">
                                <span>{svc.refillLabel}</span>
                                <span aria-hidden="true">·</span>
                                <span>Drop: {svc.dropRate}</span>
                                <span aria-hidden="true">·</span>
                                <button
                                  type="button"
                                  onClick={() => setActiveService(svc)}
                                  className="font-semibold text-violet-700 hover:underline cursor-pointer"
                                >
                                  Read Description
                                </button>
                              </div>
                            </td>
                            <td className="py-3.5 px-5 text-right whitespace-nowrap">
                              <OfferPrice
                                priceInr={pricing.minOrderPriceInr}
                                currency={currency}
                                size="sm"
                                layout="stacked"
                                align="right"
                                priceClassName="text-violet-700"
                              />
                            </td>
                            <td className="py-3.5 px-5 text-right whitespace-nowrap">
                              <OfferPrice
                                priceInr={pricing.ratePer1kInr}
                                currency={currency}
                                size="sm"
                                layout="inline"
                                align="right"
                                showPercentLabel={false}
                                priceClassName="text-slate-900"
                              />
                            </td>
                            <td className="py-3.5 px-5 text-right font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                              {svc.min.toLocaleString()} / {svc.max.toLocaleString()}
                            </td>
                            <td className="py-3.5 px-5 text-xs text-slate-600 whitespace-nowrap">
                              {svc.avgTime}
                            </td>
                            <td className="py-3.5 px-5 text-right">
                              <button
                                type="button"
                                onClick={() => handleOrderClick(svc.id)}
                                className={`anim-press inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer whitespace-nowrap ${
                                  user
                                    ? 'bg-violet-600 text-white hover:bg-violet-700'
                                    : 'border border-violet-200 bg-violet-50 text-violet-700 hover:bg-violet-100'
                                }`}
                              >
                                {!user && <Lock className="h-3 w-3" />}
                                <span>{user ? 'Order' : 'Sign In'}</span>
                              </button>
                            </td>
                          </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Service Description Modal */}
      {activeService && typeof document !== 'undefined' && createPortal(
        <div
          className="anim-backdrop-enter fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/60 lg:backdrop-blur-xs p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="svc-modal-title"
          onClick={() => setActiveService(null)}
        >
          <div
            className="anim-modal-enter w-full max-w-lg max-h-[88vh] overflow-y-auto rounded-t-3xl sm:rounded-2xl bg-white border border-slate-200 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 sm:px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-4 sticky top-0 bg-white">
              <div className="flex items-start gap-3">
                <PlatformMark platform={activeService.platform} size={32} className="mt-0.5" />
                <div>
                  <div className="text-xs font-mono font-bold text-violet-700">
                    Service #{activeService.id} · {activeService.platform}
                  </div>
                  <h3 id="svc-modal-title" className="text-base sm:text-lg font-extrabold text-slate-900 mt-0.5">
                    {activeService.name}
                  </h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setActiveService(null)}
                className="h-11 w-11 inline-flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 cursor-pointer shrink-0"
                aria-label="Close description modal"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="p-6 space-y-5">
              <p className="text-sm text-slate-600 leading-relaxed">{activeService.description}</p>
              {(() => {
                const modalPricing = getServicePricingSummary(activeService);
                return (
                  <>
                    <div className="rounded-2xl bg-violet-50 border border-violet-200 px-4 py-3.5 flex items-center justify-between gap-3">
                      <div>
                        <div className="text-[11px] font-bold text-violet-700">
                          Starting Order ({activeService.min.toLocaleString()} min) ·{' '}
                          <span className="text-emerald-700">{modalPricing.discountPercent}% OFF</span>
                        </div>
                        <div className="text-xs text-slate-600 tabular-nums mt-0.5">
                          Rate:{' '}
                          <span className="line-through text-slate-400">
                            {formatCurrency(calculateCompareAtOriginalPrice(activeService.ratePer1kInr), currency)}
                          </span>{' '}
                          <strong className="text-slate-900">
                            {formatCurrency(activeService.ratePer1kInr, currency)}
                          </strong>{' '}
                          / 1,000
                        </div>
                      </div>
                      <OfferPrice
                        priceInr={modalPricing.minOrderPriceInr}
                        currency={currency}
                        size="lg"
                        layout="stacked"
                        align="right"
                        showPercentLabel={false}
                        priceClassName="text-violet-800"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-3 text-xs">
                      <div className="rounded-xl bg-slate-50 p-3">
                        <div className="text-slate-500">Price / 1,000</div>
                        <div className="mt-0.5">
                          <OfferPrice
                            priceInr={modalPricing.ratePer1kInr}
                            currency={currency}
                            size="md"
                            showPercentLabel={false}
                            priceClassName="text-violet-700"
                          />
                        </div>
                      </div>
                      <div className="rounded-xl bg-slate-50 p-3">
                        <div className="text-slate-500">Min / Max Order</div>
                        <div className="font-mono font-bold text-slate-900 text-sm mt-0.5 tabular-nums">
                          {activeService.min.toLocaleString()} / {activeService.max.toLocaleString()}
                        </div>
                      </div>
                <div className="rounded-xl bg-slate-50 p-3">
                  <div className="text-slate-500">Start Time</div>
                  <div className="font-bold text-slate-900 mt-0.5">{activeService.startTime}</div>
                </div>
                <div className="rounded-xl bg-slate-50 p-3">
                  <div className="text-slate-500">Delivery Speed</div>
                  <div className="font-bold text-slate-900 mt-0.5">{activeService.speed}</div>
                </div>
                <div className="rounded-xl bg-slate-50 p-3">
                  <div className="text-slate-500">Refill Warranty</div>
                  <div className="font-bold text-emerald-700 mt-0.5">{activeService.refillLabel}</div>
                </div>
                  <div className="rounded-xl bg-slate-50 p-3">
                    <div className="text-slate-500">Cancel Support</div>
                    <div className="font-bold text-slate-900 mt-0.5">
                      Submit a Support Ticket for review
                    </div>
                  </div>
                </div>
                  </>
                );
              })()}
              <OrganicRatioAdvisor
                selectedService={activeService}
                quantity={activeService.min}
                catalogServices={catalogServices}
                currency={currency}
                compact
                onSelectCompanion={(svcId, qty) => {
                  setActiveService(null);
                  if (!user) {
                    setLoginModalOpen(true);
                    return;
                  }
                  navigate(`/dashboard?tab=new&service=${svcId}&qty=${qty}`);
                }}
              />
              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setActiveService(null)}
                  className="px-4 py-2.5 rounded-lg border border-slate-200 text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const id = activeService.id;
                    setActiveService(null);
                    handleOrderClick(id);
                  }}
                  className="px-5 py-2.5 rounded-lg bg-violet-600 text-white text-sm font-bold hover:bg-violet-700 cursor-pointer"
                >
                  {user ? 'Order This Service' : 'Sign In to Order'}
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
};
