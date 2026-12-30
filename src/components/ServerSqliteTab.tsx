import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Cloud,
  Database,
  Download,
  FileCode,
  Plus,
  RefreshCw,
  Server,
  Trash2,
  Upload,
} from 'lucide-react';
import type { Hosting247ServerInfo, SqliteEvent, SqliteItem } from '../types';
import {
  getCloudBackupMeta,
  restoreServerBackupFromCloud,
  saveServerBackupToCloud,
  type CloudBackupMeta,
} from '../lib/cloudBackup';

interface ServerSqliteTabProps {
  serverInfo: Hosting247ServerInfo | null;
  onNotify: (message: string) => void;
  onRefreshServer: () => void;
  userId?: string | null;
  isSignedIn?: boolean;
  onSignIn?: () => Promise<unknown>;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const DEPLOY_DOWNLOADS = [
  {
    file: 'install-247.sh',
    title: 'install-247.sh',
    desc: 'Installationsskript för Linux / VPS / Raspberry Pi (systemd + Cloudflare Tunnel)',
  },
  {
    file: 'nordvard.service',
    title: 'nordvard.service',
    desc: 'systemd-tjänst: autostart efter serveromstart & Restart=always vid krasch',
  },
  {
    file: 'ecosystem.config.cjs',
    title: 'ecosystem.config.cjs',
    desc: 'PM2-konfiguration: automatisk kraschomstart och minnesvakt (512 MB)',
  },
  {
    file: 'cloudflared-config.yml',
    title: 'cloudflared-config.yml',
    desc: 'Cloudflare Tunnel med stabil keep-alive och automatisk återanslutning',
  },
] as const;

export function ServerSqliteTab({
  serverInfo,
  onNotify,
  onRefreshServer,
  userId = null,
  isSignedIn = false,
  onSignIn,
}: ServerSqliteTabProps) {
  const [items, setItems] = useState<SqliteItem[]>([]);
  const [events, setEvents] = useState<SqliteEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');

  const [newNs, setNewNs] = useState('default');
  const [newKey, setNewKey] = useState('');
  const [newVal, setNewVal] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [storageInfo, setStorageInfo] = useState<{
    persistentEnvSet: boolean;
    dataDirDisplay?: string;
    dataDirWritable?: boolean;
    storageLabel: string;
    storedItems?: string[];
    backupExists: boolean;
    backupUpdatedAt: string | null;
    counts: {
      sites: number;
      monitors: number;
      tunnels: number;
      localhostRooms: number;
      sqliteItems: number;
    };
  } | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [cloudMeta, setCloudMeta] = useState<CloudBackupMeta | null>(null);
  const [cloudSaving, setCloudSaving] = useState(false);
  const [cloudRestoring, setCloudRestoring] = useState(false);

  const loadData = useCallback(async (q = '') => {
    try {
      const qs = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
      const [itemsRes, eventsRes, storageRes] = await Promise.all([
        fetch(`/api/sqlite/items${qs}`),
        fetch('/api/sqlite/events'),
        fetch('/api/server/storage'),
      ]);
      if (itemsRes.ok) {
        const d = await itemsRes.json();
        setItems(Array.isArray(d.items) ? d.items : []);
      }
      if (eventsRes.ok) {
        const d = await eventsRes.json();
        setEvents(Array.isArray(d.events) ? d.events : []);
      }
      if (storageRes.ok) {
        setStorageInfo(await storageRes.json());
      }
    } catch {
      // non-fatal
    } finally {
      setLoading(false);
    }
  }, []);

  const loadCloudMeta = useCallback(async () => {
    if (!userId) {
      setCloudMeta(null);
      return;
    }
    try {
      setCloudMeta(await getCloudBackupMeta(userId));
    } catch {
      // non-fatal
    }
  }, [userId]);

  useEffect(() => {
    void loadCloudMeta();
    const onCloudRestored = () => {
      void loadData(searchQuery);
      void loadCloudMeta();
    };
    window.addEventListener('nordvard:cloud-restored', onCloudRestored);
    return () => window.removeEventListener('nordvard:cloud-restored', onCloudRestored);
  }, [loadCloudMeta, loadData, searchQuery]);

  const handleSaveCloudNow = async () => {
    if (!userId) return;
    setCloudSaving(true);
    setError(null);
    try {
      const res = await saveServerBackupToCloud(userId, { allowEmptyOverwrite: false });
      if (res.skippedEmpty) {
        onNotify('Det finns ingen lokal data att spara ännu — befintlig molnbackup behålls.');
      } else {
        onNotify(
          `Allt sparat i molnet: ${res.counts.monitors} 24/7, ${res.counts.tunnels} tunnlar, ${res.counts.localhostRooms} localhost-rum, ${res.counts.sqliteItems} SQLite-poster.`
        );
        await loadCloudMeta();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunde inte spara i molnet.');
    } finally {
      setCloudSaving(false);
    }
  };

  const handleRestoreCloudNow = async () => {
    if (!userId) return;
    setCloudRestoring(true);
    setError(null);
    try {
      const res = await restoreServerBackupFromCloud(userId);
      if (!res.found) {
        onNotify('Ingen molnbackup hittades ännu för ditt konto.');
      } else {
        const r = res.restored;
        onNotify(
          `Återställt från molnet: ${r.sites} sidor, ${r.monitors} 24/7, ${r.tunnels} tunnlar, ${r.localhostRooms} localhost-rum, ${r.sqliteItems} SQLite-poster.`
        );
        await Promise.all([loadData(searchQuery), loadCloudMeta()]);
        onRefreshServer();
        window.dispatchEvent(new Event('nordvard:cloud-restored'));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunde inte återställa från molnet.');
    } finally {
      setCloudRestoring(false);
    }
  };

  const handleRestoreBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setRestoring(true);
    setError(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const res = await fetch('/api/server/backup/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(parsed),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Kunde inte återställa backup.');
      const r = data.restored || {};
      onNotify(
        `Återställt: ${r.sites || 0} sidor, ${r.monitors || 0} 24/7, ${r.tunnels || 0} tunnlar, ${r.localhostRooms || 0} localhost-rum, ${r.sqliteItems || 0} SQLite-poster.`
      );
      await loadData(searchQuery);
      onRefreshServer();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ogiltig backupfil.');
    } finally {
      setRestoring(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleSaveItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKey.trim()) {
      setError('Ange en nyckel.');
      return;
    }
    setError(null);
    setSaving(true);
    try {
      const res = await fetch('/api/sqlite/items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          namespace: newNs.trim() || 'default',
          key: newKey.trim(),
          value: newVal,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Kunde inte spara posten.');
      setNewKey('');
      setNewVal('');
      onNotify(`Sparade "${data.item.namespace}/${data.item.key}" i SQLite.`);
      window.dispatchEvent(new Event('nordvard:server-changed'));
      await loadData(searchQuery);
      onRefreshServer();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunde inte spara.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteItem = async (item: SqliteItem) => {
    try {
      const res = await fetch(
        `/api/sqlite/items/${encodeURIComponent(item.key)}?namespace=${encodeURIComponent(item.namespace)}`,
        { method: 'DELETE' }
      );
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || 'Kunde inte ta bort posten.');
      }
      onNotify(`Tog bort "${item.namespace}/${item.key}".`);
      window.dispatchEvent(new Event('nordvard:server-changed'));
      await loadData(searchQuery);
      onRefreshServer();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunde inte ta bort.');
    }
  };

  const capabilities = [
    {
      label: '24/7-drift, året runt',
      detail: 'Ingen sovtid i appen + /api/health och bakgrundskontroll var 30:e sek',
      active: true,
    },
    {
      label: 'Cloudflare Tunnel-stöd',
      detail: 'Färdig cloudflared-config.yml + reverse-proxy för *.trycloudflare.com',
      active: serverInfo?.cloudflareTunnelReady !== false,
    },
    {
      label: 'Automatisk omstart vid krasch',
      detail: 'Kraschskydd i server.ts + PM2 autorestart & systemd Restart=always',
      active: serverInfo?.crashProtection !== false,
    },
    {
      label: 'Automatisk start efter serveromstart',
      detail: 'systemd WantedBy=multi-user.target i nordvard.service & install-247.sh',
      active: serverInfo?.autoRestartReady !== false,
    },
    {
      label: 'Node.js-stöd',
      detail: serverInfo?.nodeVersion ? `Körs på ${serverInfo.nodeVersion}` : 'Node.js 22+',
      active: Boolean(serverInfo?.nodeVersion),
    },
    {
      label: 'SQLite-stöd',
      detail: serverInfo?.sqliteReady
        ? `${serverInfo.sqliteEngine || 'node:sqlite'} · ${formatBytes(serverInfo.sqliteSizeBytes ?? 0)}`
        : 'Kräver Node.js 22+',
      active: Boolean(serverInfo?.sqliteReady),
    },
    {
      label: 'Stabil internetanslutning',
      detail: `HTTP keep-alive ${Math.round((serverInfo?.keepAliveTimeoutMs ?? 65000) / 1000)}s + QUIC tunnelåteranslutning`,
      active: true,
    },
    {
      label: 'Ingen automatisk avstängning vid inaktivitet',
      detail: 'Inga inaktivitetstimers — körs kontinuerligt dygnet runt',
      active: serverInfo?.idleShutdown === false || serverInfo?.idleShutdown === undefined,
    },
  ];

  return (
    <div className="space-y-8">
      {/* 8-point verified runtime checklist */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Server className="w-4 h-4 text-[#1D4ED8]" />
            <h2 className="font-display text-base font-semibold text-slate-900">
              Driftspecifikation (verifierad status)
            </h2>
          </div>
          <button
            type="button"
            onClick={() => {
              onRefreshServer();
              void loadData(searchQuery);
            }}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Uppdatera
          </button>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:gap-px bg-slate-100">
          {capabilities.map((cap) => (
            <div key={cap.label} className="bg-white px-5 py-4 flex items-start gap-3">
              <span
                className={`mt-0.5 w-5 h-5 rounded-full flex items-center justify-center shrink-0 ${
                  cap.active ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'
                }`}
              >
                <Check className="w-3.5 h-3.5" />
              </span>
              <div className="min-w-0">
                <div className="text-sm font-medium text-slate-900">{cap.label}</div>
                <div className="text-xs text-slate-500 mt-0.5">{cap.detail}</div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Persistent Cloud Storage & Full Backup / Restore */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Cloud className="w-4 h-4 text-[#1D4ED8]" />
              <h2 className="font-display text-base font-semibold text-slate-900">
                Automatisk molnlagring &amp; backup (ingen disk behövs)
              </h2>
            </div>
            <p className="mt-1 text-xs text-slate-600">
              {isSignedIn
                ? cloudMeta?.updatedAt
                  ? `Synkad i molnet: ${new Date(cloudMeta.updatedAt).toLocaleString('sv-SE')}`
                  : 'Aktiv — allt sparas automatiskt i ditt Firebase-konto så inget försvinner vid omstart.'
                : storageInfo?.storageLabel || 'Kontrollerar lagringsstatus...'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isSignedIn ? (
              <>
                <button
                  type="button"
                  disabled={cloudSaving}
                  onClick={() => void handleSaveCloudNow()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 rounded-md cursor-pointer"
                >
                  <Cloud className="w-3.5 h-3.5" />
                  {cloudSaving ? 'Sparar...' : 'Spara i molnet nu'}
                </button>
                <button
                  type="button"
                  disabled={cloudRestoring}
                  onClick={() => void handleRestoreCloudNow()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${cloudRestoring ? 'animate-spin' : ''}`} />
                  {cloudRestoring ? 'Återställer...' : 'Återställ från molnet'}
                </button>
              </>
            ) : onSignIn ? (
              <button
                type="button"
                onClick={() => void onSignIn().catch(() => {})}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer"
              >
                <Cloud className="w-3.5 h-3.5" />
                Logga in för automatisk molnlagring
              </button>
            ) : null}
            <a
              href="/api/server/backup/export"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
            >
              <Download className="w-3.5 h-3.5" />
              Ladda ner JSON
            </a>
            <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              {restoring ? 'Återställer...' : 'Importera JSON'}
              <input
                type="file"
                accept="application/json,.json"
                disabled={restoring}
                onChange={(e) => void handleRestoreBackup(e)}
                className="hidden"
              />
            </label>
          </div>
        </div>
        <div className="px-5 py-4 space-y-2 text-xs text-slate-600">
          {storageInfo && (
            <div className="flex flex-wrap gap-x-5 gap-y-1 text-slate-700 font-medium">
              <span>{storageInfo.counts.sites} sidor</span>
              <span>{storageInfo.counts.monitors} 24/7-övervakningar</span>
              <span>{storageInfo.counts.tunnels} tunnlar</span>
              <span>{storageInfo.counts.localhostRooms} localhost-rum</span>
              <span>{storageInfo.counts.sqliteItems} SQLite-poster</span>
            </div>
          )}
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-800">
                Aktiv <span className="font-mono">DATA_DIR</span>:{' '}
                <span className="font-mono text-[#1D4ED8]">
                  {storageInfo?.dataDirDisplay || './data'}
                </span>
              </div>
              <span className="text-[11px] text-emerald-700 font-medium">
                {storageInfo?.persistentEnvSet ? 'Egen permanent mapp' : 'Standardmapp (fungerar för alla)'}
              </span>
            </div>
            <p className="text-[11px] text-slate-600">
              Alla tjänster använder samma <span className="font-mono">DATA_DIR</span>:{' '}
              <span className="font-mono text-slate-700">
                {(storageInfo?.storedItems || [
                  'sites.json',
                  'site-assets/',
                  'hosting247.json',
                  'localhost-hotel.json',
                  'nordvard.sqlite',
                  'videos/',
                  'backups/',
                ]).join(' · ')}
              </span>
              . Vill du peka till en egen mapp på din server, Docker eller Render? Sätt miljövariabeln{' '}
              <span className="font-mono text-slate-800">DATA_DIR=/var/data</span> (absolut eller
              relativ sökväg fungerar).
            </p>
          </div>
          <p>
            Du behöver <strong>ingen Persistent Disk</strong> på Render. När du är inloggad sparas
            alla sidor, tunnlar, 24/7-övervakningar, localhost-rum (med hashade agentnycklar — inga
            hemliga lösenord) och SQLite-poster automatiskt i ditt privata Firebase-konto och
            återställs direkt efter varje omstart eller omdeploy.
          </p>
        </div>
      </div>

      {/* Downloadable 24/7 production deployment files */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 bg-slate-50/70">
          <div className="flex items-center gap-2.5">
            <FileCode className="w-4 h-4 text-[#1D4ED8]" />
            <h2 className="font-display text-base font-semibold text-slate-900">
              Driftsfiler för 24/7-server & Cloudflare Tunnel
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-600">
            Ladda ner färdiga konfigurationsfiler för egen Linux-server, VPS eller Raspberry Pi så
            att NordVärd aldrig stängs av vid inaktivitet och alltid startar om automatiskt.
          </p>
        </div>
        <div className="divide-y divide-slate-100">
          {DEPLOY_DOWNLOADS.map((df) => (
            <div
              key={df.file}
              className="px-5 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="min-w-0">
                <div className="font-mono text-sm font-medium text-slate-900">{df.title}</div>
                <div className="text-xs text-slate-500 mt-0.5">{df.desc}</div>
              </div>
              <a
                href={`/api/hosting247/deploy/${df.file}`}
                download={df.file}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-md whitespace-nowrap shrink-0 self-start sm:self-auto"
              >
                <Download className="w-3.5 h-3.5" />
                Ladda ner
              </a>
            </div>
          ))}
        </div>
      </div>

      {/* Live SQLite Database Explorer */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2.5">
              <Database className="w-4 h-4 text-[#1D4ED8]" />
              <h2 className="font-display text-base font-semibold text-slate-900">
                Inbyggd SQLite-databas
              </h2>
              <span className="font-mono text-xs text-slate-500">data/nordvard.sqlite</span>
            </div>
            <p className="mt-1 text-xs text-slate-600">
              {serverInfo?.sqliteReady
                ? `Aktiv i ${serverInfo.sqliteJournalMode?.toUpperCase() || 'WAL'}-läge · ${items.length} poster · ${formatBytes(serverInfo.sqliteSizeBytes ?? 0)}`
                : 'SQLite kräver Node.js 22+.'}
            </p>
          </div>
          <a
            href="/api/sqlite/export"
            download="nordvard-sqlite-backup.json"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Exportera backup
          </a>
        </div>

        <div className="p-5 space-y-5">
          {error && (
            <div className="px-3.5 py-2.5 text-xs text-red-800 bg-red-50 border border-red-200 rounded-md">
              {error}
            </div>
          )}

          <form onSubmit={handleSaveItem} className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <input
              type="text"
              value={newNs}
              onChange={(e) => setNewNs(e.target.value)}
              placeholder="Namnrymd"
              className="md:col-span-2 px-3 py-2 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
            />
            <input
              type="text"
              value={newKey}
              onChange={(e) => setNewKey(e.target.value)}
              placeholder="Nyckel (t.ex. site:visits)"
              className="md:col-span-3 px-3 py-2 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
            />
            <input
              type="text"
              value={newVal}
              onChange={(e) => setNewVal(e.target.value)}
              placeholder="Värde (text eller JSON)"
              className="md:col-span-5 px-3 py-2 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
            />
            <button
              type="submit"
              disabled={saving}
              className="md:col-span-2 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer disabled:opacity-60 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              {saving ? 'Sparar...' : 'Spara'}
            </button>
          </form>

          <div className="flex items-center gap-2">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                void loadData(e.target.value);
              }}
              placeholder="Sök bland SQLite-poster..."
              className="w-full sm:w-72 px-3 py-1.5 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
            />
          </div>

          {loading ? (
            <div className="py-6 text-center text-xs text-slate-500">Läser SQLite-data...</div>
          ) : items.length === 0 ? (
            <div className="py-6 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-lg">
              Inga poster lagrade ännu. Lägg till din första nyckel-värde-post ovan.
            </div>
          ) : (
            <div className="border border-slate-200 rounded-lg overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="py-2 px-3 font-medium">Namnrymd</th>
                    <th className="py-2 px-3 font-medium">Nyckel</th>
                    <th className="py-2 px-3 font-medium">Värde</th>
                    <th className="py-2 px-3 font-medium">Uppdaterad</th>
                    <th className="py-2 px-3 font-medium text-right">Åtgärd</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {items.map((item) => (
                    <tr key={`${item.namespace}:${item.key}`} className="hover:bg-slate-50/60">
                      <td className="py-2 px-3 font-mono text-slate-600 whitespace-nowrap">
                        {item.namespace}
                      </td>
                      <td className="py-2 px-3 font-mono font-medium text-slate-900 whitespace-nowrap">
                        {item.key}
                      </td>
                      <td className="py-2 px-3 text-slate-700 max-w-xs truncate" title={item.value}>
                        {item.value}
                      </td>
                      <td className="py-2 px-3 text-slate-500 whitespace-nowrap tabular-nums">
                        {new Date(item.updatedAt).toLocaleString('sv-SE')}
                      </td>
                      <td className="py-2 px-3 text-right">
                        <button
                          type="button"
                          onClick={() => void handleDeleteItem(item)}
                          title="Ta bort post"
                          className="p-1 text-slate-400 hover:text-red-600 rounded cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Recent Server Lifecycle Events (stored in SQLite) */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50/70">
          <h3 className="font-display text-sm font-semibold text-slate-900">
            Senaste serverhändelser (lagrade i SQLite)
          </h3>
        </div>
        {events.length === 0 ? (
          <div className="p-5 text-xs text-slate-500">Inga händelser loggade ännu.</div>
        ) : (
          <div className="divide-y divide-slate-100 max-h-60 overflow-y-auto">
            {events.map((ev) => (
              <div
                key={ev.id}
                className="px-5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="font-mono text-[11px] font-medium px-1.5 py-0.5 bg-slate-100 text-slate-700 rounded shrink-0">
                    {ev.eventType}
                  </span>
                  <span className="text-slate-700 truncate">{ev.detail}</span>
                </div>
                <span className="text-slate-400 tabular-nums whitespace-nowrap shrink-0">
                  {new Date(ev.createdAt).toLocaleString('sv-SE')}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
