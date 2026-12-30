import type { Express, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';

export interface ServerBackupDeps {
  dataDir: string;
  dataDirDisplay?: string;
  dataDirWritable?: boolean;
  customDataDir: boolean;
  exportSqliteItems: () => Array<{ namespace: string; key: string; value: string; updatedAt: string }>;
  mergeSqliteItems: (
    items: Array<{ namespace: string; key: string; value: string; updatedAt?: string }>
  ) => number;
  onEvent?: (type: string, detail: string) => void;
}

interface BackupPayload {
  version: 1;
  exportedAt: string;
  sites: Array<Record<string, unknown>>;
  hosting247: {
    monitors: Array<Record<string, unknown>>;
    tunnels: Array<Record<string, unknown>>;
  };
  localhostHotel: Array<Record<string, unknown>>;
  sqliteItems: Array<{ namespace: string; key: string; value: string; updatedAt: string }>;
}

function isSafeResolvedPath(baseDir: string, targetPath: string): boolean {
  const resolved = path.resolve(targetPath);
  return resolved.startsWith(baseDir + path.sep);
}

function readJsonSafe<T>(baseDir: string, filePath: string, fallback: T): T {
  try {
    if (!isSafeResolvedPath(baseDir, filePath) || !fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(baseDir: string, filePath: string, value: unknown, mode = 0o600): void {
  if (!isSafeResolvedPath(baseDir, filePath)) {
    throw new Error('Ogiltig filsökväg.');
  }
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode });
  fs.renameSync(tmp, filePath);
}

function mergeByKey(
  existing: Array<Record<string, unknown>>,
  incoming: Array<Record<string, unknown>>,
  keyField: string,
  maxItems: number
): { merged: Array<Record<string, unknown>>; addedOrUpdated: number } {
  const map = new Map<string, Record<string, unknown>>();
  for (const row of existing) {
    const k = typeof row?.[keyField] === 'string' ? row[keyField] : '';
    if (k) map.set(k, row);
  }
  let addedOrUpdated = 0;
  for (const row of incoming) {
    if (!row || typeof row !== 'object') continue;
    const k = typeof row[keyField] === 'string' ? String(row[keyField]).trim() : '';
    if (!k) continue;
    if (!map.has(k) && map.size >= maxItems) continue;
    map.set(k, row);
    addedOrUpdated += 1;
  }
  return { merged: Array.from(map.values()), addedOrUpdated };
}

export function registerBackupRoutes(app: Express, deps: ServerBackupDeps): void {
  const { dataDir } = deps;
  const sitesFile = path.resolve(dataDir, 'sites.json');
  const hostingFile = path.resolve(dataDir, 'hosting247.json');
  const hotelFile = path.resolve(dataDir, 'localhost-hotel.json');
  const backupDir = path.resolve(dataDir, 'backups');
  const latestBackupFile = path.resolve(backupDir, 'latest.json');

  const buildSnapshot = (): BackupPayload => {
    const sitesRaw = readJsonSafe<unknown>(dataDir, sitesFile, []);
    const hostingRaw = readJsonSafe<{ monitors?: unknown; tunnels?: unknown }>(
      dataDir,
      hostingFile,
      {}
    );
    const hotelRaw = readJsonSafe<unknown>(dataDir, hotelFile, []);
    const sqliteItems = deps.exportSqliteItems();

    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      sites: Array.isArray(sitesRaw) ? (sitesRaw as Array<Record<string, unknown>>) : [],
      hosting247: {
        monitors: Array.isArray(hostingRaw.monitors)
          ? (hostingRaw.monitors as Array<Record<string, unknown>>)
          : [],
        tunnels: Array.isArray(hostingRaw.tunnels)
          ? (hostingRaw.tunnels as Array<Record<string, unknown>>)
          : [],
      },
      // Contains hashed agent tokens only (never plaintext secrets or Cloudflare tokens)
      localhostHotel: Array.isArray(hotelRaw) ? (hotelRaw as Array<Record<string, unknown>>) : [],
      sqliteItems,
    };
  };

  const hasMeaningfulData = (snap: BackupPayload): boolean =>
    snap.sites.length > 0 ||
    snap.hosting247.monitors.length > 0 ||
    snap.hosting247.tunnels.length > 0 ||
    snap.localhostHotel.length > 0 ||
    snap.sqliteItems.length > 0;

  const saveLatestSnapshot = () => {
    try {
      const snap = buildSnapshot();
      // Never overwrite a populated backup with an empty snapshot
      if (!hasMeaningfulData(snap)) return;
      writeJsonAtomic(dataDir, latestBackupFile, snap, 0o600);
    } catch {
      // non-fatal background snapshot
    }
  };

  // Take an automatic snapshot on boot & every 15 minutes
  saveLatestSnapshot();
  const snapTimer = setInterval(saveLatestSnapshot, 15 * 60_000);
  if (typeof snapTimer.unref === 'function') snapTimer.unref();

  app.get('/api/server/storage', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const snap = buildSnapshot();
    let backupUpdatedAt: string | null = null;
    try {
      if (isSafeResolvedPath(dataDir, latestBackupFile) && fs.existsSync(latestBackupFile)) {
        backupUpdatedAt = fs.statSync(latestBackupFile).mtime.toISOString();
      }
    } catch {
      backupUpdatedAt = null;
    }
    res.json({
      persistentEnvSet: deps.customDataDir,
      dataDirDisplay: deps.dataDirDisplay || (deps.customDataDir ? 'DATA_DIR' : './data'),
      dataDirWritable: deps.dataDirWritable !== false,
      storageLabel: deps.customDataDir
        ? `Permanent DATA_DIR aktiv (${deps.dataDirDisplay || 'anpassad mapp'})`
        : 'Aktiv DATA_DIR: ./data — sätt miljövariabeln DATA_DIR för egen permanent mapp (t.ex. /var/data)',
      storedItems: [
        'sites.json',
        'site-assets/',
        'hosting247.json',
        'localhost-hotel.json',
        'nordvard.sqlite',
        'videos/',
        'backups/',
      ],
      backupExists: Boolean(backupUpdatedAt),
      backupUpdatedAt,
      counts: {
        sites: snap.sites.length,
        monitors: snap.hosting247.monitors.length,
        tunnels: snap.hosting247.tunnels.length,
        localhostRooms: snap.localhostHotel.length,
        sqliteItems: snap.sqliteItems.length,
      },
    });
  });

  app.get('/api/server/backup/export', (_req: Request, res: Response) => {
    const snap = buildSnapshot();
    const datePart = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="nordvard-backup-${datePart}.json"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(JSON.stringify(snap, null, 2));
  });

  app.post('/api/server/backup/import', (req: Request, res: Response) => {
    const payload = req.body as Partial<BackupPayload> | undefined;
    if (!payload || typeof payload !== 'object' || payload.version !== 1) {
      res.status(400).json({
        error: 'Ogiltig backupfil. Välj en JSON-fil exporterad från NordVärd.',
      });
      return;
    }

    try {
      let sitesRestored = 0;
      if (Array.isArray(payload.sites)) {
        const existingSites = readJsonSafe<Array<Record<string, unknown>>>(dataDir, sitesFile, []);
        const validIncomingSites = payload.sites.filter(
          (row) => row && typeof row === 'object' && typeof row.html === 'string' && row.html.length > 0
        );
        const { merged, addedOrUpdated } = mergeByKey(
          Array.isArray(existingSites) ? existingSites : [],
          validIncomingSites,
          'slug',
          100
        );
        writeJsonAtomic(dataDir, sitesFile, merged, 0o644);
        sitesRestored = addedOrUpdated;
      }

      let monitorsRestored = 0;
      let tunnelsRestored = 0;
      if (payload.hosting247 && typeof payload.hosting247 === 'object') {
        const existingHosting = readJsonSafe<{
          monitors?: Array<Record<string, unknown>>;
          tunnels?: Array<Record<string, unknown>>;
        }>(dataDir, hostingFile, { monitors: [], tunnels: [] });

        const monMerged = mergeByKey(
          Array.isArray(existingHosting.monitors) ? existingHosting.monitors : [],
          Array.isArray(payload.hosting247.monitors) ? payload.hosting247.monitors : [],
          'id',
          80
        );
        const tunMerged = mergeByKey(
          Array.isArray(existingHosting.tunnels) ? existingHosting.tunnels : [],
          Array.isArray(payload.hosting247.tunnels) ? payload.hosting247.tunnels : [],
          'slug',
          80
        );
        writeJsonAtomic(
          dataDir,
          hostingFile,
          { monitors: monMerged.merged, tunnels: tunMerged.merged },
          0o600
        );
        monitorsRestored = monMerged.addedOrUpdated;
        tunnelsRestored = tunMerged.addedOrUpdated;
      }

      let roomsRestored = 0;
      if (Array.isArray(payload.localhostHotel)) {
        const existingRooms = readJsonSafe<Array<Record<string, unknown>>>(dataDir, hotelFile, []);
        const { merged, addedOrUpdated } = mergeByKey(
          Array.isArray(existingRooms) ? existingRooms : [],
          payload.localhostHotel,
          'slug',
          40
        );
        writeJsonAtomic(dataDir, hotelFile, merged, 0o600);
        roomsRestored = addedOrUpdated;
      }

      const sqliteRestored = Array.isArray(payload.sqliteItems)
        ? deps.mergeSqliteItems(payload.sqliteItems)
        : 0;

      saveLatestSnapshot();
      deps.onEvent?.(
        'backup_restored',
        `Återställde ${sitesRestored} sidor, ${monitorsRestored} 24/7-övervakningar, ${tunnelsRestored} tunnlar, ${roomsRestored} localhost-rum, ${sqliteRestored} SQLite-poster`
      );

      res.json({
        ok: true,
        restored: {
          sites: sitesRestored,
          monitors: monitorsRestored,
          tunnels: tunnelsRestored,
          localhostRooms: roomsRestored,
          sqliteItems: sqliteRestored,
        },
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Kunde inte återställa backupfilen.',
      });
    }
  });
}
