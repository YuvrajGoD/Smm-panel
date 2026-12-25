import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Copy,
  Lock,
  RotateCcw,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { usePanel } from '../context/PanelContext';
import type { CurrencyCode, PlatformKey, SmmService } from '../types/smm';
import {
  CURRENCY_RATES,
  filterAndSortServices,
  formatCurrency,
  groupServicesByCategory,
  type ServiceSortKey,
} from '../utils/panelLogic';

export const ServicesPage: React.FC = () => {
  const { user, currency, setCurrency, navigate, setLoginModalOpen, toast, catalogServices } = usePanel();
  const [platform, setPlatform] = useState<PlatformKey>('All');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('All Categories');
  const [sort, setSort] = useState<ServiceSortKey>('default');
  const [refillOnly, setRefillOnly] = useState(false);
  const [cancelOnly, setCancelOnly] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [activeService, setActiveService] = useState<SmmService | null>(null);

  const availablePlatforms = useMemo<PlatformKey[]>(() => {
    const distinct = Array.from(new Set(catalogServices.map((s) => s.platform)));
    return ['All', ...distinct];
  }, [catalogServices]);

  const availableCategories = useMemo(() => {
    const base = platform === 'All' ? catalogServices : catalogServices.filter((s) => s.platform === platform);
    return ['All Categories', ...Array.from(new Set(base.map((s) => s.category)))];
  }, [catalogServices, platform]);

  const filtered = useMemo(
    () =>
      filterAndSortServices(catalogServices, {
        platform,
        category,
        search,
        refillOnly,
        cancelOnly,
        sort: user ? sort : sort === 'price_asc' || sort === 'price_desc' ? 'default' : sort,
      }),
    [catalogServices, platform, category, search, refillOnly, cancelOnly, sort, user]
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
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-10 space-y-6">
      {/* Header Banner */}
      <div className="rounded-2xl border border-slate-200 bg-white p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight text-slate-900">
            Services Catalog
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            {user
              ? 'Browse live rates and select any service to order from your dashboard.'
              : 'Browse available service categories. Sign in to view exact rates and place orders.'}
          </p>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 shrink-0">
          {user && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
              <label htmlFor="services-currency" className="block text-[11px] font-semibold text-slate-500">
                Currency
              </label>
              <select
                id="services-currency"
                value={currency}
                onChange={(e) => setCurrency(e.target.value as CurrencyCode)}
                className="mt-0.5 bg-transparent text-sm font-bold text-slate-900 focus:outline-none cursor-pointer"
              >
                {(Object.keys(CURRENCY_RATES) as CurrencyCode[]).map((c) => (
                  <option key={c} value={c}>
                    {CURRENCY_RATES[c].label}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5">
            <div className="text-[11px] font-semibold text-slate-500">Services</div>
            <div className="text-sm font-bold text-slate-900 font-mono tabular-nums mt-0.5">
              {catalogServices.length} Active
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5">
            <div className="text-[11px] font-semibold text-slate-500">Categories</div>
            <div className="text-sm font-bold text-slate-900 font-mono tabular-nums mt-0.5">
              {new Set(catalogServices.map((s) => s.category)).size} Active
            </div>
          </div>
        </div>
      </div>

      {/* Filters Panel */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex items-center justify-between text-xs font-semibold text-slate-600">
          <span>Active Ad &amp; Traffic Services</span>
          <span>{platform === 'All' ? 'All Platforms' : platform}</span>
        </div>

        <div className="flex items-center gap-2 overflow-x-auto sm:flex-wrap no-scrollbar pb-1">
          {availablePlatforms.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => {
                setPlatform(p);
                setCategory('All Categories');
              }}
              className={`px-3.5 py-2 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                platform === p
                  ? 'bg-violet-600 text-white'
                  : 'bg-white border border-slate-200 text-slate-700 hover:border-violet-300'
              }`}
            >
              {p === 'All' ? 'All Platforms' : p}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-5 relative">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by ID or service name..."
              aria-label="Search services"
              className="w-full pl-9 pr-3 py-2.5 text-sm rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-violet-500"
            />
          </div>

          <div className="md:col-span-3">
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              aria-label="Filter by category"
              className="w-full px-3 py-2.5 text-sm rounded-lg border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-violet-500"
            >
              {availableCategories.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2">
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as ServiceSortKey)}
              aria-label="Sort services"
              className="w-full px-3 py-2.5 text-sm rounded-lg border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-violet-500"
            >
              <option value="default">Default Order</option>
              {user && <option value="price_asc">Price: Low to High</option>}
              {user && <option value="price_desc">Price: High to Low</option>}
              <option value="min_asc">Lowest Minimum</option>
              <option value="max_desc">Highest Maximum</option>
            </select>
          </div>

          <div className="md:col-span-2 flex items-center gap-2">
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

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 text-xs text-slate-500">
          <span>
            Showing <strong className="text-slate-900 tabular-nums">{filtered.length}</strong> services across{' '}
            <strong className="text-slate-900 tabular-nums">{grouped.length}</strong> categories
          </span>
          <div className="flex items-center gap-2">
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
              <div key={group.category} className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
                <button
                  type="button"
                  onClick={() => toggleCategory(group.category)}
                  aria-expanded={!isCollapsed}
                  className="w-full px-5 py-3.5 bg-gradient-to-r from-violet-50 to-slate-50 border-b border-slate-200 flex items-center justify-between gap-4 text-left cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="h-2.5 w-2.5 rounded-full bg-violet-600 shrink-0" />
                    <span className="text-sm font-extrabold text-slate-900 truncate">{group.category}</span>
                  </div>
                  <div className="flex items-center gap-2 text-xs font-bold text-violet-700 shrink-0">
                    <span className="tabular-nums">
                      {group.items.length} {group.items.length === 1 ? 'Service' : 'Services'}
                    </span>
                    {isCollapsed ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
                  </div>
                </button>

                {!isCollapsed && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-sm">
                      <thead>
                        <tr className="text-[11px] font-bold text-slate-500 border-b border-slate-100 bg-slate-50/40">
                          <th className="py-3 px-5 w-24">ID</th>
                          <th className="py-3 px-5">Service Name</th>
                          {user && <th className="py-3 px-5 w-32 text-right">Rate / 1k</th>}
                          <th className="py-3 px-5 w-36 text-right">Min / Max</th>
                          <th className="py-3 px-5 w-36">Avg Time</th>
                          <th className="py-3 px-5 w-36 text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {group.items.map((svc) => (
                          <tr key={svc.id} className="hover:bg-violet-50/30 transition-colors">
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
                            {user && (
                              <td className="py-3.5 px-5 text-right font-mono font-bold text-violet-700 tabular-nums whitespace-nowrap">
                                {formatCurrency(svc.ratePer1kInr, currency)}
                              </td>
                            )}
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
                                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                                  user
                                    ? 'bg-violet-600 text-white hover:bg-violet-700'
                                    : 'border border-violet-200 bg-violet-50 text-violet-700 hover:bg-violet-100'
                                }`}
                              >
                                {!user && <Lock className="h-3 w-3" />}
                                <span>{user ? 'Order' : 'Login to View'}</span>
                              </button>
                            </td>
                          </tr>
                        ))}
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
      {activeService && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="svc-modal-title"
        >
          <div className="w-full max-w-lg rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-start justify-between gap-4">
              <div>
                <div className="text-xs font-mono font-bold text-violet-700">
                  Service #{activeService.id} · {activeService.platform}
                </div>
                <h3 id="svc-modal-title" className="text-lg font-extrabold text-slate-900 mt-0.5">
                  {activeService.name}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setActiveService(null)}
                className="h-9 w-9 inline-flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer shrink-0"
                aria-label="Close description modal"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="p-6 space-y-5">
              <p className="text-sm text-slate-600 leading-relaxed">{activeService.description}</p>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="rounded-xl bg-slate-50 p-3">
                  <div className="text-slate-500">Rate / 1,000</div>
                  <div className="font-mono font-bold text-violet-700 text-sm mt-0.5 tabular-nums">
                    {user ? formatCurrency(activeService.ratePer1kInr, currency) : 'Sign in to view'}
                  </div>
                </div>
                <div className="rounded-xl bg-slate-50 p-3">
                  <div className="text-slate-500">Min / Max</div>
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
        </div>
      )}
    </div>
  );
};
