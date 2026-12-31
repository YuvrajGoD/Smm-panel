import React, { useState } from 'react';
import { ArrowLeft, ChevronRight, Code2, Copy, Globe, KeyRound, Terminal } from 'lucide-react';
import { usePanel } from '../context/PanelContext';
import { API_ENDPOINTS, PHP_SDK_CLASS } from '../data/siteContent';

type LangKey = 'curl' | 'php' | 'python' | 'node';

export const ApiDocsPage: React.FC = () => {
  const { navigate, user, toast, setLoginModalOpen } = usePanel();
  const [selectedId, setSelectedId] = useState(API_ENDPOINTS[0].id);
  const [lang, setLang] = useState<LangKey>('curl');

  const activeEndpoint = API_ENDPOINTS.find((e) => e.id === selectedId) ?? API_ENDPOINTS[0];
  const apiBaseUrl =
    typeof window !== 'undefined' && window.location?.origin
      ? `${window.location.origin}/api/v2`
      : 'https://smm-panel-beta-tan.vercel.app/api/v2';
  const activeSnippet = activeEndpoint.snippets[lang].replaceAll(
    'https://smm-panel-beta-tan.vercel.app/api/v2',
    apiBaseUrl
  );
  const activePhpSdk = PHP_SDK_CLASS.replaceAll(
    'https://smm-panel-beta-tan.vercel.app/api/v2',
    apiBaseUrl
  );

  const copy = (text: string, label: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    toast(`${label} copied to clipboard.`, 'info');
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-10 space-y-6">
      {/* Header */}
      <div className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
        <div className="max-w-2xl">
          <button
            type="button"
            onClick={() => navigate(user ? '/dashboard' : '/')}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-violet-700 mb-3 cursor-pointer"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{user ? 'Back to Dashboard' : 'Back to Home'}</span>
          </button>
          <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-slate-900">
            Wholesale <span className="text-violet-600">Developer API</span>
          </h1>
          <p className="text-sm sm:text-base text-slate-600 mt-2">
            Connect India&apos;s highest-speed social delivery nodes directly to your reseller panel, SaaS product, or automation bot. SSL encrypted with automated refill hooks.
          </p>
        </div>

        <div className="flex items-center gap-4 shrink-0 rounded-xl border border-slate-200 bg-slate-50 px-5 py-3.5">
          <div>
            <div className="text-[11px] font-semibold text-slate-500">API Version</div>
            <div className="text-sm font-mono font-bold text-slate-900 mt-0.5">v2.0 (Active)</div>
          </div>
          <div className="h-8 w-px bg-slate-200" />
          <div>
            <div className="text-[11px] font-semibold text-slate-500">Avg Dispatch</div>
            <div className="text-sm font-mono font-bold text-emerald-700 mt-0.5">~12ms</div>
          </div>
        </div>
      </div>

      {/* 3 Quick Specs */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 flex items-start gap-3.5">
          <span className="h-10 w-10 rounded-xl bg-violet-50 text-violet-700 flex items-center justify-center shrink-0">
            <Terminal className="h-5 w-5" />
          </span>
          <div>
            <h4 className="text-xs font-extrabold text-slate-900">HTTP POST Method</h4>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
              All payloads must be sent as <code className="font-mono text-violet-700">POST</code> requests with form-urlencoded strings or query parameters.
            </p>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 flex items-start gap-3.5">
          <span className="h-10 w-10 rounded-xl bg-pink-50 text-pink-700 flex items-center justify-center shrink-0">
            <Globe className="h-5 w-5" />
          </span>
          <div className="min-w-0">
            <h4 className="text-xs font-extrabold text-slate-900">Base Endpoint URL</h4>
            <div className="flex items-center gap-2 mt-1">
              <code className="text-xs font-mono font-semibold text-violet-700 truncate">
                {apiBaseUrl}
              </code>
              <button
                type="button"
                onClick={() => copy(apiBaseUrl, 'Base URL')}
                className="text-slate-400 hover:text-violet-700 cursor-pointer shrink-0"
                aria-label="Copy base endpoint URL"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 flex items-start gap-3.5">
          <span className="h-10 w-10 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
            <KeyRound className="h-5 w-5" />
          </span>
          <div>
            <h4 className="text-xs font-extrabold text-slate-900">Authentication Key</h4>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
              Include your secret <code className="font-mono text-violet-700">key</code> parameter in the body.{' '}
              <button
                type="button"
                onClick={() => (user ? navigate('/dashboard?tab=account') : setLoginModalOpen(true))}
                className="font-semibold text-violet-700 hover:underline cursor-pointer"
              >
                Manage API Key
              </button>
              .
            </p>
          </div>
        </div>
      </div>

      {/* Main Two-Column Explorer */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Sidebar Nodes */}
        <aside className="lg:col-span-4 rounded-2xl border border-slate-200 bg-white overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-100 text-xs font-bold text-slate-500">
            API Action Nodes
          </div>
          <div className="p-2 space-y-1">
            {API_ENDPOINTS.map((ep) => {
              const active = ep.id === activeEndpoint.id;
              return (
                <button
                  key={ep.id}
                  type="button"
                  onClick={() => setSelectedId(ep.id)}
                  className={`w-full px-4 py-3 rounded-xl flex items-center justify-between text-left transition-colors cursor-pointer ${
                    active
                      ? 'bg-violet-50 text-violet-800 border border-violet-200'
                      : 'text-slate-700 hover:bg-slate-50 border border-transparent'
                  }`}
                >
                  <div>
                    <div className="text-sm font-bold">{ep.title}</div>
                    <div className="text-xs font-mono text-slate-500 mt-0.5">{ep.action}</div>
                  </div>
                  <ChevronRight className={`h-4 w-4 ${active ? 'text-violet-600' : 'text-slate-300'}`} />
                </button>
              );
            })}
          </div>
        </aside>

        {/* Active Endpoint Panel */}
        <div className="lg:col-span-8 rounded-2xl border border-slate-200 bg-white p-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-100">
            <div className="flex items-center gap-3">
              <span className="font-mono text-xs font-bold px-2 py-1 rounded bg-violet-100 text-violet-700">
                {activeEndpoint.badge}
              </span>
              <h2 className="text-xl font-extrabold text-slate-900">{activeEndpoint.title}</h2>
            </div>
            <div className="text-xs text-slate-500">
              action:{' '}
              <code className="font-mono font-bold text-slate-900 bg-slate-100 px-2 py-1 rounded">
                {activeEndpoint.action}
              </code>
            </div>
          </div>

          <p className="text-sm text-slate-600 leading-relaxed">{activeEndpoint.description}</p>

          {/* Params Table */}
          <div>
            <h3 className="text-xs font-bold text-slate-500 mb-3">Request Parameters</h3>
            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="bg-slate-50 text-xs font-bold text-slate-500 border-b border-slate-200">
                    <th className="py-2.5 px-4">Parameter</th>
                    <th className="py-2.5 px-4">Type</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4">Description</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {activeEndpoint.params.map((p) => (
                    <tr key={p.name}>
                      <td className="py-3 px-4 font-mono font-bold text-slate-900">{p.name}</td>
                      <td className="py-3 px-4 font-mono text-xs text-pink-600">{p.type}</td>
                      <td className="py-3 px-4 text-xs font-semibold">
                        <span className={p.required ? 'text-red-700' : 'text-slate-500'}>
                          {p.required ? 'Required' : 'Optional'}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600">{p.description}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Code Snippet Tabs */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-lg">
                {(
                  [
                    { id: 'curl', label: 'cURL' },
                    { id: 'php', label: 'PHP' },
                    { id: 'python', label: 'Python' },
                    { id: 'node', label: 'Node.js' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setLang(t.id)}
                    className={`px-3 py-1.5 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                      lang === t.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => copy(activeSnippet, `${lang.toUpperCase()} snippet`)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <Copy className="h-3.5 w-3.5" />
                <span>Copy Snippet</span>
              </button>
            </div>

            <pre className="rounded-xl bg-slate-950 text-slate-100 p-4 text-xs font-mono overflow-x-auto leading-relaxed">
              <code>{activeSnippet}</code>
            </pre>
          </div>

          {/* Example JSON Response */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-500">Example JSON Response (Success)</span>
              <button
                type="button"
                onClick={() => copy(activeEndpoint.responseJson, 'JSON response')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <Copy className="h-3.5 w-3.5" />
                <span>Copy JSON</span>
              </button>
            </div>
            <pre className="rounded-xl bg-slate-900 text-emerald-300 p-4 text-xs font-mono overflow-x-auto leading-relaxed">
              <code>{activeEndpoint.responseJson}</code>
            </pre>
          </div>
        </div>
      </div>

      {/* Complete PHP SDK Class */}
      <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
        <div className="p-6 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <span className="h-10 w-10 rounded-xl bg-indigo-50 text-indigo-700 flex items-center justify-center shrink-0">
              <Code2 className="h-5 w-5" />
            </span>
            <div>
              <h3 className="text-lg font-extrabold text-slate-900">Complete PHP SDK Integration Class</h3>
              <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
                Drop-in wrapper handling cURL handshakes, batch order polling, refill automation, and JSON decoding.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => copy(activePhpSdk, 'PHP SDK class')}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-bold hover:bg-violet-600 transition-colors cursor-pointer shrink-0"
          >
            <Copy className="h-3.5 w-3.5" />
            <span>Copy Complete SDK Class</span>
          </button>
        </div>
        <pre className="bg-slate-950 text-slate-200 p-6 text-xs font-mono overflow-x-auto leading-relaxed max-h-[420px]">
          <code>{activePhpSdk}</code>
        </pre>
      </div>
    </div>
  );
};
