import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Cloud,
  Copy,
  Download,
  Eye,
  EyeOff,
  Globe,
  Loader2,
  Plug,
  Plus,
  RefreshCw,
  Trash2,
  Unplug,
} from 'lucide-react';

interface TunnelTokenStatus {
  configured: boolean;
  source?: 'env' | 'saved' | 'none';
  tokenHint: string | null;
  port: number;
  cloudflaredInstalled: boolean;
  autoRestart?: boolean;
  running: boolean;
  paused?: boolean;
  pid: number | null;
  startedAt: string | null;
  uptimeSec?: number;
  restartCount: number;
  lastError: string | null;
  recentLogs: string[];
  updatedAt: string | null;
}

interface CfAccountTunnel {
  id: string;
  accountId: string;
  accountName: string;
  name: string;
  status: string;
  connections: number;
  createdAt: string | null;
}

interface CfAccountState {
  connected: boolean;
  authConfigured: boolean;
  authMode?: 'user' | 'server_default' | 'none';
  cliLoggedIn: boolean;
  cloudflaredInstalled: boolean;
  accounts: Array<{ id: string; name: string }>;
  tunnels: CfAccountTunnel[];
  error?: string;
}

interface CloudflareTokenConnectorProps {
  onNotify: (message: string) => void;
  onPortChange?: (port: string) => void;
}

