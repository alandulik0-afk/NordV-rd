import { useState } from 'react';
import { Check, Copy, ExternalLink, Link2 } from 'lucide-react';
import type { HostedSite, MonitorTarget, TunnelRoute } from '../types';

interface SiteServicesConnectorProps {
  sites: HostedSite[];
  appOrigin: string;
  onNotify: (message: string) => void;
  onConnected: () => void;
}

interface ConnectResult {
  targetUrl: string;
  detectedSiteSlug: string | null;
  tunnel: TunnelRoute | null;
  monitor: MonitorTarget | null;
  localhostRoom: {
    slug: string;
    name: string;
    port: number;
    online: boolean;
    token?: string;
    existed?: boolean;
  } | null;
}

export function SiteServicesConnector({
  sites,
  appOrigin,
  onNotify,
  onConnected,
}: SiteServicesConnectorProps) {
  const [urlInput, setUrlInput] = useState('');
  const [selectedSiteSlug, setSelectedSiteSlug] = useState('');
  const [tunnelSlug, setTunnelSlug] = useState('');
  const [customName, setCustomName] = useState('');
  const [wantTunnel, setWantTunnel] = useState(true);
  const [want247, setWant247] = useState(true);
  const [wantLocalhost, setWantLocalhost] = useState(false);
  const [privateTunnel, setPrivateTunnel] = useState(false);
  const [localhostPort, setLocalhostPort] = useState('3000');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ConnectResult | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const origin = (appOrigin || 'http://localhost:3000').replace(/\/+$/, '');

  const copyText = async (text: string, key: string, notice: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((c) => (c === key ? null : c)), 1800);
      onNotify(notice);
    } catch {
      onNotify('Kunde inte kopiera automatiskt.');
    }
  };

  const handlePickSite = (slug: string) => {
    setSelectedSiteSlug(slug);
    if (!slug) return;
    const found = sites.find((s) => s.slug === slug);
    setUrlInput(`${origin}/s/${slug}`);
    if (!tunnelSlug) setTunnelSlug(slug);
    if (!customName && found) setCustomName(found.title);
    setError(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!urlInput.trim() && !selectedSiteSlug) {
      setError('Skriv in en webbsideslänk eller välj en av dina hostade sidor.');
      return;
    }
    if (!wantTunnel && !want247 && !wantLocalhost) {
      setError('Välj minst en tjänst att koppla.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch('/api/hosting247/connect-site', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: urlInput.trim(),
          siteSlug: selectedSiteSlug || undefined,
          name: customName.trim() || undefined,
          tunnelSlug: tunnelSlug.trim() || undefined,
          localhostPort: Number(localhostPort) || 3000,
          services: {
            tunnel: wantTunnel,
            monitor247: want247,
            localhostHotel: wantLocalhost,
            privateTunnel,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Kunde inte koppla webbsidan.');
      }
      setResult(data as ConnectResult);
      window.dispatchEvent(new Event('nordvard:server-changed'));
      onConnected();
      const parts: string[] = [];
      if (data.tunnel) parts.push(`Tunnel /t/${data.tunnel.slug}`);
      if (data.monitor) parts.push('24/7-server');
      if (data.localhostRoom) parts.push(`Localhost /l/${data.localhostRoom.slug}`);
      onNotify(`Kopplade: ${parts.join(', ')}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Något gick fel.');
    } finally {
      setSubmitting(false);
    }
  };

  const buildLocalhostCmd = (roomSlug: string, port: number, token?: string) => {
    const t = token || 'DIN_NYCKEL';
    const agentUrl = `${origin}/api/localhost-hotel/rooms/${encodeURIComponent(roomSlug)}/agent.mjs`;
    return `curl -fsSL "${agentUrl}" -o "%TEMP%\\nordvard-relay-${roomSlug}.mjs" && set "NORDVARD_TOKEN=${t}" && set "NORDVARD_URL=${origin}" && set "LOCAL_PORT=${port}" && node "%TEMP%\\nordvard-relay-${roomSlug}.mjs"`;
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
      <div>
        <div className="flex items-center gap-2">
          <Link2 className="w-4 h-4 text-[#1D4ED8]" />
          <h2 className="font-display text-lg font-semibold text-slate-900">
            Koppla en webbsida till valda tjänster
          </h2>
        </div>
        <p className="mt-1 text-sm text-slate-600">
          Klistra in länken till din webbsida (t.ex. en sida hostad här på{' '}
          <span className="font-mono text-slate-800">/s/ditt-namn</span> eller en extern adress)
          och bocka i vilka tjänster du vill koppla på den — t.ex. Tunnelhotellet, 24/7-server eller
          Localhost-hotell.
        </p>
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-4">
          <div className="md:col-span-7">
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Webbsideslänk
            </label>
            <input
              type="text"
              value={urlInput}
              onChange={(e) => {
                setUrlInput(e.target.value);
                if (selectedSiteSlug) setSelectedSiteSlug('');
              }}
              placeholder={`${origin}/s/ditt-namn eller https://minsida.se`}
              className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
            />
          </div>
          <div className="md:col-span-5">
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Eller välj din hostade sida
            </label>
            <select
              value={selectedSiteSlug}
              onChange={(e) => handlePickSite(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
            >
              <option value="">Välj sida (valfritt)</option>
              {sites.map((s) => (
                <option key={s.slug} value={s.slug}>
                  {s.title} (/s/{s.slug})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Namn (valfritt)
            </label>
            <input
              type="text"
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              placeholder="t.ex. Min hemsida"
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
            />
          </div>
          {wantTunnel && (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Tunneladress (<span className="font-mono">/t/...</span>, valfritt)
              </label>
              <input
                type="text"
                value={tunnelSlug}
                onChange={(e) => setTunnelSlug(e.target.value)}
                placeholder="t.ex. min-sida"
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>
          )}
        </div>

        <div className="pt-1 space-y-2.5">
          <div className="text-xs font-semibold text-slate-700">
            Välj vad som ska kopplas:
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-2.5">
            <label className="inline-flex items-center gap-2 text-sm text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={wantTunnel}
                onChange={(e) => setWantTunnel(e.target.checked)}
                className="accent-[#1D4ED8]"
              />
              Tunnelhotellet (/t/...)
            </label>
            <label className="inline-flex items-center gap-2 text-sm text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={want247}
                onChange={(e) => setWant247(e.target.checked)}
                className="accent-[#1D4ED8]"
              />
              24/7-server (keep-alive)
            </label>
            <label className="inline-flex items-center gap-2 text-sm text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={wantLocalhost}
                onChange={(e) => setWantLocalhost(e.target.checked)}
                className="accent-[#1D4ED8]"
              />
              Localhost-hotell (/l/... relay)
            </label>
            {wantTunnel && (
              <label className="inline-flex items-center gap-2 text-sm text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={privateTunnel}
                  onChange={(e) => setPrivateTunnel(e.target.checked)}
                  className="accent-[#1D4ED8]"
                />
                Privat tunnel (kräv <span className="font-mono text-xs">?key=</span>)
              </label>
            )}
          </div>

          {wantLocalhost && (
            <div className="max-w-[180px] pt-1">
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Lokal port för relay
              </label>
              <input
                type="number"
                min={1}
                max={65535}
                value={localhostPort}
                onChange={(e) => setLocalhostPort(e.target.value)}
                className="w-full px-3 py-1.5 text-sm font-mono bg-white border border-slate-300 rounded-md"
              />
            </div>
          )}
        </div>

        {error && (
          <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2">
            {error}
          </p>
        )}

        <div className="flex items-center gap-3 pt-1">
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 rounded-md cursor-pointer"
          >
            <Link2 className="w-4 h-4" />
            {submitting ? 'Kopplar...' : 'Koppla valda tjänster'}
          </button>
        </div>
      </form>

      {result && (
        <div className="border-t border-slate-200 pt-4 space-y-3">
          <div className="text-xs font-semibold text-emerald-800">
            Kopplat mot {result.detectedSiteSlug ? `din hostade sida /s/${result.detectedSiteSlug}` : result.targetUrl}
          </div>
          <div className="flex flex-wrap gap-4 text-sm">
            {result.tunnel && (
              <a
                href={
                  result.tunnel.isPrivate && result.tunnel.accessKey
                    ? `/t/${result.tunnel.slug}?key=${result.tunnel.accessKey}`
                    : `/t/${result.tunnel.slug}`
                }
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-mono text-[#1D4ED8] hover:underline"
              >
                /t/{result.tunnel.slug}
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
            {result.monitor && (
              <span className="text-emerald-700 font-medium">
                24/7-övervakning aktiv
              </span>
            )}
            {result.localhostRoom && (
              <a
                href={`/l/${result.localhostRoom.slug}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-mono text-[#1D4ED8] hover:underline"
              >
                /l/{result.localhostRoom.slug}
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>

          {result.localhostRoom?.token && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-700">
                  Windows CMD (visas bara en gång)
                </span>
                <button
                  type="button"
                  onClick={() =>
                    void copyText(
                      buildLocalhostCmd(
                        result.localhostRoom!.slug,
                        result.localhostRoom!.port,
                        result.localhostRoom!.token
                      ),
                      'conn-cmd',
                      'CMD-kommando kopierat!'
                    )
                  }
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                >
                  {copiedKey === 'conn-cmd' ? (
                    <Check className="w-3 h-3" />
                  ) : (
                    <Copy className="w-3 h-3" />
                  )}
                  Kopiera
                </button>
              </div>
              <pre className="bg-slate-900 text-slate-100 rounded-lg px-3.5 py-2.5 text-xs font-mono overflow-x-auto">
                {buildLocalhostCmd(
                  result.localhostRoom.slug,
                  result.localhostRoom.port,
                  result.localhostRoom.token
                )}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
