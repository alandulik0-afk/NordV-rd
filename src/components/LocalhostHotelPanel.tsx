import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  Plus,
  RefreshCw,
  Server,
  Trash2,
} from 'lucide-react';

interface LocalhostRoom {
  slug: string;
  name: string;
  description: string;
  port: number;
  tokenHint: string;
  tokenRevoked: boolean;
  online: boolean;
  activePollers: number;
  createdAt: string;
  updatedAt: string;
  lastSeenAt: string | null;
  lastStatusCode: number | null;
  lastLatencyMs: number | null;
  requestsHandled: number;
  tunnelSlug: string | null;
  monitorId: string | null;
  cloudflareLinked: boolean;
  cloudflarePort: number | null;
}

interface CfTunnelQuickStatus {
  configured: boolean;
  running: boolean;
  tokenHint: string | null;
  port: number;
}

interface LocalhostHotelPanelProps {
  appOrigin: string;
  onNotify: (message: string) => void;
}

function slugifyRoom(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function formatLastSeen(iso: string | null): string {
  if (!iso) return 'Aldrig ansluten';
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 10) return 'Nyss';
  if (diffSec < 60) return `${diffSec} s sedan`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} min sedan`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} t sedan`;
  return new Date(iso).toLocaleDateString('sv-SE');
}

