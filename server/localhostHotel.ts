import type { Express, Request, Response } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const VALID_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,46}[a-z0-9])?$/;
const RESERVED_SLUGS = new Set(['api', 'admin', 'assets', 'health', 'static', 's', 't', 'l', 'new']);
const MAX_ROOMS = 20;
const MAX_PENDING_PER_ROOM = 16;
const MAX_REQ_BODY_BYTES = 2 * 1024 * 1024;
const MAX_RES_BODY_BYTES = 4 * 1024 * 1024;
const LONG_POLL_TIMEOUT_MS = 25_000;
const RELAY_REQUEST_TIMEOUT_MS = 20_000;
const ONLINE_WINDOW_MS = 35_000;

interface StoredRoom {
  slug: string;
  name: string;
  description: string;
  port: number;
  tokenHash: string;
  tokenHint: string;
  tokenRevoked?: boolean;
  createdAt: string;
  updatedAt: string;
  lastSeenAt: string | null;
  lastStatusCode: number | null;
  lastLatencyMs: number | null;
  requestsHandled: number;
  tunnelSlug?: string | null;
  monitorId?: string | null;
  cloudflareLinked?: boolean;
  cloudflarePort?: number | null;
}

export interface PublicLocalhostRoom {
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

interface QueuedRelayJob {
  id: string;
  method: string;
  path: string;
  headers: Record<string, string>;
  bodyBase64: string;
  createdAt: number;
}

interface PendingVisitor {
  job: QueuedRelayJob;
  startedAt: number;
  visitorOrigin: string;
  timer: ReturnType<typeof setTimeout>;
  res: Response;
  settled: boolean;
}

interface WaitingPoller {
  res: Response;
  timer: ReturnType<typeof setTimeout>;
  settled: boolean;
}

const STRIP_REQUEST_HEADERS = new Set([
  'host',
  'connection',
  'content-length',
  'transfer-encoding',
  'keep-alive',
  'upgrade',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'cookie',
  'accept-encoding',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-proto',
  'cf-connecting-ip',
  'cf-ray',
  'cf-visitor',
]);

const STRIP_RESPONSE_HEADERS = new Set([
  'connection',
  'content-length',
  'content-encoding',
  'transfer-encoding',
  'keep-alive',
  'upgrade',
  'set-cookie',
  'x-frame-options',
  'content-security-policy',
  'content-security-policy-report-only',
  'cross-origin-opener-policy',
  'cross-origin-embedder-policy',
  'cross-origin-resource-policy',
]);

function isSafeResolvedPath(baseDir: string, targetPath: string): boolean {
  const resolved = path.resolve(targetPath);
  return resolved.startsWith(baseDir + path.sep);
}

function normalizeSlug(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

function parsePort(raw: unknown): number | null {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) return null;
  return n;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function timingSafeHexMatch(a: string, b: string): boolean {
  if (a.length !== b.length || !/^[a-f0-9]+$/i.test(a) || !/^[a-f0-9]+$/i.test(b)) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getSafeRequestOrigin(req: Request, fallbackOrigin: string): string {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  const protoRaw = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (host && /^[a-z0-9.-]+(?::\d{1,5})?$/i.test(host)) {
    const proto = protoRaw === 'https' || req.secure ? 'https' : 'http';
    return `${proto}://${host}`;
  }
  return fallbackOrigin || 'http://localhost:3000';
}

function rewriteRelayedHtml(html: string, slug: string): string {
  const prefix = `/l/${slug}/`;
  let out = html.replace(
    /\b(src|href|action|poster)=(["'])\/(?!\/|l\/)([^"']*)\2/gi,
    (_whole, attr: string, quote: string, rest: string) =>
      `${attr}=${quote}${prefix}${rest}${quote}`
  );
  if (!/<base\b/i.test(out)) {
    if (/<head[^>]*>/i.test(out)) {
      out = out.replace(/<head([^>]*)>/i, `<head$1><base href="${prefix}">`);
    } else {
      out = `<base href="${prefix}">${out}`;
    }
  }
  return out;
}

function rewriteRelayedJs(js: string, origin: string, slug: string): string {
  const safeBase = `${origin}/l/${slug}/api/`;
  return js
    .replace(/fetch\(\s*'\/api\//g, `fetch('${safeBase}`)
    .replace(/fetch\(\s*"\/api\//g, `fetch("${safeBase}`)
    .replace(/fetch\(\s*`\/api\//g, `fetch(\`${safeBase}`);
}

function renderOfflinePage(room: StoredRoom, origin: string): string {
  const safeName = escapeHtml(room.name);
  const safeSlug = escapeHtml(room.slug);
  const safeOrigin = escapeHtml(origin);
  const agentUrl = `${safeOrigin}/api/localhost-hotel/rooms/${safeSlug}/agent.mjs`;
  const cmdLine = `curl -fsSL "${agentUrl}" -o "%TEMP%\\nordvard-relay-${safeSlug}.mjs" && set "NORDVARD_TOKEN=DIN_NYCKEL" && set "NORDVARD_URL=${safeOrigin}" && set "LOCAL_PORT=${room.port}" && node "%TEMP%\\nordvard-relay-${safeSlug}.mjs"`;
  const shLine = `curl -fsSL "${agentUrl}" -o /tmp/nordvard-relay-${safeSlug}.mjs && NORDVARD_TOKEN="DIN_NYCKEL" NORDVARD_URL="${safeOrigin}" LOCAL_PORT=${room.port} node /tmp/nordvard-relay-${safeSlug}.mjs`;
  return `<!doctype html>
<html lang="sv">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeName} — Localhost-hotell offline</title>
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #f8f9fa; color: #0f172a; display: flex; align-items: center; justify-content: center; min-height: 100vh; padding: 24px; box-sizing: border-box; }
    .card { max-width: 620px; width: 100%; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 28px; }
    h1 { margin: 0 0 8px; font-size: 20px; }
    p { margin: 0 0 12px; font-size: 14px; line-height: 1.6; color: #475569; }
    .label { font-size: 12px; font-weight: 600; color: #334155; margin: 14px 0 4px; }
    code { display: block; background: #0f172a; color: #f8fafc; padding: 12px 14px; border-radius: 8px; font-size: 12px; overflow-x: auto; white-space: pre-wrap; word-break: break-all; }
    a { display: inline-block; margin-top: 16px; color: #1d4ed8; font-size: 14px; font-weight: 500; text-decoration: none; }
    a:hover { text-decoration: underline; }
    .badge { display: inline-block; font-size: 12px; font-weight: 600; color: #92400e; background: #fef3c7; border: 1px solid #fde68a; border-radius: 6px; padding: 3px 8px; margin-bottom: 12px; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">Väntar på lokal agent</div>
    <h1>${safeName} är inte ansluten just nu</h1>
    <p>Det här localhost-rummet vidarebefordrar besökare till <strong>localhost:${room.port}</strong> via NordVärd Localhost-hotell (<strong>/l/${safeSlug}</strong>), men din lokala agent körs inte just nu.</p>
    <p>Starta din server på port ${room.port} och klistra in kommandot nedan (ersätt <strong>DIN_NYCKEL</strong> med din token från NordVärd):</p>
    <div class="label">Windows CMD</div>
    <code>${cmdLine}</code>
    <div class="label">macOS / Linux</div>
    <code>${shLine}</code>
    <a href="/">← Tillbaka till NordVärd</a>
  </div>
</body>
</html>`;
}

function buildAgentScript(slug: string, defaultPort: number, defaultOrigin: string): string {
  const safeSlug = slug.replace(/[^a-z0-9-]/g, '') || 'relay';
  const safeOrigin = /^https?:\/\//i.test(defaultOrigin) ? defaultOrigin.replace(/\/+$/, '') : 'http://localhost:3000';
  return `#!/usr/bin/env node
// NordVärd Localhost-hotell relay-agent (/l/${safeSlug})
// Kräver inga externa paket (Node.js 18+).
// Stöder miljövariabler: NORDVARD_TOKEN, NORDVARD_URL, LOCAL_PORT, LOCAL_HOST

import http from 'node:http';
import net from 'node:net';

const SERVER_URL = (process.env.NORDVARD_URL || ${JSON.stringify(safeOrigin)}).replace(/\\/+$/, '');
const TOKEN = (process.env.NORDVARD_TOKEN || '').trim();
const LOCAL_PORT = Number(process.env.LOCAL_PORT || ${defaultPort});
const EXPLICIT_HOST = (process.env.LOCAL_HOST || '').trim();
let activeLocalHost = EXPLICIT_HOST || '127.0.0.1';

if (!TOKEN) {
  console.error('[NordVärd] Saknar NORDVARD_TOKEN.');
  console.error('Exempel (Windows CMD): set "NORDVARD_TOKEN=din_nyckel" && node nordvard-relay-${safeSlug}.mjs');
  console.error('Exempel (macOS/Linux): NORDVARD_TOKEN="din_nyckel" node nordvard-relay-${safeSlug}.mjs');
  process.exit(1);
}
if (!Number.isInteger(LOCAL_PORT) || LOCAL_PORT < 1 || LOCAL_PORT > 65535) {
  console.error('[NordVärd] Ogiltig LOCAL_PORT:', process.env.LOCAL_PORT);
  process.exit(1);
}
if (!/^https?:\\/\\//i.test(SERVER_URL)) {
  console.error('[NordVärd] Ogiltig NORDVARD_URL:', SERVER_URL);
  process.exit(1);
}

const MAX_RES_BYTES = ${MAX_RES_BODY_BYTES};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let roomLabel = ${JSON.stringify(safeSlug)};

function checkTcp(host, port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    const done = (ok) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(900);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

async function detectLocalHost() {
  if (EXPLICIT_HOST) return EXPLICIT_HOST;
  if (await checkTcp('127.0.0.1', LOCAL_PORT)) return '127.0.0.1';
  if (await checkTcp('::1', LOCAL_PORT)) return '::1';
  return '127.0.0.1';
}

function sendLocalRequest(host, job) {
  return new Promise((resolve) => {
    const start = Date.now();
    const safePath = typeof job.path === 'string' && job.path.startsWith('/') ? job.path : '/';
    const headers = { ...(job.headers || {}) };
    headers.host = (host.includes(':') ? '[' + host + ']' : host) + ':' + LOCAL_PORT;

    const req = http.request(
      {
        hostname: host,
        port: LOCAL_PORT,
        path: safePath,
        method: job.method || 'GET',
        headers,
        timeout: 18000,
      },
      (res) => {
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total <= MAX_RES_BYTES) chunks.push(chunk);
          else res.destroy();
        });
        res.on('end', () => {
          const outHeaders = {};
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === 'string') outHeaders[k] = v;
            else if (Array.isArray(v)) outHeaders[k] = v.join(', ');
          }
          resolve({
            ok: true,
            payload: {
              id: job.id,
              status: res.statusCode || 200,
              headers: outHeaders,
              bodyBase64: Buffer.concat(chunks).toString('base64'),
              latencyMs: Date.now() - start,
            },
          });
        });
        res.on('error', (err) => {
          resolve({
            ok: false,
            code: err.code || '',
            payload: {
              id: job.id,
              status: 502,
              headers: { 'content-type': 'text/plain; charset=utf-8' },
              bodyBase64: Buffer.from('Lokalt serverfel: ' + err.message).toString('base64'),
              latencyMs: Date.now() - start,
            },
          });
        });
      }
    );

    req.on('timeout', () => req.destroy(new Error('Timeout mot localhost:' + LOCAL_PORT)));
    req.on('error', (err) => {
      resolve({
        ok: false,
        code: err.code || '',
        payload: {
          id: job.id,
          status: 502,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
          bodyBase64: Buffer.from('Kunde inte nå localhost:' + LOCAL_PORT + ' — ' + err.message).toString('base64'),
          latencyMs: Date.now() - start,
        },
      });
    });

    if (job.bodyBase64) {
      req.write(Buffer.from(job.bodyBase64, 'base64'));
    }
    req.end();
  });
}

async function forwardToLocal(job) {
  let attempt = await sendLocalRequest(activeLocalHost, job);
  // Automatic IPv4/IPv6 loopback fallback (e.g., Vite listening only on ::1)
  if (!attempt.ok && !EXPLICIT_HOST && attempt.code === 'ECONNREFUSED') {
    const altHost = activeLocalHost === '127.0.0.1' ? '::1' : '127.0.0.1';
    const second = await sendLocalRequest(altHost, job);
    if (second.ok) {
      activeLocalHost = altHost;
      attempt = second;
    }
  }
  return attempt.payload;
}

async function handleJob(job) {
  const result = await forwardToLocal(job);
  try {
    const resp = await fetch(SERVER_URL + '/api/localhost-hotel/agent/respond', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + TOKEN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(result),
    });
    if (resp.status === 401) {
      console.error('[NordVärd] Token avvisades eller återkallades (HTTP 401). Avslutar.');
      process.exit(1);
    }
    if (!resp.ok && resp.status !== 404 && resp.status !== 409) {
      console.error('[NordVärd] Kunde inte lämna svar (HTTP ' + resp.status + ').');
    }
  } catch (err) {
    console.error('[NordVärd] Kunde inte skicka svar:', err.message);
  }
}

async function handshake() {
  try {
    const resp = await fetch(
      SERVER_URL + '/api/localhost-hotel/agent/ping?port=' + encodeURIComponent(String(LOCAL_PORT)),
      {
        headers: { Authorization: 'Bearer ' + TOKEN },
        signal: AbortSignal.timeout(10000),
      }
    );
    if (resp.status === 401) {
      console.error('[NordVärd] Ogiltig eller återkallad token (HTTP 401). Kontrollera NORDVARD_TOKEN.');
      process.exit(1);
    }
    if (resp.ok) {
      const info = await resp.json();
      if (info && info.slug) roomLabel = info.slug;
      const pubUrl = (info && info.publicUrl) || (SERVER_URL + '/l/' + roomLabel);
      console.log('[NordVärd] Ansluten! /l/' + roomLabel + ' -> http://localhost:' + LOCAL_PORT);
      console.log('[NordVärd] Publik länk: ' + pubUrl);
      return true;
    }
    return false;
  } catch (err) {
    console.error('[NordVärd] Kunde inte nå servern (' + SERVER_URL + '):', err.message);
    return false;
  }
}

async function loop() {
  activeLocalHost = await detectLocalHost();
  const localReachable = await checkTcp(activeLocalHost, LOCAL_PORT);
  if (!localReachable) {
    console.warn('[NordVärd] Obs: Ingen lokal server svarar på port ' + LOCAL_PORT + ' just nu. Starta den så fungerar länken direkt.');
  }

  let connected = await handshake();
  if (!connected) {
    console.log('[NordVärd] Försöker ansluta mot ' + SERVER_URL + '...');
  }

  while (true) {
    try {
      const resp = await fetch(
        SERVER_URL + '/api/localhost-hotel/agent/poll?port=' + encodeURIComponent(String(LOCAL_PORT)),
        {
          headers: { Authorization: 'Bearer ' + TOKEN },
          signal: AbortSignal.timeout(35000),
        }
      );
      if (resp.status === 401) {
        console.error('[NordVärd] Ogiltig eller återkallad token (HTTP 401). Kontrollera NORDVARD_TOKEN.');
        process.exit(1);
      }
      if (!connected && (resp.ok || resp.status === 204)) {
        connected = true;
        console.log('[NordVärd] Ansluten! /l/' + roomLabel + ' -> http://localhost:' + LOCAL_PORT);
        console.log('[NordVärd] Publik länk: ' + SERVER_URL + '/l/' + roomLabel);
      }
      if (resp.status === 204) continue;
      if (!resp.ok) {
        await sleep(2500);
        continue;
      }
      const data = await resp.json();
      if (data && data.job && data.job.id) {
        void handleJob(data.job);
      }
    } catch (err) {
      connected = false;
      console.error('[NordVärd] Återansluter om 2s...', err.message);
      await sleep(2000);
    }
  }
}

process.on('SIGINT', () => {
  console.log('\\n[NordVärd] Relay avslutad.');
  process.exit(0);
});

void loop();
`;
}

export interface LocalhostHotelLinks {
  upsertMonitor: (input: { slug: string; name: string; port: number }) => { id: string };
  upsertTunnel: (input: {
    roomSlug: string;
    name: string;
    port: number;
    preferredSlug?: string;
  }) => { slug: string };
  connectCloudflare: (
    rawToken: string | null | undefined,
    port: number
  ) => { ok: boolean; started: boolean; error?: string };
  getCloudflareStatus: () => { configured: boolean; running: boolean; port: number };
}

export function registerLocalhostHotelRoutes(
  app: Express,
  dataDir: string,
  options: {
    getAppOrigin: () => string;
    onEvent?: (type: string, detail: string) => void;
    links?: LocalhostHotelLinks;
  }
): {
  stop: () => void;
  isRoomOnline: (slug: string) => { online: boolean; port: number; lastLatencyMs: number | null } | null;
  forwardToRoom: (slug: string, req: Request, res: Response, subPath: string) => Promise<boolean>;
  createOrGetRoom: (input: {
    slug: string;
    name: string;
    port: number;
    description?: string;
  }) => {
    ok: boolean;
    error?: string;
    room?: PublicLocalhostRoom;
    token?: string;
    existed?: boolean;
  };
} {
  const storeFile = path.resolve(dataDir, 'localhost-hotel.json');
  const queueBySlug = new Map<string, QueuedRelayJob[]>();
  const pendingById = new Map<string, { slug: string; entry: PendingVisitor }>();
  const pollersBySlug = new Map<string, WaitingPoller[]>();
  const lastSeenMsBySlug = new Map<string, number>();

  const readRooms = (): StoredRoom[] => {
    try {
      if (!isSafeResolvedPath(dataDir, storeFile) || !fs.existsSync(storeFile)) {
        return [];
      }
      const raw = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
      return Array.isArray(raw) ? (raw as StoredRoom[]) : [];
    } catch {
      return [];
    }
  };

  const writeRooms = (rooms: StoredRoom[]): void => {
    if (!isSafeResolvedPath(dataDir, storeFile)) {
      throw new Error('Ogiltig filsökväg.');
    }
    fs.mkdirSync(dataDir, { recursive: true });
    const tmpFile = `${storeFile}.tmp-${process.pid}`;
    fs.writeFileSync(tmpFile, JSON.stringify(rooms, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpFile, storeFile);
  };

  const toPublicRoom = (room: StoredRoom): PublicLocalhostRoom => {
    const pollers = pollersBySlug.get(room.slug) || [];
    const activePollers = pollers.filter((p) => !p.settled).length;
    const seenMs = lastSeenMsBySlug.get(room.slug) ?? (room.lastSeenAt ? new Date(room.lastSeenAt).getTime() : 0);
    const online = activePollers > 0 || (seenMs > 0 && Date.now() - seenMs <= ONLINE_WINDOW_MS);
    return {
      slug: room.slug,
      name: room.name,
      description: room.description,
      port: room.port,
      tokenHint: room.tokenRevoked ? 'Återkallad' : room.tokenHint,
      tokenRevoked: Boolean(room.tokenRevoked),
      online: !room.tokenRevoked && online,
      activePollers,
      createdAt: room.createdAt,
      updatedAt: room.updatedAt,
      lastSeenAt: seenMs > 0 ? new Date(seenMs).toISOString() : room.lastSeenAt,
      lastStatusCode: room.lastStatusCode,
      lastLatencyMs: room.lastLatencyMs,
      requestsHandled: room.requestsHandled,
      tunnelSlug: room.tunnelSlug ?? null,
      monitorId: room.monitorId ?? null,
      cloudflareLinked: Boolean(room.cloudflareLinked),
      cloudflarePort: room.cloudflarePort ?? null,
    };
  };

  const findRoomByBearer = (req: Request): { rooms: StoredRoom[]; index: number; room: StoredRoom } | null => {
    const authHeader = String(req.headers.authorization || '');
    if (!authHeader.startsWith('Bearer ')) return null;
    const token = authHeader.slice(7).trim();
    if (token.length < 24 || token.length > 256) return null;
    const candidateHash = sha256Hex(token);
    const rooms = readRooms();
    for (let i = 0; i < rooms.length; i++) {
      if (rooms[i].tokenRevoked || !rooms[i].tokenHash) continue;
      if (timingSafeHexMatch(rooms[i].tokenHash, candidateHash)) {
        return { rooms, index: i, room: rooms[i] };
      }
    }
    return null;
  };

  const dispatchNextJob = (slug: string) => {
    const queue = queueBySlug.get(slug);
    const pollers = pollersBySlug.get(slug);
    if (!queue || queue.length === 0 || !pollers || pollers.length === 0) return;

    while (queue.length > 0 && pollers.length > 0) {
      const poller = pollers.shift();
      if (!poller || poller.settled) continue;
      const job = queue.shift();
      if (!job) break;
      poller.settled = true;
      clearTimeout(poller.timer);
      poller.res.json({ job });
    }
  };

  const dropRoomRuntime = (slug: string) => {
    const pollers = pollersBySlug.get(slug) || [];
    for (const p of pollers) {
      if (!p.settled) {
        p.settled = true;
        clearTimeout(p.timer);
        p.res.status(204).end();
      }
    }
    pollersBySlug.delete(slug);
    queueBySlug.delete(slug);
    lastSeenMsBySlug.delete(slug);
    for (const [id, entry] of pendingById.entries()) {
      if (entry.slug === slug) {
        pendingById.delete(id);
        if (!entry.entry.settled) {
          entry.entry.settled = true;
          clearTimeout(entry.entry.timer);
          entry.entry.res.status(404).type('text/plain; charset=utf-8').send('Localhost-rummet togs bort.');
        }
      }
    }
  };

  // ── Management API ────────────────────────────────────────────────────────
  app.get('/api/localhost-hotel/rooms', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const rooms = readRooms()
      .map(toPublicRoom)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    res.json({ rooms });
  });

  app.post('/api/localhost-hotel/rooms', (req: Request, res: Response) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 80) : '';
    const description =
      typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 220) : '';
    const slug = normalizeSlug(req.body?.slug || name);
    const port = parsePort(req.body?.port ?? 3000);

    if (!name) {
      res.status(400).json({ error: 'Ange ett namn för localhost-rummet.' });
      return;
    }
    if (!slug || !VALID_SLUG_RE.test(slug) || RESERVED_SLUGS.has(slug)) {
      res.status(400).json({
        error: 'Ogiltig adress (slug). Använd minst 2 tecken (a–z, 0–9 och bindestreck).',
      });
      return;
    }
    if (port === null) {
      res.status(400).json({ error: 'Ange en giltig port (1–65535).' });
      return;
    }

    const rooms = readRooms();
    if (rooms.length >= MAX_ROOMS) {
      res.status(400).json({ error: `Max ${MAX_ROOMS} localhost-rum kan vara sparade samtidigt.` });
      return;
    }
    if (rooms.some((r) => r.slug === slug)) {
      res.status(409).json({ error: `Adressen /l/${slug} används redan.` });
      return;
    }

    const rawToken = `nv_${crypto.randomBytes(24).toString('base64url')}`;
    const now = new Date().toISOString();
    const room: StoredRoom = {
      slug,
      name,
      description,
      port,
      tokenHash: sha256Hex(rawToken),
      tokenHint: `••••${rawToken.slice(-4)}`,
      createdAt: now,
      updatedAt: now,
      lastSeenAt: null,
      lastStatusCode: null,
      lastLatencyMs: null,
      requestsHandled: 0,
      tunnelSlug: null,
      monitorId: null,
      cloudflareLinked: false,
      cloudflarePort: null,
    };

    const linkMessages: string[] = [];
    const enable247 = req.body?.enable247 !== false;
    const createTunnel = Boolean(req.body?.createTunnel);
    const cfTokenRaw = typeof req.body?.cloudflareToken === 'string' ? req.body.cloudflareToken.trim() : '';
    const linkCloudflare = Boolean(req.body?.linkCloudflare || cfTokenRaw);

    if (options.links) {
      if (enable247) {
        const mon = options.links.upsertMonitor({ slug, name, port });
        room.monitorId = mon.id;
        linkMessages.push('24/7-server kopplad');
      }
      if (createTunnel) {
        const tun = options.links.upsertTunnel({
          roomSlug: slug,
          name,
          port,
          preferredSlug: typeof req.body?.tunnelSlug === 'string' ? req.body.tunnelSlug : slug,
        });
        room.tunnelSlug = tun.slug;
        linkMessages.push(`Tunnel /t/${tun.slug} kopplad`);
      }
      if (linkCloudflare) {
        const cfRes = options.links.connectCloudflare(cfTokenRaw || null, port);
        if (!cfRes.ok) {
          res.status(400).json({ error: cfRes.error || 'Kunde inte koppla Cloudflare-token.' });
          return;
        }
        room.cloudflareLinked = true;
        room.cloudflarePort = port;
        linkMessages.push(cfRes.started ? 'Cloudflare-tunnel startad 24/7' : 'Cloudflare-token kopplad');
      }
    }

    rooms.unshift(room);
    writeRooms(rooms);
    options.onEvent?.('localhost_room_created', `Skapade localhost-rum /l/${slug} (port ${port})`);

    res.status(201).json({
      room: toPublicRoom(room),
      token: rawToken, // Shown once!
      linked: linkMessages,
    });
  });

  app.post('/api/localhost-hotel/rooms/:slug/link', (req: Request, res: Response) => {
    const slug = normalizeSlug(req.params.slug);
    const rooms = readRooms();
    const idx = rooms.findIndex((r) => r.slug === slug);
    if (idx === -1) {
      res.status(404).json({ error: 'Localhost-rummet hittades inte.' });
      return;
    }
    if (!options.links) {
      res.status(503).json({ error: 'Kopplingsmodulen är inte aktiverad.' });
      return;
    }

    const room = rooms[idx];
    const nextPort = req.body?.port !== undefined ? parsePort(req.body.port) : room.port;
    if (nextPort === null) {
      res.status(400).json({ error: 'Ange en giltig port (1–65535).' });
      return;
    }
    room.port = nextPort;

    const actions: string[] = [];
    if (req.body?.enable247) {
      const mon = options.links.upsertMonitor({ slug: room.slug, name: room.name, port: room.port });
      room.monitorId = mon.id;
      actions.push('24/7-server kopplad');
    }
    if (req.body?.createTunnel) {
      const tun = options.links.upsertTunnel({
        roomSlug: room.slug,
        name: room.name,
        port: room.port,
        preferredSlug:
          typeof req.body?.tunnelSlug === 'string' && req.body.tunnelSlug.trim()
            ? req.body.tunnelSlug
            : room.tunnelSlug || room.slug,
      });
      room.tunnelSlug = tun.slug;
      actions.push(`Tunnel /t/${tun.slug} kopplad`);
    }

    const cfTokenRaw = typeof req.body?.cloudflareToken === 'string' ? req.body.cloudflareToken.trim() : '';
    if (req.body?.linkCloudflare || cfTokenRaw) {
      const cfRes = options.links.connectCloudflare(cfTokenRaw || null, room.port);
      if (!cfRes.ok) {
        res.status(400).json({ error: cfRes.error || 'Kunde inte koppla Cloudflare-token.' });
        return;
      }
      room.cloudflareLinked = true;
      room.cloudflarePort = room.port;
      actions.push(
        cfRes.started
          ? `Cloudflare-tunnel startad 24/7 mot localhost:${room.port}`
          : `Cloudflare-token sparad och kopplad mot localhost:${room.port}`
      );
    }

    room.updatedAt = new Date().toISOString();
    rooms[idx] = room;
    writeRooms(rooms);
    options.onEvent?.('localhost_room_linked', `Kopplade /l/${slug}: ${actions.join(', ') || 'uppdaterad'}`);

    res.json({
      ok: true,
      room: toPublicRoom(room),
      message: actions.length > 0 ? actions.join(' · ') : 'Rummet uppdaterades.',
      cloudflare: options.links.getCloudflareStatus(),
    });
  });

  app.post('/api/localhost-hotel/rooms/:slug/rotate', (req: Request, res: Response) => {
    const slug = normalizeSlug(req.params.slug);
    const rooms = readRooms();
    const idx = rooms.findIndex((r) => r.slug === slug);
    if (idx === -1) {
      res.status(404).json({ error: 'Localhost-rummet hittades inte.' });
      return;
    }
    const rawToken = `nv_${crypto.randomBytes(24).toString('base64url')}`;
    rooms[idx] = {
      ...rooms[idx],
      tokenHash: sha256Hex(rawToken),
      tokenHint: `••••${rawToken.slice(-4)}`,
      tokenRevoked: false,
      updatedAt: new Date().toISOString(),
    };
    writeRooms(rooms);
    dropRoomRuntime(slug);
    options.onEvent?.('localhost_room_rotated', `Roterade nyckel för /l/${slug}`);

    res.json({
      room: toPublicRoom(rooms[idx]),
      token: rawToken, // Shown once!
    });
  });

  app.post('/api/localhost-hotel/rooms/:slug/revoke', (req: Request, res: Response) => {
    const slug = normalizeSlug(req.params.slug);
    const rooms = readRooms();
    const idx = rooms.findIndex((r) => r.slug === slug);
    if (idx === -1) {
      res.status(404).json({ error: 'Localhost-rummet hittades inte.' });
      return;
    }
    rooms[idx] = {
      ...rooms[idx],
      tokenHash: '',
      tokenHint: 'Återkallad',
      tokenRevoked: true,
      updatedAt: new Date().toISOString(),
    };
    writeRooms(rooms);
    dropRoomRuntime(slug);
    options.onEvent?.('localhost_room_revoked', `Återkallade agenttoken för /l/${slug}`);

    res.json({
      ok: true,
      room: toPublicRoom(rooms[idx]),
    });
  });

  app.delete('/api/localhost-hotel/rooms/:slug', (req: Request, res: Response) => {
    const slug = normalizeSlug(req.params.slug);
    const rooms = readRooms();
    const next = rooms.filter((r) => r.slug !== slug);
    if (next.length === rooms.length) {
      res.status(404).json({ error: 'Localhost-rummet hittades inte.' });
      return;
    }
    writeRooms(next);
    dropRoomRuntime(slug);
    options.onEvent?.('localhost_room_deleted', `Tog bort localhost-rum /l/${slug}`);
    res.json({ deleted: slug });
  });

  app.get('/api/localhost-hotel/agent.mjs', (req: Request, res: Response) => {
    const origin = getSafeRequestOrigin(req, options.getAppOrigin());
    const script = buildAgentScript('relay', 3000, origin);
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="nordvard-relay.mjs"');
    res.send(script);
  });

  app.get('/api/localhost-hotel/rooms/:slug/agent.mjs', (req: Request, res: Response) => {
    const slug = normalizeSlug(req.params.slug);
    const room = readRooms().find((r) => r.slug === slug);
    if (!room) {
      res.status(404).type('text/plain; charset=utf-8').send('Localhost-rummet hittades inte.');
      return;
    }
    const origin = getSafeRequestOrigin(req, options.getAppOrigin());
    const script = buildAgentScript(room.slug, room.port, origin);
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="nordvard-relay-${room.slug}.mjs"`);
    res.send(script);
  });

  // ── Agent Handshake, Long-Poll & Response API (Bearer token auth) ─────────
  app.get('/api/localhost-hotel/agent/ping', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const found = findRoomByBearer(req);
    if (!found) {
      res.status(401).json({ error: 'Ogiltig eller återkallad agenttoken.' });
      return;
    }
    const { room, rooms, index } = found;
    const nowMs = Date.now();
    lastSeenMsBySlug.set(room.slug, nowMs);
    const reportedPort = parsePort(req.query.port);
    const nextPort = reportedPort !== null ? reportedPort : room.port;
    rooms[index] = {
      ...rooms[index],
      port: nextPort,
      lastSeenAt: new Date(nowMs).toISOString(),
    };
    try {
      writeRooms(rooms);
    } catch {
      // non-fatal
    }
    const origin = getSafeRequestOrigin(req, options.getAppOrigin());
    res.json({
      ok: true,
      slug: room.slug,
      name: room.name,
      port: nextPort,
      publicUrl: `${origin}/l/${room.slug}`,
      tunnelUrl: room.tunnelSlug ? `${origin}/t/${room.tunnelSlug}` : null,
    });
  });
  app.get('/api/localhost-hotel/agent/poll', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const found = findRoomByBearer(req);
    if (!found) {
      res.status(401).json({ error: 'Ogiltig agenttoken.' });
      return;
    }
    const { room, rooms, index } = found;
    const nowMs = Date.now();
    lastSeenMsBySlug.set(room.slug, nowMs);

    const reportedPort = parsePort(req.query.port);
    if (reportedPort !== null && reportedPort !== room.port) {
      rooms[index].port = reportedPort;
      rooms[index].lastSeenAt = new Date(nowMs).toISOString();
      try {
        writeRooms(rooms);
      } catch {
        // non-fatal
      }
    }

    const queue = queueBySlug.get(room.slug);
    if (queue && queue.length > 0) {
      const job = queue.shift()!;
      res.json({ job });
      return;
    }

    const list = pollersBySlug.get(room.slug) || [];
    const poller: WaitingPoller = {
      res,
      settled: false,
      timer: setTimeout(() => {
        if (poller.settled) return;
        poller.settled = true;
        const curr = pollersBySlug.get(room.slug);
        if (curr) {
          const i = curr.indexOf(poller);
          if (i !== -1) curr.splice(i, 1);
        }
        res.status(204).end();
      }, LONG_POLL_TIMEOUT_MS),
    };
    list.push(poller);
    pollersBySlug.set(room.slug, list);

    res.on('close', () => {
      if (res.writableEnded || poller.settled) return;
      poller.settled = true;
      clearTimeout(poller.timer);
      const curr = pollersBySlug.get(room.slug);
      if (curr) {
        const i = curr.indexOf(poller);
        if (i !== -1) curr.splice(i, 1);
      }
    });
  });

  app.post('/api/localhost-hotel/agent/respond', (req: Request, res: Response) => {
    const found = findRoomByBearer(req);
    if (!found) {
      res.status(401).json({ error: 'Ogiltig agenttoken.' });
      return;
    }
    const { room, rooms, index } = found;
    lastSeenMsBySlug.set(room.slug, Date.now());

    const jobId = typeof req.body?.id === 'string' ? req.body.id : '';
    const record = pendingById.get(jobId);
    if (!record || record.slug !== room.slug) {
      res.status(404).json({ error: 'Förfrågan har redan löpt ut.' });
      return;
    }
    pendingById.delete(jobId);
    const { entry } = record;
    if (entry.settled) {
      res.status(409).json({ error: 'Redan besvarad.' });
      return;
    }
    entry.settled = true;
    clearTimeout(entry.timer);

    const status = Number(req.body?.status);
    const safeStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : 502;
    const rawHeaders =
      req.body?.headers && typeof req.body.headers === 'object'
        ? (req.body.headers as Record<string, unknown>)
        : {};
    const bodyBase64 = typeof req.body?.bodyBase64 === 'string' ? req.body.bodyBase64 : '';
    let bodyBuf = Buffer.alloc(0);
    if (bodyBase64) {
      try {
        const decoded = Buffer.from(bodyBase64, 'base64');
        bodyBuf = decoded.length <= MAX_RES_BODY_BYTES ? decoded : decoded.subarray(0, MAX_RES_BODY_BYTES);
      } catch {
        bodyBuf = Buffer.alloc(0);
      }
    }

    let contentType = 'application/octet-stream';
    for (const [k, v] of Object.entries(rawHeaders)) {
      const lower = k.toLowerCase();
      if (STRIP_RESPONSE_HEADERS.has(lower) || typeof v !== 'string') continue;
      if (lower === 'content-type') contentType = v;
      if (lower === 'location' && /^\/(?!\/|l\/)/.test(v)) {
        entry.res.setHeader('location', `/l/${room.slug}${v}`);
        continue;
      }
      entry.res.setHeader(lower, v);
    }
    entry.res.setHeader('X-Content-Type-Options', 'nosniff');

    const ctLower = contentType.toLowerCase();
    let finalBody: Buffer = bodyBuf;
    if (ctLower.includes('text/html')) {
      const rewritten = rewriteRelayedHtml(bodyBuf.toString('utf8'), room.slug);
      finalBody = Buffer.from(rewritten, 'utf8');
      entry.res.setHeader('Referrer-Policy', 'no-referrer');
      entry.res.setHeader(
        'Content-Security-Policy',
        "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox; frame-ancestors 'self';"
      );
    } else {
      entry.res.setHeader('Access-Control-Allow-Origin', '*');
      entry.res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      if (ctLower.includes('javascript')) {
        const rewrittenJs = rewriteRelayedJs(bodyBuf.toString('utf8'), entry.visitorOrigin, room.slug);
        finalBody = Buffer.from(rewrittenJs, 'utf8');
      }
    }

    const latencyMs = Date.now() - entry.startedAt;
    rooms[index] = {
      ...rooms[index],
      lastSeenAt: new Date().toISOString(),
      lastStatusCode: safeStatus,
      lastLatencyMs: latencyMs,
      requestsHandled: (rooms[index].requestsHandled || 0) + 1,
    };
    try {
      writeRooms(rooms);
    } catch {
      // non-fatal stats update
    }

    entry.res.status(safeStatus).send(finalBody);
    res.json({ ok: true });
  });

  // ── Public Relay Gateway (/l/:slug and /l/:slug/*) ────────────────────────
  const handleRelayRequest = async (req: Request, res: Response) => {
    const slug = normalizeSlug(req.params.slug);
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, Accept');
      res.status(204).end();
      return;
    }

    const room = readRooms().find((r) => r.slug === slug);
    if (!room) {
      res.status(404).type('text/plain; charset=utf-8').send('Localhost-rummet hittades inte.');
      return;
    }

    const seenMs = lastSeenMsBySlug.get(slug) ?? 0;
    const pollers = pollersBySlug.get(slug) || [];
    const online = pollers.some((p) => !p.settled) || (seenMs > 0 && Date.now() - seenMs <= ONLINE_WINDOW_MS);
    if (!online) {
      const accept = String(req.headers.accept || '');
      if (accept.includes('application/json') && !accept.includes('text/html')) {
        res.status(503).json({
          error: `Localhost-rummet /l/${slug} är offline just nu. Starta lokal agent för localhost:${room.port}.`,
        });
        return;
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.status(503).send(renderOfflinePage(room, getSafeRequestOrigin(req, options.getAppOrigin())));
      return;
    }

    const queue = queueBySlug.get(slug) || [];
    if (queue.length >= MAX_PENDING_PER_ROOM) {
      res.status(429).type('text/plain; charset=utf-8').send('För många samtidiga anrop till detta rum.');
      return;
    }

    const rawSub = typeof req.params[0] === 'string' ? req.params[0] : '';
    const qIdx = req.originalUrl.indexOf('?');
    const queryStr = qIdx >= 0 ? req.originalUrl.slice(qIdx) : '';
    const forwardPath = `/${rawSub}${queryStr}`;

    const forwardHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      const lower = k.toLowerCase();
      if (STRIP_REQUEST_HEADERS.has(lower)) continue;
      if (typeof v === 'string') forwardHeaders[lower] = v;
      else if (Array.isArray(v)) forwardHeaders[lower] = v.join(', ');
    }

    let bodyBuf: Buffer = Buffer.alloc(0);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (Buffer.isBuffer(req.body)) {
        bodyBuf = req.body.subarray(0, MAX_REQ_BODY_BYTES);
      } else if (typeof req.body === 'string') {
        bodyBuf = Buffer.from(req.body, 'utf8').subarray(0, MAX_REQ_BODY_BYTES);
      } else if (req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0) {
        bodyBuf = Buffer.from(JSON.stringify(req.body), 'utf8').subarray(0, MAX_REQ_BODY_BYTES);
        if (!forwardHeaders['content-type']) {
          forwardHeaders['content-type'] = 'application/json';
        }
      } else if (req.readable) {
        const chunks: Buffer[] = [];
        let total = 0;
        await new Promise<void>((resolve) => {
          req.on('data', (chunk: Buffer) => {
            total += chunk.length;
            if (total <= MAX_REQ_BODY_BYTES) chunks.push(chunk);
          });
          req.on('end', () => resolve());
          req.on('error', () => resolve());
        });
        bodyBuf = Buffer.concat(chunks);
      }
    }

    const job: QueuedRelayJob = {
      id: crypto.randomBytes(16).toString('hex'),
      method: req.method,
      path: forwardPath,
      headers: forwardHeaders,
      bodyBase64: bodyBuf.toString('base64'),
      createdAt: Date.now(),
    };

    const entry: PendingVisitor = {
      job,
      startedAt: Date.now(),
      visitorOrigin: getSafeRequestOrigin(req, options.getAppOrigin()),
      res,
      settled: false,
      timer: setTimeout(() => {
        if (entry.settled) return;
        entry.settled = true;
        pendingById.delete(job.id);
        res.status(504).type('text/plain; charset=utf-8').send('Timeout: din lokala server svarade inte i tid.');
      }, RELAY_REQUEST_TIMEOUT_MS),
    };

    pendingById.set(job.id, { slug, entry });
    queue.push(job);
    queueBySlug.set(slug, queue);
    dispatchNextJob(slug);

    res.on('close', () => {
      if (res.writableEnded || entry.settled) return;
      entry.settled = true;
      clearTimeout(entry.timer);
      pendingById.delete(job.id);
    });
  };

  const isRoomOnline = (
    rawSlug: string
  ): { online: boolean; port: number; lastLatencyMs: number | null } | null => {
    const slug = normalizeSlug(rawSlug);
    const room = readRooms().find((r) => r.slug === slug);
    if (!room) return null;
    if (room.tokenRevoked) return { online: false, port: room.port, lastLatencyMs: room.lastLatencyMs };
    const seenMs = lastSeenMsBySlug.get(slug) ?? (room.lastSeenAt ? new Date(room.lastSeenAt).getTime() : 0);
    const pollers = pollersBySlug.get(slug) || [];
    const online = pollers.some((p) => !p.settled) || (seenMs > 0 && Date.now() - seenMs <= ONLINE_WINDOW_MS);
    return { online, port: room.port, lastLatencyMs: room.lastLatencyMs };
  };

  const forwardToRoom = async (
    rawSlug: string,
    req: Request,
    res: Response,
    subPath: string
  ): Promise<boolean> => {
    const slug = normalizeSlug(rawSlug);
    const state = isRoomOnline(slug);
    if (!state || !state.online) return false;
    req.params = { ...req.params, slug, '0': subPath };
    await handleRelayRequest(req, res);
    return true;
  };

  app.all('/l/:slug', (req: Request, res: Response) => {
    void handleRelayRequest(req, res);
  });
  app.all('/l/:slug/*', (req: Request, res: Response) => {
    void handleRelayRequest(req, res);
  });

  const createOrGetRoom = (input: {
    slug: string;
    name: string;
    port: number;
    description?: string;
  }) => {
    const slug = normalizeSlug(input.slug || input.name);
    const port = parsePort(input.port) ?? 3000;
    if (!slug || !VALID_SLUG_RE.test(slug) || RESERVED_SLUGS.has(slug)) {
      return { ok: false, error: 'Ogiltig adress för localhost-rum.' };
    }
    const rooms = readRooms();
    const existing = rooms.find((r) => r.slug === slug);
    if (existing) {
      return { ok: true, room: toPublicRoom(existing), existed: true };
    }
    if (rooms.length >= MAX_ROOMS) {
      return { ok: false, error: `Max ${MAX_ROOMS} localhost-rum tillåts.` };
    }
    const rawToken = `nv_${crypto.randomBytes(24).toString('base64url')}`;
    const now = new Date().toISOString();
    const room: StoredRoom = {
      slug,
      name: (input.name || slug).trim().slice(0, 80),
      description: (input.description || '').trim().slice(0, 220),
      port,
      tokenHash: sha256Hex(rawToken),
      tokenHint: `••••${rawToken.slice(-4)}`,
      createdAt: now,
      updatedAt: now,
      lastSeenAt: null,
      lastStatusCode: null,
      lastLatencyMs: null,
      requestsHandled: 0,
      tunnelSlug: null,
      monitorId: null,
      cloudflareLinked: false,
      cloudflarePort: null,
    };
    rooms.unshift(room);
    writeRooms(rooms);
    options.onEvent?.('localhost_room_created', `Skapade localhost-rum /l/${slug} (port ${port})`);
    return { ok: true, room: toPublicRoom(room), token: rawToken, existed: false };
  };

  return {
    stop: () => {
      for (const slug of Array.from(pollersBySlug.keys())) {
        dropRoomRuntime(slug);
      }
    },
    isRoomOnline,
    forwardToRoom,
    createOrGetRoom,
  };
}
