import type { Express, Request, Response } from 'express';
import { spawn, spawnSync } from 'child_process';
import type { ChildProcess } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const TOKEN_RE = /^[A-Za-z0-9._=-]{20,1024}$/;
const CF_SESSION_COOKIE = 'cf_user_session';
const CF_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CF_MAX_SESSIONS = 2000;
const CF_ACCOUNT_CACHE_TTL_MS = 20_000;
const CF_ACCOUNT_CACHE_MAX = 200;

interface CfUserSession {
  token: string;
  accountHint?: string;
  expiresAt: number;
}

interface CfAccountCacheEntry {
  expiresAt: number;
  accounts: Array<{ id: string; name: string }>;
  tunnels: Array<{
    id: string;
    accountId: string;
    accountName: string;
    name: string;
    status: string;
    connections: number;
    createdAt: string | null;
  }>;
}

const cfGlobal = globalThis as typeof globalThis & {
  __nordvardCfSessions?: Map<string, CfUserSession>;
  __nordvardCfAccountCache?: Map<string, CfAccountCacheEntry>;
};
const cfSessions = (cfGlobal.__nordvardCfSessions ??= new Map());
const cfAccountCache = (cfGlobal.__nordvardCfAccountCache ??= new Map());

function makeCfCacheKey(token: string, envAccountId?: string): string {
  return crypto
    .createHash('sha256')
    .update(`${token}:${envAccountId || ''}`)
    .digest('hex');
}

function getCachedAccount(token: string, envAccountId?: string): CfAccountCacheEntry | null {
  const key = makeCfCacheKey(token, envAccountId);
  const entry = cfAccountCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    cfAccountCache.delete(key);
    return null;
  }
  return entry;
}

function setCachedAccount(
  token: string,
  envAccountId: string | undefined,
  accounts: CfAccountCacheEntry['accounts'],
  tunnels: CfAccountCacheEntry['tunnels']
): void {
  const now = Date.now();
  for (const [k, v] of cfAccountCache.entries()) {
    if (v.expiresAt <= now) cfAccountCache.delete(k);
  }
  while (cfAccountCache.size >= CF_ACCOUNT_CACHE_MAX) {
    const oldest = cfAccountCache.keys().next().value;
    if (!oldest) break;
    cfAccountCache.delete(oldest);
  }
  cfAccountCache.set(makeCfCacheKey(token, envAccountId), {
    expiresAt: now + CF_ACCOUNT_CACHE_TTL_MS,
    accounts,
    tunnels,
  });
}

function invalidateCachedAccount(token: string, envAccountId?: string): void {
  cfAccountCache.delete(makeCfCacheKey(token, envAccountId));
}

interface SavedTunnelConfig {
  token: string;
  port: number;
  updatedAt: string;
}

export interface CloudflareTunnelStatus {
  configured: boolean;
  source: 'env' | 'saved' | 'none';
  tokenHint: string | null;
  port: number;
  cloudflaredInstalled: boolean;
  autoRestart: boolean;
  running: boolean;
  paused: boolean;
  pid: number | null;
  startedAt: string | null;
  uptimeSec: number;
  restartCount: number;
  lastError: string | null;
  recentLogs: string[];
  updatedAt: string | null;
}

function isSafeResolvedPath(baseDir: string, targetPath: string): boolean {
  const resolved = path.resolve(targetPath);
  return resolved.startsWith(baseDir + path.sep);
}