export function CloudflareTokenConnector({
  onNotify,
  onPortChange,
}: CloudflareTokenConnectorProps) {
  const [status, setStatus] = useState<TunnelTokenStatus | null>(null);
  const [accountState, setAccountState] = useState<CfAccountState | null>(null);
  const [loadingAccount, setLoadingAccount] = useState(false);
  const [selectingTunnelId, setSelectingTunnelId] = useState<string | null>(null);
  const [newTunnelName, setNewTunnelName] = useState('');
  const [creatingTunnel, setCreatingTunnel] = useState(false);
  const [editingTunnelId, setEditingTunnelId] = useState<string | null>(null);
  const [ingressHostname, setIngressHostname] = useState('');
  const [ingressTargetMode, setIngressTargetMode] = useState<'url' | 'port'>('port');
  const [ingressTargetUrl, setIngressTargetUrl] = useState('');
  const [ingressRules, setIngressRules] = useState<Array<{ hostname: string; service: string }>>([]);
  const [savingIngress, setSavingIngress] = useState(false);
  const [deletingTunnelId, setDeletingTunnelId] = useState<string | null>(null);
  const [showCfLogin, setShowCfLogin] = useState(false);
  const [cfLoginToken, setCfLoginToken] = useState('');
  const [cfLoggingIn, setCfLoggingIn] = useState(false);
  const [token, setToken] = useState('');
  const [port, setPort] = useState('3000');
  const [showToken, setShowToken] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [controlling, setControlling] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadAccount = useCallback(async (refresh = false) => {
    setLoadingAccount(true);
    try {
      const res = await fetch(
        refresh ? '/api/cloudflare-tunnel/account?refresh=1' : '/api/cloudflare-tunnel/account'
      );
      const data = (await res.json()) as CfAccountState;
      setAccountState(data);
    } catch {
      // non-fatal
    } finally {
      setLoadingAccount(false);
    }
  }, []);

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/cloudflare-tunnel/status');
      if (!res.ok) return;
      const data = (await res.json()) as TunnelTokenStatus;
      setStatus(data);
      if (data.port) {
        setPort(String(data.port));
        onPortChange?.(String(data.port));
      }
    } catch {
      // non-fatal
    }
  }, [onPortChange]);

  useEffect(() => {
    void loadStatus();
    void loadAccount();
  }, [loadStatus, loadAccount]);

  const handleSelectTunnel = async (tun: CfAccountTunnel) => {
    setError(null);
    const numPort = Number(port.trim());
    if (!Number.isInteger(numPort) || numPort < 1 || numPort > 65535) {
      setError('Ange en giltig localhost-port mellan 1 och 65535.');
      return;
    }
    setSelectingTunnelId(tun.id);
    try {
      const res = await fetch('/api/cloudflare-tunnel/select', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accountId: tun.accountId,
          tunnelId: tun.id,
          port: numPort,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Kunde inte välja tunnel.');
      setStatus(data.status);
      onNotify(data.message || `Valde tunnel "${tun.name}" för localhost:${numPort}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunde inte koppla vald tunnel.');
    } finally {
      setSelectingTunnelId(null);
    }
  };

  const handleCreateRemoteTunnel = async (e: React.FormEvent) => {
    e.preventDefault();
    const accountId = accountState?.accounts[0]?.id;
    if (!accountId || newTunnelName.trim().length < 2) {
      setError('Ange ett tunnelnamn (minst 2 tecken).');
      return;
    }
    setError(null);
    setCreatingTunnel(true);
    try {
      const res = await fetch('/api/cloudflare-tunnel/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId, name: newTunnelName.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Kunde inte skapa tunnel.');
      setNewTunnelName('');
      onNotify(`Skapade fjärrtunnel "${data.tunnel.name}" i Cloudflare.`);
      await loadAccount();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunde inte skapa tunnel.');
    } finally {
      setCreatingTunnel(false);
    }
  };

  const handleOpenIngress = async (tun: CfAccountTunnel) => {
    if (editingTunnelId === tun.id) {
      setEditingTunnelId(null);
      return;
    }
    setEditingTunnelId(tun.id);
    setIngressRules([]);
    try {
      const res = await fetch(
        `/api/cloudflare-tunnel/ingress?accountId=${encodeURIComponent(tun.accountId)}&tunnelId=${encodeURIComponent(tun.id)}`
      );
      if (res.ok) {
        const data = await res.json();
        setIngressRules(Array.isArray(data.rules) ? data.rules : []);
      }
    } catch {
      // non-fatal
    }
  };

  const handleSaveIngress = async (tun: CfAccountTunnel) => {
    if (!ingressHostname.trim()) {
      setError('Ange domän/subdomän (t.ex. app.dindoman.se).');
      return;
    }
    let payload: Record<string, unknown> = {
      accountId: tun.accountId,
      tunnelId: tun.id,
      hostname: ingressHostname.trim(),
    };
    if (ingressTargetMode === 'url') {
      if (!ingressTargetUrl.trim()) {
        setError('Ange en publik mål-URL (t.ex. https://minsida.se).');
        return;
      }
      payload = { ...payload, targetUrl: ingressTargetUrl.trim() };
    } else {
      const numPort = Number(port.trim());
      if (!Number.isInteger(numPort) || numPort < 1 || numPort > 65535) {
        setError('Ange en giltig localhost-port (1–65535).');
        return;
      }
      payload = { ...payload, port: numPort, protocol: 'http' };
    }
    setError(null);
    setSavingIngress(true);
    try {
      const res = await fetch('/api/cloudflare-tunnel/ingress', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Kunde inte uppdatera domän/mål.');
      setIngressRules(Array.isArray(data.rules) ? data.rules : []);
      setIngressHostname('');
      setIngressTargetUrl('');
      onNotify(data.message || 'Fjärrtunneln uppdaterades!');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunde inte uppdatera domän/mål.');
    } finally {
      setSavingIngress(false);
    }
  };

  const handleDeleteRemoteTunnel = async (tun: CfAccountTunnel) => {
    setError(null);
    setDeletingTunnelId(tun.id);
    try {
      const res = await fetch('/api/cloudflare-tunnel/remote', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId: tun.accountId, tunnelId: tun.id }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Kunde inte ta bort tunneln.');
      onNotify(`Tog bort fjärrtunnel "${tun.name}".`);
      await loadAccount();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunde inte ta bort tunneln.');
    } finally {
      setDeletingTunnelId(null);
    }
  };

  const handleCfSessionLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cfLoginToken.trim()) {
      setError('Klistra in din egen Cloudflare API-token för att logga in.');
      return;
    }
    setError(null);
    setCfLoggingIn(true);
    try {
      const res = await fetch('/api/cloudflare-tunnel/session/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiToken: cfLoginToken.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Kunde inte logga in mot Cloudflare.');
      setAccountState(data);
      setCfLoginToken('');
      setShowCfLogin(false);
      onNotify(
        `Inloggad på ditt Cloudflare-konto (${data.accounts?.[0]?.name || 'ansluten'}) — ${data.tunnels?.length ?? 0} tunnlar hämtade.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunde inte logga in mot Cloudflare.');
    } finally {
      setCfLoggingIn(false);
    }
  };

  const handleCfSessionLogout = async () => {
    try {
      await fetch('/api/cloudflare-tunnel/session/logout', { method: 'POST' });
      onNotify('Utloggad från ditt Cloudflare-konto.');
      await loadAccount();
    } catch {
      setError('Kunde inte logga ut.');
    }
  };

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const numPort = Number(port.trim());
    if (!Number.isInteger(numPort) || numPort < 1 || numPort > 65535) {
      setError('Ange en giltig localhost-port mellan 1 och 65535.');
      return;
    }
    if (!token.trim() && !status?.configured) {
      setError('Klistra in din tunneltoken från Cloudflare Zero Trust.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/cloudflare-tunnel/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token: token.trim() || undefined,
          port: numPort,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Kunde inte koppla tunneln.');
      setStatus(data.status);
      setToken('');
      onPortChange?.(String(numPort));
      onNotify(data.message || 'Tunnelinställningar sparade.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunde inte koppla tunneln.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleStartTunnel = async () => {
    setControlling(true);
    setError(null);
    try {
      const res = await fetch('/api/cloudflare-tunnel/start', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Kunde inte starta cloudflared.');
      if (data.status) setStatus(data.status);
      onNotify(data.message || 'cloudflared startades.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunde inte starta cloudflared.');
    } finally {
      setControlling(false);
    }
  };

  const handleStopTunnel = async () => {
    setControlling(true);
    setError(null);
    try {
      const res = await fetch('/api/cloudflare-tunnel/stop', { method: 'POST' });
      const data = await res.json();
      if (res.ok && data.status) {
        setStatus(data.status);
        onNotify('cloudflared pausades manuellt.');
      }
    } catch {
      setError('Kunde inte pausa cloudflared.');
    } finally {
      setControlling(false);
    }
  };

  const handleDisconnect = async () => {
    setDisconnecting(true);
    setError(null);
    try {
      const res = await fetch('/api/cloudflare-tunnel/disconnect', { method: 'POST' });
      const data = await res.json();
      if (res.ok && data.status) {
        setStatus(data.status);
        setToken('');
        onNotify('Cloudflare-tunneln kopplades från.');
      }
    } catch {
      setError('Kunde inte koppla från tunneln.');
    } finally {
      setDisconnecting(false);
    }
  };

  const safePort = /^\d{1,5}$/.test(port.trim()) ? port.trim() : '3000';
  const tokenPlaceholder = token.trim() ? token.trim() : '<DIN_TUNNELTOKEN>';

  const copyCmd = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      onNotify('Kommando kopierat.');
      window.setTimeout(() => setCopiedId((c) => (c === id ? null : c)), 1800);
    } catch {
      onNotify('Kunde inte kopiera automatiskt.');
    }
  };

  const runCmd = `cloudflared tunnel --no-autoupdate run --token ${tokenPlaceholder}`;
  const serviceCmd = `sudo cloudflared service install ${tokenPlaceholder}`;

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <Plug className="w-4 h-4 text-[#1D4ED8]" />
            <h3 className="font-display text-base font-semibold text-slate-900">
              Cloudflare Tunnel — fjärrstyrd utan egen värdserver
            </h3>
            {status?.running ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-600" />
                24/7-watchdog aktiv (localhost:{status.port}
                {status.restartCount > 0 ? ` · omstart ${status.restartCount}` : ''})
              </span>
            ) : status?.paused ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
                Pausad ({status.tokenHint}) · port {status.port}
              </span>
            ) : status?.configured ? (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-800 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded-full">
                {status.source === 'env' ? 'Miljövariabel' : 'Fjärrsparad'} ({status.tokenHint}) ·
                port {status.port}
              </span>
            ) : (
              <span className="text-xs text-slate-500">Redo</span>
            )}
          </div>
          <p className="mt-1 text-sm text-slate-600">
            Här hanterar du dina Cloudflare-tunnlar (skapa, välja, peka domän/port) utan egen
            server. För att själva tunneln ska bli <strong>Healthy / grön</strong> i Cloudflare
            måste dock <span className="font-mono text-xs text-slate-800">cloudflared</span> köras
            någonstans med tunnelns token — NordVärds inbyggda 24/7-watchdog håller den då igång
            och startar om den automatiskt vid krasch.
          </p>
        </div>

        {status?.configured && (
          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            {status.cloudflaredInstalled && (
              status.running ? (
                <button
                  type="button"
                  disabled={controlling}
                  onClick={() => void handleStopTunnel()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 bg-white hover:bg-slate-50 rounded-md cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  Pausa
                </button>
              ) : (
                <button
                  type="button"
                  disabled={controlling}
                  onClick={() => void handleStartTunnel()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-md cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  Starta 24/7
                </button>
              )
            )}
            <button
              type="button"
              disabled={disconnecting}
              onClick={() => void handleDisconnect()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 border border-red-200 bg-red-50 hover:bg-red-100 rounded-md cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <Unplug className="w-3.5 h-3.5" />
              {disconnecting ? 'Kopplar från...' : 'Koppla från'}
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="px-3.5 py-2.5 text-xs text-red-800 bg-red-50 border border-red-200 rounded-md">
          {error}
        </div>
      )}

      {/* Cloudflare account login & tunnel picker */}
      <div className="bg-slate-50/80 border border-slate-200 rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            <Cloud className="w-4 h-4 text-[#1D4ED8]" />
            <span className="text-sm font-semibold text-slate-900">
              Cloudflare-inloggning & välj tunnel
            </span>
            {accountState?.connected ? (
              <span className="text-[11px] font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                {accountState.authMode === 'user'
                  ? `Ditt konto (${accountState.accounts[0]?.name || 'inloggad'})`
                  : `Serverns konto (${accountState.accounts[0]?.name || 'standard'})`}{' '}
                · {accountState.tunnels.length} tunnlar
              </span>
            ) : accountState?.cliLoggedIn ? (
              <span className="text-[11px] font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                CLI inloggad (cert.pem)
              </span>
            ) : null}
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => setShowCfLogin((v) => !v)}
              className="text-xs font-medium text-[#1D4ED8] hover:underline cursor-pointer"
            >
              {accountState?.authMode === 'user'
                ? 'Byt konto'
                : accountState?.connected
                  ? 'Logga in med eget konto'
                  : 'Logga in med Cloudflare'}
            </button>
            {accountState?.authMode === 'user' && (
              <button
                type="button"
                onClick={() => void handleCfSessionLogout()}
                className="text-xs font-medium text-slate-600 hover:text-red-700 cursor-pointer"
              >
                Logga ut
              </button>
            )}
            <button
              type="button"
              disabled={loadingAccount}
              onClick={() => void loadAccount(true)}
              className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingAccount ? 'animate-spin' : ''}`} />
              Hämta
            </button>
          </div>
        </div>

        {(showCfLogin || !accountState?.connected) && (
          <form
            onSubmit={handleCfSessionLogin}
            className="bg-white border border-slate-200 rounded-md p-3.5 space-y-2.5"
          >
            <p className="text-xs text-slate-600">
              Logga in med <strong>ditt eget Cloudflare-konto</strong> (API-token med behörighet{' '}
              <em>Cloudflare Tunnel: Edit</em> + <em>Account Settings: Read</em>). Token sparas
              endast i din privata serversession (HttpOnly-cookie) och delas inte med andra.
            </p>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="password"
                value={cfLoginToken}
                onChange={(e) => setCfLoginToken(e.target.value)}
                placeholder="Klistra in din Cloudflare API-token..."
                autoComplete="off"
                className="flex-1 px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
              />
              <button
                type="submit"
                disabled={cfLoggingIn}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer disabled:opacity-60 whitespace-nowrap"
              >
                {cfLoggingIn ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Cloud className="w-3.5 h-3.5" />
                )}
                Logga in & hämta tunnlar
              </button>
            </div>
          </form>
        )}

        {accountState?.connected ? (
          <div className="space-y-3">
            {accountState.accounts.length > 0 && (
              <form onSubmit={handleCreateRemoteTunnel} className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={newTunnelName}
                  onChange={(e) => setNewTunnelName(e.target.value)}
                  placeholder="Skapa ny fjärrtunnel (t.ex. nordvard-hemma)"
                  className="flex-1 px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                />
                <button
                  type="submit"
                  disabled={creatingTunnel}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer disabled:opacity-60 whitespace-nowrap"
                >
                  {creatingTunnel ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Plus className="w-3.5 h-3.5" />
                  )}
                  Skapa fjärrtunnel
                </button>
              </form>
            )}

            {accountState.tunnels.length === 0 ? (
              <p className="text-xs text-slate-600">
                Inga tunnlar hittades ännu. Skapa din första fjärrtunnel direkt ovan utan att
                öppna terminalen.
              </p>
            ) : (
              <div className="divide-y divide-slate-200 bg-white border border-slate-200 rounded-md overflow-hidden">
                {accountState.tunnels.map((tun) => {
                  const isHealthy = tun.status === 'healthy';
                  const isSelecting = selectingTunnelId === tun.id;
                  const isEditing = editingTunnelId === tun.id;
                  const isDeleting = deletingTunnelId === tun.id;
                  return (
                    <div key={tun.id} className="divide-y divide-slate-100">
                      <div className="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span
                              className={`w-2 h-2 rounded-full shrink-0 ${
                                isHealthy ? 'bg-emerald-600' : 'bg-slate-300'
                              }`}
                            />
                            <span className="text-xs font-semibold text-slate-900 truncate">
                              {tun.name}
                            </span>
                            <span className="text-[11px] text-slate-500">
                              {isHealthy
                                ? `Healthy · ${tun.connections} ansl.`
                                : `${tun.status} (kräver cloudflared) · ${tun.connections} ansl.`}
                            </span>
                          </div>
                          <div className="text-[11px] font-mono text-slate-500 pl-4 truncate">
                            {tun.accountName} · {tun.id}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                          <button
                            type="button"
                            onClick={() => void handleOpenIngress(tun)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded cursor-pointer whitespace-nowrap"
                          >
                            <Globe className="w-3.5 h-3.5" />
                            Domän & port
                          </button>
                          <button
                            type="button"
                            disabled={isSelecting}
                            onClick={() => void handleSelectTunnel(tun)}
                            className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded cursor-pointer disabled:opacity-60 whitespace-nowrap"
                          >
                            {isSelecting ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Plug className="w-3.5 h-3.5" />
                            )}
                            Välj (:{safePort})
                          </button>
                          <button
                            type="button"
                            disabled={isDeleting}
                            onClick={() => void handleDeleteRemoteTunnel(tun)}
                            title="Ta bort tunnel"
                            className="p-1.5 text-slate-400 hover:text-red-600 rounded cursor-pointer disabled:opacity-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {isEditing && (
                        <div className="px-4 py-3 bg-slate-50/70 space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[11px] font-medium text-slate-700">
                              Fjärrstyr Public Hostname (ingen egen värdserver krävs)
                            </span>
                            <div className="inline-flex rounded border border-slate-300 bg-white overflow-hidden text-[11px]">
                              <button
                                type="button"
                                onClick={() => setIngressTargetMode('port')}
                                className={`px-2 py-0.5 cursor-pointer ${
                                  ingressTargetMode === 'port'
                                    ? 'bg-[#1D4ED8] text-white'
                                    : 'text-slate-600 hover:bg-slate-50'
                                }`}
                              >
                                Localhost-port
                              </button>
                              <button
                                type="button"
                                onClick={() => setIngressTargetMode('url')}
                                className={`px-2 py-0.5 cursor-pointer ${
                                  ingressTargetMode === 'url'
                                    ? 'bg-[#1D4ED8] text-white'
                                    : 'text-slate-600 hover:bg-slate-50'
                                }`}
                              >
                                Publik URL
                              </button>
                            </div>
                          </div>
                          {ingressRules.length > 0 && (
                            <div className="space-y-1">
                              {ingressRules.map((rule) => (
                                <div
                                  key={rule.hostname}
                                  className="text-[11px] font-mono text-slate-600 flex items-center gap-2"
                                >
                                  <span className="text-[#1D4ED8]">{rule.hostname}</span>
                                  <span>→</span>
                                  <span>{rule.service}</span>
                                </div>
                              ))}
                            </div>
                          )}
                          <div className="flex flex-col sm:flex-row gap-2">
                            <input
                              type="text"
                              value={ingressHostname}
                              onChange={(e) => setIngressHostname(e.target.value)}
                              placeholder="t.ex. app.dindoman.se"
                              className="flex-1 px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded focus:outline-none focus:border-[#1D4ED8]"
                            />
                            {ingressTargetMode === 'url' && (
                              <input
                                type="text"
                                value={ingressTargetUrl}
                                onChange={(e) => setIngressTargetUrl(e.target.value)}
                                placeholder="https://minsida.se"
                                className="flex-1 px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded focus:outline-none focus:border-[#1D4ED8]"
                              />
                            )}
                            <button
                              type="button"
                              disabled={savingIngress}
                              onClick={() => void handleSaveIngress(tun)}
                              className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded cursor-pointer disabled:opacity-60 whitespace-nowrap"
                            >
                              {savingIngress ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Check className="w-3 h-3" />
                              )}
                              {ingressTargetMode === 'url' ? 'Peka mot URL' : `Peka mot :${safePort}`}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <details className="text-xs text-slate-600">
            <summary className="cursor-pointer font-medium text-slate-500 hover:text-slate-800 select-none">
              Valfritt: standardkonto via .env (endast om du driftar egen server)
            </summary>
            <div className="mt-2.5 space-y-2.5">
              {accountState?.error && (
                <div className="text-red-700 bg-red-50 border border-red-200 rounded px-3 py-2">
                  {accountState.error}
                </div>
              )}
              <p>
                Du behöver ingen egen server för att logga in ovan med ditt eget konto. Driftar du
                däremot en egen instans kan du lägga in{' '}
                <code className="font-mono text-slate-900">CLOUDFLARE_API_TOKEN</code> i{' '}
                <code className="font-mono text-slate-900">.env</code>.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    void copyCmd('CLOUDFLARE_API_TOKEN=""\nCLOUDFLARE_ACCOUNT_ID=""', 'cf-env')
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded cursor-pointer"
                >
                  {copiedId === 'cf-env' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  Kopiera .env-mall
                </button>
              </div>
            </div>
          </details>
        )}
      </div>

      <form onSubmit={handleConnect} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
        <div className="md:col-span-7">
          <label className="block text-xs font-medium text-slate-700 mb-1">
            Cloudflare Tunneltoken
          </label>
          <div className="relative">
            <input
              type={showToken ? 'text' : 'password'}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder={
                status?.configured
                  ? `Sparad (${status.tokenHint}) — klistra in ny för att byta`
                  : 'eyJhIjoi... (hämta från Cloudflare Zero Trust → Tunnels)'
              }
              autoComplete="off"
              className="w-full px-3 py-2 pr-10 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
            />
            <button
              type="button"
              onClick={() => setShowToken((v) => !v)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
              title={showToken ? 'Dölj token' : 'Visa token'}
            >
              {showToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </div>

        <div className="md:col-span-2">
          <label className="block text-xs font-medium text-slate-700 mb-1">
            Localhost-port
          </label>
          <input
            type="number"
            min={1}
            max={65535}
            value={port}
            onChange={(e) => {
              setPort(e.target.value);
              onPortChange?.(e.target.value);
            }}
            placeholder="3000"
            className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
          />
        </div>

        <div className="md:col-span-3">
          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer disabled:opacity-60 whitespace-nowrap"
          >
            {submitting ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                Kopplar...
              </>
            ) : (
              <>
                <Plug className="w-3.5 h-3.5" />
                {status?.configured ? 'Uppdatera tunnel' : 'Koppla tunnel'}
              </>
            )}
          </button>
        </div>
      </form>

      {status?.lastError && (
        <div className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-md px-3.5 py-2.5">
          {status.lastError}
        </div>
      )}

      <details
        open={Boolean(status?.configured && !status?.running)}
        className="pt-2 border-t border-slate-100"
      >
        <summary className="cursor-pointer text-xs font-medium text-slate-700 hover:text-slate-900 select-none">
          Gör tunneln Online / Healthy i Cloudflare (startkommando för cloudflared)
        </summary>
        <div className="mt-4 space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-700">
                  Starta direkt med din token (localhost:{safePort})
                </span>
                <button
                  type="button"
                  onClick={() => void copyCmd(runCmd, 'cf-run')}
                  className="inline-flex items-center gap-1 text-xs text-[#1D4ED8] hover:underline cursor-pointer"
                >
                  {copiedId === 'cf-run' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  Kopiera
                </button>
              </div>
              <code className="block text-[11px] font-mono bg-slate-900 text-slate-100 rounded-md p-2.5 break-all">
                {runCmd}
              </code>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-slate-700">
                  Installera 24/7-tjänst (autostart efter omstart)
                </span>
                <button
                  type="button"
                  onClick={() => void copyCmd(serviceCmd, 'cf-svc')}
                  className="inline-flex items-center gap-1 text-xs text-[#1D4ED8] hover:underline cursor-pointer"
                >
                  {copiedId === 'cf-svc' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  Kopiera
                </button>
              </div>
              <code className="block text-[11px] font-mono bg-slate-900 text-slate-100 rounded-md p-2.5 break-all">
                {serviceCmd}
              </code>
            </div>
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-md px-3.5 py-2.5 text-xs text-slate-700">
            <strong>Kör cloudflared automatiskt 24/7 på Render / Docker / VPS:</strong> deploya
            med projektets färdiga <code className="font-mono">Dockerfile</code> (har{' '}
            <code className="font-mono">cloudflared</code> förinstallerat) och sätt miljövariabeln{' '}
            <code className="font-mono">CLOUDFLARE_TUNNEL_TOKEN</code> — då startas och hålls{' '}
            <code className="font-mono">cloudflared</code> igång automatiskt dygnet runt efter
            varje omstart och krasch.
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <a
              href={`/api/cloudflare-tunnel/script?os=linux&port=${safePort}`}
              download="start-cloudflare-tunnel.sh"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-md"
            >
              <Download className="w-3.5 h-3.5" />
              Ladda ner 24/7-skript (.sh)
            </a>
            <a
              href={`/api/cloudflare-tunnel/script?os=win&port=${safePort}`}
              download="start-cloudflare-tunnel.bat"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-md"
            >
              <Download className="w-3.5 h-3.5" />
              Ladda ner för Windows (.bat)
            </a>
          </div>
        </div>
      </details>

      {status?.recentLogs && status.recentLogs.length > 0 && (
        <div className="bg-slate-950 text-slate-200 rounded-lg p-3 font-mono text-[11px] max-h-36 overflow-y-auto space-y-1">
          {status.recentLogs.map((line, idx) => (
            <div key={idx} className="break-all">
              {line}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
