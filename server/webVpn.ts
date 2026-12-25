import type { Express, Request, Response } from 'express';
import dns from 'dns';
import http from 'http';
import https from 'https';
import net from 'net';

const DOMAIN_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const MAX_VPN_HTML_BYTES = 1_500_000;
const MAX_VPN_ASSET_BYTES = 4_000_000;
const VPN_TIMEOUT_MS = 12_000;
const MAX_REDIRECTS = 4;

const ALLOWED_PROXY_TYPES = [
  'text/html',
  'application/xhtml+xml',
  'text/css',
  'text/plain',
  'application/json',
  'application/javascript',
  'text/javascript',
  'image/',
  'font/',
  'application/font-',
  'application/svg+xml',
  'image/svg+xml',
];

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

function parsePublicUrl(raw: unknown): URL | null {
  if (typeof raw !== 'string') return null;
  let trimmed = raw.trim();
  if (!trimmed || trimmed.length > 1000) return null;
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

function toAbsPublicUrl(ref: string, baseUrl: string): string | null {
  const trimmed = ref.trim();
  if (!trimmed || /^(data:|blob:|mailto:|tel:|javascript:|#)/i.test(trimmed)) {
    return null;
  }
  try {
    const abs = new URL(trimmed, baseUrl);
    if (abs.protocol !== 'https:' && abs.protocol !== 'http:') return null;
    if (abs.username || abs.password) return null;
    if (abs.port && abs.port !== '80' && abs.port !== '443') return null;
    return abs.toString();
  } catch {
    return null;
  }
}

function proxyAssetUrl(absUrl: string, proxyBase: string, noScript: boolean): string {
  const qs = new URLSearchParams({ url: absUrl });
  if (noScript) qs.set('noscript', '1');
  return `${proxyBase}?${qs.toString()}`;
}

function rewriteCssForVpn(css: string, baseUrl: string, proxyBase: string, noScript: boolean): string {
  return css.replace(
    /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi,
    (whole, quote: string, ref: string) => {
      const abs = toAbsPublicUrl(ref, baseUrl);
      if (!abs) return whole;
      return `url(${quote}${proxyAssetUrl(abs, proxyBase, noScript)}${quote})`;
    }
  );
}

function rewriteHtmlForVpn(
  rawHtml: string,
  finalUrl: string,
  proxyBase: string,
  noScript: boolean
): string {
  let html = rawHtml;

  // Remove <base> and meta-refresh so browser navigation stays inside VPN proxy
  html = html.replace(/<base\b[^>]*>/gi, '');
  html = html.replace(/<meta\b[^>]*http-equiv=["']refresh["'][^>]*>/gi, '');

  // Optional strict script stripping mode (faster & more private browsing)
  if (noScript) {
    html = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    html = html.replace(/<script\b[^>]*\/?>/gi, '');
    html = html.replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  }

  // Rewrite inline CSS url(...) inside <style> blocks
  html = html.replace(
    /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi,
    (_whole, open: string, body: string, close: string) =>
      `${open}${rewriteCssForVpn(body, finalUrl, proxyBase, noScript)}${close}`
  );

  // Rewrite style="..." inline attributes
  html = html.replace(
    /\bstyle=(["'])([\s\S]*?)\1/gi,
    (_whole, quote: string, body: string) =>
      `style=${quote}${rewriteCssForVpn(body, finalUrl, proxyBase, noScript)}${quote}`
  );

  // Rewrite src / poster / data attributes through proxy so destination never sees visitor IP
  html = html.replace(
    /\b(src|poster)=(["'])([^"']+)\2/gi,
    (whole, attr: string, quote: string, ref: string) => {
      const abs = toAbsPublicUrl(ref, finalUrl);
      if (!abs) return whole;
      return `${attr}=${quote}${proxyAssetUrl(abs, proxyBase, noScript)}${quote}`;
    }
  );

  // Rewrite <link href="..."> (stylesheets, icons) through proxy
  html = html.replace(
    /(<link\b[^>]*\bhref=)(["'])([^"']+)\2/gi,
    (whole, prefix: string, quote: string, ref: string) => {
      const abs = toAbsPublicUrl(ref, finalUrl);
      if (!abs) return whole;
      return `${prefix}${quote}${proxyAssetUrl(abs, proxyBase, noScript)}${quote}`;
    }
  );

  // Rewrite <a href="..."> so clicking links continues browsing via the VPN proxy
  html = html.replace(
    /(<a\b[^>]*\bhref=)(["'])([^"']+)\2/gi,
    (whole, prefix: string, quote: string, ref: string) => {
      if (ref.trim().startsWith('#')) return whole;
      const abs = toAbsPublicUrl(ref, finalUrl);
      if (!abs) return whole;
      return `${prefix}${quote}${proxyAssetUrl(abs, proxyBase, noScript)}${quote}`;
    }
  );

  // Rewrite form actions to route via proxy
  html = html.replace(
    /(<form\b[^>]*\baction=)(["'])([^"']+)\2/gi,
    (whole, prefix: string, quote: string, ref: string) => {
      const abs = toAbsPublicUrl(ref, finalUrl);
      if (!abs) return whole;
      return `${prefix}${quote}${proxyAssetUrl(abs, proxyBase, noScript)}${quote}`;
    }
  );

  // Strip srcset so browser uses the proxied src attribute cleanly
  html = html.replace(/\s+srcset=(["'])[^"']*\1/gi, '');

  return html;
}

function buildVpnErrorHtml(statusCode: number, title: string, detail: string): string {
  const safeTitle = title.replace(/[<>&"]/g, '');
  const safeDetail = detail.replace(/[<>&"]/g, '');
  return `<!doctype html>
<html lang="sv">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Website VPN — ${safeTitle}</title>
  <style>
    body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: #F8F9FA; color: #111827; font-family: system-ui, -apple-system, sans-serif; padding: 24px; }
    .box { max-width: 440px; width: 100%; background: #fff; border: 1px solid #E5E7EB; border-radius: 12px; padding: 26px; }
    .meta { font-family: ui-monospace, monospace; font-size: 12px; font-weight: 600; color: #1D4ED8; margin-bottom: 8px; }
    h1 { font-size: 18px; margin: 0 0 8px; }
    p { font-size: 14px; line-height: 1.55; color: #4B5563; margin: 0; }
  </style>
</head>
<body>
  <div class="box">
    <div class="meta">HTTP ${statusCode} · NordVärd Website VPN</div>
    <h1>${safeTitle}</h1>
    <p>${safeDetail}</p>
  </div>
</body>
</html>`;
}

async function fetchPublicViaServer(
  initialUrl: string,
  maxBytes: number,
  method: 'GET' | 'HEAD' = 'GET'
): Promise<{
  finalUrl: string;
  statusCode: number;
  contentType: string;
  buffer: Buffer;
  latencyMs: number;
  resolvedAddress: string;
}> {
  let currentUrl = parsePublicUrl(initialUrl);
  if (!currentUrl) {
    throw new Error('Ange en giltig publik webbadress (t.ex. https://example.com).');
  }
  const start = Date.now();

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const resolved = await resolvePublicHost(currentUrl.hostname);
    if (!resolved) {
      throw new Error('Endast publika domäner får nås via Website VPN av säkerhetsskäl.');
    }

    const targetUrl = currentUrl;
    const result = await new Promise<{
      statusCode: number;
      headers: http.IncomingHttpHeaders;
      buffer: Buffer;
    }>((resolve, reject) => {
      const transport = targetUrl.protocol === 'https:' ? https : http;
      const reqOut = transport.request(
        targetUrl,
        {
          method,
          // Strictly omit visitor IP, Cookie, Referer, Origin, and Authorization headers
          headers: {
            'User-Agent': 'NordVard-Website-VPN/1.0',
            Accept: 'text/html,application/xhtml+xml,text/css,image/*,font/*,*/*;q=0.7',
            'Accept-Language': 'sv,en;q=0.8',
            'Accept-Encoding': 'identity',
          },
          timeout: VPN_TIMEOUT_MS,
          lookup: (_hostname, _opts, cb) => {
            cb(null, resolved.address, resolved.family);
          },
        },
        (resp) => {
          const status = resp.statusCode || 0;
          if (status >= 300 && status < 400 && resp.headers.location) {
            resp.resume();
            resolve({ statusCode: status, headers: resp.headers, buffer: Buffer.alloc(0) });
            return;
          }
          if (method === 'HEAD') {
            resp.resume();
            resolve({ statusCode: status, headers: resp.headers, buffer: Buffer.alloc(0) });
            return;
          }

          const ct = String(resp.headers['content-type'] || '').toLowerCase();
          if (ct && !ALLOWED_PROXY_TYPES.some((allowed) => ct.includes(allowed))) {
            resp.resume();
            reject(new Error(`Filtypen (${ct.split(';')[0]}) stöds inte i webbläsarproxyn.`));
            return;
          }

          const chunks: Buffer[] = [];
          let total = 0;
          resp.on('data', (chunk: Buffer) => {
            total += chunk.length;
            if (total > maxBytes) {
              resp.destroy();
              reject(new Error('Svaret är för stort för webbproxyn.'));
              return;
            }
            chunks.push(chunk);
          });
          resp.on('end', () => {
            resolve({
              statusCode: status,
              headers: resp.headers,
              buffer: Buffer.concat(chunks),
            });
          });
          resp.on('error', reject);
        }
      );
      reqOut.on('timeout', () => {
        reqOut.destroy(new Error('Anslutningen via Website VPN tog för lång tid.'));
      });
      reqOut.on('error', reject);
      reqOut.end();
    });

    if (result.statusCode >= 300 && result.statusCode < 400 && result.headers.location) {
      if (hop === MAX_REDIRECTS) {
        throw new Error('För många omdirigeringar på den angivna adressen.');
      }
      const next = new URL(result.headers.location, targetUrl);
      if (next.protocol !== 'https:' && next.protocol !== 'http:') {
        throw new Error('Ogiltig omdirigering blockerades.');
      }
      currentUrl = next;
      continue;
    }

    return {
      finalUrl: targetUrl.toString(),
      statusCode: result.statusCode,
      contentType: String(result.headers['content-type'] || 'application/octet-stream'),
      buffer: result.buffer,
      latencyMs: Math.max(1, Date.now() - start),
      resolvedAddress: resolved.address,
    };
  }

  throw new Error('Kunde inte hämta webbsidan.');
}

export function registerWebVpnRoutes(app: Express, deps: { getAppOrigin: () => string }): void {
  const { getAppOrigin } = deps;

  app.get('/api/vpn/status', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      mode: 'server-proxy',
      appOrigin: getAppOrigin(),
      protectedHeaders: [
        'Din IP-adress (ersatt av serverns utgående adress)',
        'Cookies (rensas i båda riktningar)',
        'Referer & Origin (tas bort helt)',
        'X-Forwarded-For / Authorization (skickas aldrig vidare)',
      ],
      timestamp: new Date().toISOString(),
    });
  });

  app.post('/api/vpn/check', async (req: Request, res: Response) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!rawUrl) {
      res.status(400).json({ error: 'Ange en webbadress att kontrollera.' });
      return;
    }
    try {
      const result = await fetchPublicViaServer(rawUrl, MAX_VPN_HTML_BYTES, 'GET');
      const isHtml = result.contentType.toLowerCase().includes('text/html');
      let title = '';
      if (isHtml) {
        const text = result.buffer.toString('utf8');
        const match = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        title = match?.[1]?.replace(/\s+/g, ' ').trim().slice(0, 120) || '';
      }
      const parsedFinal = new URL(result.finalUrl);
      res.json({
        ok: result.statusCode >= 200 && result.statusCode < 400,
        finalUrl: result.finalUrl,
        hostname: parsedFinal.hostname,
        protocol: parsedFinal.protocol.replace(':', '').toUpperCase(),
        statusCode: result.statusCode,
        contentType: result.contentType.split(';')[0],
        latencyMs: result.latencyMs,
        sizeBytes: result.buffer.length,
        title: title || parsedFinal.hostname,
      });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Kunde inte nå webbsidan via Website VPN.',
      });
    }
  });

  app.get('/api/vpn/fetch', async (req: Request, res: Response) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url.trim() : '';
    const noScript = req.query.noscript === '1';

    if (!rawUrl) {
      res
        .status(400)
        .type('html')
        .send(buildVpnErrorHtml(400, 'Adress saknas', 'Ange en publik webbadress att öppna via Website VPN.'));
      return;
    }

    try {
      const result = await fetchPublicViaServer(rawUrl, MAX_VPN_ASSET_BYTES);
      const lowerCt = result.contentType.toLowerCase();
      const proxyBase = `${getAppOrigin()}/api/vpn/fetch`;

      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-NordVard-VPN', 'server-proxy');
      res.setHeader('Cache-Control', 'no-store');

      if (lowerCt.includes('text/html') || lowerCt.includes('application/xhtml+xml')) {
        if (result.buffer.length > MAX_VPN_HTML_BYTES) {
          res
            .status(502)
            .type('html')
            .send(buildVpnErrorHtml(502, 'Sidan är för stor', 'HTML-sidan överskrider maxgränsen på 1,5 MB.'));
          return;
        }
        const rewritten = rewriteHtmlForVpn(
          result.buffer.toString('utf8'),
          result.finalUrl,
          proxyBase,
          noScript
        );
        // Isolate proxied HTML in an opaque (null) origin without allow-same-origin
        res.setHeader(
          'Content-Security-Policy',
          noScript
            ? "sandbox allow-forms allow-popups allow-popups-to-escape-sandbox; script-src 'none'; frame-ancestors 'self';"
            : "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox; frame-ancestors 'self';"
        );
        res.status(result.statusCode || 200).type('text/html; charset=utf-8').send(rewritten);
        return;
      }

      if (lowerCt.includes('text/css')) {
        const rewrittenCss = rewriteCssForVpn(
          result.buffer.toString('utf8'),
          result.finalUrl,
          proxyBase,
          noScript
        );
        res.status(result.statusCode || 200).type('text/css; charset=utf-8').send(rewrittenCss);
        return;
      }

      res
        .status(result.statusCode || 200)
        .setHeader('Content-Type', result.contentType)
        .send(result.buffer);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Kunde inte hämta sidan via Website VPN.';
      res
        .status(502)
        .type('html')
        .send(buildVpnErrorHtml(502, 'Anslutning misslyckades', message));
    }
  });
}
