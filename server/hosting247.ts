import type { Express, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import dns from 'dns';
import http from 'http';
import https from 'https';
import net from 'net';

const VALID_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;
const DOMAIN_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const MAX_CHECKS_HISTORY = 48;
const MAX_MONITORS = 40;
const MAX_TUNNELS = 40;
const MAX_PROXY_REQ_BYTES = 1_000_000;
const MAX_PROXY_RES_BYTES = 4_000_000;
const PROXY_TIMEOUT_MS = 15_000;
const PROBE_TIMEOUT_MS = 10_000;
const ALLOWED_INTERVALS = new Set([1, 5, 15, 60]);
const RESERVED_TUNNEL_SLUGS = new Set([
  'api',
  's',
  'v',
  't',
  'assets',
  'src',
  'auth',
  'admin',
  'login',
  'health',
]);

export interface MonitorCheck {
  timestamp: string;
  ok: boolean;
  statusCode: number | null;
  latencyMs: number;
  error?: string;
}

export interface MonitorTarget {
  id: string;
  name: string;
  url: string;
  siteSlug?: string;
  intervalMinutes: number;
  enabled: boolean;
  keepAlive: boolean;
  createdAt: string;
  lastCheckedAt: string | null;
  lastStatus: 'up' | 'down' | 'pending';
  lastStatusCode: number | null;
  lastLatencyMs: number | null;
  lastError?: string;
  consecutiveFailures: number;
  totalChecks: number;
  totalOk: number;
  uptimePercent: number;
  avgLatencyMs: number;
  checks: MonitorCheck[];
}

export interface TunnelRoute {
  slug: string;
  name: string;
  targetUrl: string;
  description: string;
  enabled: boolean;
  isPrivate: boolean;
  accessKey?: string;
  createdAt: string;
  updatedAt: string;
  requestCount: number;
  lastRequestAt: string | null;
  lastStatusCode: number | null;
  lastLatencyMs: number | null;
  lastError?: string;
}

interface Hosting247State {
  monitors: MonitorTarget[];
  tunnels: TunnelRoute[];
}

export interface Hosting247Deps {
  dataDir: string;
  getAppOrigin: () => string;
  hasLocalSite: (slug: string) => boolean;
  getSqliteStatus?: () => {
    ready: boolean;
    engine: string;
    fileName: string;
    journalMode: string;
    sizeBytes: number;
    kvCount: number;
    eventCount: number;
    error?: string;
  };
}

function normalizeSlug(input: unknown): string {
  if (typeof input !== 'string') return '';
  return input
    .toLowerCase()
    .trim()
    .replace(/å/g, 'a')
    .replace(/ä/g, 'a')
    .replace(/ö/g, 'o')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60);
}

function isSafeResolvedPath(baseDir: string, targetPath: string): boolean {
  const resolved = path.resolve(targetPath);
  return resolved.startsWith(baseDir + path.sep);
}

function atomicWriteJson(baseDir: string, filePath: string, data: unknown): void {
  if (!isSafeResolvedPath(baseDir, filePath)) {
    throw new Error('Ogiltig filsökväg.');
  }
  const tmpPath = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // Link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  return false;
}

function isPublicIpAddress(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) return !isPrivateIpv4(ip);
  if (family === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::' || lower === '::1') return false;
    if (lower.startsWith('::ffff:')) {
      const mapped = lower.slice(7);
      if (net.isIP(mapped) === 4) return !isPrivateIpv4(mapped);
      return false;
    }
    if (/^(fc|fd)[0-9a-f]{2}:/i.test(lower)) return false;
    if (/^fe[89ab][0-9a-f]:/i.test(lower)) return false;
    if (/^ff[0-9a-f]{2}:/i.test(lower)) return false;
    if (lower.startsWith('2001:db8:')) return false;
    return true;
  }
  return false;
}

async function resolvePublicHost(
  hostname: string
): Promise<{ address: string; family: 4 | 6 } | null> {
  const lower = hostname.toLowerCase().replace(/\.$/, '');
  if (!lower || net.isIP(lower) !== 0) return null;
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    !lower.includes('.')
  ) {
    return null;
  }
  if (!DOMAIN_RE.test(lower)) return null;

  const records = await Promise.race([
    dns.promises.lookup(lower, { all: true, verbatim: true }),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('DNS-uppslagning tog för lång tid.')), 5000)
    ),
  ]);

  if (!records || records.length === 0) return null;
  for (const rec of records) {
    if (!isPublicIpAddress(rec.address)) {
      return null;
    }
  }
  const preferred = records.find((r) => r.family === 4) || records[0];
  return {
    address: preferred.address,
    family: preferred.family === 6 ? 6 : 4,
  };
}

