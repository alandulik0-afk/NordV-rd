import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from './firebase';

export interface CloudBackupCounts {
  sites: number;
  monitors: number;
  tunnels: number;
  localhostRooms: number;
  sqliteItems: number;
}

export interface CloudBackupMeta {
  updatedAt: string | null;
  counts: CloudBackupCounts;
}

interface RawServerBackup {
  version: number;
  exportedAt?: string;
  sites?: Array<Record<string, unknown>>;
  hosting247?: {
    monitors?: Array<Record<string, unknown>>;
    tunnels?: Array<Record<string, unknown>>;
  };
  localhostHotel?: Array<Record<string, unknown>>;
  sqliteItems?: Array<{
    namespace: string;
    key: string;
    value: string;
    updatedAt: string;
  }>;
}

const BACKUP_COLLECTION = 'server_backups';
const MAX_SAFE_BYTES = 800_000;

function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefined(v);
      }
    }
    return out as T;
  }
  return value;
}

function estimateBytes(obj: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(obj)).byteLength;
  } catch {
    return Infinity;
  }
}

function hasAnyData(counts: CloudBackupCounts): boolean {
  return (
    counts.sites > 0 ||
    counts.monitors > 0 ||
    counts.tunnels > 0 ||
    counts.localhostRooms > 0 ||
    counts.sqliteItems > 0
  );
}

function compactMonitors(raw: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return raw.slice(0, 80).map((m) => {
    const copy = { ...m };
    if (Array.isArray(copy.checks) && copy.checks.length > 24) {
      copy.checks = copy.checks.slice(0, 24);
    }
    return stripUndefined(copy);
  });
}

function compactTunnels(raw: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return raw.slice(0, 80).map((t) => stripUndefined({ ...t }));
}

function compactRooms(raw: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  // Server export never contains plaintext agent tokens or Cloudflare secrets (hashed tokenHash only)
  return raw.slice(0, 40).map((r) => stripUndefined({ ...r }));
}

function compactSqlite(
  raw: Array<{ namespace: string; key: string; value: string; updatedAt: string }>
): Array<{ namespace: string; key: string; value: string; updatedAt: string }> {
  return raw.slice(0, 500).map((item) =>
    stripUndefined({
      namespace: String(item.namespace ?? 'default'),
      key: String(item.key ?? ''),
      value: String(item.value ?? ''),
      updatedAt: String(item.updatedAt ?? new Date().toISOString()),
    })
  );
}

function buildCompactPayload(raw: RawServerBackup) {
  const monitors = compactMonitors(Array.isArray(raw.hosting247?.monitors) ? raw.hosting247.monitors : []);
  const tunnels = compactTunnels(Array.isArray(raw.hosting247?.tunnels) ? raw.hosting247.tunnels : []);
  const localhostHotel = compactRooms(Array.isArray(raw.localhostHotel) ? raw.localhostHotel : []);
  const sqliteItems = compactSqlite(Array.isArray(raw.sqliteItems) ? raw.sqliteItems : []);

  let sites: Array<Record<string, unknown>> = Array.isArray(raw.sites)
    ? raw.sites
        .filter((s) => s && typeof s === 'object' && typeof s.html === 'string' && s.html.length > 0)
        .slice(0, 100)
        .map((s) => stripUndefined({ ...s }))
    : [];

  let payload = {
    hosting247: { monitors, tunnels },
    localhostHotel,
    sqliteItems,
    sites,
  };

  // Keep well below Firestore's 1 MiB document limit.
  // Cloud-published sites already live individually in /sites/{slug}.
  if (estimateBytes(payload) > MAX_SAFE_BYTES && sites.length > 0) {
    const fittedSites: Array<Record<string, unknown>> = [];
    for (const s of sites) {
      const candidate = { ...payload, sites: [...fittedSites, s] };
      if (estimateBytes(candidate) <= MAX_SAFE_BYTES) {
        fittedSites.push(s);
      }
    }
    sites = fittedSites;
    payload = { ...payload, sites };
  }

  // If still huge because of sqliteItems values, trim largest history checks first.
  if (estimateBytes(payload) > MAX_SAFE_BYTES) {
    const slimMonitors = monitors.map((m) => stripUndefined({ ...m, checks: [] }));
    payload = {
      ...payload,
      hosting247: { monitors: slimMonitors, tunnels },
    };
  }

  const counts: CloudBackupCounts = {
    sites: payload.sites.length,
    monitors: payload.hosting247.monitors.length,
    tunnels: payload.hosting247.tunnels.length,
    localhostRooms: payload.localhostHotel.length,
    sqliteItems: payload.sqliteItems.length,
  };

  return { payload, counts };
}