function resolveCloudflaredBin(): string | null {
  const candidates: string[] = [];
  const envBin = (process.env.CLOUDFLARED_BIN || '').trim();
  if (envBin) candidates.push(envBin);
  candidates.push(path.resolve(process.cwd(), 'bin', process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'));
  candidates.push('cloudflared');

  for (const bin of candidates) {
    try {
      const probe = spawnSync(bin, ['--version'], {
        shell: false,
        stdio: 'ignore',
        timeout: 3000,
      });
      if (probe.status === 0) return bin;
    } catch {
      // try next candidate
    }
  }
  return null;
}

function parsePort(raw: unknown): number | null {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) return null;
  return n;
}

function maskToken(line: string, token: string): string {
  if (!token) return line;
  return line.split(token).join('[TOKEN]');
}

export function registerCloudflareTunnelRoutes(
  app: Express,
  dataDir: string,
  onEvent?: (type: string, detail: string) => void
): {
  stop: () => void;
  getStatus: () => CloudflareTunnelStatus;
  connectWithToken: (
    rawToken: string | null | undefined,
    port: number
  ) => { ok: boolean; started: boolean; error?: string; status: CloudflareTunnelStatus };
} {
  const configFile = path.resolve(dataDir, 'cloudflared.json');
  const cloudflaredBin = resolveCloudflaredBin();
  const cloudflaredInstalled = Boolean(cloudflaredBin);

  let child: ChildProcess | null = null;
  let running = false;
  let startedAt: string | null = null;
  let startedAtMs = 0;
  let lastError: string | null = null;
  let restartCount = 0;
  let manualStop = false;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let recentLogs: string[] = [];

  const readConfig = (): SavedTunnelConfig | null => {
    try {
      if (!isSafeResolvedPath(dataDir, configFile) || !fs.existsSync(configFile)) {
        return null;
      }
      const parsed = JSON.parse(fs.readFileSync(configFile, 'utf8')) as Partial<SavedTunnelConfig>;
      if (
        typeof parsed.token === 'string' &&
        TOKEN_RE.test(parsed.token) &&
        parsePort(parsed.port) !== null
      ) {
        return {
          token: parsed.token,
          port: Number(parsed.port),
          updatedAt:
            typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
        };
      }
      return null;
    } catch {
      return null;
    }
  };

  const readActiveConfig = (): (SavedTunnelConfig & { source: 'env' | 'saved' }) | null => {
    const saved = readConfig();
    if (saved) return { ...saved, source: 'saved' };
    const envTok = (process.env.CLOUDFLARE_TUNNEL_TOKEN || '').trim();
    if (envTok && TOKEN_RE.test(envTok)) {
      const envPort = parsePort(process.env.CLOUDFLARE_TUNNEL_PORT || process.env.PORT || 3000) ?? 3000;
      return {
        token: envTok,
        port: envPort,
        updatedAt: new Date().toISOString(),
        source: 'env',
      };
    }
    return null;
  };

  const writeConfig = (cfg: SavedTunnelConfig): void => {
    if (!isSafeResolvedPath(dataDir, configFile)) {
      throw new Error('Ogiltig filsökväg.');
    }
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(configFile, JSON.stringify(cfg, null, 2), { encoding: 'utf8', mode: 0o600 });
  };

  const deleteConfig = (): void => {
    try {
      if (isSafeResolvedPath(dataDir, configFile) && fs.existsSync(configFile)) {
        fs.unlinkSync(configFile);
      }
    } catch {
      // ignore
    }
  };

  const pushLog = (text: string, token: string) => {
    const clean = maskToken(text.trim(), token).slice(0, 240);
    if (!clean) return;
    recentLogs = [clean, ...recentLogs].slice(0, 12);
  };

  const stopChild = () => {
    manualStop = true;
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    if (child && !child.killed) {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
    child = null;
    running = false;
    startedAt = null;
    startedAtMs = 0;
  };

  const startChild = (cfg: SavedTunnelConfig) => {
    if (!cloudflaredBin) {
      running = false;
      lastError = null;
      return false;
    }
    stopChild();
    manualStop = false;
    lastError = null;
    recentLogs = [];

    try {
      // Always spawn with shell: false and validated args (no command injection)
      const proc = spawn(
        cloudflaredBin,
        ['tunnel', '--no-autoupdate', 'run', '--token', cfg.token],
        {
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
        }
      );
      child = proc;
      running = true;
      startedAtMs = Date.now();
      startedAt = new Date(startedAtMs).toISOString();
      onEvent?.('cloudflare_tunnel_start', `Cloudflare Tunnel startad för localhost:${cfg.port}`);

      proc.stdout?.on('data', (chunk: Buffer) => {
        pushLog(chunk.toString('utf8'), cfg.token);
      });
      proc.stderr?.on('data', (chunk: Buffer) => {
        pushLog(chunk.toString('utf8'), cfg.token);
      });
      proc.on('error', (err) => {
        running = false;
        startedAtMs = 0;
        lastError = maskToken(err.message, cfg.token);
        onEvent?.('cloudflare_tunnel_error', lastError.slice(0, 200));
      });
      proc.on('exit', (code) => {
        running = false;
        startedAtMs = 0;
        child = null;
        if (!manualStop) {
          restartCount += 1;
          // Continuous 24/7 auto-restart with exponential backoff capped at 60s
          const delayMs = Math.min(60_000, Math.round(2000 * Math.pow(1.4, Math.min(restartCount - 1, 10))));
          lastError = `cloudflared stoppade (kod ${code ?? 'okänd'}). Startar om automatiskt om ${Math.round(delayMs / 1000)}s...`;
          restartTimer = setTimeout(() => {
            restartTimer = null;
            const latest = readActiveConfig();
            if (latest && !manualStop) startChild(latest);
          }, delayMs);
          if (typeof restartTimer.unref === 'function') restartTimer.unref();
        }
      });
      return true;
    } catch (err) {
      running = false;
      startedAtMs = 0;
      lastError = err instanceof Error ? err.message : 'Kunde inte starta cloudflared.';
      return false;
    }
  };

  const getStatus = (): CloudflareTunnelStatus => {
    const cfg = readActiveConfig();
    return {
      configured: Boolean(cfg),
      source: cfg?.source ?? 'none',
      tokenHint: cfg ? `••••${cfg.token.slice(-4)}` : null,
      port: cfg?.port ?? 3000,
      cloudflaredInstalled,
      autoRestart: true,
      running,
      paused: Boolean(cfg && manualStop && !running),
      pid: child?.pid ?? null,
      startedAt,
      uptimeSec: running && startedAtMs > 0 ? Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)) : 0,
      restartCount,
      lastError,
      recentLogs,
      updatedAt: cfg?.updatedAt ?? null,
    };
  };

  // Auto-reconnect on server boot if a token is saved or provided via CLOUDFLARE_TUNNEL_TOKEN
  const initialCfg = readActiveConfig();
  if (initialCfg && cloudflaredBin) {
    startChild(initialCfg);
  }

  // 24/7 watchdog: periodically ensures cloudflared stays running unless manually paused
  const watchdog = setInterval(() => {
    if (manualStop || running || restartTimer || !cloudflaredBin) return;
    const latest = readActiveConfig();
    if (latest) {
      startChild(latest);
    }
  }, 30_000);
  if (typeof watchdog.unref === 'function') watchdog.unref();

  const getSessionId = (req: Request): string | undefined => {
    const val = (req as Request & { cookies?: Record<string, string> }).cookies?.[CF_SESSION_COOKIE];
    return typeof val === 'string' && /^[a-f0-9]{64}$/.test(val) ? val : undefined;
  };

  const resolveCfAuth = (
    req: Request
  ): { token: string; authMode: 'user' | 'server_default' | 'none' } => {
    const sid = getSessionId(req);
    if (sid) {
      const entry = cfSessions.get(sid);
      if (entry && entry.expiresAt > Date.now()) {
        return { token: entry.token, authMode: 'user' };
      }
      if (entry) cfSessions.delete(sid);
    }
    const envTok = (process.env.CLOUDFLARE_API_TOKEN || '').trim();
    if (envTok) return { token: envTok, authMode: 'server_default' };
    return { token: '', authMode: 'none' };
  };

  const setCfSessionCookie = (req: Request, res: Response, sid: string) => {
    const isHttps =
      req.secure ||
      req.headers['x-forwarded-proto'] === 'https' ||
      (process.env.APP_URL || '').startsWith('https://');
    res.cookie(CF_SESSION_COOKIE, sid, {
      httpOnly: true,
      sameSite: isHttps ? 'none' : 'lax',
      secure: isHttps,
      path: '/',
      maxAge: CF_SESSION_TTL_MS,
    });
  };

  const hasCliCert = (): boolean => {
    try {
      const home = process.env.HOME || process.env.USERPROFILE || '';
      if (!home) return false;
      return fs.existsSync(path.join(home, '.cloudflared', 'cert.pem'));
    } catch {
      return false;
    }
  };
  const ID_RE = /^[a-fA-F0-9-]{16,64}$/;
  const HOSTNAME_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

  const cfFetchWithToken = async (
    token: string,
    urlPath: string,
    init?: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: unknown }
  ): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await fetch(`https://api.cloudflare.com/client/v4${urlPath}`, {
        method: init?.method || 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: controller.signal,
      });
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      return { ok: res.ok && json.success !== false, status: res.status, data: json };
    } finally {
      clearTimeout(timer);
    }
  };

  const fetchAccountTunnels = async (token: string, envAccountId?: string) => {
    let accounts: Array<{ id: string; name: string }> = [];
    if (envAccountId && ID_RE.test(envAccountId)) {
      const single = await cfFetchWithToken(token, `/accounts/${envAccountId}`).catch(() => null);
      const singleName =
        single?.ok && typeof (single.data.result as Record<string, unknown> | undefined)?.name === 'string'
          ? String((single.data.result as Record<string, unknown>).name)
          : 'Cloudflare-konto';
      accounts = [{ id: envAccountId, name: singleName }];
    } else {
      const accRes = await cfFetchWithToken(token, '/accounts?per_page=20');
      if (!accRes.ok) {
        return { ok: false as const, status: accRes.status, accounts: [], tunnels: [] };
      }
      const list = Array.isArray(accRes.data.result) ? accRes.data.result : [];
      accounts = list
        .map((a) => {
          const rec = a as Record<string, unknown>;
          return {
            id: typeof rec.id === 'string' ? rec.id : '',
            name: typeof rec.name === 'string' ? rec.name : 'Cloudflare-konto',
          };
        })
        .filter((a) => ID_RE.test(a.id));
    }

    const tunnels: Array<{
      id: string;
      accountId: string;
      accountName: string;
      name: string;
      status: string;
      connections: number;
      createdAt: string | null;
    }> = [];

    for (const acc of accounts.slice(0, 5)) {
      const tunRes = await cfFetchWithToken(
        token,
        `/accounts/${acc.id}/cfd_tunnel?is_deleted=false&per_page=50`
      );
      if (!tunRes.ok) continue;
      const rows = Array.isArray(tunRes.data.result) ? tunRes.data.result : [];
      for (const r of rows) {
        const rec = r as Record<string, unknown>;
        const id = typeof rec.id === 'string' ? rec.id : '';
        if (!ID_RE.test(id)) continue;
        const conns = Array.isArray(rec.connections) ? rec.connections.length : 0;
        tunnels.push({
          id,
          accountId: acc.id,
          accountName: acc.name,
          name: typeof rec.name === 'string' ? rec.name : id,
          status: typeof rec.status === 'string' ? rec.status : 'unknown',
          connections: conns,
          createdAt: typeof rec.created_at === 'string' ? rec.created_at : null,
        });
      }
    }
    return { ok: true as const, status: 200, accounts, tunnels };
  };

  // Per-user Cloudflare login (stores API token strictly server-side in HttpOnly session)
  app.post('/api/cloudflare-tunnel/session/login', async (req: Request, res: Response) => {
    const rawToken = typeof req.body?.apiToken === 'string' ? req.body.apiToken.trim() : '';
    if (!TOKEN_RE.test(rawToken)) {
      res.status(400).json({
        error: 'Ogiltig Cloudflare API-token. Skapa en token i Cloudflare Dashboard → My Profile → API Tokens.',
      });
      return;
    }

    try {
      const loaded = await fetchAccountTunnels(rawToken);
      if (!loaded.ok) {
        res.status(401).json({
          error:
            'Inloggning misslyckades. Kontrollera att din Cloudflare API-token har behörighet Cloudflare Tunnel: Edit (eller Read) och Account Settings: Read.',
        });
        return;
      }

      const now = Date.now();
      for (const [k, v] of cfSessions.entries()) {
        if (v.expiresAt <= now) cfSessions.delete(k);
      }
      while (cfSessions.size >= CF_MAX_SESSIONS) {
        const oldest = cfSessions.keys().next().value;
        if (!oldest) break;
        cfSessions.delete(oldest);
      }

      const sid = crypto.randomBytes(32).toString('hex');
      cfSessions.set(sid, {
        token: rawToken,
        accountHint: loaded.accounts[0]?.name,
        expiresAt: now + CF_SESSION_TTL_MS,
      });
      setCfSessionCookie(req, res, sid);
      setCachedAccount(rawToken, undefined, loaded.accounts, loaded.tunnels);
      onEvent?.('cloudflare_user_login', `Cloudflare-session skapad (${loaded.accounts[0]?.name || 'konto'})`);

      res.json({
        ok: true,
        connected: true,
        authMode: 'user',
        cliLoggedIn: hasCliCert(),
        cloudflaredInstalled,
        accounts: loaded.accounts,
        tunnels: loaded.tunnels,
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Kunde inte logga in mot Cloudflare.',
      });
    }
  });

  app.post('/api/cloudflare-tunnel/session/logout', (req: Request, res: Response) => {
    const sid = getSessionId(req);
    if (sid) cfSessions.delete(sid);
    res.clearCookie(CF_SESSION_COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  app.get('/api/cloudflare-tunnel/account', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const { token: apiToken, authMode } = resolveCfAuth(req);
    const cliLoggedIn = hasCliCert();

    if (!apiToken) {
      res.json({
        connected: false,
        authConfigured: false,
        authMode: 'none',
        cliLoggedIn,
        cloudflaredInstalled,
        accounts: [],
        tunnels: [],
      });
      return;
    }

    try {
      const envAccountId =
        authMode === 'server_default' ? (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim() : undefined;
      const forceRefresh = req.query.refresh === '1';

      if (!forceRefresh) {
        const cached = getCachedAccount(apiToken, envAccountId);
        if (cached) {
          res.json({
            connected: true,
            authConfigured: true,
            authMode,
            cliLoggedIn,
            cloudflaredInstalled,
            accounts: cached.accounts,
            tunnels: cached.tunnels,
          });
          return;
        }
      }

      const loaded = await fetchAccountTunnels(apiToken, envAccountId);
      if (!loaded.ok) {
        res.status(loaded.status === 401 || loaded.status === 403 ? 401 : 502).json({
          connected: false,
          authConfigured: true,
          authMode,
          cliLoggedIn,
          cloudflaredInstalled,
          error:
            'Kunde inte logga in mot Cloudflare API. Logga in med en ny token eller kontrollera behörigheter.',
          accounts: [],
          tunnels: [],
        });
        return;
      }

      setCachedAccount(apiToken, envAccountId, loaded.accounts, loaded.tunnels);
      res.json({
        connected: true,
        authConfigured: true,
        authMode,
        cliLoggedIn,
        cloudflaredInstalled,
        accounts: loaded.accounts,
        tunnels: loaded.tunnels,
      });
    } catch (err) {
      res.status(502).json({
        connected: false,
        authConfigured: true,
        authMode,
        cliLoggedIn,
        cloudflaredInstalled,
        error: err instanceof Error ? err.message : 'Kunde inte hämta tunnlar från Cloudflare.',
        accounts: [],
        tunnels: [],
      });
    }
  });

  app.post('/api/cloudflare-tunnel/select', async (req: Request, res: Response) => {
    const { token: apiToken } = resolveCfAuth(req);
    if (!apiToken) {
      res.status(401).json({
        error: 'Logga in med ditt Cloudflare-konto först för att välja tunnel.',
      });
      return;
    }
    const accountId = typeof req.body?.accountId === 'string' ? req.body.accountId.trim() : '';
    const tunnelId = typeof req.body?.tunnelId === 'string' ? req.body.tunnelId.trim() : '';
    const port = parsePort(req.body?.port ?? 3000);

    if (!ID_RE.test(accountId) || !ID_RE.test(tunnelId)) {
      res.status(400).json({ error: 'Ogiltigt Cloudflare konto- eller tunnel-ID.' });
      return;
    }
    if (port === null) {
      res.status(400).json({ error: 'Ange en giltig localhost-port (1–65535).' });
      return;
    }

    try {
      const tokRes = await cfFetchWithToken(
        apiToken,
        `/accounts/${accountId}/cfd_tunnel/${tunnelId}/token`
      );
      const fetchedToken = typeof tokRes.data.result === 'string' ? tokRes.data.result.trim() : '';
      if (!tokRes.ok || !TOKEN_RE.test(fetchedToken)) {
        res.status(502).json({
          error:
            'Kunde inte hämta tunnelns token från Cloudflare. Kontrollera att din token har behörighet Cloudflare Tunnel: Read/Edit.',
        });
        return;
      }

      const cfg: SavedTunnelConfig = {
        token: fetchedToken,
        port,
        updatedAt: new Date().toISOString(),
      };
      writeConfig(cfg);
      restartCount = 0;
      const started = startChild(cfg);
      onEvent?.('cloudflare_tunnel_selected', `Valde tunnel ${tunnelId} för localhost:${port}`);

      res.status(200).json({
        ok: true,
        started,
        mode: started ? 'local' : 'remote',
        message: started
          ? `Vald Cloudflare-tunnel startades mot localhost:${port}.`
          : `Vald tunnel och port (${port}) sparades i fjärrläge. Ingen egen värdserver krävs för att hantera eller peka om tunneln.`,
        status: getStatus(),
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Kunde inte koppla vald tunnel.',
      });
    }
  });

  // ── Remote Tunnel Management (no access to cloudflared computer needed) ───
  app.post('/api/cloudflare-tunnel/create', async (req: Request, res: Response) => {
    const { token: apiToken } = resolveCfAuth(req);
    if (!apiToken) {
      res.status(401).json({
        error: 'Logga in med ditt Cloudflare-konto först.',
      });
      return;
    }
    const accountId = typeof req.body?.accountId === 'string' ? req.body.accountId.trim() : '';
    const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const cleanName = rawName.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 50);

    if (!ID_RE.test(accountId)) {
      res.status(400).json({ error: 'Ogiltigt Cloudflare konto-ID.' });
      return;
    }
    if (!cleanName || cleanName.length < 2) {
      res.status(400).json({ error: 'Ange ett tunnelnamn (minst 2 tecken, t.ex. nordvard-hemma).' });
      return;
    }

    try {
      const created = await cfFetchWithToken(apiToken, `/accounts/${accountId}/cfd_tunnel`, {
        method: 'POST',
        body: { name: cleanName, config_src: 'cloudflare' },
      });
      if (!created.ok) {
        res.status(502).json({
          error:
            'Kunde inte skapa tunneln. Kontrollera att din Cloudflare-token har behörighet Cloudflare Tunnel: Edit.',
        });
        return;
      }
      const r = (created.data.result || {}) as Record<string, unknown>;
      const envAccountId = (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
      invalidateCachedAccount(apiToken, undefined);
      if (envAccountId) invalidateCachedAccount(apiToken, envAccountId);
      onEvent?.('cloudflare_tunnel_created', `Skapade fjärrtunnel "${cleanName}"`);
      res.status(201).json({
        ok: true,
        tunnel: {
          id: typeof r.id === 'string' ? r.id : '',
          accountId,
          name: typeof r.name === 'string' ? r.name : cleanName,
          status: typeof r.status === 'string' ? r.status : 'inactive',
          connections: 0,
          createdAt: typeof r.created_at === 'string' ? r.created_at : new Date().toISOString(),
        },
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Kunde inte skapa Cloudflare-tunnel.',
      });
    }
  });

  app.get('/api/cloudflare-tunnel/ingress', async (req: Request, res: Response) => {
    const { token: apiToken } = resolveCfAuth(req);
    if (!apiToken) {
      res.status(401).json({ error: 'Logga in med ditt Cloudflare-konto först.' });
      return;
    }
    const accountId = typeof req.query.accountId === 'string' ? req.query.accountId.trim() : '';
    const tunnelId = typeof req.query.tunnelId === 'string' ? req.query.tunnelId.trim() : '';
    if (!ID_RE.test(accountId) || !ID_RE.test(tunnelId)) {
      res.status(400).json({ error: 'Ogiltigt konto- eller tunnel-ID.' });
      return;
    }

    try {
      const cfgRes = await cfFetchWithToken(
        apiToken,
        `/accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`
      );
      if (!cfgRes.ok) {
        res.status(502).json({
          error: 'Kunde inte läsa fjärrtunnelns konfiguration från Cloudflare.',
        });
        return;
      }
      const result = (cfgRes.data.result || {}) as Record<string, unknown>;
      const config = (result.config || {}) as Record<string, unknown>;
      const ingress = Array.isArray(config.ingress) ? config.ingress : [];
      const rules = ingress
        .map((item) => item as Record<string, unknown>)
        .filter((item) => typeof item.hostname === 'string' && typeof item.service === 'string')
        .map((item) => ({
          hostname: String(item.hostname),
          service: String(item.service),
        }));
      res.json({ rules });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Kunde inte hämta hostname-regler.',
      });
    }
  });

  app.post('/api/cloudflare-tunnel/ingress', async (req: Request, res: Response) => {
    const { token: apiToken } = resolveCfAuth(req);
    if (!apiToken) {
      res.status(401).json({ error: 'Logga in med ditt Cloudflare-konto först.' });
      return;
    }
    const accountId = typeof req.body?.accountId === 'string' ? req.body.accountId.trim() : '';
    const tunnelId = typeof req.body?.tunnelId === 'string' ? req.body.tunnelId.trim() : '';
    const hostname =
      typeof req.body?.hostname === 'string' ? req.body.hostname.trim().toLowerCase() : '';
    const rawTargetUrl = typeof req.body?.targetUrl === 'string' ? req.body.targetUrl.trim() : '';
    const port = parsePort(req.body?.port ?? 3000);
    const protocol = req.body?.protocol === 'https' ? 'https' : 'http';

    if (!ID_RE.test(accountId) || !ID_RE.test(tunnelId)) {
      res.status(400).json({ error: 'Ogiltigt konto- eller tunnel-ID.' });
      return;
    }
    if (!HOSTNAME_RE.test(hostname)) {
      res.status(400).json({ error: 'Ange en giltig publik domän (t.ex. app.dindoman.se).' });
      return;
    }

    let service = '';
    if (rawTargetUrl) {
      let parsedTarget: URL | null = null;
      try {
        if (/^[a-z][a-z0-9+.-]*:\/\//i.test(rawTargetUrl) && !/^https?:\/\//i.test(rawTargetUrl)) {
          parsedTarget = null;
        } else {
          const candidate = /^https?:\/\//i.test(rawTargetUrl)
            ? rawTargetUrl
            : `https://${rawTargetUrl}`;
          const u = new URL(candidate);
          if (
            (u.protocol === 'https:' || u.protocol === 'http:') &&
            !u.username &&
            !u.password &&
            u.hostname &&
            u.hostname.includes('.')
          ) {
            parsedTarget = u;
          }
        }
      } catch {
        parsedTarget = null;
      }
      if (!parsedTarget) {
        res.status(400).json({
          error: 'Ange en giltig publik http/https-URL (t.ex. https://minsida.se).',
        });
        return;
      }
      service = `${parsedTarget.protocol}//${parsedTarget.host}`;
    } else {
      if (port === null) {
        res.status(400).json({ error: 'Ange en giltig localhost-port (1–65535).' });
        return;
      }
      service = `${protocol}://localhost:${port}`;
    }
    try {
      const existingRes = await cfFetchWithToken(
        apiToken,
        `/accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`
      );
      const result = existingRes.ok
        ? ((existingRes.data.result || {}) as Record<string, unknown>)
        : {};
      const currentCfg = (result.config || {}) as Record<string, unknown>;
      const currentIngress = Array.isArray(currentCfg.ingress) ? currentCfg.ingress : [];

      const kept = currentIngress
        .map((item) => item as Record<string, unknown>)
        .filter((item) => typeof item.hostname === 'string' && item.hostname !== hostname)
        .map((item) => ({
          hostname: String(item.hostname),
          service: String(item.service || 'http_status:404'),
        }));

      const nextIngress = [
        { hostname, service },
        ...kept,
        { service: 'http_status:404' },
      ];

      const putRes = await cfFetchWithToken(
        apiToken,
        `/accounts/${accountId}/cfd_tunnel/${tunnelId}/configurations`,
        {
          method: 'PUT',
          body: { config: { ingress: nextIngress } },
        }
      );

      if (!putRes.ok) {
        res.status(502).json({
          error:
            'Kunde inte uppdatera fjärrtunnelns domän/port. Kontrollera att din Cloudflare-token har behörighet Cloudflare Tunnel: Edit.',
        });
        return;
      }

      onEvent?.('cloudflare_ingress_updated', `${hostname} → ${service}`);
      res.json({
        ok: true,
        message: `${hostname} pekar nu fjärrstyrt mot ${service}!`,
        rules: nextIngress.filter((r) => 'hostname' in r),
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Kunde inte uppdatera fjärrtunneln.',
      });
    }
  });

  app.delete('/api/cloudflare-tunnel/remote', async (req: Request, res: Response) => {
    const { token: apiToken } = resolveCfAuth(req);
    if (!apiToken) {
      res.status(401).json({ error: 'Logga in med ditt Cloudflare-konto först.' });
      return;
    }
    const accountId = typeof req.body?.accountId === 'string' ? req.body.accountId.trim() : '';
    const tunnelId = typeof req.body?.tunnelId === 'string' ? req.body.tunnelId.trim() : '';
    if (!ID_RE.test(accountId) || !ID_RE.test(tunnelId)) {
      res.status(400).json({ error: 'Ogiltigt konto- eller tunnel-ID.' });
      return;
    }

    try {
      const delRes = await cfFetchWithToken(
        apiToken,
        `/accounts/${accountId}/cfd_tunnel/${tunnelId}`,
        { method: 'DELETE' }
      );
      if (!delRes.ok) {
        res.status(502).json({
          error: 'Kunde inte ta bort tunneln. Koppla först bort aktiva anslutningar eller kontrollera token-behörighet.',
        });
        return;
      }
      const envAccountId = (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
      invalidateCachedAccount(apiToken, undefined);
      if (envAccountId) invalidateCachedAccount(apiToken, envAccountId);
      onEvent?.('cloudflare_tunnel_deleted', `Tog bort fjärrtunnel ${tunnelId}`);
      res.json({ ok: true, deleted: tunnelId });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Kunde inte ta bort tunneln.',
      });
    }
  });

  app.get('/api/cloudflare-tunnel/status', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getStatus());
  });

  app.post('/api/cloudflare-tunnel/connect', (req: Request, res: Response) => {
    const rawToken = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    const port = parsePort(req.body?.port ?? 3000);

    if (port === null) {
      res.status(400).json({ error: 'Ange en giltig localhost-port (1–65535).' });
      return;
    }

    const existing = readConfig();
    const tokenToUse = rawToken || existing?.token || '';
    if (!tokenToUse || !TOKEN_RE.test(tokenToUse)) {
      res.status(400).json({
        error:
          'Ogiltig tunneltoken. Klistra in token från Cloudflare Zero Trust → Tunnels (minst 20 tecken).',
      });
      return;
    }

    const cfg: SavedTunnelConfig = {
      token: tokenToUse,
      port,
      updatedAt: new Date().toISOString(),
    };
    try {
      writeConfig(cfg);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Kunde inte spara tunnelkonfiguration.',
      });
      return;
    }

    restartCount = 0;
    const started = startChild(cfg);
    res.status(200).json({
      ok: true,
      started,
      mode: started ? 'local' : 'remote',
      message: started
        ? `Cloudflare Tunnel startades och kopplades mot localhost:${port}.`
        : `Tunneltoken och port (${port}) sparades i fjärrläge. Ingen egen värdserver behövs för att hantera tunneln — eller skapa en inbyggd /t/namn-tunnel direkt nedan.`,
      status: getStatus(),
    });
  });

  app.post('/api/cloudflare-tunnel/start', (_req: Request, res: Response) => {
    const cfg = readActiveConfig();
    if (!cfg) {
      res.status(400).json({ error: 'Ingen tunneltoken sparad ännu.' });
      return;
    }
    restartCount = 0;
    const started = startChild(cfg);
    res.status(200).json({
      ok: true,
      started,
      message: started
        ? 'cloudflared startades och övervakas nu 24/7 med automatisk omstart.'
        : 'cloudflared finns inte i den här servermiljön ännu. Deploya med Dockerfile eller installera cloudflared för automatisk 24/7-drift.',
      status: getStatus(),
    });
  });

  app.post('/api/cloudflare-tunnel/stop', (_req: Request, res: Response) => {
    stopChild();
    onEvent?.('cloudflare_tunnel_paused', 'cloudflared pausad manuellt');
    res.json({ ok: true, status: getStatus() });
  });

  app.post('/api/cloudflare-tunnel/disconnect', (_req: Request, res: Response) => {
    stopChild();
    deleteConfig();
    lastError = null;
    restartCount = 0;
    recentLogs = [];
    onEvent?.('cloudflare_tunnel_stop', 'Cloudflare Tunnel frånkopplad');
    res.json({ ok: true, status: getStatus() });
  });

  app.get('/api/cloudflare-tunnel/script', (req: Request, res: Response) => {
    const cfg = readConfig();
    const portParam = parsePort(req.query.port ?? cfg?.port ?? 3000) ?? 3000;
    const osType = req.query.os === 'win' ? 'win' : 'linux';

    if (osType === 'win') {
      const bat = [
        '@echo off',
        `echo Kopplar Cloudflare Tunnel mot http://localhost:${portParam}`,
        'if "%CLOUDFLARE_TUNNEL_TOKEN%"=="" (',
        '  set /p CLOUDFLARE_TUNNEL_TOKEN=Klistra in din Cloudflare tunneltoken: ',
        ')',
        ':loop',
        'cloudflared tunnel --no-autoupdate run --token "%CLOUDFLARE_TUNNEL_TOKEN%"',
        'echo Tunneln stoppade. Startar om om 5 sekunder...',
        'timeout /t 5 /nobreak >nul',
        'goto loop',
        '',
      ].join('\r\n');
      res.setHeader('Content-Type', 'application/x-bat; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="start-cloudflare-tunnel.bat"');
      res.send(bat);
      return;
    }

    const sh = [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      `# Håller Cloudflare Tunnel igång 24/7 mot http://localhost:${portParam}`,
      `PORT="${portParam}"`,
      'if ! command -v cloudflared >/dev/null 2>&1; then',
      '  echo "Installera cloudflared först: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/"',
      '  exit 1',
      'fi',
      'if [ -z "${CLOUDFLARE_TUNNEL_TOKEN:-}" ]; then',
      '  read -rsp "Klistra in din Cloudflare tunneltoken: " CLOUDFLARE_TUNNEL_TOKEN',
      '  echo ""',
      'fi',
      'echo "Startar 24/7 watchdog (se till att Public Hostname pekar på http://localhost:${PORT})..."',
      'while true; do',
      '  cloudflared tunnel --no-autoupdate run --token "$CLOUDFLARE_TUNNEL_TOKEN" || true',
      '  echo "cloudflared stoppade — startar om om 5s..."',
      '  sleep 5',
      'done',
      '',
    ].join('\n');
    res.setHeader('Content-Type', 'text/x-shellscript; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="start-cloudflare-tunnel.sh"');
    res.send(sh);
  });

  const connectWithToken = (
    rawToken: string | null | undefined,
    port: number
  ): { ok: boolean; started: boolean; error?: string; status: CloudflareTunnelStatus } => {
    const validPort = parsePort(port);
    if (validPort === null) {
      return { ok: false, started: false, error: 'Ange en giltig port (1–65535).', status: getStatus() };
    }
    const existing = readActiveConfig();
    const tokenToUse = (rawToken || '').trim() || existing?.token || '';
    if (!tokenToUse || !TOKEN_RE.test(tokenToUse)) {
      return {
        ok: false,
        started: false,
        error: 'Ogiltig eller saknad Cloudflare tunneltoken (minst 20 tecken).',
        status: getStatus(),
      };
    }
    const cfg: SavedTunnelConfig = {
      token: tokenToUse,
      port: validPort,
      updatedAt: new Date().toISOString(),
    };
    try {
      writeConfig(cfg);
    } catch (err) {
      return {
        ok: false,
        started: false,
        error: err instanceof Error ? err.message : 'Kunde inte spara tunnelkonfiguration.',
        status: getStatus(),
      };
    }
    restartCount = 0;
    const started = startChild(cfg);
    onEvent?.('cloudflare_tunnel_linked', `Cloudflare-token kopplad mot localhost:${validPort}`);
    return { ok: true, started, status: getStatus() };
  };

  return {
    stop: () => {
      clearInterval(watchdog);
      stopChild();
    },
    getStatus,
    connectWithToken,
  };
}