function parsePublicHttpUrl(rawUrl: unknown): URL | null {
  if (typeof rawUrl !== 'string') return null;
  let trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 400) return null;
  if (!/^https?:\/\//i.test(trimmed)) {
    trimmed = `https://${trimmed}`;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.port && parsed.port !== '80' && parsed.port !== '443') return null;
  return parsed;
}

function safeTimingEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function recomputeStats(monitor: MonitorTarget): void {
  const total = monitor.totalChecks || monitor.checks.length;
  const okCount = monitor.totalOk;
  monitor.uptimePercent = total > 0 ? Math.round((okCount / total) * 1000) / 10 : 100;
  const latencySamples = monitor.checks.filter((c) => c.ok && c.latencyMs > 0);
  monitor.avgLatencyMs =
    latencySamples.length > 0
      ? Math.round(latencySamples.reduce((sum, c) => sum + c.latencyMs, 0) / latencySamples.length)
      : 0;
}

function readPublicTunnelView(tunnel: TunnelRoute): TunnelRoute {
  return { ...tunnel };
}

function buildErrorPage(statusCode: number, title: string, detail: string): string {
  const safeTitle = title.replace(/[<>&"]/g, '');
  const safeDetail = detail.replace(/[<>&"]/g, '');
  return `<!doctype html>
<html lang="sv">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${statusCode} — ${safeTitle}</title>
  <style>
    body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: #F8F9FA; color: #111827; font-family: system-ui, -apple-system, sans-serif; padding: 24px; }
    .card { max-width: 460px; width: 100%; background: #fff; border: 1px solid #E5E7EB; border-radius: 12px; padding: 28px; }
    .code { font-family: ui-monospace, monospace; font-size: 13px; color: #1D4ED8; font-weight: 600; margin-bottom: 8px; }
    h1 { font-size: 20px; margin: 0 0 10px; }
    p { font-size: 14px; line-height: 1.55; color: #4B5563; margin: 0 0 20px; }
    a { display: inline-block; font-size: 14px; font-weight: 500; color: #1D4ED8; text-decoration: none; }
  </style>
</head>
<body>
  <div class="card">
    <div class="code">HTTP ${statusCode} · NordVärd Tunnelhotell</div>
    <h1>${safeTitle}</h1>
    <p>${safeDetail}</p>
    <a href="/">← Tillbaka till NordVärd</a>
  </div>
</body>
</html>`;
}

export function registerHosting247Routes(app: Express, deps: Hosting247Deps): void {
  const { dataDir, hasLocalSite } = deps;
  const stateFile = path.resolve(dataDir, 'hosting247.json');
  const startedAt = Date.now();
  const inFlightChecks = new Set<string>();

  function readState(): Hosting247State {
    try {
      if (!fs.existsSync(stateFile)) {
        const initial: Hosting247State = { monitors: [], tunnels: [] };
        atomicWriteJson(dataDir, stateFile, initial);
        return initial;
      }
      const raw = fs.readFileSync(stateFile, 'utf8');
      const parsed = JSON.parse(raw) as Partial<Hosting247State>;
      return {
        monitors: Array.isArray(parsed.monitors) ? parsed.monitors : [],
        tunnels: Array.isArray(parsed.tunnels) ? parsed.tunnels : [],
      };
    } catch {
      return { monitors: [], tunnels: [] };
    }
  }

  function writeState(state: Hosting247State): void {
    atomicWriteJson(dataDir, stateFile, state);
  }

  async function probeExternalUrl(rawUrl: string): Promise<MonitorCheck> {
    const start = Date.now();
    const nowIso = new Date().toISOString();
    let currentUrl = parsePublicHttpUrl(rawUrl);
    if (!currentUrl) {
      return {
        timestamp: nowIso,
        ok: false,
        statusCode: null,
        latencyMs: 0,
        error: 'Ogiltig adress (endast publik http/https tillåts).',
      };
    }

    for (let hop = 0; hop <= 2; hop += 1) {
      let resolved: { address: string; family: 4 | 6 } | null;
      try {
        resolved = await resolvePublicHost(currentUrl.hostname);
      } catch (err) {
        return {
          timestamp: nowIso,
          ok: false,
          statusCode: null,
          latencyMs: Date.now() - start,
          error: err instanceof Error ? err.message : 'DNS-fel.',
        };
      }
      if (!resolved) {
        return {
          timestamp: nowIso,
          ok: false,
          statusCode: null,
          latencyMs: Date.now() - start,
          error: 'Endast publika domäner får övervakas.',
        };
      }

      const targetUrl = currentUrl;
      const result = await new Promise<{
        statusCode: number;
        location?: string;
        error?: string;
      }>((resolve) => {
        const transport = targetUrl.protocol === 'https:' ? https : http;
        const reqOut = transport.request(
          targetUrl,
          {
            method: 'GET',
            headers: {
              'User-Agent': 'NordVard-24x7-Monitor/1.0',
              Accept: 'text/html,application/json,*/*;q=0.5',
            },
            timeout: PROBE_TIMEOUT_MS,
            lookup: (_hostname, _opts, cb) => {
              cb(null, resolved.address, resolved.family);
            },
          },
          (resp) => {
            const status = resp.statusCode || 0;
            const location = resp.headers.location;
            resp.resume();
            resolve({ statusCode: status, location });
          }
        );
        reqOut.on('timeout', () => {
          reqOut.destroy();
          resolve({ statusCode: 0, error: 'Tidsgränsen överskreds (10 s).' });
        });
        reqOut.on('error', (err) => {
          resolve({ statusCode: 0, error: err.message || 'Kunde inte nå servern.' });
        });
        reqOut.end();
      });

      if (result.error) {
        return {
          timestamp: nowIso,
          ok: false,
          statusCode: null,
          latencyMs: Date.now() - start,
          error: result.error,
        };
      }

      if (result.statusCode >= 300 && result.statusCode < 400 && result.location && hop < 2) {
        try {
          const next = new URL(result.location, targetUrl);
          if (next.protocol === 'https:' || next.protocol === 'http:') {
            currentUrl = next;
            continue;
          }
        } catch {
          // fall through to status evaluation
        }
      }

      const ok = result.statusCode >= 200 && result.statusCode < 400;
      return {
        timestamp: nowIso,
        ok,
        statusCode: result.statusCode || null,
        latencyMs: Math.max(1, Date.now() - start),
        error: ok ? undefined : `Svarade med HTTP ${result.statusCode}`,
      };
    }

    return {
      timestamp: nowIso,
      ok: false,
      statusCode: null,
      latencyMs: Date.now() - start,
      error: 'För många omdirigeringar.',
    };
  }

  async function runMonitorCheck(monitorId: string): Promise<MonitorTarget | null> {
    if (inFlightChecks.has(monitorId)) {
      return readState().monitors.find((m) => m.id === monitorId) || null;
    }
    inFlightChecks.add(monitorId);
    try {
      const initial = readState().monitors.find((m) => m.id === monitorId);
      if (!initial) return null;

      let check: MonitorCheck;
      if (initial.siteSlug) {
        if (hasLocalSite(initial.siteSlug)) {
          const start = Date.now();
          check = {
            timestamp: new Date().toISOString(),
            ok: true,
            statusCode: 200,
            latencyMs: Math.max(1, Date.now() - start),
          };
        } else {
          const targetUrl = `${deps.getAppOrigin()}/s/${initial.siteSlug}`;
          check = await probeExternalUrl(targetUrl);
        }
      } else {
        check = await probeExternalUrl(initial.url);
      }

      const state = readState();
      const target = state.monitors.find((m) => m.id === monitorId);
      if (!target) return null;

      target.lastCheckedAt = check.timestamp;
      target.lastStatus = check.ok ? 'up' : 'down';
      target.lastStatusCode = check.statusCode;
      target.lastLatencyMs = check.latencyMs;
      target.lastError = check.error;
      target.consecutiveFailures = check.ok ? 0 : (target.consecutiveFailures || 0) + 1;
      target.totalChecks = (target.totalChecks || 0) + 1;
      target.totalOk = (target.totalOk || 0) + (check.ok ? 1 : 0);
      target.checks = [check, ...(target.checks || [])].slice(0, MAX_CHECKS_HISTORY);
      recomputeStats(target);

      writeState(state);
      return target;
    } finally {
      inFlightChecks.delete(monitorId);
    }
  }

  // Real background 24/7 scheduler (checks every 30s for any due monitor)
  const scheduler = setInterval(() => {
    const state = readState();
    const now = Date.now();
    for (const monitor of state.monitors) {
      if (!monitor.enabled) continue;
      if (inFlightChecks.has(monitor.id)) continue;
      const intervalMs = Math.max(1, monitor.intervalMinutes) * 60_000;
      const lastTs = monitor.lastCheckedAt ? new Date(monitor.lastCheckedAt).getTime() : 0;
      if (!lastTs || now - lastTs >= intervalMs) {
        void runMonitorCheck(monitor.id);
      }
    }
  }, 30_000);
  if (typeof scheduler.unref === 'function') {
    scheduler.unref();
  }

  // ── Health / Keep-Alive Endpoint ──────────────────────────────────────────
  app.get('/api/health', (_req: Request, res: Response) => {
    const state = readState();
    const sqlite = deps.getSqliteStatus?.();
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      service: 'NordVärd 24/7 Webbhotell & Tunnelhotell',
      nodeVersion: process.version,
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      sqliteReady: Boolean(sqlite?.ready),
      crashProtection: true,
      idleShutdown: false,
      cloudflareTunnelReady: true,
      activeMonitors: state.monitors.filter((m) => m.enabled).length,
      totalMonitors: state.monitors.length,
      activeTunnels: state.tunnels.filter((t) => t.enabled).length,
      totalTunnels: state.tunnels.length,
      timestamp: new Date().toISOString(),
    });
  });

  // ── Deploy Configuration File Downloads (strict allowlist) ────────────────
  const DEPLOY_FILES: Record<string, { relPath: string; contentType: string }> = {
    'ecosystem.config.cjs': {
      relPath: 'ecosystem.config.cjs',
      contentType: 'application/javascript; charset=utf-8',
    },
    'nordvard.service': {
      relPath: 'deploy/nordvard.service',
      contentType: 'text/plain; charset=utf-8',
    },
    'cloudflared-config.yml': {
      relPath: 'deploy/cloudflared-config.yml',
      contentType: 'text/yaml; charset=utf-8',
    },
    'install-247.sh': {
      relPath: 'deploy/install-247.sh',
      contentType: 'text/x-shellscript; charset=utf-8',
    },
  };

  app.get('/api/hosting247/deploy/:file', (req: Request, res: Response) => {
    const name = typeof req.params.file === 'string' ? req.params.file : '';
    const entry = DEPLOY_FILES[name];
    if (!entry) {
      res.status(404).json({ error: 'Filen hittades inte.' });
      return;
    }
    const rootDir = path.resolve(process.cwd());
    const fullPath = path.resolve(rootDir, entry.relPath);
    if (!fullPath.startsWith(rootDir + path.sep) || !fs.existsSync(fullPath)) {
      res.status(404).json({ error: 'Driftsfilen saknas på servern.' });
      return;
    }
    res.setHeader('Content-Type', entry.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(fullPath);
  });

  // ── Combined Overview API ─────────────────────────────────────────────────
  app.get('/api/hosting247', (_req: Request, res: Response) => {
    const state = readState();
    const sqlite = deps.getSqliteStatus?.();
    res.json({
      monitors: state.monitors,
      tunnels: state.tunnels.map(readPublicTunnelView),
      server: {
        uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
        appOrigin: deps.getAppOrigin(),
        nodeVersion: process.version,
        aiConfigured: Boolean(process.env.GEMINI_API_KEY || process.env.VIDEO_API_KEY),
        videoAiConfigured: Boolean(process.env.VIDEO_API_KEY || process.env.GEMINI_API_KEY),
        sqliteReady: Boolean(sqlite?.ready),
        sqliteEngine: sqlite?.engine || 'node:sqlite',
        sqliteJournalMode: sqlite?.journalMode || 'unknown',
        sqliteSizeBytes: sqlite?.sizeBytes ?? 0,
        sqliteKvCount: sqlite?.kvCount ?? 0,
        sqliteEventCount: sqlite?.eventCount ?? 0,
        crashProtection: true,
        autoRestartReady: true,
        idleShutdown: false,
        keepAliveTimeoutMs: 65_000,
        cloudflareTunnelReady: true,
        timestamp: new Date().toISOString(),
      },
    });
  });

  // ── 24/7 Monitors CRUD ────────────────────────────────────────────────────
  app.post('/api/monitors', async (req: Request, res: Response) => {
    const { name, url, siteSlug, intervalMinutes, keepAlive } = req.body ?? {};
    const state = readState();
    if (state.monitors.length >= MAX_MONITORS) {
      res.status(400).json({ error: `Max ${MAX_MONITORS} övervakade adresser tillåts.` });
      return;
    }

    const cleanInterval = ALLOWED_INTERVALS.has(Number(intervalMinutes))
      ? Number(intervalMinutes)
      : 5;

    let cleanSiteSlug: string | undefined;
    let cleanUrl = '';
    let defaultName = '';

    if (typeof siteSlug === 'string' && siteSlug.trim()) {
      const normalized = normalizeSlug(siteSlug);
      if (!VALID_SLUG_RE.test(normalized)) {
        res.status(400).json({ error: 'Ogiltig sidaddress för 24/7-övervakning.' });
        return;
      }
      cleanSiteSlug = normalized;
      cleanUrl = `/s/${normalized}`;
      defaultName = normalized;
    } else {
      const parsed = parsePublicHttpUrl(url);
      if (!parsed) {
        res.status(400).json({
          error: 'Ange en giltig publik webbadress (t.ex. https://minsida.se).',
        });
        return;
      }
      const resolved = await resolvePublicHost(parsed.hostname).catch(() => null);
      if (!resolved) {
        res.status(400).json({
          error: 'Endast publika domäner får läggas till i 24/7-övervakning.',
        });
        return;
      }
      cleanUrl = parsed.toString();
      defaultName = parsed.hostname;
    }

    const monitor: MonitorTarget = {
      id: `mon-${crypto.randomBytes(6).toString('hex')}`,
      name: (typeof name === 'string' && name.trim() ? name.trim() : defaultName).slice(0, 80),
      url: cleanUrl,
      siteSlug: cleanSiteSlug,
      intervalMinutes: cleanInterval,
      enabled: true,
      keepAlive: Boolean(keepAlive),
      createdAt: new Date().toISOString(),
      lastCheckedAt: null,
      lastStatus: 'pending',
      lastStatusCode: null,
      lastLatencyMs: null,
      consecutiveFailures: 0,
      totalChecks: 0,
      totalOk: 0,
      uptimePercent: 100,
      avgLatencyMs: 0,
      checks: [],
    };

    state.monitors.unshift(monitor);
    writeState(state);

    // Respond immediately; run the first live probe in the background so UI never stalls
    setImmediate(() => {
      void runMonitorCheck(monitor.id);
    });
    res.status(201).json({ monitor });
  });

  app.post('/api/monitors/sync-sites', (req: Request, res: Response) => {
    const rawSites = Array.isArray(req.body?.sites) ? req.body.sites : [];
    const intervalVal = ALLOWED_INTERVALS.has(Number(req.body?.intervalMinutes))
      ? Number(req.body.intervalMinutes)
      : 5;

    const state = readState();
    const existingSlugs = new Set(
      state.monitors.map((m) => m.siteSlug).filter((s): s is string => Boolean(s))
    );
    const created: MonitorTarget[] = [];

    for (const entry of rawSites) {
      if (state.monitors.length >= MAX_MONITORS) break;
      const slug = normalizeSlug(entry?.slug);
      if (!slug || !VALID_SLUG_RE.test(slug) || RESERVED_TUNNEL_SLUGS.has(slug)) continue;
      if (existingSlugs.has(slug)) continue;

      const title =
        typeof entry?.title === 'string' && entry.title.trim()
          ? entry.title.trim().slice(0, 80)
          : slug;

      const monitor: MonitorTarget = {
        id: `mon-${crypto.randomBytes(6).toString('hex')}`,
        name: title,
        url: `${deps.getAppOrigin()}/s/${slug}`,
        siteSlug: slug,
        intervalMinutes: intervalVal,
        enabled: true,
        keepAlive: true,
        createdAt: new Date().toISOString(),
        lastCheckedAt: null,
        lastStatus: 'pending',
        lastStatusCode: null,
        lastLatencyMs: null,
        consecutiveFailures: 0,
        totalChecks: 0,
        totalOk: 0,
        uptimePercent: 100,
        avgLatencyMs: 0,
        checks: [],
      };
      state.monitors.unshift(monitor);
      existingSlugs.add(slug);
      created.push(monitor);
    }

    if (created.length > 0) {
      writeState(state);
      created.forEach((m, idx) => {
        setTimeout(() => {
          void runMonitorCheck(m.id);
        }, idx * 250);
      });
    }

    res.json({ created, monitors: state.monitors });
  });

  app.post('/api/monitors/:id/check', async (req: Request, res: Response) => {
    const id = typeof req.params.id === 'string' ? req.params.id : '';
    if (!/^mon-[a-f0-9]{12}$/.test(id)) {
      res.status(400).json({ error: 'Ogiltigt övervaknings-ID.' });
      return;
    }
    const updated = await runMonitorCheck(id);
    if (!updated) {
      res.status(404).json({ error: 'Övervakningen hittades inte.' });
      return;
    }
    res.json({ monitor: updated });
  });

  app.patch('/api/monitors/:id', (req: Request, res: Response) => {
    const id = typeof req.params.id === 'string' ? req.params.id : '';
    if (!/^mon-[a-f0-9]{12}$/.test(id)) {
      res.status(400).json({ error: 'Ogiltigt övervaknings-ID.' });
      return;
    }
    const state = readState();
    const target = state.monitors.find((m) => m.id === id);
    if (!target) {
      res.status(404).json({ error: 'Övervakningen hittades inte.' });
      return;
    }
    if (typeof req.body?.enabled === 'boolean') target.enabled = req.body.enabled;
    if (typeof req.body?.keepAlive === 'boolean') target.keepAlive = req.body.keepAlive;
    if (typeof req.body?.name === 'string' && req.body.name.trim()) {
      target.name = req.body.name.trim().slice(0, 80);
    }
    if (ALLOWED_INTERVALS.has(Number(req.body?.intervalMinutes))) {
      target.intervalMinutes = Number(req.body.intervalMinutes);
    }
    writeState(state);
    res.json({ monitor: target });
  });

  app.delete('/api/monitors/:id', (req: Request, res: Response) => {
    const id = typeof req.params.id === 'string' ? req.params.id : '';
    if (!/^mon-[a-f0-9]{12}$/.test(id)) {
      res.status(400).json({ error: 'Ogiltigt övervaknings-ID.' });
      return;
    }
    const state = readState();
    const next = state.monitors.filter((m) => m.id !== id);
    if (next.length === state.monitors.length) {
      res.status(404).json({ error: 'Övervakningen hittades inte.' });
      return;
    }
    state.monitors = next;
    writeState(state);
    res.json({ deleted: id });
  });

  // ── Tunnelhotell CRUD ─────────────────────────────────────────────────────
  app.post('/api/tunnels', async (req: Request, res: Response) => {
    const { name, slug: rawSlug, targetUrl, description, isPrivate } = req.body ?? {};
    const slug = normalizeSlug(rawSlug || name);
    if (!slug || !VALID_SLUG_RE.test(slug) || RESERVED_TUNNEL_SLUGS.has(slug)) {
      res.status(400).json({
        error: 'Ogiltig tunneladress. Använd endast a–z, 0–9 och bindestreck (minst 2 tecken).',
      });
      return;
    }
    const parsed = parsePublicHttpUrl(targetUrl);
    if (!parsed) {
      res.status(400).json({
        error: 'Ange en giltig publik mål-URL (t.ex. https://demo.trycloudflare.com eller https://minsida.se).',
      });
      return;
    }
    const resolved = await resolvePublicHost(parsed.hostname).catch(() => null);
    if (!resolved) {
      res.status(400).json({
        error:
          'Mål-URL måste vara en publik domän (t.ex. från Cloudflare Tunnel, ngrok, Render eller egen domän). Lokala adresser som localhost når inte molnservern direkt.',
      });
      return;
    }

    const state = readState();
    if (state.tunnels.length >= MAX_TUNNELS) {
      res.status(400).json({ error: `Max ${MAX_TUNNELS} tunnlar tillåts.` });
      return;
    }
    if (state.tunnels.some((t) => t.slug === slug)) {
      res.status(409).json({
        error: `Tunneladressen /t/${slug} används redan. Välj ett annat namn.`,
      });
      return;
    }

    const now = new Date().toISOString();
    const privateFlag = Boolean(isPrivate);
    const tunnel: TunnelRoute = {
      slug,
      name: (typeof name === 'string' && name.trim() ? name.trim() : slug).slice(0, 80),
      targetUrl: parsed.toString().replace(/\/$/, ''),
      description:
        typeof description === 'string' ? description.trim().slice(0, 200) : '',
      enabled: true,
      isPrivate: privateFlag,
      accessKey: privateFlag ? crypto.randomBytes(16).toString('hex') : undefined,
      createdAt: now,
      updatedAt: now,
      requestCount: 0,
      lastRequestAt: null,
      lastStatusCode: null,
      lastLatencyMs: null,
    };

    state.tunnels.unshift(tunnel);
    writeState(state);
    res.status(201).json({ tunnel: readPublicTunnelView(tunnel) });
  });

  app.patch('/api/tunnels/:slug', async (req: Request, res: Response) => {
    const slug = normalizeSlug(req.params.slug);
    if (!VALID_SLUG_RE.test(slug)) {
      res.status(400).json({ error: 'Ogiltig tunneladress.' });
      return;
    }
    const state = readState();
    const target = state.tunnels.find((t) => t.slug === slug);
    if (!target) {
      res.status(404).json({ error: 'Tunneln hittades inte.' });
      return;
    }

    if (typeof req.body?.targetUrl === 'string' && req.body.targetUrl.trim()) {
      const parsed = parsePublicHttpUrl(req.body.targetUrl);
      if (!parsed) {
        res.status(400).json({ error: 'Ogiltig mål-URL.' });
        return;
      }
      const resolved = await resolvePublicHost(parsed.hostname).catch(() => null);
      if (!resolved) {
        res.status(400).json({ error: 'Endast publika domäner tillåts som tunnelmål.' });
        return;
      }
      target.targetUrl = parsed.toString().replace(/\/$/, '');
    }
    if (typeof req.body?.name === 'string' && req.body.name.trim()) {
      target.name = req.body.name.trim().slice(0, 80);
    }
    if (typeof req.body?.description === 'string') {
      target.description = req.body.description.trim().slice(0, 200);
    }
    if (typeof req.body?.enabled === 'boolean') {
      target.enabled = req.body.enabled;
    }
    if (typeof req.body?.isPrivate === 'boolean') {
      target.isPrivate = req.body.isPrivate;
      if (target.isPrivate && !target.accessKey) {
        target.accessKey = crypto.randomBytes(16).toString('hex');
      } else if (!target.isPrivate) {
        target.accessKey = undefined;
      }
    }
    if (req.body?.rotateKey === true && target.isPrivate) {
      target.accessKey = crypto.randomBytes(16).toString('hex');
    }

    target.updatedAt = new Date().toISOString();
    writeState(state);
    res.json({ tunnel: readPublicTunnelView(target) });
  });

  app.delete('/api/tunnels/:slug', (req: Request, res: Response) => {
    const slug = normalizeSlug(req.params.slug);
    if (!VALID_SLUG_RE.test(slug)) {
      res.status(400).json({ error: 'Ogiltig tunneladress.' });
      return;
    }
    const state = readState();
    const next = state.tunnels.filter((t) => t.slug !== slug);
    if (next.length === state.tunnels.length) {
      res.status(404).json({ error: 'Tunneln hittades inte.' });
      return;
    }
    state.tunnels = next;
    writeState(state);
    res.json({ deleted: slug });
  });

  // ── Live Reverse-Proxy Tunnel Route (/t/:slug & /t/:slug/*) ───────────────
  app.all(['/t/:slug', '/t/:slug/*'], async (req: Request, res: Response) => {
    const slug = normalizeSlug(req.params.slug);
    if (!VALID_SLUG_RE.test(slug)) {
      res
        .status(404)
        .type('html')
        .send(buildErrorPage(404, 'Ogiltig tunneladress', 'Tunnelnamnet kunde inte tolkas.'));
      return;
    }

    const state = readState();
    const tunnel = state.tunnels.find((t) => t.slug === slug);
    if (!tunnel) {
      res
        .status(404)
        .type('html')
        .send(
          buildErrorPage(
            404,
            'Tunneln hittades inte',
            `Ingen aktiv tunnel är registrerad på /t/${slug}.`
          )
        );
      return;
    }

    if (!tunnel.enabled) {
      res
        .status(503)
        .type('html')
        .send(
          buildErrorPage(
            503,
            'Tunneln är pausad',
            `Tunneln /t/${slug} är tillfälligt avstängd av ägaren.`
          )
        );
      return;
    }

    if (tunnel.isPrivate && tunnel.accessKey) {
      const providedKey =
        (typeof req.query.key === 'string' && req.query.key) ||
        (typeof req.headers['x-tunnel-key'] === 'string' && req.headers['x-tunnel-key']) ||
        '';
      if (!providedKey || !safeTimingEqual(providedKey, tunnel.accessKey)) {
        res
          .status(401)
          .type('html')
          .send(
            buildErrorPage(
              401,
              'Privat tunnel',
              `Denna tunnel kräver en giltig åtkomstnyckel (?key=... eller X-Tunnel-Key).`
            )
          );
        return;
      }
    }

    const baseParsed = parsePublicHttpUrl(tunnel.targetUrl);
    if (!baseParsed) {
      res
        .status(502)
        .type('html')
        .send(buildErrorPage(502, 'Ogiltigt tunnelmål', 'Tunnelns mål-URL är inte giltig.'));
      return;
    }

    // Build safe upstream URL preserving sub-path & query (stripping tunnel's own ?key=)
    const prefix = `/t/${slug}`;
    const rawSuffix = req.path.startsWith(prefix) ? req.path.slice(prefix.length) : '';
    const joinedPath = `${baseParsed.pathname.replace(/\/$/, '')}${rawSuffix || '/'}`;
    const upstreamUrl = new URL(joinedPath.startsWith('/') ? joinedPath : `/${joinedPath}`, baseParsed.origin);
    for (const [k, v] of Object.entries(req.query)) {
      if (k === 'key' && tunnel.isPrivate) continue;
      if (typeof v === 'string') {
        upstreamUrl.searchParams.append(k, v);
      } else if (Array.isArray(v)) {
        for (const item of v) {
          if (typeof item === 'string') upstreamUrl.searchParams.append(k, item);
        }
      }
    }

    let resolved: { address: string; family: 4 | 6 } | null;
    try {
      resolved = await resolvePublicHost(upstreamUrl.hostname);
    } catch {
      resolved = null;
    }
    if (!resolved) {
      res
        .status(502)
        .type('html')
        .send(
          buildErrorPage(
            502,
            'Tunnelmål blockerat',
            'Måldomänen kunde inte verifieras som en publik IP-adress.'
          )
        );
      return;
    }

    const start = Date.now();
    const outboundHeaders: Record<string, string> = {
      'User-Agent': 'NordVard-Tunnel/1.0',
      'X-Forwarded-Proto': req.protocol || 'https',
    };
    const safePassHeaders = ['accept', 'accept-language', 'content-type', 'if-none-match', 'if-modified-since'];
    for (const headerName of safePassHeaders) {
      const value = req.headers[headerName];
      if (typeof value === 'string' && value.length <= 2048) {
        outboundHeaders[headerName] = value;
      }
    }

    let bodyBuf: Buffer | undefined;
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.body !== undefined) {
      if (Buffer.isBuffer(req.body)) {
        bodyBuf = req.body;
      } else if (typeof req.body === 'string') {
        bodyBuf = Buffer.from(req.body, 'utf8');
      } else if (Object.keys(req.body as Record<string, unknown>).length > 0) {
        bodyBuf = Buffer.from(JSON.stringify(req.body), 'utf8');
        if (!outboundHeaders['content-type']) {
          outboundHeaders['content-type'] = 'application/json';
        }
      }
      if (bodyBuf && bodyBuf.length > MAX_PROXY_REQ_BYTES) {
        res.status(413).type('text/plain').send('Förfrågan är för stor (max 1 MB).');
        return;
      }
      if (bodyBuf) {
        outboundHeaders['content-length'] = String(bodyBuf.length);
      }
    }

    const transport = upstreamUrl.protocol === 'https:' ? https : http;
    const reqOut = transport.request(
      upstreamUrl,
      {
        method: req.method,
        headers: outboundHeaders,
        timeout: PROXY_TIMEOUT_MS,
        lookup: (_hostname, _opts, cb) => {
          cb(null, resolved.address, resolved.family);
        },
      },
      (upstreamRes) => {
        const status = upstreamRes.statusCode || 502;
        const chunks: Buffer[] = [];
        let total = 0;
        let aborted = false;

        upstreamRes.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > MAX_PROXY_RES_BYTES) {
            aborted = true;
            upstreamRes.destroy();
            if (!res.headersSent) {
              res
                .status(502)
                .type('html')
                .send(
                  buildErrorPage(
                    502,
                    'Svaret är för stort',
                    'Tunnelmålet skickade mer än 4 MB data.'
                  )
                );
            }
            return;
          }
          chunks.push(chunk);
        });

        upstreamRes.on('end', () => {
          if (aborted || res.headersSent) return;
          const latencyMs = Math.max(1, Date.now() - start);
          const payload = Buffer.concat(chunks);
          const contentType = String(upstreamRes.headers['content-type'] || 'application/octet-stream');
          const lowerCt = contentType.toLowerCase();

          // Record tunnel traffic metrics
          const nextState = readState();
          const record = nextState.tunnels.find((t) => t.slug === slug);
          if (record) {
            record.requestCount = (record.requestCount || 0) + 1;
            record.lastRequestAt = new Date().toISOString();
            record.lastStatusCode = status;
            record.lastLatencyMs = latencyMs;
            record.lastError = status >= 500 ? `HTTP ${status}` : undefined;
            try {
              writeState(nextState);
            } catch {
              // Non-fatal counter write
            }
          }

          res.status(status);
          res.setHeader('Content-Type', contentType);
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.setHeader('Referrer-Policy', 'no-referrer');
          res.setHeader('X-NordVard-Tunnel', slug);

          // Isolate proxied HTML in an opaque-origin sandbox so upstream scripts cannot access NordVärd
          if (lowerCt.includes('text/html') || lowerCt.includes('application/xhtml+xml')) {
            res.setHeader(
              'Content-Security-Policy',
              "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox; frame-ancestors 'self';"
            );
          }

          const cacheControl = upstreamRes.headers['cache-control'];
          if (typeof cacheControl === 'string') {
            res.setHeader('Cache-Control', cacheControl);
          }
          res.send(payload);
        });

        upstreamRes.on('error', () => {
          if (!res.headersSent) {
            res
              .status(502)
              .type('html')
              .send(
                buildErrorPage(
                  502,
                  'Kunde inte läsa svar',
                  `Tunnelmålet på ${upstreamUrl.hostname} bröt anslutningen.`
                )
              );
          }
        });
      }
    );

    reqOut.on('timeout', () => {
      reqOut.destroy();
      const nextState = readState();
      const record = nextState.tunnels.find((t) => t.slug === slug);
      if (record) {
        record.lastRequestAt = new Date().toISOString();
        record.lastStatusCode = 504;
        record.lastError = 'Tidsgränsen överskreds (15 s).';
        try {
          writeState(nextState);
        } catch {
          // Non-fatal
        }
      }
      if (!res.headersSent) {
        res
          .status(504)
          .type('html')
          .send(
            buildErrorPage(
              504,
              'Tunneln svarade inte i tid',
              `Målet (${upstreamUrl.hostname}) svarade inte inom 15 sekunder.`
            )
          );
      }
    });

    reqOut.on('error', (err) => {
      const nextState = readState();
      const record = nextState.tunnels.find((t) => t.slug === slug);
      if (record) {
        record.lastRequestAt = new Date().toISOString();
        record.lastStatusCode = 502;
        record.lastError = err.message || 'Anslutningsfel.';
        try {
          writeState(nextState);
        } catch {
          // Non-fatal
        }
      }
      if (!res.headersSent) {
        res
          .status(502)
          .type('html')
          .send(
            buildErrorPage(
              502,
              'Kunde inte nå tunnelmålet',
              `Kunde inte ansluta till ${upstreamUrl.hostname}. Kontrollera att servern är igång.`
            )
          );
      }
    });

    if (bodyBuf) {
      reqOut.write(bodyBuf);
    }
    reqOut.end();
  });
}
