import type { Express, Request, Response } from 'express';
import { spawn, spawnSync } from 'child_process';
import type { ChildProcess } from 'child_process';
import fs from 'fs';
import path from 'path';

const TOKEN_RE = /^[A-Za-z0-9._=-]{20,1024}$/;

interface SavedTunnelConfig {
  token: string;
  port: number;
  updatedAt: string;
}

export interface CloudflareTunnelStatus {
  configured: boolean;
  tokenHint: string | null;
  port: number;
  cloudflaredInstalled: boolean;
  running: boolean;
  pid: number | null;
  startedAt: string | null;
  restartCount: number;
  lastError: string | null;
  recentLogs: string[];
  updatedAt: string | null;
}

function isSafeResolvedPath(baseDir: string, targetPath: string): boolean {
  const resolved = path.resolve(targetPath);
  return resolved.startsWith(baseDir + path.sep);
}

function checkCloudflaredInstalled(): boolean {
  try {
    const probe = spawnSync('cloudflared', ['--version'], {
      shell: false,
      stdio: 'ignore',
      timeout: 3000,
    });
    return probe.status === 0;
  } catch {
    return false;
  }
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
): { stop: () => void } {
  const configFile = path.resolve(dataDir, 'cloudflared.json');
  const cloudflaredInstalled = checkCloudflaredInstalled();

  let child: ChildProcess | null = null;
  let running = false;
  let startedAt: string | null = null;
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
  };

  const startChild = (cfg: SavedTunnelConfig) => {
    if (!cloudflaredInstalled) {
      running = false;
      lastError =
        'cloudflared är inte installerat på den här värdservern. Använd kommandot eller startskriptet nedan på din egen dator/server.';
      return false;
    }
    stopChild();
    manualStop = false;
    lastError = null;
    recentLogs = [];

    try {
      // Always spawn with shell: false and validated args (no command injection)
      const proc = spawn(
        'cloudflared',
        ['tunnel', '--no-autoupdate', 'run', '--token', cfg.token],
        {
          shell: false,
          stdio: ['ignore', 'pipe', 'pipe'],
        }
      );
      child = proc;
      running = true;
      startedAt = new Date().toISOString();
      onEvent?.('cloudflare_tunnel_start', `Cloudflare Tunnel startad för localhost:${cfg.port}`);

      proc.stdout?.on('data', (chunk: Buffer) => {
        pushLog(chunk.toString('utf8'), cfg.token);
      });
      proc.stderr?.on('data', (chunk: Buffer) => {
        pushLog(chunk.toString('utf8'), cfg.token);
      });
      proc.on('error', (err) => {
        running = false;
        lastError = maskToken(err.message, cfg.token);
        onEvent?.('cloudflare_tunnel_error', lastError.slice(0, 200));
      });
      proc.on('exit', (code) => {
        running = false;
        child = null;
        if (!manualStop && restartCount < 10) {
          restartCount += 1;
          const delayMs = Math.min(30_000, 2000 * restartCount);
          lastError = `Tunneln stoppade (kod ${code ?? 'okänd'}). Startar om automatiskt om ${Math.round(delayMs / 1000)}s...`;
          restartTimer = setTimeout(() => {
            const latest = readConfig();
            if (latest && !manualStop) startChild(latest);
          }, delayMs);
          if (typeof restartTimer.unref === 'function') restartTimer.unref();
        }
      });
      return true;
    } catch (err) {
      running = false;
      lastError = err instanceof Error ? err.message : 'Kunde inte starta cloudflared.';
      return false;
    }
  };

  const getStatus = (): CloudflareTunnelStatus => {
    const cfg = readConfig();
    return {
      configured: Boolean(cfg),
      tokenHint: cfg ? `••••${cfg.token.slice(-4)}` : null,
      port: cfg?.port ?? 3000,
      cloudflaredInstalled,
      running,
      pid: child?.pid ?? null,
      startedAt,
      restartCount,
      lastError,
      recentLogs,
      updatedAt: cfg?.updatedAt ?? null,
    };
  };

  // Auto-reconnect on server boot if a token was previously saved and cloudflared exists
  const initialCfg = readConfig();
  if (initialCfg && cloudflaredInstalled) {
    startChild(initialCfg);
  }

  const getCfApiToken = (): string => (process.env.CLOUDFLARE_API_TOKEN || '').trim();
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

  const cfFetch = async (urlPath: string): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> => {
    const token = getCfApiToken();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const res = await fetch(`https://api.cloudflare.com/client/v4${urlPath}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
      });
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      return { ok: res.ok && json.success !== false, status: res.status, data: json };
    } finally {
      clearTimeout(timer);
    }
  };

  app.get('/api/cloudflare-tunnel/account', async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const apiToken = getCfApiToken();
    const cliLoggedIn = hasCliCert();

    if (!apiToken) {
      res.json({
        connected: false,
        authConfigured: false,
        cliLoggedIn,
        cloudflaredInstalled,
        accounts: [],
        tunnels: [],
      });
      return;
    }

    try {
      const envAccountId = (process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
      let accounts: Array<{ id: string; name: string }> = [];

      if (envAccountId && ID_RE.test(envAccountId)) {
        accounts = [{ id: envAccountId, name: 'Konfigurerat Cloudflare-konto' }];
      } else {
        const accRes = await cfFetch('/accounts?per_page=20');
        if (!accRes.ok) {
          res.status(accRes.status === 401 || accRes.status === 403 ? 401 : 502).json({
            connected: false,
            authConfigured: true,
            cliLoggedIn,
            cloudflaredInstalled,
            error: 'Kunde inte logga in mot Cloudflare API. Kontrollera CLOUDFLARE_API_TOKEN i serverns miljövariabler.',
            accounts: [],
            tunnels: [],
          });
          return;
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
        const tunRes = await cfFetch(`/accounts/${acc.id}/cfd_tunnel?is_deleted=false&per_page=50`);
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

      res.json({
        connected: true,
        authConfigured: true,
        cliLoggedIn,
        cloudflaredInstalled,
        accounts,
        tunnels,
      });
    } catch (err) {
      res.status(502).json({
        connected: false,
        authConfigured: true,
        cliLoggedIn,
        cloudflaredInstalled,
        error: err instanceof Error ? err.message : 'Kunde inte hämta tunnlar från Cloudflare.',
        accounts: [],
        tunnels: [],
      });
    }
  });

  app.post('/api/cloudflare-tunnel/select', async (req: Request, res: Response) => {
    const apiToken = getCfApiToken();
    if (!apiToken) {
      res.status(503).json({
        error: 'CLOUDFLARE_API_TOKEN saknas på servern. Lägg till den i .env eller Settings > Secrets.',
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
      const tokRes = await cfFetch(`/accounts/${accountId}/cfd_tunnel/${tunnelId}/token`);
      const fetchedToken = typeof tokRes.data.result === 'string' ? tokRes.data.result.trim() : '';
      if (!tokRes.ok || !TOKEN_RE.test(fetchedToken)) {
        res.status(502).json({
          error:
            'Kunde inte hämta tunnelns token från Cloudflare. Kontrollera att CLOUDFLARE_API_TOKEN har behörighet Cloudflare Tunnel: Read.',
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

      res.status(started ? 200 : 202).json({
        ok: true,
        started,
        message: started
          ? `Vald Cloudflare-tunnel startades mot localhost:${port}.`
          : `Vald tunnel och port (${port}) sparades. Kör startkommandot på din server med cloudflared.`,
        status: getStatus(),
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Kunde inte koppla vald tunnel.',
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
    res.status(started ? 200 : 202).json({
      ok: true,
      started,
      message: started
        ? `Cloudflare Tunnel startades och kopplades mot localhost:${port}.`
        : `Tunneltoken och port (${port}) sparades. Kör startkommandot nedan på din server där cloudflared är installerat.`,
      status: getStatus(),
    });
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
        'cloudflared tunnel --no-autoupdate run --token "%CLOUDFLARE_TUNNEL_TOKEN%"',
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
      `# Kopplar Cloudflare Tunnel mot http://localhost:${portParam}`,
      `PORT="${portParam}"`,
      'if ! command -v cloudflared >/dev/null 2>&1; then',
      '  echo "Installera cloudflared först: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/"',
      '  exit 1',
      'fi',
      'if [ -z "${CLOUDFLARE_TUNNEL_TOKEN:-}" ]; then',
      '  read -rsp "Klistra in din Cloudflare tunneltoken: " CLOUDFLARE_TUNNEL_TOKEN',
      '  echo ""',
      'fi',
      'echo "Startar 24/7 tunnel (se till att Public Hostname pekar på http://localhost:${PORT})..."',
      'exec cloudflared tunnel --no-autoupdate run --token "$CLOUDFLARE_TUNNEL_TOKEN"',
      '',
    ].join('\n');
    res.setHeader('Content-Type', 'text/x-shellscript; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="start-cloudflare-tunnel.sh"');
    res.send(sh);
  });

  return { stop: stopChild };
}
