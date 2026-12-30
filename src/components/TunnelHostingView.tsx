import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  Database,
  ExternalLink,
  KeyRound,
  Lock,
  Maximize2,
  Minimize2,
  Monitor,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Server,
  Shield,
  Smartphone,
  Terminal,
  Trash2,
  Unlock,
} from 'lucide-react';
import type {
  HostedSite,
  Hosting247ServerInfo,
  MonitorTarget,
  TunnelRoute,
} from '../types';
import { ServerSqliteTab } from './ServerSqliteTab';
import { CloudflareTokenConnector } from './CloudflareTokenConnector';
import { ServiceStartCommands } from './ServiceStartCommands';
import { LocalhostHotelPanel } from './LocalhostHotelPanel';
import { SiteServicesConnector } from './SiteServicesConnector';

export type HostingSubTab = 'always-on' | 'tunnels' | 'localhost' | 'vpn' | 'server';

interface TunnelHostingViewProps {
  sites: HostedSite[];
  initialSubTab?: HostingSubTab;
  onNotify: (message: string) => void;
  userId?: string | null;
  isSignedIn: boolean;
  onSignIn: () => Promise<unknown>;
}

interface VpnCheckResult {
  ok: boolean;
  finalUrl: string;
  hostname: string;
  protocol: string;
  statusCode: number;
  contentType: string;
  latencyMs: number;
  sizeBytes: number;
  title: string;
}

interface VpnHistoryItem {
  url: string;
  title: string;
  visitedAt: string;
}

const VPN_HISTORY_KEY = 'nordvard_vpn_history_v1';

const QUICK_VPN_SITES = [
  { label: 'example.com', url: 'https://example.com' },
  { label: 'sv.wikipedia.org', url: 'https://sv.wikipedia.org' },
  { label: 'news.ycombinator.com', url: 'https://news.ycombinator.com' },
];

function formatUptimeDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}t ${m}m`;
  if (h > 0) return `${h}t ${m}m`;
  return `${m}m ${s % 60}s`;
}

function formatRelativeTime(iso: string | null): string {
  if (!iso) return 'Inte kontrollerad än';
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 10) return 'Nyss';
  if (diffSec < 60) return `${diffSec} s sedan`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} min sedan`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} t sedan`;
  return new Date(iso).toLocaleDateString('sv-SE');
}

function readVpnHistory(): VpnHistoryItem[] {
  try {
    const raw = window.localStorage.getItem(VPN_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 12) : [];
  } catch {
    return [];
  }
}

export function TunnelHostingView({
  sites,
  initialSubTab = 'always-on',
  onNotify,
  userId = null,
  isSignedIn,
  onSignIn,
}: TunnelHostingViewProps) {
  const [subTab, setSubTab] = useState<HostingSubTab>(initialSubTab);

  useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab]);

  // Shared backend state
  const [monitors, setMonitors] = useState<MonitorTarget[]>([]);
  const [tunnels, setTunnels] = useState<TunnelRoute[]>([]);
  const [serverInfo, setServerInfo] = useState<Hosting247ServerInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Monitor form state
  const [showAddMonitor, setShowAddMonitor] = useState(false);
  const [monitorMode, setMonitorMode] = useState<'url' | 'site'>('url');
  const [monitorName, setMonitorName] = useState('');
  const [monitorUrl, setMonitorUrl] = useState('');
  const [monitorSiteSlug, setMonitorSiteSlug] = useState('');
  const [monitorInterval, setMonitorInterval] = useState(5);
  const [monitorKeepAlive, setMonitorKeepAlive] = useState(true);
  const [monitorSubmitting, setMonitorSubmitting] = useState(false);
  const [monitorError, setMonitorError] = useState<string | null>(null);
  const [checkingMonitorId, setCheckingMonitorId] = useState<string | null>(null);

  // Tunnel form state
  const [showAddTunnel, setShowAddTunnel] = useState(false);
  const [tunnelName, setTunnelName] = useState('');
  const [tunnelSlug, setTunnelSlug] = useState('');
  const [tunnelTarget, setTunnelTarget] = useState('');
  const [tunnelDesc, setTunnelDesc] = useState('');
  const [tunnelPrivate, setTunnelPrivate] = useState(false);
  const [tunnelSubmitting, setTunnelSubmitting] = useState(false);
  const [tunnelError, setTunnelError] = useState<string | null>(null);
  const [localPort, setLocalPort] = useState('3000');

  // Website VPN state
  const [vpnInputUrl, setVpnInputUrl] = useState('https://example.com');
  const [vpnActiveUrl, setVpnActiveUrl] = useState<string | null>(null);
  const [vpnNoScript, setVpnNoScript] = useState(false);
  const [vpnViewport, setVpnViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [vpnFullscreen, setVpnFullscreen] = useState(false);
  const [vpnChecking, setVpnChecking] = useState(false);
  const [vpnError, setVpnError] = useState<string | null>(null);
  const [vpnCheck, setVpnCheck] = useState<VpnCheckResult | null>(null);
  const [vpnReloadKey, setVpnReloadKey] = useState(0);
  const [vpnNavStack, setVpnNavStack] = useState<string[]>([]);
  const [vpnNavIndex, setVpnNavIndex] = useState(-1);
  const [vpnHistory, setVpnHistory] = useState<VpnHistoryItem[]>(() =>
    typeof window !== 'undefined' ? readVpnHistory() : []
  );

  const appOrigin = useMemo(() => {
    if (typeof window !== 'undefined' && window.location.origin) {
      return window.location.origin;
    }
    return serverInfo?.appOrigin || '';
  }, [serverInfo]);

  const loadState = useCallback(async () => {
    try {
      const res = await fetch('/api/hosting247');
      if (!res.ok) return;
      const data = (await res.json()) as {
        monitors?: MonitorTarget[];
        tunnels?: TunnelRoute[];
        server?: Hosting247ServerInfo;
      };
      setMonitors(Array.isArray(data.monitors) ? data.monitors : []);
      setTunnels(Array.isArray(data.tunnels) ? data.tunnels : []);
      if (data.server) setServerInfo(data.server);
    } catch {
      // non-fatal background refresh
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadState();
    const timer = window.setInterval(() => {
      void loadState();
    }, 30_000);
    const onCloudRestored = () => {
      void loadState();
    };
    window.addEventListener('nordvard:cloud-restored', onCloudRestored);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('nordvard:cloud-restored', onCloudRestored);
    };
  }, [loadState]);

  const copyText = async (text: string, id: string, toastMsg = 'Kopierat till urklipp.') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      onNotify(toastMsg);
      window.setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1800);
    } catch {
      onNotify('Kunde inte kopiera automatiskt.');
    }
  };

  // Summary metrics
  const upCount = monitors.filter((m) => m.enabled && m.lastStatus === 'up').length;
  const activeTunnelsCount = tunnels.filter((t) => t.enabled).length;
  const totalTunnelRequests = tunnels.reduce((sum, t) => sum + (t.requestCount || 0), 0);

  // All user websites available for direct 24/7 activation
  const serverHostedSites = useMemo(() => sites, [sites]);

  const monitorBySiteSlug = useMemo(() => {
    const map = new Map<string, MonitorTarget>();
    for (const m of monitors) {
      if (m.siteSlug) map.set(m.siteSlug, m);
    }
    return map;
  }, [monitors]);

  const externalMonitors = useMemo(
    () => monitors.filter((m) => !m.siteSlug),
    [monitors]
  );

  const [togglingSiteSlug, setTogglingSiteSlug] = useState<string | null>(null);

  const handleToggleSite247 = async (site: HostedSite) => {
    const existing = monitorBySiteSlug.get(site.slug);
    setTogglingSiteSlug(site.slug);
    const updateOptOut = (slug: string, optedOut: boolean) => {
      try {
        const raw = window.localStorage.getItem('nordvard_247_optout_v1');
        const arr: string[] = raw ? JSON.parse(raw) : [];
        const set = new Set(Array.isArray(arr) ? arr : []);
        if (optedOut) set.add(slug);
        else set.delete(slug);
        window.localStorage.setItem('nordvard_247_optout_v1', JSON.stringify([...set]));
      } catch {
        // ignore
      }
    };
    try {
      if (existing) {
        const res = await fetch(`/api/monitors/${existing.id}`, { method: 'DELETE' });
        if (res.ok) {
          updateOptOut(site.slug, true);
          setMonitors((prev) => prev.filter((m) => m.id !== existing.id));
          window.dispatchEvent(new Event('nordvard:server-changed'));
          onNotify(`24/7 stängdes av för "${site.title}".`);
        }
      } else {
        updateOptOut(site.slug, false);
        const res = await fetch('/api/monitors', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: site.title,
            siteSlug: site.slug,
            intervalMinutes: 5,
            keepAlive: true,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Kunde inte aktivera 24/7.');
        setMonitors((prev) => [data.monitor, ...prev]);
        window.dispatchEvent(new Event('nordvard:server-changed'));
        onNotify(`24/7 aktiverades för "${site.title}".`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Kunde inte ändra 24/7-läge.');
    } finally {
      setTogglingSiteSlug(null);
    }
  };

  const handleUpdateMonitorInterval = async (monitor: MonitorTarget, intervalMinutes: number) => {
    const res = await fetch(`/api/monitors/${monitor.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ intervalMinutes }),
    });
    if (res.ok) {
      const data = await res.json();
      setMonitors((prev) => prev.map((m) => (m.id === monitor.id ? data.monitor : m)));
      window.dispatchEvent(new Event('nordvard:server-changed'));
      onNotify(`Intervall uppdaterat till var ${intervalMinutes}:e minut.`);
    }
  };

  // ── Monitor actions ───────────────────────────────────────────────────────
  const handleCreateMonitor = async (e: React.FormEvent) => {
    e.preventDefault();
    setMonitorError(null);
    setMonitorSubmitting(true);
    try {
      const payload =
        monitorMode === 'site'
          ? {
              name: monitorName.trim(),
              siteSlug: monitorSiteSlug || serverHostedSites[0]?.slug || '',
              intervalMinutes: monitorInterval,
              keepAlive: monitorKeepAlive,
            }
          : {
              name: monitorName.trim(),
              url: monitorUrl.trim(),
              intervalMinutes: monitorInterval,
              keepAlive: monitorKeepAlive,
            };

      const res = await fetch('/api/monitors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Kunde inte skapa 24/7-övervakning.');

      setMonitors((prev) => [data.monitor, ...prev]);
      setMonitorName('');
      setMonitorUrl('');
      setShowAddMonitor(false);
      window.dispatchEvent(new Event('nordvard:server-changed'));
      onNotify(`24/7-övervakning startad för "${data.monitor.name}".`);
    } catch (err) {
      setMonitorError(err instanceof Error ? err.message : 'Något gick fel.');
    } finally {
      setMonitorSubmitting(false);
    }
  };

  const handleCheckNow = async (id: string) => {
    setCheckingMonitorId(id);
    try {
      const res = await fetch(`/api/monitors/${id}/check`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Kontrollen misslyckades.');
      setMonitors((prev) => prev.map((m) => (m.id === id ? data.monitor : m)));
      onNotify(
        data.monitor.lastStatus === 'up'
          ? `${data.monitor.name} svarade OK (${data.monitor.lastLatencyMs} ms).`
          : `${data.monitor.name} är nere: ${data.monitor.lastError || 'fel'}`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Kunde inte testa adressen.');
    } finally {
      setCheckingMonitorId(null);
    }
  };

  const handleToggleMonitor = async (monitor: MonitorTarget) => {
    const res = await fetch(`/api/monitors/${monitor.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: !monitor.enabled }),
    });
    if (res.ok) {
      const data = await res.json();
      setMonitors((prev) => prev.map((m) => (m.id === monitor.id ? data.monitor : m)));
      window.dispatchEvent(new Event('nordvard:server-changed'));
      onNotify(data.monitor.enabled ? 'Övervakning återupptagen.' : 'Övervakning pausad.');
    }
  };

  const handleDeleteMonitor = async (id: string) => {
    const res = await fetch(`/api/monitors/${id}`, { method: 'DELETE' });
    if (res.ok) {
      setMonitors((prev) => prev.filter((m) => m.id !== id));
      window.dispatchEvent(new Event('nordvard:server-changed'));
      onNotify('24/7-övervakningen togs bort.');
    }
  };

  // ── Tunnel actions ────────────────────────────────────────────────────────
  const handleCreateTunnel = async (e: React.FormEvent) => {
    e.preventDefault();
    setTunnelError(null);
    setTunnelSubmitting(true);
    try {
      const res = await fetch('/api/tunnels', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: tunnelName.trim(),
          slug: tunnelSlug.trim(),
          targetUrl: tunnelTarget.trim(),
          description: tunnelDesc.trim(),
          isPrivate: tunnelPrivate,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Kunde inte skapa tunneln.');
      setTunnels((prev) => [data.tunnel, ...prev]);
      setTunnelName('');
      setTunnelSlug('');
      setTunnelTarget('');
      setTunnelDesc('');
      setTunnelPrivate(false);
      setShowAddTunnel(false);
      window.dispatchEvent(new Event('nordvard:server-changed'));
      onNotify(`Tunnel skapad på /t/${data.tunnel.slug}.`);
    } catch (err) {
      setTunnelError(err instanceof Error ? err.message : 'Något gick fel.');
    } finally {
      setTunnelSubmitting(false);
    }
  };

  const handleToggleTunnel = async (tunnel: TunnelRoute) => {
    const res = await fetch(`/api/tunnels/${tunnel.slug}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: !tunnel.enabled }),
    });
    if (res.ok) {
      const data = await res.json();
      setTunnels((prev) => prev.map((t) => (t.slug === tunnel.slug ? data.tunnel : t)));
      window.dispatchEvent(new Event('nordvard:server-changed'));
      onNotify(data.tunnel.enabled ? `Tunnel /t/${tunnel.slug} aktiverad.` : `Tunnel /t/${tunnel.slug} pausad.`);
    }
  };

  const handleRotateKey = async (tunnel: TunnelRoute) => {
    const res = await fetch(`/api/tunnels/${tunnel.slug}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rotateKey: true }),
    });
    if (res.ok) {
      const data = await res.json();
      setTunnels((prev) => prev.map((t) => (t.slug === tunnel.slug ? data.tunnel : t)));
      window.dispatchEvent(new Event('nordvard:server-changed'));
      onNotify('Ny åtkomstnyckel skapad för tunneln.');
    }
  };

  const handleDeleteTunnel = async (slug: string) => {
    const res = await fetch(`/api/tunnels/${slug}`, { method: 'DELETE' });
    if (res.ok) {
      setTunnels((prev) => prev.filter((t) => t.slug !== slug));
      window.dispatchEvent(new Event('nordvard:server-changed'));
      onNotify(`Tunneln /t/${slug} togs bort.`);
    }
  };

  // ── Website VPN actions ───────────────────────────────────────────────────
  const saveVpnHistory = (url: string, title: string) => {
    const entry: VpnHistoryItem = {
      url,
      title: title || url,
      visitedAt: new Date().toISOString(),
    };
    setVpnHistory((prev) => {
      const next = [entry, ...prev.filter((h) => h.url !== url)].slice(0, 12);
      try {
        window.localStorage.setItem(VPN_HISTORY_KEY, JSON.stringify(next));
      } catch {
        // non-fatal
      }
      return next;
    });
  };

  const openVpnUrl = async (rawUrl: string, pushHistory = true) => {
    const trimmed = rawUrl.trim();
    if (!trimmed) {
      setVpnError('Ange en publik webbadress (t.ex. https://example.com).');
      return;
    }
    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    setVpnError(null);
    setVpnChecking(true);
    setVpnInputUrl(normalized);
    // Load the sandboxed VPN iframe immediately in parallel with the lightweight status check
    setVpnActiveUrl(normalized);
    setVpnReloadKey((k) => k + 1);
    if (pushHistory) {
      setVpnNavStack((prev) => [...prev.slice(0, vpnNavIndex + 1), normalized]);
      setVpnNavIndex((prev) => prev + 1);
    }

    try {
      const res = await fetch('/api/vpn/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: normalized }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Kunde inte nå webbsidan via Website VPN.');
      }
      setVpnCheck(data as VpnCheckResult);
      setVpnInputUrl(data.finalUrl);
      saveVpnHistory(data.finalUrl, data.title);
    } catch (err) {
      setVpnCheck(null);
      setVpnError(err instanceof Error ? err.message : 'Anslutningen via Website VPN misslyckades.');
    } finally {
      setVpnChecking(false);
    }
  };

  const handleVpnSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void openVpnUrl(vpnInputUrl);
  };

  const handleVpnBack = () => {
    if (vpnNavIndex <= 0) return;
    const nextIdx = vpnNavIndex - 1;
    const targetUrl = vpnNavStack[nextIdx];
    setVpnNavIndex(nextIdx);
    void openVpnUrl(targetUrl, false);
  };

  const handleVpnForward = () => {
    if (vpnNavIndex >= vpnNavStack.length - 1) return;
    const nextIdx = vpnNavIndex + 1;
    const targetUrl = vpnNavStack[nextIdx];
    setVpnNavIndex(nextIdx);
    void openVpnUrl(targetUrl, false);
  };

  const clearVpnHistory = () => {
    setVpnHistory([]);
    try {
      window.localStorage.removeItem(VPN_HISTORY_KEY);
    } catch {
      // non-fatal
    }
    onNotify('VPN-historiken rensades.');
  };

  const currentVpnProxySrc = useMemo(() => {
    if (!vpnActiveUrl) return null;
    const qs = new URLSearchParams({ url: vpnActiveUrl });
    if (vpnNoScript) qs.set('noscript', '1');
    return `/api/vpn/fetch?${qs.toString()}`;
  }, [vpnActiveUrl, vpnNoScript]);

  const keepAliveYaml = useMemo(() => {
    const healthUrl = `${appOrigin}/api/health`;
    return `name: NordVard 24/7 Keep-Alive
on:
  schedule:
    - cron: '*/10 * * * *'
  workflow_dispatch:
jobs:
  ping:
    runs-on: ubuntu-latest
    steps:
      - run: curl -fsS "${healthUrl}"`;
  }, [appOrigin]);

  const envTemplate = `# Fyll bara i GEMINI_API_KEY om du vill använda AI-funktioner
# (Webbhotell, 24/7, Tunnelhotell & Website VPN fungerar utan AI)
GEMINI_API_KEY=""
APP_URL="${appOrigin}"
GITHUB_CLIENT_ID=""
GITHUB_CLIENT_SECRET=""`;

  const sanitizedPort = /^\d{2,5}$/.test(localPort.trim()) ? localPort.trim() : '3000';

  return (
    <div className="max-w-[1200px] mx-auto px-6 py-10 space-y-8">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-bold tracking-tight text-slate-900">
            24/7 Webbhotell, Tunnelhotell & Website VPN
          </h1>
          <p className="mt-2 text-[15px] text-slate-600 max-w-2xl">
            Håll dina sidor vakna dygnet runt med automatiska kontroller, exponera externa tjänster
            via stabila <span className="font-mono text-sm text-slate-800">/t/namn</span>-tunnlar
            och surfa privat genom serverns krypterade webbproxy.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadState()}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap shrink-0 cursor-pointer self-start md:self-auto"
        >
          <RefreshCw className="w-4 h-4" />
          Uppdatera
        </button>
      </div>

      {/* Live Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-6 py-5 border-y border-slate-200">
        <div>
          <div className="font-display text-2xl font-bold text-slate-900 tabular-nums">
            {serverInfo ? formatUptimeDuration(serverInfo.uptimeSec) : '–'}
          </div>
          <div className="mt-1 text-sm text-slate-600">Serverns drifttid</div>
        </div>
        <div>
          <div className="font-display text-2xl font-bold text-slate-900 tabular-nums">
            {upCount}/{monitors.length}
          </div>
          <div className="mt-1 text-sm text-slate-600">24/7-sidor online</div>
        </div>
        <div>
          <div className="font-display text-2xl font-bold text-slate-900 tabular-nums">
            {activeTunnelsCount}
          </div>
          <div className="mt-1 text-sm text-slate-600">
            Aktiva tunnlar ({totalTunnelRequests} anrop)
          </div>
        </div>
        <div>
          <div className="font-display text-2xl font-bold text-slate-900">
            Krypterad
          </div>
          <div className="mt-1 text-sm text-slate-600">Website VPN serverproxy</div>
        </div>
      </div>

      {/* Sub-navigation underline tabs */}
      <div className="flex items-center gap-7 border-b border-slate-200 overflow-x-auto">
        {(
          [
            { id: 'always-on', label: '24/7 Webbhotell', icon: Activity },
            { id: 'tunnels', label: 'Tunnelhotell', icon: Terminal },
            { id: 'localhost', label: 'Localhost-hotell', icon: Server },
            { id: 'vpn', label: 'Website VPN', icon: Shield },
            { id: 'server', label: 'Server & SQLite', icon: Database },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`inline-flex items-center gap-2 pb-3 text-sm font-medium border-b-2 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                active
                  ? 'text-slate-900 border-[#1D4ED8]'
                  : 'text-slate-600 border-transparent hover:text-slate-900 hover:border-slate-300'
              }`}
            >
              <Icon className="w-4 h-4" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* ── SUB-TAB 1: 24/7 Webbhotell ──────────────────────────────────────── */}
      {subTab === 'always-on' && (
        <div className="space-y-8">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-xl font-semibold text-slate-900">
                Automatisk 24/7-drift för alla sidor
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                Alla dina webbsidor aktiveras automatiskt för 24/7-drift och keep-alive — du behöver
                inte klicka på &quot;Hosta 24/7&quot; varje gång. Stäng bara av här om du vill pausa
                en enskild sida.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setMonitorError(null);
                setMonitorMode('url');
                setShowAddMonitor((v) => !v);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Övervaka extern adress
            </button>
          </div>

          {showAddMonitor && (
            <form
              onSubmit={handleCreateMonitor}
              className="bg-white border border-slate-200 rounded-xl p-6 space-y-5"
            >
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">
                    Namn
                  </label>
                  <input
                    type="text"
                    value={monitorName}
                    onChange={(e) => setMonitorName(e.target.value)}
                    placeholder="t.ex. Min Render-app"
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">
                    Publik webbadress
                  </label>
                  <input
                    type="text"
                    required
                    value={monitorUrl}
                    onChange={(e) => setMonitorUrl(e.target.value)}
                    placeholder="https://nordv-rd.onrender.com/api/health"
                    className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-6">
                <div className="flex items-center gap-2">
                  <label className="text-sm font-medium text-slate-700">Intervall:</label>
                  <select
                    value={monitorInterval}
                    onChange={(e) => setMonitorInterval(Number(e.target.value))}
                    className="px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                  >
                    <option value={1}>Varje minut</option>
                    <option value={5}>Var 5:e minut</option>
                    <option value={15}>Var 15:e minut</option>
                    <option value={60}>Varje timme</option>
                  </select>
                </div>

                <label className="inline-flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={monitorKeepAlive}
                    onChange={(e) => setMonitorKeepAlive(e.target.checked)}
                    className="accent-[#1D4ED8]"
                  />
                  Keep-alive (väcker vilande gratisservrar)
                </label>
              </div>

              {monitorError && (
                <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2">
                  {monitorError}
                </p>
              )}

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddMonitor(false)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 hover:text-slate-900 cursor-pointer"
                >
                  Avbryt
                </button>
                <button
                  type="submit"
                  disabled={monitorSubmitting}
                  className="px-4 py-2 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 rounded-md cursor-pointer"
                >
                  {monitorSubmitting ? 'Kontrollerar...' : 'Starta övervakning'}
                </button>
              </div>
            </form>
          )}

          {/* Direct 24/7 selector for existing NordVärd sites */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between gap-4">
              <span className="text-sm font-semibold text-slate-900">
                Dina hostade NordVärd-sidor
              </span>
              <span className="text-xs text-slate-500">
                Välj vilka som ska köras med 24/7-kontroll
              </span>
            </div>
            {!isSignedIn ? (
              <div className="p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <p className="text-sm text-slate-600">
                  Logga in med Google för att se dina webbsidor och välja vilka som ska köras med
                  24/7-övervakning.
                </p>
                <button
                  type="button"
                  onClick={() => void onSignIn().catch(() => {})}
                  className="px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Logga in med Google
                </button>
              </div>
            ) : serverHostedSites.length === 0 ? (
              <div className="p-6 text-sm text-slate-500">
                Inga serverhostade sidor hittades ännu. Publicera en sida via ”Skapa sida” så dyker
                den upp här så att du kan slå på 24/7.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {serverHostedSites.map((site) => {
                  const mon = monitorBySiteSlug.get(site.slug);
                  const isOn = Boolean(mon);
                  const isBusy = togglingSiteSlug === site.slug;
                  return (
                    <div
                      key={site.slug}
                      className="px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2.5">
                          <span
                            className={`w-2 h-2 rounded-full shrink-0 ${
                              isOn && mon?.lastStatus === 'up'
                                ? 'bg-emerald-600'
                                : isOn
                                  ? 'bg-amber-500'
                                  : 'bg-slate-300'
                            }`}
                          />
                          <span className="font-medium text-sm text-slate-900 truncate">
                            {site.title}
                          </span>
                          <a
                            href={`/s/${site.slug}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-mono text-xs text-slate-500 hover:text-[#1D4ED8] truncate"
                          >
                            /s/{site.slug}
                          </a>
                        </div>
                        {mon && (
                          <div className="mt-1 text-xs text-slate-500 flex flex-wrap items-center gap-x-3 gap-y-0.5 pl-4">
                            <span className="tabular-nums">
                              Drifttid {mon.uptimePercent.toFixed(1)}%
                            </span>
                            {mon.lastLatencyMs ? (
                              <span className="tabular-nums">{mon.lastLatencyMs} ms</span>
                            ) : null}
                            <span>Senast: {formatRelativeTime(mon.lastCheckedAt)}</span>
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-3 shrink-0 pl-4 sm:pl-0">
                        {mon && (
                          <select
                            aria-label={`Intervall för ${site.title}`}
                            value={mon.intervalMinutes}
                            onChange={(e) =>
                              void handleUpdateMonitorInterval(mon, Number(e.target.value))
                            }
                            className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                          >
                            <option value={1}>Var 1 min</option>
                            <option value={5}>Var 5 min</option>
                            <option value={15}>Var 15 min</option>
                            <option value={60}>Var 60 min</option>
                          </select>
                        )}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleToggleSite247(site)}
                          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border cursor-pointer disabled:opacity-50 ${
                            isOn
                              ? 'bg-[#1D4ED8] border-[#1D4ED8] text-white hover:bg-[#1E40AF]'
                              : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <Activity className="w-3.5 h-3.5" />
                          {isBusy ? 'Sparar...' : isOn ? '24/7 På' : 'Hosta 24/7'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {loading ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
              Läser in 24/7-historik...
            </div>
          ) : externalMonitors.length > 0 ? (
            <div className="space-y-4">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Externa övervakade adresser
              </h3>
              {externalMonitors.map((m) => {
                const statusColor = !m.enabled
                  ? 'bg-slate-300'
                  : m.lastStatus === 'up'
                    ? 'bg-emerald-600'
                    : m.lastStatus === 'down'
                      ? 'bg-red-600'
                      : 'bg-amber-500';
                const statusText = !m.enabled
                  ? 'Pausad'
                  : m.lastStatus === 'up'
                    ? 'Online'
                    : m.lastStatus === 'down'
                      ? 'Nere'
                      : 'Väntar';

                const recentBars = [...(m.checks || [])].reverse();
                return (
                  <article
                    key={m.id}
                    className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
                  >
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2.5">
                          <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${statusColor}`} />
                          <h3 className="font-display text-base font-semibold text-slate-900 truncate">
                            {m.name}
                          </h3>
                          <span className="text-xs font-medium text-slate-600">
                            {statusText}
                            {m.lastStatusCode ? ` · HTTP ${m.lastStatusCode}` : ''}
                          </span>
                        </div>
                        <div className="mt-1 text-xs font-mono text-slate-500 truncate">
                          {m.url}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-4 text-sm shrink-0">
                        <div className="text-right">
                          <div className="font-semibold text-slate-900 tabular-nums">
                            {m.uptimePercent.toFixed(1)}%
                          </div>
                          <div className="text-[11px] text-slate-500">Drifttid</div>
                        </div>
                        <div className="text-right">
                          <div className="font-semibold text-slate-900 tabular-nums">
                            {m.lastLatencyMs ? `${m.lastLatencyMs} ms` : '–'}
                          </div>
                          <div className="text-[11px] text-slate-500">Svarstid</div>
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => void handleCheckNow(m.id)}
                            disabled={checkingMonitorId === m.id}
                            title="Testa nu"
                            className="p-2 text-slate-600 hover:text-[#1D4ED8] hover:bg-slate-50 rounded-md cursor-pointer disabled:opacity-50"
                          >
                            <RotateCw
                              className={`w-4 h-4 ${checkingMonitorId === m.id ? 'animate-spin' : ''}`}
                            />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleToggleMonitor(m)}
                            title={m.enabled ? 'Pausa' : 'Starta'}
                            className="p-2 text-slate-600 hover:text-slate-900 hover:bg-slate-50 rounded-md cursor-pointer"
                          >
                            {m.enabled ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteMonitor(m.id)}
                            title="Ta bort"
                            className="p-2 text-slate-500 hover:text-red-700 hover:bg-red-50 rounded-md cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Real 48-check uptime micro-bars */}
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1 h-5">
                        {recentBars.length === 0 ? (
                          <span className="text-xs text-slate-400">
                            Väntar på första kontrollen...
                          </span>
                        ) : (
                          recentBars.map((check, i) => (
                            <span
                              key={`${check.timestamp}-${i}`}
                              title={`${new Date(check.timestamp).toLocaleTimeString('sv-SE')} · ${
                                check.ok ? `HTTP ${check.statusCode} · ${check.latencyMs} ms` : check.error || 'Fel'
                              }`}
                              className={`flex-1 max-w-[14px] h-full rounded-[2px] ${
                                check.ok ? 'bg-[#1D4ED8]' : 'bg-red-500'
                              }`}
                            />
                          ))
                        )}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                        <span>
                          Var {m.intervalMinutes}:e minut
                          {m.keepAlive ? ' · Keep-alive aktiv' : ''}
                          {m.lastError ? ` · Senaste fel: ${m.lastError}` : ''}
                        </span>
                        <span>Senast kontrollerad: {formatRelativeTime(m.lastCheckedAt)}</span>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : null}

          {/* Optional AI .env configuration template (read-only, no key inputs in UI) */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Valfri <span className="font-mono text-sm">.env</span>-mall (endast om du använder AI)
                </h3>
                <p className="mt-1 text-sm text-slate-600 max-w-2xl">
                  Webbhotell, 24/7-val, Tunnelhotell och Website VPN fungerar helt utan AI-nyckel.
                  Om du vill aktivera AI-byggaren eller AI-videostudion fyller du i{' '}
                  <span className="font-mono text-xs text-slate-800">GEMINI_API_KEY</span> i serverns
                  miljövariabler (Settings → Secrets eller Render → Environment).
                </p>
              </div>
              <button
                type="button"
                onClick={() => void copyText(envTemplate, 'env-tpl', '.env-mall kopierad.')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer shrink-0"
              >
                {copiedId === 'env-tpl' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                Kopiera .env-mall
              </button>
            </div>
            <pre className="bg-slate-900 text-slate-100 text-xs font-mono p-4 rounded-lg overflow-x-auto leading-relaxed">
              {envTemplate}
            </pre>
          </div>

          {/* External Keep-Alive Helper */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Håll NordVärd vaken 24/7 utifrån
                </h3>
                <p className="mt-1 text-sm text-slate-600 max-w-2xl">
                  Gratisservrar (som Render Free) kan somna efter 15 minuters inaktivitet. Peka
                  valfri cron-tjänst eller GitHub Actions mot{' '}
                  <span className="font-mono text-xs text-slate-800">/api/health</span> var 10:e minut.
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  void copyText(`${appOrigin}/api/health`, 'health-url', 'Hälsourl kopierad.')
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer shrink-0"
              >
                {copiedId === 'health-url' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                Kopiera /api/health
              </button>
            </div>
            <div className="relative">
              <pre className="bg-slate-900 text-slate-100 text-xs font-mono p-4 rounded-lg overflow-x-auto leading-relaxed">
                {keepAliveYaml}
              </pre>
              <button
                type="button"
                onClick={() => void copyText(keepAliveYaml, 'gha-yaml', 'GitHub Actions-fil kopierad.')}
                className="absolute top-2.5 right-2.5 inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium bg-slate-800 hover:bg-slate-700 text-slate-100 rounded cursor-pointer"
              >
                {copiedId === 'gha-yaml' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                Kopiera YAML
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── SUB-TAB 2: Tunnelhotell ─────────────────────────────────────────── */}
      {subTab === 'tunnels' && (
        <div className="space-y-8">
          <SiteServicesConnector
            sites={sites}
            appOrigin={appOrigin}
            onNotify={onNotify}
            onConnected={() => void loadState()}
          />

          <CloudflareTokenConnector
            onNotify={onNotify}
            onPortChange={(p) => setLocalPort(p)}
          />

          <ServiceStartCommands port={localPort} onNotify={onNotify} />

          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="font-display text-xl font-semibold text-slate-900">
                Reverse-proxy tunnlar under <span className="font-mono text-lg">/t/namn</span>
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                Koppla vilken publik server, Cloudflare Tunnel, ngrok-adress eller Render-app som
                helst till en fast och delbar NordVärd-tunneladress.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setTunnelError(null);
                setShowAddTunnel((v) => !v);
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Skapa tunnel
            </button>
          </div>

          {showAddTunnel && (
            <form
              onSubmit={handleCreateTunnel}
              className="bg-white border border-slate-200 rounded-xl p-6 space-y-5"
            >
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">
                    Tunnelnamn
                  </label>
                  <input
                    type="text"
                    required
                    value={tunnelName}
                    onChange={(e) => setTunnelName(e.target.value)}
                    placeholder="t.ex. Min API-server"
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-slate-700 mb-1.5">
                    Tunneladress (<span className="font-mono">/t/...</span>)
                  </label>
                  <input
                    type="text"
                    value={tunnelSlug}
                    onChange={(e) => setTunnelSlug(e.target.value)}
                    placeholder="min-api-server"
                    className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">
                  Mål-URL (din NordVärd-sida <span className="font-mono">/s/namn</span> eller publik URL)
                </label>
                <input
                  type="text"
                  required
                  value={tunnelTarget}
                  onChange={(e) => setTunnelTarget(e.target.value)}
                  placeholder="/s/ditt-namn eller https://ditt-projekt.trycloudflare.com"
                  className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">
                  Kort beskrivning (valfri)
                </label>
                <input
                  type="text"
                  value={tunnelDesc}
                  onChange={(e) => setTunnelDesc(e.target.value)}
                  placeholder="Backend-proxy för testmiljö"
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>

              <label className="inline-flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={tunnelPrivate}
                  onChange={(e) => setTunnelPrivate(e.target.checked)}
                  className="accent-[#1D4ED8]"
                />
                Privat tunnel (kräv hemlig åtkomstnyckel via <span className="font-mono">?key=</span>)
              </label>

              {tunnelError && (
                <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2">
                  {tunnelError}
                </p>
              )}

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddTunnel(false)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 hover:text-slate-900 cursor-pointer"
                >
                  Avbryt
                </button>
                <button
                  type="submit"
                  disabled={tunnelSubmitting}
                  className="px-4 py-2 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 rounded-md cursor-pointer"
                >
                  {tunnelSubmitting ? 'Skapar...' : 'Skapa tunnel'}
                </button>
              </div>
            </form>
          )}

          {tunnels.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
              <p className="font-display text-lg font-semibold text-slate-900">
                Inga tunnlar skapade ännu
              </p>
              <p className="mt-1.5 text-sm text-slate-600 max-w-md mx-auto">
                Skapa din första tunnel för att vidarebefordra trafik säkert via{' '}
                <span className="font-mono text-slate-800">/t/ditt-namn</span>. Cookies och
                inloggningsuppgifter rensas alltid mellan dig och målservern.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {tunnels.map((t) => {
                const publicPath = t.isPrivate && t.accessKey
                  ? `/t/${t.slug}?key=${t.accessKey}`
                  : `/t/${t.slug}`;
                const fullUrl = `${appOrigin}${publicPath}`;
                return (
                  <article
                    key={t.slug}
                    className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col gap-4"
                  >
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2.5 flex-wrap">
                          <span
                            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                              t.enabled ? 'bg-emerald-600' : 'bg-slate-300'
                            }`}
                          />
                          <h3 className="font-display text-base font-semibold text-slate-900">
                            {t.name}
                          </h3>
                          {t.isPrivate ? (
                            <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-700">
                              <Lock className="w-3.5 h-3.5 text-[#1D4ED8]" />
                              Privat
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-xs text-slate-500">
                              <Unlock className="w-3.5 h-3.5" />
                              Publik
                            </span>
                          )}
                        </div>
                        <div className="mt-1.5 text-xs font-mono text-slate-600 flex flex-wrap items-center gap-x-2 gap-y-1">
                          <a
                            href={publicPath}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[#1D4ED8] hover:underline inline-flex items-center gap-1"
                          >
                            /t/{t.slug}
                            <ExternalLink className="w-3 h-3" />
                          </a>
                          <span className="text-slate-400">→</span>
                          <span className="truncate max-w-[380px] text-slate-500">
                            {t.siteSlug ? `/s/${t.siteSlug} (hostad här)` : t.targetUrl}
                          </span>
                        </div>
                        {t.description && (
                          <p className="mt-1.5 text-xs text-slate-600">{t.description}</p>
                        )}
                      </div>

                      <div className="flex items-center gap-4 shrink-0">
                        <div className="text-right text-sm">
                          <div className="font-semibold text-slate-900 tabular-nums">
                            {t.requestCount}
                          </div>
                          <div className="text-[11px] text-slate-500">Anrop</div>
                        </div>
                        <div className="text-right text-sm">
                          <div className="font-semibold text-slate-900 tabular-nums">
                            {t.lastLatencyMs ? `${t.lastLatencyMs} ms` : '–'}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {t.lastStatusCode ? `HTTP ${t.lastStatusCode}` : 'Ingen trafik'}
                          </div>
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => void copyText(fullUrl, `tun-${t.slug}`, 'Tunneladress kopierad.')}
                            title="Kopiera tunnel-URL"
                            className="p-2 text-slate-600 hover:text-[#1D4ED8] hover:bg-slate-50 rounded-md cursor-pointer"
                          >
                            {copiedId === `tun-${t.slug}` ? (
                              <Check className="w-4 h-4" />
                            ) : (
                              <Copy className="w-4 h-4" />
                            )}
                          </button>
                          {t.isPrivate && (
                            <button
                              type="button"
                              onClick={() => void handleRotateKey(t)}
                              title="Rotera hemlig nyckel"
                              className="p-2 text-slate-600 hover:text-slate-900 hover:bg-slate-50 rounded-md cursor-pointer"
                            >
                              <KeyRound className="w-4 h-4" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleToggleTunnel(t)}
                            title={t.enabled ? 'Pausa tunnel' : 'Starta tunnel'}
                            className="p-2 text-slate-600 hover:text-slate-900 hover:bg-slate-50 rounded-md cursor-pointer"
                          >
                            {t.enabled ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteTunnel(t.slug)}
                            title="Ta bort tunnel"
                            className="p-2 text-slate-500 hover:text-red-700 hover:bg-red-50 rounded-md cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    </div>

                    {t.lastError && (
                      <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-1.5">
                        Senaste fel: {t.lastError}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}

          {/* Localhost Bridge CLI Commands */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Exponera din lokala dator (localhost) till Tunnelhotellet
                </h3>
                <p className="mt-1 text-sm text-slate-600">
                  Starta en utgående tunnel från din dator och klistra in den publika länken du får
                  ovan så får den en fast <span className="font-mono text-xs">/t/namn</span>-adress.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <label className="text-xs font-medium text-slate-600">Lokal port:</label>
                <input
                  type="text"
                  value={localPort}
                  onChange={(e) => setLocalPort(e.target.value)}
                  className="w-20 px-2.5 py-1.5 text-sm font-mono border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {[
                {
                  id: 'cf',
                  title: 'Cloudflare Quick Tunnel',
                  cmd: `cloudflared tunnel --url http://localhost:${sanitizedPort}`,
                  note: 'Gratis, inget konto krävs',
                },
                {
                  id: 'ssh',
                  title: 'SSH localhost.run',
                  cmd: `ssh -R 80:localhost:${sanitizedPort} nokey@localhost.run`,
                  note: 'Ingen installation (inbyggd SSH)',
                },
                {
                  id: 'ngrok',
                  title: 'ngrok HTTP Tunnel',
                  cmd: `ngrok http ${sanitizedPort}`,
                  note: 'Populär för webhooks och API:er',
                },
              ].map((item) => (
                <div
                  key={item.id}
                  className="border border-slate-200 rounded-lg p-4 flex flex-col justify-between gap-3 bg-[#F8F9FA]"
                >
                  <div>
                    <div className="text-sm font-semibold text-slate-900">{item.title}</div>
                    <div className="text-xs text-slate-500 mt-0.5">{item.note}</div>
                    <code className="block mt-3 text-[11px] font-mono bg-slate-900 text-slate-100 rounded p-2.5 break-all">
                      {item.cmd}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyText(item.cmd, `cli-${item.id}`, 'Kommando kopierat.')}
                    className="inline-flex items-center justify-center gap-1.5 w-full py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer"
                  >
                    {copiedId === `cli-${item.id}` ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    Kopiera kommando
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ── SUB-TAB 3: Website VPN ──────────────────────────────────────────── */}
      {subTab === 'vpn' && (
        <div className={vpnFullscreen ? 'fixed inset-0 z-50 bg-[#F8F9FA] p-4 flex flex-col gap-3' : 'space-y-6'}>
          {/* Address bar & privacy controls */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Shield className="w-5 h-5 text-[#1D4ED8] shrink-0" />
                <div>
                  <h2 className="font-display text-lg font-semibold text-slate-900">
                    Website VPN — Privat serverproxy
                  </h2>
                  <p className="text-xs text-slate-600">
                    Din IP-adress döljs, cookies rensas och Referer-headers tas bort innan sidan når dig.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 text-xs text-slate-600">
                <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={vpnNoScript}
                    onChange={(e) => {
                      setVpnNoScript(e.target.checked);
                      setVpnReloadKey((k) => k + 1);
                    }}
                    className="accent-[#1D4ED8]"
                  />
                  Blockera scripts (strikt läge)
                </label>
              </div>
            </div>

            <form onSubmit={handleVpnSubmit} className="flex flex-wrap sm:flex-nowrap items-center gap-2">
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={handleVpnBack}
                  disabled={vpnNavIndex <= 0}
                  title="Tillbaka"
                  className="p-2 text-slate-600 hover:bg-slate-100 rounded-md disabled:opacity-35 cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={handleVpnForward}
                  disabled={vpnNavIndex >= vpnNavStack.length - 1}
                  title="Framåt"
                  className="p-2 text-slate-600 hover:bg-slate-100 rounded-md disabled:opacity-35 cursor-pointer"
                >
                  <ArrowRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setVpnReloadKey((k) => k + 1)}
                  disabled={!vpnActiveUrl}
                  title="Ladda om"
                  className="p-2 text-slate-600 hover:bg-slate-100 rounded-md disabled:opacity-35 cursor-pointer"
                >
                  <RotateCw className="w-4 h-4" />
                </button>
              </div>

              <input
                type="text"
                value={vpnInputUrl}
                onChange={(e) => setVpnInputUrl(e.target.value)}
                placeholder="https://example.com"
                className="flex-1 min-w-[200px] px-3.5 py-2 text-sm font-mono bg-[#F8F9FA] border border-slate-300 focus:border-[#1D4ED8] focus:bg-white rounded-md focus:outline-none"
              />

              <button
                type="submit"
                disabled={vpnChecking}
                className="px-4 py-2 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 rounded-md whitespace-nowrap shrink-0 cursor-pointer"
              >
                {vpnChecking ? 'Ansluter...' : 'Surfa via VPN'}
              </button>
            </form>

            {/* Quick links + viewport controls */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <span className="text-slate-500">Snabbtest:</span>
                {QUICK_VPN_SITES.map((s) => (
                  <button
                    key={s.url}
                    type="button"
                    onClick={() => void openVpnUrl(s.url)}
                    className="font-mono text-slate-700 hover:text-[#1D4ED8] cursor-pointer underline-offset-4 hover:underline"
                  >
                    {s.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setVpnViewport('desktop')}
                  title="Datorvy"
                  className={`p-1.5 rounded cursor-pointer ${
                    vpnViewport === 'desktop' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  <Monitor className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setVpnViewport('mobile')}
                  title="Mobilvy"
                  className={`p-1.5 rounded cursor-pointer ${
                    vpnViewport === 'mobile' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  <Smartphone className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setVpnFullscreen((v) => !v)}
                  title={vpnFullscreen ? 'Avsluta helskärm' : 'Helskärm'}
                  className="p-1.5 rounded text-slate-600 hover:bg-slate-100 cursor-pointer"
                >
                  {vpnFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
                </button>
                {currentVpnProxySrc && (
                  <a
                    href={currentVpnProxySrc}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Öppna proxysidan i ny flik"
                    className="p-1.5 rounded text-slate-600 hover:bg-slate-100"
                  >
                    <ExternalLink className="w-4 h-4" />
                  </a>
                )}
              </div>
            </div>

            {vpnError && (
              <div className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2">
                {vpnError}
              </div>
            )}

            {vpnCheck && (
              <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-slate-600 pt-2 border-t border-slate-100">
                <span>
                  Status: <strong className="text-slate-900">HTTP {vpnCheck.statusCode}</strong>
                </span>
                <span>
                  Protokoll: <strong className="text-slate-900">{vpnCheck.protocol}</strong>
                </span>
                <span>
                  Svarstid: <strong className="text-slate-900 tabular-nums">{vpnCheck.latencyMs} ms</strong>
                </span>
                <span>
                  Storlek:{' '}
                  <strong className="text-slate-900 tabular-nums">
                    {(vpnCheck.sizeBytes / 1024).toFixed(1)} KB
                  </strong>
                </span>
                <span className="text-emerald-700 font-medium">
                  IP dold · Cookies rensade · Referer borttagen
                </span>
              </div>
            )}
          </div>

          {/* Sandboxed VPN Browser Viewport */}
          <div
            className={`bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col ${
              vpnFullscreen ? 'flex-1 min-h-0' : 'h-[620px]'
            }`}
          >
            {!currentVpnProxySrc ? (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
                <Shield className="w-8 h-8 text-[#1D4ED8] mb-3" />
                <h3 className="font-display text-lg font-semibold text-slate-900">
                  Redo för privat surfning via serverproxy
                </h3>
                <p className="mt-1.5 text-sm text-slate-600 max-w-md">
                  Skriv in en publik webbadress ovan så hämtar NordVärd sidan åt dig i en säker
                  sandlådemiljö utan att skicka vidare din IP-adress eller dina cookies.
                </p>
                <p className="mt-4 text-xs text-slate-500 max-w-md">
                  Obs: Detta är en webbaserad proxy-VPN för webbsidor, inte en systemomfattande
                  OS-tunnel (WireGuard/OpenVPN).
                </p>
              </div>
            ) : (
              <div className="flex-1 bg-slate-100 flex justify-center overflow-hidden">
                <iframe
                  key={`${currentVpnProxySrc}-${vpnReloadKey}`}
                  src={currentVpnProxySrc}
                  title="NordVärd Website VPN"
                  referrerPolicy="no-referrer"
                  sandbox={
                    vpnNoScript
                      ? 'allow-forms allow-popups allow-popups-to-escape-sandbox'
                      : 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox'
                  }
                  className={`bg-white h-full border-0 transition-all duration-200 ${
                    vpnViewport === 'mobile'
                      ? 'w-[390px] max-w-full shadow-lg border-x border-slate-300'
                      : 'w-full'
                  }`}
                />
              </div>
            )}
          </div>

          {/* Local VPN History */}
          {!vpnFullscreen && vpnHistory.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <div className="flex items-center justify-between gap-4 mb-3">
                <h3 className="font-display text-sm font-semibold text-slate-900">
                  Senaste VPN-anslutningar (sparas bara i din webbläsare)
                </h3>
                <button
                  type="button"
                  onClick={clearVpnHistory}
                  className="text-xs text-slate-500 hover:text-red-700 cursor-pointer"
                >
                  Rensa historik
                </button>
              </div>
              <div className="divide-y divide-slate-100">
                {vpnHistory.map((item) => (
                  <button
                    key={item.url}
                    type="button"
                    onClick={() => void openVpnUrl(item.url)}
                    className="w-full py-2 flex items-center justify-between gap-4 text-left hover:bg-slate-50 px-2 -mx-2 rounded cursor-pointer"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-slate-900 truncate">
                        {item.title}
                      </div>
                      <div className="text-xs font-mono text-slate-500 truncate">{item.url}</div>
                    </div>
                    <span className="text-xs text-slate-400 shrink-0">
                      {formatRelativeTime(item.visitedAt)}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
      {/* ── SUB-TAB 3b: Localhost-hotell ────────────────────────────────────── */}
      {subTab === 'localhost' && (
        <LocalhostHotelPanel appOrigin={appOrigin} onNotify={onNotify} />
      )}
      {/* ── SUB-TAB 4: Server & SQLite ──────────────────────────────────────── */}
      {subTab === 'server' && (
        <ServerSqliteTab
          serverInfo={serverInfo}
          onNotify={onNotify}
          onRefreshServer={() => void loadState()}
          userId={userId}
          isSignedIn={isSignedIn}
          onSignIn={onSignIn}
        />
      )}
    </div>
  );
}