export function LocalhostHotelPanel({ appOrigin, onNotify }: LocalhostHotelPanelProps) {
  const [rooms, setRooms] = useState<LocalhostRoom[]>([]);
  const [loading, setLoading] = useState(true);
  const [showCreate, setShowCreate] = useState(false);

  // Create form state
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [port, setPort] = useState('3000');
  const [description, setDescription] = useState('');
  const [createEnable247, setCreateEnable247] = useState(true);
  const [createWithTunnel, setCreateWithTunnel] = useState(true);
  const [createCfToken, setCreateCfToken] = useState('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Cloudflare tunnel status (for reuse option)
  const [cfStatus, setCfStatus] = useState<CfTunnelQuickStatus | null>(null);

  // Per-room linking panel state
  const [linkingSlug, setLinkingSlug] = useState<string | null>(null);
  const [linkEnable247, setLinkEnable247] = useState(true);
  const [linkCreateTunnel, setLinkCreateTunnel] = useState(true);
  const [linkTunnelSlug, setLinkTunnelSlug] = useState('');
  const [linkCloudflare, setLinkCloudflare] = useState(false);
  const [linkCfToken, setLinkCfToken] = useState('');
  const [linkSaving, setLinkSaving] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);

  // Newly created/rotated token (shown once!)
  const [revealed, setRevealed] = useState<{ slug: string; port: number; token: string } | null>(
    null
  );
  const [expandedSlug, setExpandedSlug] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [confirmDeleteSlug, setConfirmDeleteSlug] = useState<string | null>(null);
  const [testingSlug, setTestingSlug] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; text: string }>>({});

  const loadRooms = useCallback(async () => {
    try {
      const [roomsRes, cfRes] = await Promise.all([
        fetch('/api/localhost-hotel/rooms'),
        fetch('/api/cloudflare-tunnel/status'),
      ]);
      if (roomsRes.ok) {
        const data = (await roomsRes.json()) as { rooms?: LocalhostRoom[] };
        setRooms(Array.isArray(data.rooms) ? data.rooms : []);
      }
      if (cfRes.ok) {
        const cfData = (await cfRes.json()) as CfTunnelQuickStatus;
        setCfStatus(cfData);
      }
    } catch {
      // non-fatal
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRooms();
    const timer = setInterval(() => void loadRooms(), 8000);
    const onCloudRestored = () => void loadRooms();
    window.addEventListener('nordvard:cloud-restored', onCloudRestored);
    return () => {
      clearInterval(timer);
      window.removeEventListener('nordvard:cloud-restored', onCloudRestored);
    };
  }, [loadRooms]);

  const copyText = async (text: string, key: string, notice?: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 2000);
      if (notice) onNotify(notice);
    } catch {
      onNotify('Kunde inte kopiera automatiskt — markera och kopiera texten manuellt.');
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleanName = name.trim();
    const cleanSlug = slugifyRoom(slug || cleanName);
    const numPort = Number(port);
    if (!cleanName) {
      setError('Ange ett namn för ditt localhost-rum.');
      return;
    }
    if (cleanSlug.length < 2) {
      setError('Adressen behöver minst 2 tecken (a–z, 0–9, bindestreck).');
      return;
    }
    if (!Number.isInteger(numPort) || numPort < 1 || numPort > 65535) {
      setError('Ange en giltig port mellan 1 och 65535.');
      return;
    }

    setCreating(true);
    try {
      const res = await fetch('/api/localhost-hotel/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: cleanName,
          slug: cleanSlug,
          port: numPort,
          description: description.trim(),
          enable247: createEnable247,
          createTunnel: createWithTunnel,
          ...(createCfToken.trim()
            ? { cloudflareToken: createCfToken.trim(), linkCloudflare: true }
            : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Kunde inte skapa localhost-rummet.');
      }
      setRevealed({
        slug: data.room.slug,
        port: data.room.port,
        token: data.token,
      });
      setExpandedSlug(data.room.slug);
      setName('');
      setSlug('');
      setSlugTouched(false);
      setDescription('');
      setCreateCfToken('');
      setShowCreate(false);
      await loadRooms();
      window.dispatchEvent(new Event('nordvard:server-changed'));
      const linkedInfo =
        Array.isArray(data.linked) && data.linked.length > 0
          ? ` (${data.linked.join(' · ')})`
          : '';
      onNotify(`Skapade /l/${data.room.slug} för localhost:${data.room.port}${linkedInfo}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Något gick fel.');
    } finally {
      setCreating(false);
    }
  };

  const openLinkPanel = (room: LocalhostRoom) => {
    if (linkingSlug === room.slug) {
      setLinkingSlug(null);
      return;
    }
    setLinkError(null);
    setLinkEnable247(true);
    setLinkCreateTunnel(true);
    setLinkTunnelSlug(room.tunnelSlug || room.slug);
    setLinkCloudflare(room.cloudflareLinked || Boolean(cfStatus?.configured));
    setLinkCfToken('');
    setLinkingSlug(room.slug);
  };

  const handleSaveLinks = async (room: LocalhostRoom) => {
    setLinkError(null);
    setLinkSaving(true);
    try {
      const res = await fetch(`/api/localhost-hotel/rooms/${encodeURIComponent(room.slug)}/link`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          port: room.port,
          enable247: linkEnable247,
          createTunnel: linkCreateTunnel,
          tunnelSlug: linkTunnelSlug.trim() || room.slug,
          linkCloudflare: linkCloudflare || Boolean(linkCfToken.trim()),
          ...(linkCfToken.trim() ? { cloudflareToken: linkCfToken.trim() } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Kunde inte koppla tjänsterna.');
      setLinkingSlug(null);
      setLinkCfToken('');
      await loadRooms();
      window.dispatchEvent(new Event('nordvard:server-changed'));
      onNotify(data.message || `Kopplingar sparade för /l/${room.slug}.`);
    } catch (err) {
      setLinkError(err instanceof Error ? err.message : 'Kunde inte spara kopplingar.');
    } finally {
      setLinkSaving(false);
    }
  };

  const handleRotate = async (room: LocalhostRoom) => {
    try {
      const res = await fetch(`/api/localhost-hotel/rooms/${encodeURIComponent(room.slug)}/rotate`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Kunde inte skapa ny nyckel.');
      setRevealed({
        slug: data.room.slug,
        port: data.room.port,
        token: data.token,
      });
      setExpandedSlug(data.room.slug);
      await loadRooms();
      window.dispatchEvent(new Event('nordvard:server-changed'));
      onNotify(`Ny nyckel skapad för /l/${room.slug}.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Kunde inte rotera nyckeln.');
    }
  };

  const handleRevoke = async (room: LocalhostRoom) => {
    try {
      const res = await fetch(`/api/localhost-hotel/rooms/${encodeURIComponent(room.slug)}/revoke`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Kunde inte återkalla nyckeln.');
      if (revealed?.slug === room.slug) setRevealed(null);
      await loadRooms();
      window.dispatchEvent(new Event('nordvard:server-changed'));
      onNotify(`Token återkallad för /l/${room.slug}. Ingen agent kan ansluta förrän du skapar en ny nyckel.`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Kunde inte återkalla nyckeln.');
    }
  };

  const handleDelete = async (room: LocalhostRoom) => {
    try {
      const res = await fetch(`/api/localhost-hotel/rooms/${encodeURIComponent(room.slug)}`, {
        method: 'DELETE',
      });
      if (!res.ok) return;
      if (revealed?.slug === room.slug) setRevealed(null);
      setConfirmDeleteSlug(null);
      await loadRooms();
      window.dispatchEvent(new Event('nordvard:server-changed'));
      onNotify(`Tog bort localhost-rummet /l/${room.slug}.`);
    } catch {
      onNotify('Kunde inte ta bort rummet just nu.');
    }
  };

  const handleTest = async (room: LocalhostRoom) => {
    setTestingSlug(room.slug);
    const start = performance.now();
    try {
      const res = await fetch(`/l/${encodeURIComponent(room.slug)}`, {
        headers: { Accept: 'application/json' },
      });
      const ms = Math.round(performance.now() - start);
      if (res.ok) {
        setTestResults((prev) => ({
          ...prev,
          [room.slug]: { ok: true, text: `HTTP ${res.status} · ${ms} ms` },
        }));
      } else {
        setTestResults((prev) => ({
          ...prev,
          [room.slug]: {
            ok: false,
            text:
              res.status === 503
                ? 'Offline — starta agenten på din dator'
                : `HTTP ${res.status} · ${ms} ms`,
          },
        }));
      }
      await loadRooms();
    } catch {
      setTestResults((prev) => ({
        ...prev,
        [room.slug]: { ok: false, text: 'Nätverksfel vid kontroll' },
      }));
    } finally {
      setTestingSlug(null);
    }
  };

  const buildCmdOneLiner = (roomSlug: string, roomPort: number, tokenValue?: string) => {
    const tokenPart = tokenValue || 'DIN_NYCKEL';
    const origin = (appOrigin || 'http://localhost:3000').replace(/\/+$/, '');
    const agentUrl = `${origin}/api/localhost-hotel/rooms/${encodeURIComponent(roomSlug)}/agent.mjs`;
    return `curl -fsSL "${agentUrl}" -o "%TEMP%\\nordvard-relay-${roomSlug}.mjs" && set "NORDVARD_TOKEN=${tokenPart}" && set "NORDVARD_URL=${origin}" && set "LOCAL_PORT=${roomPort}" && node "%TEMP%\\nordvard-relay-${roomSlug}.mjs"`;
  };

  const buildPowerShellCmd = (roomSlug: string, roomPort: number, tokenValue?: string) => {
    const tokenPart = tokenValue || 'DIN_NYCKEL';
    const origin = (appOrigin || 'http://localhost:3000').replace(/\/+$/, '');
    const agentUrl = `${origin}/api/localhost-hotel/rooms/${encodeURIComponent(roomSlug)}/agent.mjs`;
    return `irm "${agentUrl}" -OutFile "$env:TEMP\\nordvard-relay-${roomSlug}.mjs"; $env:NORDVARD_TOKEN="${tokenPart}"; $env:NORDVARD_URL="${origin}"; $env:LOCAL_PORT="${roomPort}"; node "$env:TEMP\\nordvard-relay-${roomSlug}.mjs"`;
  };

  const buildShellCmd = (roomSlug: string, roomPort: number, tokenValue?: string) => {
    const tokenPart = tokenValue || 'DIN_NYCKEL';
    const origin = (appOrigin || 'http://localhost:3000').replace(/\/+$/, '');
    const agentUrl = `${origin}/api/localhost-hotel/rooms/${encodeURIComponent(roomSlug)}/agent.mjs`;
    return `curl -fsSL "${agentUrl}" -o /tmp/nordvard-relay-${roomSlug}.mjs && NORDVARD_TOKEN="${tokenPart}" NORDVARD_URL="${origin}" LOCAL_PORT=${roomPort} node /tmp/nordvard-relay-${roomSlug}.mjs`;
  };

  const onlineCount = rooms.filter((r) => r.online).length;

  return (
    <div className="space-y-8">
      {/* Header row */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl">
          <h2 className="font-display text-xl font-semibold text-slate-900">
            Localhost server hotell
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            Anslut valfri server på din egen dator (<span className="font-mono text-slate-800">localhost:PORT</span>)
            direkt till en publik adress (<span className="font-mono text-slate-800">/l/namn</span>) utan
            Cloudflare, portvidarebefordran eller egen domän. Backend-anrop som{' '}
            <span className="font-mono text-slate-800">/api/...</span> och{' '}
            <span className="font-mono text-slate-800">portal.js</span> vidarebefordras live.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => void loadRooms()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
            Uppdatera
          </button>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setShowCreate((v) => !v);
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Nytt localhost-rum
          </button>
        </div>
      </div>

      {/* Quick summary strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-6 py-4 border-y border-slate-200">
        <div>
          <div className="font-display text-2xl font-bold text-slate-900 tabular-nums">
            {onlineCount} / {rooms.length}
          </div>
          <div className="mt-0.5 text-sm text-slate-600">Anslutna agenter online</div>
        </div>
        <div>
          <div className="font-display text-2xl font-bold text-slate-900 tabular-nums">
            {rooms.reduce((sum, r) => sum + (r.requestsHandled || 0), 0)}
          </div>
          <div className="mt-0.5 text-sm text-slate-600">Vidarebefordrade anrop</div>
        </div>
        <div className="col-span-2 sm:col-span-1">
          <div className="font-display text-2xl font-bold text-slate-900">Utan Cloudflare</div>
          <div className="mt-0.5 text-sm text-slate-600">Inbyggd Node.js-relay</div>
        </div>
      </div>

      {/* One-time token reveal banner */}
      {revealed && (
        <div className="border border-blue-200 bg-blue-50/70 rounded-xl p-5 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Koppla <span className="font-mono">/l/{revealed.slug}</span> →{' '}
                <span className="font-mono">localhost:{revealed.port}</span>
              </h3>
              <p className="mt-1 text-xs text-slate-700">
                Din hemliga nyckel visas bara en gång och sparas krypterat (hashat) på servern.
                Klistra in ett av kommandona nedan direkt i terminalen — du behöver inte ladda ner
                något i förväg.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setRevealed(null)}
              className="text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer shrink-0"
            >
              Stäng
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <code className="flex-1 min-w-[220px] px-3 py-2 bg-white border border-blue-200 rounded-md text-xs font-mono text-slate-900 break-all">
              {revealed.token}
            </code>
            <button
              type="button"
              onClick={() => void copyText(revealed.token, 'revealed-token', 'Nyckel kopierad!')}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
            >
              {copiedKey === 'revealed-token' ? (
                <Check className="w-3.5 h-3.5 text-emerald-600" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              Kopiera nyckel
            </button>
            <a
              href={`/api/localhost-hotel/rooms/${encodeURIComponent(revealed.slug)}/agent.mjs`}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md"
            >
              <Download className="w-3.5 h-3.5" />
              Ladda ner .mjs-agent
            </a>
          </div>

          <div className="space-y-2.5">
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-medium text-slate-700">Windows (CMD)</span>
                <button
                  type="button"
                  onClick={() =>
                    void copyText(
                      buildCmdOneLiner(revealed.slug, revealed.port, revealed.token),
                      'cmd-win',
                      'CMD-kommando kopierat!'
                    )
                  }
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                >
                  {copiedKey === 'cmd-win' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  Kopiera
                </button>
              </div>
              <pre className="bg-slate-900 text-slate-100 rounded-lg px-3.5 py-2.5 text-xs font-mono overflow-x-auto">
                {buildCmdOneLiner(revealed.slug, revealed.port, revealed.token)}
              </pre>
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-medium text-slate-700">Windows (PowerShell)</span>
                <button
                  type="button"
                  onClick={() =>
                    void copyText(
                      buildPowerShellCmd(revealed.slug, revealed.port, revealed.token),
                      'cmd-ps',
                      'PowerShell-kommando kopierat!'
                    )
                  }
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                >
                  {copiedKey === 'cmd-ps' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  Kopiera
                </button>
              </div>
              <pre className="bg-slate-900 text-slate-100 rounded-lg px-3.5 py-2.5 text-xs font-mono overflow-x-auto">
                {buildPowerShellCmd(revealed.slug, revealed.port, revealed.token)}
              </pre>
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-medium text-slate-700">macOS / Linux</span>
                <button
                  type="button"
                  onClick={() =>
                    void copyText(
                      buildShellCmd(revealed.slug, revealed.port, revealed.token),
                      'cmd-sh',
                      'Kommando kopierat!'
                    )
                  }
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                >
                  {copiedKey === 'cmd-sh' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  Kopiera
                </button>
              </div>
              <pre className="bg-slate-900 text-slate-100 rounded-lg px-3.5 py-2.5 text-xs font-mono overflow-x-auto">
                {buildShellCmd(revealed.slug, revealed.port, revealed.token)}
              </pre>
            </div>
          </div>
        </div>
      )}

      {/* Create form */}
      {showCreate && (
        <form
          onSubmit={(e) => void handleCreate(e)}
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
        >
          <h3 className="font-display text-base font-semibold text-slate-900">
            Skapa nytt localhost-rum
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Namn</label>
              <input
                type="text"
                value={name}
                onChange={(e) => {
                  const val = e.target.value;
                  setName(val);
                  if (!slugTouched) setSlug(slugifyRoom(val));
                }}
                placeholder="t.ex. Meowis Backend"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Publik adress (/l/namn)
              </label>
              <div className="flex items-center border border-slate-300 rounded-md overflow-hidden focus-within:ring-2 focus-within:ring-[#1D4ED8]/20 focus-within:border-[#1D4ED8]">
                <span className="px-2.5 py-2 bg-slate-50 text-xs font-mono text-slate-500 border-r border-slate-200">
                  /l/
                </span>
                <input
                  type="text"
                  value={slug}
                  onChange={(e) => {
                    setSlugTouched(true);
                    setSlug(slugifyRoom(e.target.value));
                  }}
                  placeholder="meowis"
                  className="w-full px-2.5 py-2 text-sm font-mono focus:outline-none"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Lokal port</label>
              <input
                type="number"
                min={1}
                max={65535}
                value={port}
                onChange={(e) => setPort(e.target.value)}
                placeholder="3000"
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Beskrivning (valfritt)
            </label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Vad körs på denna port? t.ex. Node API + front"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
            />
          </div>

          <div className="pt-2 border-t border-slate-100 space-y-3">
            <div className="flex flex-wrap gap-5">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={createEnable247}
                  onChange={(e) => setCreateEnable247(e.target.checked)}
                  className="rounded border-slate-300 text-[#1D4ED8] focus:ring-[#1D4ED8]"
                />
                Koppla till 24/7-servern (keep-alive)
              </label>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={createWithTunnel}
                  onChange={(e) => setCreateWithTunnel(e.target.checked)}
                  className="rounded border-slate-300 text-[#1D4ED8] focus:ring-[#1D4ED8]"
                />
                Koppla till Tunnelhotellet (/t/{slug || 'namn'})
              </label>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Cloudflare tunneltoken (valfritt — kopplar samma port till Cloudflare 24/7)
              </label>
              <input
                type="password"
                value={createCfToken}
                onChange={(e) => setCreateCfToken(e.target.value)}
                placeholder="Klistra in Cloudflare tunneltoken eller lämna tomt"
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
              />
            </div>
          </div>

          {error && <p className="text-sm text-red-600">{error}</p>}

          <div className="flex items-center gap-3">
            <button
              type="submit"
              disabled={creating}
              className="px-4 py-2 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer disabled:opacity-60"
            >
              {creating ? 'Skapar...' : 'Skapa localhost-rum'}
            </button>
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="px-4 py-2 text-sm font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
            >
              Avbryt
            </button>
          </div>
        </form>
      )}

      {/* Room list */}
      {loading ? (
        <div className="text-sm text-slate-500 py-6">Laddar localhost-rum...</div>
      ) : rooms.length === 0 ? (
        <div className="bg-white border border-slate-200 border-dashed rounded-xl p-8 text-center space-y-3">
          <Server className="w-8 h-8 text-slate-400 mx-auto" />
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-slate-900">Inga localhost-rum ännu</h3>
            <p className="text-sm text-slate-600 max-w-md mx-auto">
              Skapa ett rum för din lokala port (t.ex. <span className="font-mono">localhost:3000</span>{' '}
              eller <span className="font-mono">localhost:5173</span>) så får du en säker publik{' '}
              <span className="font-mono">/l/namn</span>-länk på några sekunder.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Skapa ditt första rum
          </button>
        </div>
      ) : (
        <div className="divide-y divide-slate-200 bg-white border border-slate-200 rounded-xl overflow-hidden">
          {rooms.map((room) => {
            const publicUrl = `${appOrigin}/l/${room.slug}`;
            const isExpanded = expandedSlug === room.slug;
            const testInfo = testResults[room.slug];
            return (
              <div key={room.slug} className="p-5 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <span
                        className={`inline-block w-2.5 h-2.5 rounded-full ${
                          room.online ? 'bg-emerald-500' : 'bg-slate-300'
                        }`}
                        title={room.online ? 'Agent online' : 'Agent offline'}
                      />
                      <span className="font-display text-base font-semibold text-slate-900">
                        {room.name}
                      </span>
                      <span className="text-xs font-medium text-slate-600">
                        {room.online ? 'Online' : 'Offline'}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                      <a
                        href={`/l/${room.slug}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-mono text-[#1D4ED8] hover:underline inline-flex items-center gap-1"
                      >
                        /l/{room.slug}
                        <ExternalLink className="w-3 h-3" />
                      </a>
                      <span className="font-mono text-slate-700">→ localhost:{room.port}</span>
                      <span className={room.tokenRevoked ? 'text-amber-700 font-medium' : ''}>
                        {room.tokenRevoked ? 'Token återkallad' : `Nyckel ${room.tokenHint}`}
                      </span>
                      <span>{room.requestsHandled} anrop</span>
                      <span>
                        {room.lastLatencyMs !== null ? `${room.lastLatencyMs} ms` : 'Ingen latens än'}
                      </span>
                      <span>{formatLastSeen(room.lastSeenAt)}</span>
                    </div>

                    {room.description && (
                      <p className="text-xs text-slate-500">{room.description}</p>
                    )}

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                      <span
                        className={
                          room.monitorId ? 'text-emerald-700 font-medium' : 'text-slate-400'
                        }
                      >
                        {room.monitorId ? '24/7-server: Kopplad' : '24/7-server: Ej kopplad'}
                      </span>
                      {room.tunnelSlug ? (
                        <a
                          href={`/t/${room.tunnelSlug}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-emerald-700 font-medium hover:underline inline-flex items-center gap-1"
                        >
                          Tunnel: /t/{room.tunnelSlug}
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      ) : (
                        <span className="text-slate-400">Tunnelhotellet: Ej kopplad</span>
                      )}
                      <span
                        className={
                          room.cloudflareLinked ? 'text-emerald-700 font-medium' : 'text-slate-400'
                        }
                      >
                        {room.cloudflareLinked
                          ? `Cloudflare: Kopplad (port ${room.cloudflarePort ?? room.port})`
                          : 'Cloudflare: Ej kopplad'}
                      </span>
                    </div>

                    {testInfo && (
                      <p
                        className={`text-xs font-medium ${
                          testInfo.ok ? 'text-emerald-700' : 'text-amber-700'
                        }`}
                      >
                        Testresultat: {testInfo.text}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openLinkPanel(room)}
                      className="px-2.5 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md hover:bg-emerald-100/70 cursor-pointer"
                    >
                      {linkingSlug === room.slug ? 'Stäng koppling' : 'Koppla tunnel & 24/7'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void copyText(publicUrl, `url-${room.slug}`, 'Länk kopierad!')}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
                    >
                      {copiedKey === `url-${room.slug}` ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      Kopiera länk
                    </button>
                    <button
                      type="button"
                      disabled={testingSlug === room.slug}
                      onClick={() => void handleTest(room)}
                      className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                    >
                      {testingSlug === room.slug ? 'Testar...' : 'Testa'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setExpandedSlug(isExpanded ? null : room.slug)}
                      className="px-2.5 py-1.5 text-xs font-medium text-[#1D4ED8] bg-blue-50/70 border border-blue-200 rounded-md hover:bg-blue-50 cursor-pointer"
                    >
                      {isExpanded ? 'Dölj startguide' : 'Startguide'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRotate(room)}
                      title="Skapa ny hemlig agentnyckel"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      {room.tokenRevoked ? 'Skapa ny nyckel' : 'Ny nyckel'}
                    </button>
                    {!room.tokenRevoked && (
                      <button
                        type="button"
                        onClick={() => void handleRevoke(room)}
                        title="Återkalla nuvarande agentnyckel omedelbart"
                        className="px-2.5 py-1.5 text-xs font-medium text-red-700 bg-red-50/70 border border-red-200 rounded-md hover:bg-red-100/70 cursor-pointer"
                      >
                        Återkalla
                      </button>
                    )}
                    {confirmDeleteSlug === room.slug ? (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleDelete(room)}
                          className="px-2.5 py-1.5 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-md cursor-pointer"
                        >
                          Bekräfta ta bort
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteSlug(null)}
                          className="px-2 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                        >
                          Avbryt
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteSlug(room.slug)}
                        aria-label={`Ta bort ${room.name}`}
                        title="Ta bort rum (kräver bekräftelse)"
                        className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-md cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                {linkingSlug === room.slug && (
                  <div className="pt-3 border-t border-slate-100 bg-slate-50/70 -mx-5 px-5 pb-4 space-y-3">
                    <div className="text-xs font-semibold text-slate-900">
                      Koppla token &amp; localhost:{room.port} till tunnel och 24/7-server
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={linkEnable247}
                          onChange={(e) => setLinkEnable247(e.target.checked)}
                          className="rounded border-slate-300 text-[#1D4ED8] focus:ring-[#1D4ED8]"
                        />
                        Aktivera 24/7-serverövervakning &amp; keep-alive
                      </label>
                      <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={linkCreateTunnel}
                          onChange={(e) => setLinkCreateTunnel(e.target.checked)}
                          className="rounded border-slate-300 text-[#1D4ED8] focus:ring-[#1D4ED8]"
                        />
                        Koppla Tunnelhotellet-länk (/t/{linkTunnelSlug || room.slug})
                      </label>
                    </div>

                    {linkCreateTunnel && (
                      <div className="max-w-xs">
                        <label className="block text-xs font-medium text-slate-600 mb-1">
                          Tunneladress (/t/...)
                        </label>
                        <input
                          type="text"
                          value={linkTunnelSlug}
                          onChange={(e) => setLinkTunnelSlug(slugifyRoom(e.target.value))}
                          className="w-full px-3 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-md"
                        />
                      </div>
                    )}

                    <div className="space-y-2">
                      <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={linkCloudflare}
                          onChange={(e) => setLinkCloudflare(e.target.checked)}
                          className="rounded border-slate-300 text-[#1D4ED8] focus:ring-[#1D4ED8]"
                        />
                        Koppla även Cloudflare tunneltoken mot localhost:{room.port}
                        {cfStatus?.configured && cfStatus.tokenHint && (
                          <span className="text-slate-500">
                            (sparad token {cfStatus.tokenHint} kan återanvändas)
                          </span>
                        )}
                      </label>
                      {linkCloudflare && (
                        <input
                          type="password"
                          value={linkCfToken}
                          onChange={(e) => setLinkCfToken(e.target.value)}
                          placeholder={
                            cfStatus?.configured
                              ? `Lämna tomt för sparad token (${cfStatus.tokenHint}) eller klistra in ny`
                              : 'Klistra in din Cloudflare tunneltoken'
                          }
                          className="w-full max-w-md px-3 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-md"
                        />
                      )}
                    </div>

                    {linkError && <p className="text-xs text-red-600">{linkError}</p>}

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={linkSaving}
                        onClick={() => void handleSaveLinks(room)}
                        className="px-3.5 py-1.5 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer disabled:opacity-50"
                      >
                        {linkSaving ? 'Kopplar...' : 'Spara kopplingar'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setLinkingSlug(null)}
                        className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                      >
                        Avbryt
                      </button>
                    </div>
                  </div>
                )}

                {isExpanded && (
                  <div className="pt-3 border-t border-slate-100 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-medium text-slate-700">
                        Koppla localhost:{room.port} direkt med ett kommando
                      </span>
                      <a
                        href={`/api/localhost-hotel/rooms/${encodeURIComponent(room.slug)}/agent.mjs`}
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8] hover:underline"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Ladda ner nordvard-relay-{room.slug}.mjs (valfritt)
                      </a>
                    </div>
                    <div className="space-y-2">
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-[11px] font-medium text-slate-600">Windows (CMD)</span>
                          <button
                            type="button"
                            onClick={() =>
                              void copyText(
                                buildCmdOneLiner(
                                  room.slug,
                                  room.port,
                                  revealed?.slug === room.slug ? revealed.token : undefined
                                ),
                                `cmd-win-${room.slug}`,
                                'CMD-kommando kopierat!'
                              )
                            }
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                          >
                            {copiedKey === `cmd-win-${room.slug}` ? (
                              <Check className="w-3 h-3" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                            Kopiera
                          </button>
                        </div>
                        <pre className="bg-slate-900 text-slate-100 rounded-lg px-3.5 py-2.5 text-xs font-mono overflow-x-auto">
                          {buildCmdOneLiner(
                            room.slug,
                            room.port,
                            revealed?.slug === room.slug ? revealed.token : undefined
                          )}
                        </pre>
                      </div>
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-[11px] font-medium text-slate-600">macOS / Linux</span>
                          <button
                            type="button"
                            onClick={() =>
                              void copyText(
                                buildShellCmd(
                                  room.slug,
                                  room.port,
                                  revealed?.slug === room.slug ? revealed.token : undefined
                                ),
                                `cmd-sh-${room.slug}`,
                                'Kommando kopierat!'
                              )
                            }
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                          >
                            {copiedKey === `cmd-sh-${room.slug}` ? (
                              <Check className="w-3 h-3" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                            Kopiera
                          </button>
                        </div>
                        <pre className="bg-slate-900 text-slate-100 rounded-lg px-3.5 py-2.5 text-xs font-mono overflow-x-auto">
                          {buildShellCmd(
                            room.slug,
                            room.port,
                            revealed?.slug === room.slug ? revealed.token : undefined
                          )}
                        </pre>
                      </div>
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <span className="text-[11px] font-medium text-slate-600">
                            Windows (PowerShell)
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              void copyText(
                                buildPowerShellCmd(
                                  room.slug,
                                  room.port,
                                  revealed?.slug === room.slug ? revealed.token : undefined
                                ),
                                `cmd-ps-${room.slug}`,
                                'PowerShell-kommando kopierat!'
                              )
                            }
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                          >
                            {copiedKey === `cmd-ps-${room.slug}` ? (
                              <Check className="w-3 h-3" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                            Kopiera
                          </button>
                        </div>
                        <pre className="bg-slate-900 text-slate-100 rounded-lg px-3.5 py-2.5 text-xs font-mono overflow-x-auto">
                          {buildPowerShellCmd(
                            room.slug,
                            room.port,
                            revealed?.slug === room.slug ? revealed.token : undefined
                          )}
                        </pre>
                      </div>
                    </div>
                    <p className="text-xs text-slate-500">
                      Har du glömt nyckeln? Klicka på <strong>Ny nyckel</strong> ovan så fylls den
                      in automatiskt i kommandot. Kräver bara Node.js 18+ (inga extra paket).
                    </p>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
