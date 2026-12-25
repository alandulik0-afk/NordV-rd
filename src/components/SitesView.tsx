import { useMemo, useState } from 'react';
import {
  Activity,
  ArrowUpRight,
  Check,
  Copy,
  Eye,
  Globe,
  Loader2,
  Lock,
  LogIn,
  LogOut,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import type { HostedSite, SiteCategory } from '../types';

interface SitesViewProps {
  sites: HostedSite[];
  isLoading: boolean;
  user: User | null;
  syncingSlug?: string | null;
  enabled247Slugs?: Set<string>;
  toggling247Slug?: string | null;
  onToggle247?: (site: HostedSite) => Promise<void>;
  onSignIn: () => Promise<User | null>;
  onSignOut: () => Promise<void>;
  onCreateSite: () => void;
  onEditSite: (site: HostedSite) => void;
  onConnectDomain: (site: HostedSite) => void;
  onSyncSite: (site: HostedSite) => Promise<void>;
  onPreviewSite: (site: HostedSite) => void;
  onDeleteSite: (site: HostedSite) => Promise<void>;
}

const CATEGORIES: Array<'Alla' | SiteCategory> = [
  'Alla',
  'Portfölj',
  'Restaurang',
  'Företag',
  'Produkt',
  'Övrigt',
];

export function SitesView({
  sites,
  isLoading,
  user,
  syncingSlug,
  enabled247Slugs,
  toggling247Slug,
  onToggle247,
  onSignIn,
  onSignOut,
  onCreateSite,
  onEditSite,
  onConnectDomain,
  onSyncSite,
  onPreviewSite,
  onDeleteSite,
}: SitesViewProps) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<'Alla' | SiteCategory>('Alla');
  const [copiedSlug, setCopiedSlug] = useState<string | null>(null);
  const [confirmDeleteSlug, setConfirmDeleteSlug] = useState<string | null>(null);
  const [deletingSlug, setDeletingSlug] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const handleSignInClick = async () => {
    setAuthError(null);
    setSigningIn(true);
    try {
      await onSignIn();
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Kunde inte logga in med Google.'
      );
    } finally {
      setSigningIn(false);
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sites.filter((site) => {
      if (category !== 'Alla' && site.category !== category) return false;
      if (!q) return true;
      return (
        site.title.toLowerCase().includes(q) ||
        site.slug.toLowerCase().includes(q) ||
        site.description.toLowerCase().includes(q)
      );
    });
  }, [sites, query, category]);

  const handleCopyUrl = async (slug: string) => {
    const url = `${window.location.origin}/s/${slug}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedSlug(slug);
      setTimeout(() => setCopiedSlug((curr) => (curr === slug ? null : curr)), 2000);
    } catch {
      setCopiedSlug(null);
    }
  };

  const handleConfirmDelete = async (site: HostedSite) => {
    setDeletingSlug(site.slug);
    try {
      await onDeleteSite(site);
    } finally {
      setDeletingSlug(null);
      setConfirmDeleteSlug(null);
    }
  };

  if (!user) {
    return (
      <div className="max-w-[1200px] mx-auto px-6 py-16 pb-24">
        <div className="max-w-lg mx-auto bg-white border border-slate-200 rounded-xl p-10 text-center space-y-5">
          <div className="w-11 h-11 rounded-full bg-blue-50 border border-blue-100 flex items-center justify-center mx-auto">
            <Lock className="w-5 h-5 text-[#1D4ED8]" />
          </div>
          <div className="space-y-2">
            <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
              Logga in för att se dina webbsidor
            </h1>
            <p className="text-sm leading-relaxed text-slate-600">
              Dina hostade webbsidor är skyddade. Logga in med Google för att se, redigera, slå på
              24/7 eller ta bort dina webbplatser.
            </p>
          </div>
          {authError && (
            <div
              role="alert"
              className="px-4 py-2.5 text-xs font-medium text-red-800 bg-red-50 border border-red-200 rounded-lg text-left"
            >
              {authError}
            </div>
          )}
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-1">
            <button
              type="button"
              onClick={handleSignInClick}
              disabled={signingIn}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer disabled:opacity-60 w-full sm:w-auto"
            >
              {signingIn ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <LogIn className="w-4 h-4" />
              )}
              Logga in med Google
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-[1200px] mx-auto px-6 py-10 pb-24">
      <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
        <div>
          <h1 className="font-display text-3xl font-bold tracking-tight text-slate-900">
            Hostade webbsidor
          </h1>
          <p className="mt-1.5 text-sm text-slate-600">
            Sidor som du publicerar sparas permanent i molnet och är live direkt på{' '}
            <span className="font-mono text-slate-800">/s/ditt-namn</span>.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {user ? (
            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md cursor-pointer whitespace-nowrap"
            >
              <LogOut className="w-3.5 h-3.5" />
              {user.displayName || user.email} · Logga ut
            </button>
          ) : (
            <button
              type="button"
              onClick={handleSignInClick}
              disabled={signingIn}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer whitespace-nowrap disabled:opacity-60"
            >
              {signingIn ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <LogIn className="w-3.5 h-3.5" />
              )}
              Logga in med Google
            </button>
          )}
          <button
            type="button"
            onClick={onCreateSite}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Ny webbsida
          </button>
        </div>
      </div>

      {authError && (
        <div
          role="alert"
          className="mb-5 px-4 py-2.5 text-xs font-medium text-red-800 bg-red-50 border border-red-200 rounded-lg"
        >
          {authError}
        </div>
      )}

      {/* Controls row */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
        <div
          className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg overflow-x-auto max-w-full"
          role="tablist"
          aria-label="Filtrera på kategori"
        >
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              role="tab"
              aria-selected={category === cat}
              onClick={() => setCategory(cat)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer ${
                category === cat
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        <div className="relative w-full md:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Sök titel eller adress..."
            className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-200 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#1D4ED8]"
          />
        </div>
      </div>

      {/* Content table */}
      {isLoading ? (
        <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
          {[1, 2, 3].map((i) => (
            <div key={i} className="p-5 flex items-center justify-between gap-4 animate-pulse">
              <div className="space-y-2 flex-1">
                <div className="h-4 w-44 bg-slate-200 rounded" />
                <div className="h-3 w-72 bg-slate-100 rounded" />
              </div>
              <div className="h-8 w-28 bg-slate-100 rounded" />
            </div>
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-12 text-center">
          <h2 className="font-display text-lg font-semibold text-slate-900">
            Inga webbsidor matchar filtret
          </h2>
          <p className="mt-1.5 text-sm text-slate-600 max-w-md mx-auto">
            Skapa din första gratis webbsida eller rensa sökfiltret för att se alla publicerade
            sidor.
          </p>
          <button
            type="button"
            onClick={() => {
              setQuery('');
              setCategory('Alla');
              if (sites.length === 0) onCreateSite();
            }}
            className="mt-5 px-4 py-2 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer"
          >
            {sites.length === 0 ? 'Skapa första sidan' : 'Rensa filter'}
          </button>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-5">Webbsida</th>
                  <th className="py-3 px-4">Adress</th>
                  <th className="py-3 px-4">Koppling</th>
                  <th className="py-3 px-4 text-right">Visningar</th>
                  <th className="py-3 px-4 text-right">Uppdaterad</th>
                  <th className="py-3 px-5 text-right">Åtgärder</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((site) => {
                  const isCopied = copiedSlug === site.slug;
                  const isConfirming = confirmDeleteSlug === site.slug;
                  const isCloud = Boolean(site.ownerId && !site.sourceType?.startsWith('server'));
                  const canModify = Boolean(user && (!site.ownerId || site.ownerId === user.uid));
                  const canEditCloud = Boolean(user && site.ownerId && site.ownerId === user.uid);
                  const canSync = canEditCloud && Boolean(site.githubRepo || site.sourceUrl);
                  return (
                    <tr key={site.slug} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-4 px-5">
                        <div className="font-medium text-slate-900">{site.title}</div>
                        {site.description && (
                          <div className="text-xs text-slate-500 mt-0.5 line-clamp-1 max-w-xs">
                            {site.description}
                          </div>
                        )}
                      </td>
                      <td className="py-4 px-4 whitespace-nowrap">
                        <a
                          href={`/s/${site.slug}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-mono text-xs text-[#1D4ED8] hover:underline inline-flex items-center gap-1"
                        >
                          /s/{site.slug}
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </a>
                        {site.customDomain && (
                          <div className="text-[11px] font-mono text-slate-600 mt-0.5">
                            {site.customDomain}
                            {site.domainVerified ? ' · Verifierad' : ' · Ej verifierad'}
                          </div>
                        )}
                      </td>
                      <td className="py-4 px-4 text-xs text-slate-600 whitespace-nowrap">
                        {site.githubRepo ? (
                          <span className="font-mono">{site.githubRepo}</span>
                        ) : site.sourceType === 'url' && site.sourceUrl ? (
                          <span className="truncate max-w-[180px] inline-block align-bottom">
                            URL · {site.sourceUrl.replace(/^https?:\/\//i, '').split('/')[0]}
                          </span>
                        ) : isCloud ? (
                          'Molnet (permanent)'
                        ) : ['nordisk-form', 'kaffe-haga', 'studio-solvik'].includes(site.slug) ? (
                          'Exempelsida'
                        ) : (
                          'Server (direkt)'
                        )}
                      </td>
                      <td className="py-4 px-4 text-right text-slate-700 tabular-nums whitespace-nowrap">
                        {site.views}
                      </td>
                      <td className="py-4 px-4 text-right text-xs text-slate-500 tabular-nums whitespace-nowrap">
                        {new Date(site.updatedAt).toLocaleDateString('sv-SE')}
                      </td>
                      <td className="py-4 px-5">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => onPreviewSite(site)}
                            title="Förhandsgranska"
                            className="p-2 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-md cursor-pointer"
                          >
                            <Eye className="w-4 h-4" />
                          </button>
                          {onToggle247 && (
                            <button
                              type="button"
                              disabled={toggling247Slug === site.slug}
                              onClick={() => void onToggle247(site)}
                              title={
                                enabled247Slugs?.has(site.slug)
                                  ? '24/7 På — klicka för att stänga av'
                                  : 'Hosta 24/7 med automatisk övervakning och keep-alive'
                              }
                              className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-md border cursor-pointer disabled:opacity-50 whitespace-nowrap ${
                                enabled247Slugs?.has(site.slug)
                                  ? 'bg-[#1D4ED8] border-[#1D4ED8] text-white hover:bg-[#1E40AF]'
                                  : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50 hover:text-[#1D4ED8] hover:border-[#1D4ED8]/40'
                              }`}
                            >
                              <Activity className="w-3.5 h-3.5" />
                              {enabled247Slugs?.has(site.slug) ? '24/7 På' : 'Hosta 24/7'}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleCopyUrl(site.slug)}
                            title="Kopiera länk"
                            className="p-2 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-md cursor-pointer"
                          >
                            {isCopied ? (
                              <Check className="w-4 h-4 text-emerald-700" />
                            ) : (
                              <Copy className="w-4 h-4" />
                            )}
                          </button>
                          {canSync && (
                            <button
                              type="button"
                              disabled={syncingSlug === site.slug}
                              onClick={() => onSyncSite(site)}
                              title="Synka om från kopplad källa"
                              className="p-2 text-slate-600 hover:text-[#1D4ED8] hover:bg-blue-50 rounded-md cursor-pointer disabled:opacity-50"
                            >
                              {syncingSlug === site.slug ? (
                                <Loader2 className="w-4 h-4 animate-spin" />
                              ) : (
                                <RefreshCw className="w-4 h-4" />
                              )}
                            </button>
                          )}
                          {canEditCloud && (
                            <button
                              type="button"
                              onClick={() => onConnectDomain(site)}
                              title="Koppla egen domän"
                              className="p-2 text-slate-600 hover:text-[#1D4ED8] hover:bg-blue-50 rounded-md cursor-pointer"
                            >
                              <Globe className="w-4 h-4" />
                            </button>
                          )}
                          {canEditCloud && (
                            <button
                              type="button"
                              onClick={() => onEditSite(site)}
                              title="Redigera"
                              className="p-2 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-md cursor-pointer"
                            >
                              <Pencil className="w-4 h-4" />
                            </button>
                          )}
                          {canModify &&
                            (isConfirming ? (
                              <div className="inline-flex items-center gap-1 ml-1">
                                <button
                                  type="button"
                                  disabled={deletingSlug === site.slug}
                                  onClick={() => handleConfirmDelete(site)}
                                  className="px-2.5 py-1 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded cursor-pointer disabled:opacity-50"
                                >
                                  Ta bort
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteSlug(null)}
                                  className="px-2 py-1 text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
                                >
                                  Avbryt
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteSlug(site.slug)}
                                title="Ta bort webbplats"
                                className="p-2 text-slate-500 hover:text-red-600 hover:bg-red-50 rounded-md cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            ))}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