function parseTimestamp(val: unknown): string | null {
  if (!val) return null;
  if (typeof val === 'object' && 'toDate' in (val as Record<string, unknown>)) {
    const d = (val as { toDate: () => Date }).toDate();
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof val === 'string') return val;
  return null;
}

export async function getCloudBackupMeta(uid: string): Promise<CloudBackupMeta | null> {
  const snap = await getDoc(doc(db, BACKUP_COLLECTION, uid));
  if (!snap.exists()) return null;
  const data = snap.data() as {
    updatedAt?: unknown;
    counts?: Partial<CloudBackupCounts>;
  };
  return {
    updatedAt: parseTimestamp(data.updatedAt),
    counts: {
      sites: Number(data.counts?.sites || 0),
      monitors: Number(data.counts?.monitors || 0),
      tunnels: Number(data.counts?.tunnels || 0),
      localhostRooms: Number(data.counts?.localhostRooms || 0),
      sqliteItems: Number(data.counts?.sqliteItems || 0),
    },
  };
}

export async function saveServerBackupToCloud(
  uid: string,
  options?: { allowEmptyOverwrite?: boolean }
): Promise<{ saved: boolean; skippedEmpty: boolean; counts: CloudBackupCounts; updatedAt: string }> {
  const res = await fetch('/api/server/backup/export', { cache: 'no-store' });
  if (!res.ok) {
    throw new Error('Kunde inte hämta serverns säkerhetskopia.');
  }
  const raw = (await res.json()) as RawServerBackup;
  const { payload, counts } = buildCompactPayload(raw);

  // Never overwrite an existing populated cloud backup with an empty ephemeral server snapshot.
  if (!options?.allowEmptyOverwrite && !hasAnyData(counts)) {
    return {
      saved: false,
      skippedEmpty: true,
      counts,
      updatedAt: new Date().toISOString(),
    };
  }

  await setDoc(doc(db, BACKUP_COLLECTION, uid), {
    ownerId: uid,
    version: 1,
    counts,
    hosting247: payload.hosting247,
    localhostHotel: payload.localhostHotel,
    sqliteItems: payload.sqliteItems,
    sites: payload.sites,
    updatedAt: serverTimestamp(),
  });

  return {
    saved: true,
    skippedEmpty: false,
    counts,
    updatedAt: new Date().toISOString(),
  };
}

export async function restoreServerBackupFromCloud(uid: string): Promise<{
  found: boolean;
  restored: CloudBackupCounts;
  updatedAt: string | null;
}> {
  const snap = await getDoc(doc(db, BACKUP_COLLECTION, uid));
  if (!snap.exists()) {
    return {
      found: false,
      restored: { sites: 0, monitors: 0, tunnels: 0, localhostRooms: 0, sqliteItems: 0 },
      updatedAt: null,
    };
  }

  const data = snap.data() as {
    version?: number;
    hosting247?: { monitors?: unknown; tunnels?: unknown };
    localhostHotel?: unknown;
    sqliteItems?: unknown;
    sites?: unknown;
    updatedAt?: unknown;
  };

  const importBody = {
    version: 1,
    exportedAt: parseTimestamp(data.updatedAt) || new Date().toISOString(),
    sites: Array.isArray(data.sites) ? data.sites : [],
    hosting247: {
      monitors: Array.isArray(data.hosting247?.monitors) ? data.hosting247.monitors : [],
      tunnels: Array.isArray(data.hosting247?.tunnels) ? data.hosting247.tunnels : [],
    },
    localhostHotel: Array.isArray(data.localhostHotel) ? data.localhostHotel : [],
    sqliteItems: Array.isArray(data.sqliteItems) ? data.sqliteItems : [],
  };

  const res = await fetch('/api/server/backup/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(importBody),
  });
  const result = (await res.json().catch(() => ({}))) as {
    error?: string;
    restored?: Partial<CloudBackupCounts>;
  };
  if (!res.ok) {
    throw new Error(result.error || 'Kunde inte återställa från molnet.');
  }

  return {
    found: true,
    restored: {
      sites: Number(result.restored?.sites || 0),
      monitors: Number(result.restored?.monitors || 0),
      tunnels: Number(result.restored?.tunnels || 0),
      localhostRooms: Number(result.restored?.localhostRooms || 0),
      sqliteItems: Number(result.restored?.sqliteItems || 0),
    },
    updatedAt: parseTimestamp(data.updatedAt),
  };
}
