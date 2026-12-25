import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  GitBranch,
  Loader2,
  Lock,
  LogOut,
  RefreshCw,
  Search,
} from 'lucide-react';
import { isTrustedOAuthOrigin } from '../lib/oauthOrigin';

export interface GitHubRepoSummary {
  id: number;
  fullName: string;
  owner: string;
  name: string;
  description: string;
  isPrivate: boolean;
  defaultBranch: string;
  updatedAt: string;
  language: string | null;
  htmlUrl: string;
}

interface GitHubUser {
  login: string;
  name: string;
  avatarUrl: string;
}

interface GitHubRepoPickerProps {
  importingRepo?: string | null;
  onSelectRepo: (repoFullName: string, defaultBranch: string) => void;
}

export function GitHubRepoPicker({ importingRepo, onSelectRepo }: GitHubRepoPickerProps) {
  const [statusLoading, setStatusLoading] = useState(true);
  const [configured, setConfigured] = useState(true);
  const [connected, setConnected] = useState(false);
  const [ghUser, setGhUser] = useState<GitHubUser | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  const [repos, setRepos] = useState<GitHubRepoSummary[]>([]);
  const [loadingRepos, setLoadingRepos] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [visibilityFilter, setVisibilityFilter] = useState<'all' | 'public' | 'private'>('all');
  const [error, setError] = useState<string | null>(null);
  const [copiedCallback, setCopiedCallback] = useState(false);
  const [serverRedirectUri, setServerRedirectUri] = useState<string>('');

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const callbackUrl = serverRedirectUri || `${window.location.origin}/auth/callback`;

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const fetchRepos = useCallback(async () => {
    setLoadingRepos(true);
    setError(null);
    try {
      const res = await fetch('/api/github/repos', { credentials: 'include' });
      const data = await res.json();
      if (res.status === 401) {
        setConnected(false);
        setGhUser(null);
        setRepos([]);
        setError(data.error || 'GitHub-sessionen har gått ut. Logga in igen.');
        return;
      }
      if (!res.ok) {
        throw new Error(data.error || 'Kunde inte hämta dina GitHub-repon.');
      }
      setRepos(Array.isArray(data.repos) ? data.repos : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunde inte hämta repos.');
    } finally {
      setLoadingRepos(false);
    }
  }, []);

  const checkStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/status', { credentials: 'include' });
      if (!res.ok) return;
      const data = (await res.json()) as {
        configured?: boolean;
        connected?: boolean;
        user?: GitHubUser | null;
        redirectUri?: string;
      };
      setConfigured(data.configured !== false);
      if (data.redirectUri) setServerRedirectUri(data.redirectUri);
      const isNowConnected = Boolean(data.connected);
      setConnected(isNowConnected);
      setGhUser(data.user || null);
      if (isNowConnected) {
        await fetchRepos();
      }
    } catch {
      // Ignore transient status error
    } finally {
      setStatusLoading(false);
    }
  }, [fetchRepos]);

  useEffect(() => {
    checkStatus();
  }, [checkStatus]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!isTrustedOAuthOrigin(event.origin)) return;
      if (!popupRef.current || event.source !== popupRef.current) return;
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        setError(null);
        checkStatus();
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        setError(event.data?.error || 'Inloggningen med GitHub misslyckades.');
      }
    };
    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPolling();
    };
  }, [checkStatus, stopPolling]);

  const handleConnect = async () => {
    setError(null);
    setConnecting(true);
    try {
      const res = await fetch('/api/auth/url', { credentials: 'include' });
      const data = await res.json();
      if (!res.ok || !data.url) {
        if (data.configured === false) setConfigured(false);
        throw new Error(data.error || 'Kunde inte starta GitHub-inloggningen.');
      }

      const popup = window.open(data.url, 'github_oauth_popup', 'width=600,height=720');
      if (!popup) {
        setConnecting(false);
        setError('Tillåt popup-fönster i webbläsaren för att logga in med GitHub.');
        return;
      }

      popupRef.current = popup;
      stopPolling();
      pollTimerRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        await checkStatus();
      }, 500);
    } catch (err) {
      setConnecting(false);
      setError(err instanceof Error ? err.message : 'GitHub-inloggningen misslyckades.');
    }
  };

  const handleLogout = async () => {
    setLoggingOut(true);
    setError(null);
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
      });
      setConnected(false);
      setGhUser(null);
      setRepos([]);
    } catch {
      setError('Kunde inte logga ut från GitHub.');
    } finally {
      setLoggingOut(false);
    }
  };

  const handleCopyCallback = async () => {
    try {
      await navigator.clipboard.writeText(callbackUrl);
      setCopiedCallback(true);
      setTimeout(() => setCopiedCallback(false), 2000);
    } catch {
      setCopiedCallback(false);
    }
  };

  const filteredRepos = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return repos.filter((r) => {
      if (visibilityFilter === 'public' && r.isPrivate) return false;
      if (visibilityFilter === 'private' && !r.isPrivate) return false;
      if (!q) return true;
      return (
        r.fullName.toLowerCase().includes(q) ||
        r.description.toLowerCase().includes(q) ||
        (r.language || '').toLowerCase().includes(q)
      );
    });
  }, [repos, searchQuery, visibilityFilter]);

  if (statusLoading) {
    return (
      <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg flex items-center gap-2 text-xs text-slate-600">
        <Loader2 className="w-3.5 h-3.5 animate-spin text-[#1D4ED8]" />
        Kontrollerar GitHub-koppling...
      </div>
    );
  }

  if (!connected) {
    return (
      <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-3">
        <div>
          <h3 className="text-sm font-medium text-slate-900">
            Logga in med GitHub & hämta alla dina repos
          </h3>
          <p className="mt-1 text-xs text-slate-600 leading-relaxed">
            Anslut ditt GitHub-konto för att lista både publika och privata repos och importera
            dem direkt med ett klick.
          </p>
        </div>

        <button
          type="button"
          onClick={handleConnect}
          disabled={connecting}
          className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer disabled:opacity-60"
        >
          {connecting ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              Väntar på GitHub...
            </>
          ) : (
            <>
              <GitBranch className="w-4 h-4" />
              Logga in med GitHub
            </>
          )}
        </button>

        {!configured && (
          <div className="p-3 bg-white border border-amber-200 rounded-md text-xs text-slate-700 space-y-2">
            <div className="font-medium text-amber-900">
              GitHub OAuth behöver aktiveras en gång i Settings &gt; Secrets
            </div>
            <p className="text-slate-600 leading-relaxed">
              Lägg till <span className="font-mono text-slate-900">GITHUB_CLIENT_ID</span> och{' '}
              <span className="font-mono text-slate-900">GITHUB_CLIENT_SECRET</span> från en
              GitHub OAuth App med callback-adressen nedan.
            </p>
          </div>
        )}

        <div className="pt-2 border-t border-slate-200 space-y-1.5">
          <div className="text-[11px] text-slate-500">
            Callback-URL som måste matcha i din GitHub OAuth App:
          </div>
          <div className="flex items-center gap-2">
            <code className="flex-1 min-w-0 truncate px-2 py-1 bg-white border border-slate-200 rounded text-[11px] font-mono text-slate-800">
              {callbackUrl}
            </code>
            <button
              type="button"
              onClick={handleCopyCallback}
              className="p-1.5 text-slate-600 hover:text-slate-900 bg-white border border-slate-200 rounded cursor-pointer shrink-0"
              title="Kopiera callback-adress"
            >
              {copiedCallback ? (
                <Check className="w-3.5 h-3.5 text-emerald-700" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </div>

        {error && (
          <p role="alert" className="text-xs text-red-700 font-medium">
            {error}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          {ghUser?.avatarUrl ? (
            <img
              src={ghUser.avatarUrl}
              alt={ghUser.login}
              referrerPolicy="no-referrer"
              className="w-7 h-7 rounded-full border border-slate-200 shrink-0"
            />
          ) : (
            <div className="w-7 h-7 rounded-full bg-slate-900 text-white text-xs font-medium flex items-center justify-center shrink-0">
              {(ghUser?.login || 'G')[0].toUpperCase()}
            </div>
          )}
          <div className="min-w-0">
            <div className="text-xs font-medium text-slate-900 truncate">
              {ghUser?.name || ghUser?.login || 'GitHub-konto'}
            </div>
            {ghUser?.login && (
              <div className="text-[11px] font-mono text-slate-500 truncate">
                @{ghUser.login} · {repos.length} repos
              </div>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={fetchRepos}
            disabled={loadingRepos}
            title="Uppdatera repolista"
            className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-200/70 rounded cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingRepos ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={handleLogout}
            disabled={loggingOut}
            title="Logga ut från GitHub"
            className="p-1.5 text-slate-600 hover:text-red-600 hover:bg-red-50 rounded cursor-pointer disabled:opacity-50"
          >
            <LogOut className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {error && (
        <p role="alert" className="text-xs text-red-700 font-medium">
          {error}
        </p>
      )}

      <div className="flex items-center gap-2">
        <div className="relative flex-1 min-w-0">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Sök bland dina repos..."
            className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
          />
        </div>
        <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-md text-[11px] font-medium shrink-0">
          {[
            { id: 'all', label: 'Alla' },
            { id: 'public', label: 'Publika' },
            { id: 'private', label: 'Privata' },
          ].map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setVisibilityFilter(opt.id as 'all' | 'public' | 'private')}
              className={`px-2 py-1 rounded cursor-pointer ${
                visibilityFilter === opt.id
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {loadingRepos && repos.length === 0 ? (
        <div className="py-8 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin text-[#1D4ED8]" />
          Hämtar alla dina GitHub-repon...
        </div>
      ) : filteredRepos.length === 0 ? (
        <div className="py-6 text-center text-xs text-slate-500 border border-slate-200 rounded-lg">
          {repos.length === 0
            ? 'Inga repos hittades på ditt GitHub-konto.'
            : 'Inga repos matchar sökningen.'}
        </div>
      ) : (
        <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-64 overflow-y-auto bg-white">
          {filteredRepos.map((repo) => {
            const isBusy = importingRepo === repo.fullName;
            return (
              <div
                key={repo.id}
                className="px-3 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-xs font-mono font-medium text-slate-900 truncate">
                      {repo.fullName}
                    </span>
                    {repo.isPrivate && (
                      <Lock
                        className="w-3 h-3 text-slate-400 shrink-0"
                        aria-label="Privat repo"
                      />
                    )}
                  </div>
                  {repo.description && (
                    <div className="text-[11px] text-slate-500 truncate mt-0.5">
                      {repo.description}
                    </div>
                  )}
                  <div className="text-[10px] text-slate-400 mt-0.5 flex items-center gap-2">
                    <span>{repo.isPrivate ? 'Privat' : 'Publik'}</span>
                    <span>·</span>
                    <span className="font-mono">{repo.defaultBranch}</span>
                    {repo.language && (
                      <>
                        <span>·</span>
                        <span>{repo.language}</span>
                      </>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={Boolean(importingRepo)}
                  onClick={() => onSelectRepo(repo.fullName, repo.defaultBranch)}
                  className="px-2.5 py-1.5 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded cursor-pointer shrink-0 disabled:opacity-50 inline-flex items-center gap-1"
                >
                  {isBusy && <Loader2 className="w-3 h-3 animate-spin" />}
                  {isBusy ? 'Hämtar...' : 'Välj'}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
