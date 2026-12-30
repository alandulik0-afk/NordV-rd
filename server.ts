import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import dns from 'dns';
import http from 'http';
import https from 'https';
import net from 'net';
import cookieParser from 'cookie-parser';
import { GoogleGenAI } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import {
  SESSION_COOKIE_NAME,
  STATE_COOKIE_NAME,
  consumeOAuthState,
  createOAuthState,
  deleteSessionToken,
  getAppUrl,
  getRedirectUri,
  getSessionEntry,
  getSessionToken,
  isAllowedRequestOrigin,
  renderOAuthCallbackHtml,
  saveSessionToken,
} from './server/oauthHelpers.ts';
import { registerHosting247Routes } from './server/hosting247.ts';
import { registerWebVpnRoutes } from './server/webVpn.ts';
import { createSqliteStore, registerSqliteRoutes } from './server/sqliteStore.ts';
import { registerCloudflareTunnelRoutes } from './server/cloudflareTunnel.ts';
import { registerLocalhostHotelRoutes } from './server/localhostHotel.ts';
import { registerBackupRoutes } from './server/backup.ts';

const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

// Data storage anchored in DATA_DIR (absolute or safe relative path) or workspace ./data.
// Every subsystem (sites, site-assets, videos, SQLite, 24/7, tunnels, localhost hotel, Cloudflare, backups) uses DATA_DIR.
const RAW_DATA_DIR = (process.env.DATA_DIR || '').trim();
const DEFAULT_DATA_DIR = path.resolve(process.cwd(), 'data');

function resolveSafeDataDir(raw: string): { dir: string; custom: boolean; writable: boolean; label: string } {
  let candidate = DEFAULT_DATA_DIR;
  let custom = false;
  if (raw) {
    if (path.isAbsolute(raw)) {
      candidate = path.resolve(raw);
      custom = candidate !== DEFAULT_DATA_DIR;
    } else {
      const rel = path.resolve(process.cwd(), raw);
      if (rel === process.cwd() || rel.startsWith(process.cwd() + path.sep)) {
        candidate = rel;
        custom = candidate !== DEFAULT_DATA_DIR;
      }
    }
  }
  try {
    fs.mkdirSync(candidate, { recursive: true });
    fs.accessSync(candidate, fs.constants.W_OK);
    return {
      dir: candidate,
      custom,
      writable: true,
      label: custom ? path.basename(candidate) || candidate : './data',
    };
  } catch {
    fs.mkdirSync(DEFAULT_DATA_DIR, { recursive: true });
    return {
      dir: DEFAULT_DATA_DIR,
      custom: false,
      writable: true,
      label: './data',
    };
  }
}

const DATA_DIR_INFO = resolveSafeDataDir(RAW_DATA_DIR);
const CUSTOM_DATA_DIR = DATA_DIR_INFO.custom;
const DATA_DIR = DATA_DIR_INFO.dir;
const DATA_DIR_DISPLAY = CUSTOM_DATA_DIR ? RAW_DATA_DIR : './data';
const VIDEOS_DIR = path.resolve(DATA_DIR, 'videos');
const SITE_ASSETS_DIR = path.resolve(DATA_DIR, 'site-assets');
const SITES_FILE = path.resolve(DATA_DIR, 'sites.json');
const VIDEOS_FILE = path.resolve(DATA_DIR, 'videos.json');

fs.mkdirSync(VIDEOS_DIR, { recursive: true });
fs.mkdirSync(SITE_ASSETS_DIR, { recursive: true });

const MAX_SITE_ASSET_BYTES = 2 * 1024 * 1024;
const MAX_SITE_ASSETS_PER_IMPORT = 40;
const SITE_ASSET_MIME_TYPES: Record<string, string> = {
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
};

function normalizeAssetRelPath(raw: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const stripped = decoded.split('#')[0].split('?')[0].replace(/\\/g, '/').trim();
  if (!stripped || stripped.includes('\0')) return null;
  const rel = path.posix.normalize(stripped.replace(/^\/+/, ''));
  if (!rel || rel === '.' || rel.startsWith('..') || rel.includes('/../') || rel.endsWith('/..')) {
    return null;
  }
  const segments = rel.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..' || seg.startsWith('.'))) {
    return null;
  }
  return rel;
}

function getSiteAssetExtMime(relPath: string): string | null {
  const ext = path.posix.extname(relPath).toLowerCase();
  return SITE_ASSET_MIME_TYPES[ext] || null;
}

function getSiteAssetDir(slug: string): string | null {
  if (!VALID_SLUG_RE.test(slug) || RESERVED_SLUGS.has(slug)) return null;
  const dir = path.resolve(SITE_ASSETS_DIR, slug);
  return isSafeResolvedPath(SITE_ASSETS_DIR, dir) ? dir : null;
}

function resolveSiteAssetFile(slug: string, rawRel: string): { filePath: string; relPath: string; mime: string } | null {
  const dir = getSiteAssetDir(slug);
  const relPath = normalizeAssetRelPath(rawRel);
  if (!dir || !relPath) return null;
  const mime = getSiteAssetExtMime(relPath);
  if (!mime) return null;
  const filePath = path.resolve(dir, relPath);
  if (!isSafeResolvedPath(dir, filePath)) return null;
  return { filePath, relPath, mime };
}

function hasSiteAsset(slug: string, rawRel: string): boolean {
  const target = resolveSiteAssetFile(slug, rawRel);
  if (!target) return false;
  try {
    return fs.statSync(target.filePath).isFile();
  } catch {
    return false;
  }
}

function saveSiteAsset(slug: string, rawRel: string, content: Buffer): string | null {
  const target = resolveSiteAssetFile(slug, rawRel);
  if (!target || content.length > MAX_SITE_ASSET_BYTES) return null;
  fs.mkdirSync(path.dirname(target.filePath), { recursive: true });
  fs.writeFileSync(target.filePath, content);
  return target.relPath;
}

function copySiteAssetsDir(fromSlug: string, toSlug: string): number {
  const srcDir = getSiteAssetDir(fromSlug);
  const dstDir = getSiteAssetDir(toSlug);
  if (!srcDir || !dstDir || fromSlug === toSlug || !fs.existsSync(srcDir)) return 0;
  let copied = 0;
  const walk = (currSrc: string, currDst: string) => {
    const entries = fs.readdirSync(currSrc, { withFileTypes: true });
    for (const entry of entries) {
      if (copied >= 60) return;
      const srcPath = path.resolve(currSrc, entry.name);
      const dstPath = path.resolve(currDst, entry.name);
      if (!isSafeResolvedPath(srcDir, srcPath) || !isSafeResolvedPath(dstDir, dstPath)) continue;
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.')) continue;
        walk(srcPath, dstPath);
      } else if (entry.isFile() && getSiteAssetExtMime(entry.name)) {
        fs.mkdirSync(currDst, { recursive: true });
        fs.copyFileSync(srcPath, dstPath);
        copied += 1;
      }
    }
  };
  walk(srcDir, dstDir);
  return copied;
}

function removeSiteAssetsDir(slug: string): void {
  const dir = getSiteAssetDir(slug);
  if (!dir || !fs.existsSync(dir)) return;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // non-fatal cleanup
  }
}

function rewriteSiteAssetPathsInHtml(
  html: string,
  slug: string,
  checkExists: (relPath: string) => boolean
): string {
  return html.replace(
    /\b(src|href|poster)=(["'])([^"']+)\2/gi,
    (whole, attr: string, quote: string, rawRef: string) => {
      const trimmed = rawRef.trim();
      if (
        !trimmed ||
        /^(https?:|data:|blob:|mailto:|tel:|javascript:|#|\/\/)/i.test(trimmed) ||
        trimmed.startsWith(`/s/${slug}/`)
      ) {
        return whole;
      }
      const suffixMatch = trimmed.match(/([?#].*)$/);
      const suffix = suffixMatch ? suffixMatch[1] : '';
      const pathPart = suffix ? trimmed.slice(0, -suffix.length) : trimmed;
      const rel = normalizeAssetRelPath(pathPart);
      if (!rel || !getSiteAssetExtMime(rel) || !checkExists(rel)) return whole;
      return `${attr}=${quote}/s/${slug}/${rel}${suffix}${quote}`;
    }
  );
}

// Shared server-side Gemini client (text & structured JSON)
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const getVideoApiKey = (): string =>
  (process.env.VIDEO_API_KEY || process.env.GEMINI_API_KEY || '').trim();

// Dedicated v1beta client for Omni Flash video generation (300s timeout)
// Prefers VIDEO_API_KEY when provided, otherwise falls back to GEMINI_API_KEY
const mediaBetaAi = new GoogleGenAI({
  apiKey: getVideoApiKey(),
  apiVersion: 'v1beta',
  httpOptions: {
    timeout: 300_000,
    headers: { 'User-Agent': 'aistudio-build' },
  },
});

const VALID_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,60}[a-z0-9])?$/;
const RESERVED_SLUGS = new Set([
  'api',
  's',
  'v',
  't',
  'assets',
  'src',
  'node_modules',
  'admin',
  'login',
  'health',
]);
const ALLOWED_CATEGORIES = new Set(['Portfölj', 'Restaurang', 'Företag', 'Produkt', 'Övrigt']);
const ALLOWED_STYLES = new Set(['nordic', 'editorial_dark', 'architect', 'cobalt_studio']);
const MAX_HTML_BYTES = 1_500_000;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;

interface StoredSite {
  slug: string;
  title: string;
  description: string;
  category: string;
  html: string;
  views: number;
  createdAt: string;
  updatedAt: string;
  thumbnailUrl?: string;
  sourceType?: string;
  sourceUrl?: string;
  githubRepo?: string;
  githubBranch?: string;
  githubPath?: string;
  ownerId?: string;
}

interface StoredVideo {
  id: string;
  title: string;
  prompt: string;
  aspectRatio: '16:9' | '9:16';
  durationSec: number;
  style: string;
  mimeType: string;
  fileName: string;
  sizeBytes: number;
  createdAt: string;
  url: string;
  interactionId?: string;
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
    .slice(0, 62);
}

function isSafeResolvedPath(baseDir: string, targetPath: string): boolean {
  const resolved = path.resolve(targetPath);
  return resolved.startsWith(baseDir + path.sep);
}

function atomicWriteJson(filePath: string, data: unknown): void {
  if (!isSafeResolvedPath(DATA_DIR, filePath)) {
    throw new Error('Ogiltig filsökväg.');
  }
  const tmpPath = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function buildSeededSites(): StoredSite[] {
  const now = new Date().toISOString();
  return [
    {
      slug: 'nordisk-form',
      title: 'Nordisk Form',
      description: 'Arkitektkontor med fokus på kalksten, ek och stilla rum i Stockholm och på Gotland.',
      category: 'Portfölj',
      views: 184,
      createdAt: now,
      updatedAt: now,
      thumbnailUrl: '/src/assets/images/template_portfolio_1797932244817.jpg',
      html: `<!doctype html>
<html lang="sv">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Nordisk Form — Arkitektur & Inredning</title>
  <link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500&family=Plus+Jakarta+Sans:wght@600;700&display=swap" rel="stylesheet">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: 'DM Sans', sans-serif; background: #FAFAF9; color: #1C1917; line-height: 1.65; }
    .wrap { max-width: 1080px; margin: 0 auto; padding: 0 28px; }
    header { display: flex; justify-content: space-between; align-items: center; padding: 28px 0; border-bottom: 1px solid #E7E5E4; }
    .brand { font-family: 'Plus Jakarta Sans', sans-serif; font-weight: 700; font-size: 18px; letter-spacing: -0.02em; text-decoration: none; color: #1C1917; }
    nav a { margin-left: 28px; text-decoration: none; color: #57534E; font-size: 14px; font-weight: 500; }
    .hero { display: grid; grid-template-columns: 1.1fr 0.9fr; gap: 48px; align-items: center; padding: 72px 0; }
    h1 { font-family: 'Plus Jakarta Sans', sans-serif; font-size: clamp(34px, 4.5vw, 54px); line-height: 1.08; letter-spacing: -0.03em; margin-bottom: 20px; }
    .lead { font-size: 17px; color: #57534E; max-width: 460px; margin-bottom: 32px; }
    .btn { display: inline-block; background: #1C1917; color: #FAFAF9; padding: 13px 26px; text-decoration: none; font-size: 14px; font-weight: 500; border-radius: 6px; }
    .hero img { width: 100%; aspect-ratio: 4/3; object-fit: cover; border-radius: 8px; }
    .projects { padding: 64px 0; border-top: 1px solid #E7E5E4; }
    .projects h2 { font-family: 'Plus Jakarta Sans', sans-serif; font-size: 26px; margin-bottom: 36px; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 28px; }
    .item { border-top: 1px solid #D6D3D1; padding-top: 18px; }
    .meta { font-size: 12px; color: #78716C; margin-bottom: 8px; }
    .item h3 { font-family: 'Plus Jakarta Sans', sans-serif; font-size: 18px; margin-bottom: 8px; }
    .item p { font-size: 14px; color: #57534E; }
    footer { padding: 48px 0; border-top: 1px solid #E7E5E4; display: flex; justify-content: space-between; font-size: 14px; color: #78716C; }
    @media (max-width: 760px) { .hero, .grid { grid-template-columns: 1fr; } footer { flex-direction: column; gap: 10px; } }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <a class="brand" href="#">Nordisk Form</a>
      <nav><a href="#projekt">Projekt</a><a href="#kontakt">Kontakt</a></nav>
    </header>
    <section class="hero">
      <div>
        <h1>Tidlös arkitektur formad av ljus och natursten.</h1>
        <p class="lead">Vi ritar bostäder, ateljéer och publika rum med fokus på kalksten, obehandlad ek och stillhet som håller i generationer.</p>
        <a class="btn" href="#kontakt">Boka ett samtal</a>
      </div>
      <img src="/src/assets/images/template_portfolio_1797932244817.jpg" alt="Arkitektbord med kalkstensprover och skisser" />
    </section>
    <section class="projects" id="projekt">
      <h2>Utvalda uppdrag</h2>
      <div class="grid">
        <div class="item"><div class="meta">Gotland · 2026</div><h3>Villa Östervik</h3><p>Enplanshus i lokal kalksten med genomsikt mot Östersjön och platsbyggd furuinredning.</p></div>
        <div class="item"><div class="meta">Stockholm · 2025</div><h3>Galleri Nybro</h3><p>Varsam ombyggnad av en sekelskifteslokal till utställningsrum med filtrerat dagsljus.</p></div>
        <div class="item"><div class="meta">Göteborg · 2025</div><h3>Ateljé Klippan</h3><p>Kompakt arbetsstudio för keramik och textil där akustikputs och ask möter havsljuset.</p></div>
      </div>
    </section>
    <footer id="kontakt"><span>Nordisk Form AB · Skeppsbron 18, Stockholm</span><span>hej@nordiskform.se</span></footer>
  </div>
</body>
</html>`,
    },
    {
      slug: 'kaffe-haga',
      title: 'Kaffe Haga',
      description: 'Specialkafferosteri och bageri i centrala Göteborg med veckans bryggmeny och öppettider.',
      category: 'Restaurang',
      views: 312,
      createdAt: now,
      updatedAt: now,
      thumbnailUrl: '/src/assets/images/template_cafe_1797932243418.jpg',
      html: `<!doctype html>
<html lang="sv">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Kaffe Haga — Rosteri & Kaffebar</title>
  <link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500&family=Plus+Jakarta+Sans:wght@600;700&display=swap" rel="stylesheet">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: 'DM Sans', sans-serif; background: #FDFCFB; color: #1F2421; line-height: 1.65; }
    .wrap { max-width: 1040px; margin: 0 auto; padding: 0 28px; }
    header { display: flex; justify-content: space-between; align-items: center; padding: 26px 0; border-bottom: 1px solid #EAE7E1; }
    .logo { font-family: 'Plus Jakarta Sans', sans-serif; font-weight: 700; font-size: 19px; color: #1F2421; text-decoration: none; }
    nav a { margin-left: 24px; text-decoration: none; color: #5C605D; font-size: 14px; font-weight: 500; }
    .hero { padding: 56px 0 48px; }
    .hero img { width: 100%; max-height: 460px; object-fit: cover; border-radius: 10px; margin-bottom: 36px; }
    h1 { font-family: 'Plus Jakarta Sans', sans-serif; font-size: clamp(32px, 4vw, 48px); letter-spacing: -0.025em; line-height: 1.1; margin-bottom: 14px; max-width: 680px; }
    .sub { font-size: 17px; color: #5C605D; max-width: 560px; }
    .menu { padding: 52px 0; border-top: 1px solid #EAE7E1; display: grid; grid-template-columns: 1fr 1fr; gap: 56px; }
    h2 { font-family: 'Plus Jakarta Sans', sans-serif; font-size: 22px; margin-bottom: 24px; }
    .row { display: flex; justify-content: space-between; padding: 14px 0; border-bottom: 1px solid #F0EDE8; font-size: 15px; }
    .price { font-variant-numeric: tabular-nums; color: #4A4D4B; font-weight: 500; }
    .desc { font-size: 13px; color: #757875; display: block; margin-top: 2px; }
    .visit { background: #F5F3EF; padding: 36px; border-radius: 10px; margin: 24px 0 64px; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 24px; }
    .visit strong { display: block; font-family: 'Plus Jakarta Sans', sans-serif; margin-bottom: 4px; }
    @media (max-width: 720px) { .menu { grid-template-columns: 1fr; gap: 36px; } }
  </style>
</head>
<body>
  <div class="wrap">
    <header><a class="logo" href="#">Kaffe Haga</a><nav><a href="#meny">Meny</a><a href="#besok">Hitta hit</a></nav></header>
    <section class="hero">
      <img src="/src/assets/images/template_cafe_1797932243418.jpg" alt="Handbryggt kaffe på ljus askbänk i Haga" />
      <h1>Ljusrostat specialkaffe och nybakad kardemummabulle varje morgon.</h1>
      <p class="sub">Sedan 2019 rostar vi små partier från kooperativ i Etiopien, Kenya och Colombia — serverade i handdrejad keramik mitt i Haga.</p>
    </section>
    <section class="menu" id="meny">
      <div>
        <h2>Brygg & Espresso</h2>
        <div class="row"><div>Handbryggd V60<span class="desc">Veckans enskilda gårdslott</span></div><span class="price">54 kr</span></div>
        <div class="row"><div>Cortado<span class="desc">Dubbel espresso med ekologisk mjölk</span></div><span class="price">46 kr</span></div>
        <div class="row"><div>Cappuccino<span class="desc">Serveras med havre eller komjölk</span></div><span class="price">49 kr</span></div>
      </div>
      <div>
        <h2>Från bageriet</h2>
        <div class="row"><div>Kardemummabulle<span class="desc">Surdeg, nymortlad grön kardemumma</span></div><span class="price">42 kr</span></div>
        <div class="row"><div>Surdegsfralla<span class="desc">Västerbottensost och smörgåskrasse</span></div><span class="price">68 kr</span></div>
        <div class="row"><div>Mandelcroissant<span class="desc">Bakad på svenskt kultursmör</span></div><span class="price">48 kr</span></div>
      </div>
    </section>
    <section class="visit" id="besok">
      <div><strong>Adress</strong>Haga Nygata 14, 413 01 Göteborg</div>
      <div><strong>Vardagar</strong>07:30 – 17:30</div>
      <div><strong>Helger</strong>09:00 – 16:30</div>
    </section>
  </div>
</body>
</html>`,
    },
    {
      slug: 'studio-solvik',
      title: 'Studio Solvik',
      description: 'Digital designbyrå och filmstudio i Malmö som bygger webbplatser och lanseringsfilm.',
      category: 'Företag',
      views: 97,
      createdAt: now,
      updatedAt: now,
      thumbnailUrl: '/src/assets/images/template_agency_1797932244907.jpg',
      html: `<!doctype html>
<html lang="sv">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Studio Solvik — Varumärke & Rörligt</title>
  <link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500&family=Plus+Jakarta+Sans:wght@600;700&display=swap" rel="stylesheet">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: 'DM Sans', sans-serif; background: #FFFFFF; color: #0F172A; line-height: 1.6; }
    .wrap { max-width: 1120px; margin: 0 auto; padding: 0 32px; }
    header { display: flex; justify-content: space-between; align-items: center; padding: 26px 0; border-bottom: 1px solid #E2E8F0; }
    .brand { font-family: 'Plus Jakarta Sans', sans-serif; font-weight: 700; font-size: 18px; color: #0F172A; text-decoration: none; }
    nav a { margin-left: 28px; color: #475569; text-decoration: none; font-size: 14px; font-weight: 500; }
    .hero { padding: 72px 0 56px; display: grid; grid-template-columns: 1fr 1fr; gap: 48px; align-items: center; }
    h1 { font-family: 'Plus Jakarta Sans', sans-serif; font-size: clamp(34px, 4.2vw, 52px); line-height: 1.08; letter-spacing: -0.03em; margin-bottom: 20px; }
    .lead { font-size: 17px; color: #475569; margin-bottom: 30px; }
    .cta { display: inline-block; background: #1D4ED8; color: #FFFFFF; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: 500; font-size: 14px; }
    .hero img { width: 100%; aspect-ratio: 4/3; object-fit: cover; border-radius: 8px; }
    .services { padding: 64px 0; border-top: 1px solid #E2E8F0; }
    .services h2 { font-family: 'Plus Jakarta Sans', sans-serif; font-size: 28px; margin-bottom: 36px; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 32px; }
    .card { padding-top: 20px; border-top: 1px solid #CBD5E1; }
    .num { font-size: 13px; color: #1D4ED8; font-weight: 600; margin-bottom: 10px; }
    .card h3 { font-family: 'Plus Jakarta Sans', sans-serif; font-size: 19px; margin-bottom: 10px; }
    .card p { font-size: 15px; color: #475569; }
    footer { padding: 44px 0; border-top: 1px solid #E2E8F0; display: flex; justify-content: space-between; font-size: 14px; color: #64748B; }
    @media (max-width: 760px) { .hero, .grid { grid-template-columns: 1fr; } footer { flex-direction: column; gap: 8px; } }
  </style>
</head>
<body>
  <div class="wrap">
    <header><a class="brand" href="#">Studio Solvik</a><nav><a href="#tjanster">Tjänster</a><a href="#kontakt">Kontakt</a></nav></header>
    <section class="hero">
      <div>
        <h1>Digitala produkter och film som gör komplicerat enkelt.</h1>
        <p class="lead">Vi hjälper nordiska teknikbolag och industriföretag att bygga tydliga webbsidor, identiteter och lanseringsfilmer utan onödigt brus.</p>
        <a class="cta" href="#kontakt">Kontakta studion</a>
      </div>
      <img src="/src/assets/images/template_agency_1797932244907.jpg" alt="Ljus skandinavisk studio med ekbänk" />
    </section>
    <section class="services" id="tjanster">
      <h2>Vad vi levererar</h2>
      <div class="grid">
        <div class="card"><div class="num">01</div><h3>Webb & Produktdesign</h3><p>Från första skiss till snabba, tillgängliga webbsidor som fungerar på alla skärmar.</p></div>
        <div class="card"><div class="num">02</div><h3>Visuell identitet</h3><p>Typografi, färgpaletter och riktlinjer som ger ert företag ett igenkännbart uttryck.</p></div>
        <div class="card"><div class="num">03</div><h3>Kortfilm & Motion</h3><p>Skarpa produktvideos och animerade presentationer redo för både webb och sociala kanaler.</p></div>
      </div>
    </section>
    <footer id="kontakt"><span>Studio Solvik AB · Malmö</span><span>info@studiosolvik.se</span></footer>
  </div>
</body>
</html>`,
    },
  ];
}

function readSites(): StoredSite[] {
  try {
    if (!fs.existsSync(SITES_FILE)) {
      const seeded = buildSeededSites();
      atomicWriteJson(SITES_FILE, seeded);
      return seeded;
    }
    const raw = fs.readFileSync(SITES_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function readVideos(): StoredVideo[] {
  try {
    if (!fs.existsSync(VIDEOS_FILE)) {
      atomicWriteJson(VIDEOS_FILE, []);
      return [];
    }
    const raw = fs.readFileSync(VIDEOS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function getGeminiErrorMessage(err: unknown): { status: number; message: string } {
  const e = err as { status?: number; message?: string };
  const msg = e?.message || 'Ett oväntat fel uppstod vid AI-anropet.';
  if (!process.env.GEMINI_API_KEY && !process.env.VIDEO_API_KEY) {
    return {
      status: 503,
      message: 'API-nyckel (GEMINI_API_KEY eller VIDEO_API_KEY) saknas på servern. Kontrollera Settings > Secrets eller din .env-fil.',
    };
  }
  if (e?.status === 403 || msg.includes('PERMISSION_DENIED') || msg.includes('API_KEY_INVALID')) {
    return {
      status: 403,
      message: 'API-nyckeln kunde inte verifieras. Kontrollera inställningarna i Settings > Secrets.',
    };
  }
  if (e?.status === 429 || msg.includes('RESOURCE_EXHAUSTED')) {
    if (/limit:\s*0|free tier|free_tier|upgrade your tier/i.test(msg)) {
      return {
        status: 429,
        message:
          'AI-film (Omni Flash) kräver en betald Gemini API-nyckel (Paid Tier) och ingår inte i gratiskvoten. Använd fliken "Rörelsevideo (Snabb)" för att skapa videor gratis direkt — eller uppgradera din API-nyckel.',
      };
    }
    return {
      status: 429,
      message: 'Tillfällig kvotgräns nådd för AI-tjänsten. Vänta en stund och försök igen.',
    };
  }
  return { status: 500, message: msg };
}

function extractHtmlBlock(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:html)?\s*([\s\S]*?)\s*```/i);
  if (fenced?.[1]) {
    return fenced[1].trim();
  }
  return trimmed;
}

function safeBaseName(id: string, ext: string): string {
  const cleanId = id.replace(/[^a-z0-9-]/g, '');
  const cleanExt = ext === '.mp4' ? '.mp4' : '.webm';
  return `${cleanId}${cleanExt}`;
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(cookieParser());

  // Raw body handler strictly for binary video uploads
  app.use('/api/videos', express.json({ limit: '72mb' }));
  app.use('/api/localhost-hotel/agent/respond', express.json({ limit: '8mb' }));
  app.use(express.json({ limit: '4mb' }));

  // ── GitHub OAuth 2.0 (Popup Flow for Iframe Preview) ──────────────────────
  const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
  const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
  const GITHUB_SCOPE = 'repo read:user';

  const OAUTH_SESSION_COOKIE_OPTS = {
    httpOnly: true,
    secure: true,
    sameSite: 'none' as const,
    path: '/',
  };

  const OAUTH_STATE_COOKIE_OPTS = {
    httpOnly: true,
    secure: true,
    sameSite: 'none' as const,
    path: '/auth/callback',
  };

  app.get('/api/auth/url', (_req: Request, res: Response) => {
    const clientId = process.env['GITHUB_CLIENT_ID'];
    const clientSecret = process.env['GITHUB_CLIENT_SECRET'];
    if (!clientId || !clientSecret) {
      res.status(500).json({
        configured: false,
        error:
          'GITHUB_CLIENT_ID och GITHUB_CLIENT_SECRET saknas ännu under Settings > Secrets.',
      });
      return;
    }

    const { state, nonce } = createOAuthState();
    res.cookie(STATE_COOKIE_NAME, nonce, {
      ...OAUTH_STATE_COOKIE_OPTS,
      maxAge: 10 * 60 * 1000,
    });

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: getRedirectUri('/auth/callback'),
      response_type: 'code',
      scope: GITHUB_SCOPE,
      state,
    });
    res.json({ url: `${GITHUB_AUTHORIZE_URL}?${params.toString()}` });
  });

  app.get(['/auth/callback', '/auth/callback/'], async (req: Request, res: Response) => {
    const error = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
    const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
    const stateNonce = req.cookies?.[STATE_COOKIE_NAME] as string | undefined;

    res.clearCookie(STATE_COOKIE_NAME, OAUTH_STATE_COOKIE_OPTS);

    if (error || !code || !consumeOAuthState(state, stateNonce)) {
      res
        .status(400)
        .type('html')
        .send(renderOAuthCallbackHtml(false, error || 'Ogiltigt säkerhetstillstånd (state).'));
      return;
    }

    try {
      const tokenResp = await fetch(GITHUB_TOKEN_URL, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'NordVard-Host',
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: process.env['GITHUB_CLIENT_ID'] || '',
          client_secret: process.env['GITHUB_CLIENT_SECRET'] || '',
          code,
          redirect_uri: getRedirectUri('/auth/callback'),
        }),
        signal: AbortSignal.timeout(12_000),
      });

      const tokenData = (await tokenResp.json()) as { access_token?: string; error?: string };
      if (!tokenResp.ok || !tokenData.access_token) {
        throw new Error(tokenData.error || 'Token exchange failed');
      }

      let ghUser: { login: string; name: string; avatarUrl: string } | undefined;
      try {
        const userResp = await fetch('https://api.github.com/user', {
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${tokenData.access_token}`,
            'User-Agent': 'NordVard-Host',
          },
          signal: AbortSignal.timeout(8_000),
        });
        if (userResp.ok) {
          const u = (await userResp.json()) as {
            login?: string;
            name?: string | null;
            avatar_url?: string;
          };
          if (u.login) {
            ghUser = {
              login: u.login,
              name: u.name || u.login,
              avatarUrl: u.avatar_url || '',
            };
          }
        }
      } catch {
        // Non-fatal profile metadata lookup
      }

      const sessionId = crypto.randomBytes(32).toString('hex');
      saveSessionToken(sessionId, tokenData.access_token, ghUser);
      res.cookie(SESSION_COOKIE_NAME, sessionId, {
        ...OAUTH_SESSION_COOKIE_OPTS,
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });
      res.type('html').send(renderOAuthCallbackHtml(true));
    } catch (err) {
      console.error('GitHub OAuth callback error:', err);
      res
        .status(500)
        .type('html')
        .send(renderOAuthCallbackHtml(false, 'Kunde inte slutföra GitHub-inloggningen.'));
    }
  });

  app.get('/api/auth/status', (req: Request, res: Response) => {
    const configured = Boolean(
      process.env['GITHUB_CLIENT_ID'] && process.env['GITHUB_CLIENT_SECRET']
    );
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const entry = getSessionEntry(sid);
    res.json({
      configured,
      connected: Boolean(entry),
      user: entry?.user || null,
      redirectUri: getRedirectUri('/auth/callback'),
    });
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    if (!isAllowedRequestOrigin(req.headers.origin)) {
      res.status(403).json({ error: 'Otillåten källa (origin).' });
      return;
    }
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    deleteSessionToken(sid);
    res.clearCookie(SESSION_COOKIE_NAME, OAUTH_SESSION_COOKIE_OPTS);
    res.json({ ok: true });
  });

  app.get('/api/github/repos', async (req: Request, res: Response) => {
    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const token = getSessionToken(sid);
    if (!token) {
      res.status(401).json({ error: 'Logga in med GitHub för att hämta dina repos.' });
      return;
    }

    try {
      const allRepos: Array<{
        id: number;
        fullName: string;
        owner: string;
        name: string;
        description: string;
        isPrivate: boolean;
        defaultBranch: string;
        updatedAt: string;
        language: string | null;
        htmlUrl: string;
      }> = [];

      for (let page = 1; page <= 3; page += 1) {
        const repoUrl = new URL('https://api.github.com/user/repos');
        repoUrl.searchParams.set('per_page', '100');
        repoUrl.searchParams.set('page', String(page));
        repoUrl.searchParams.set('sort', 'updated');
        repoUrl.searchParams.set('affiliation', 'owner,collaborator,organization_member');

        const ghResp = await fetch(repoUrl, {
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${token}`,
            'User-Agent': 'NordVard-Host',
          },
          signal: AbortSignal.timeout(12_000),
          redirect: 'error',
        });

        if (ghResp.status === 401) {
          deleteSessionToken(sid);
          res.clearCookie(SESSION_COOKIE_NAME, OAUTH_SESSION_COOKIE_OPTS);
          res.status(401).json({ error: 'GitHub-sessionen har gått ut. Logga in igen.' });
          return;
        }
        if (!ghResp.ok) {
          res.status(502).json({ error: `Kunde inte hämta repos från GitHub (HTTP ${ghResp.status}).` });
          return;
        }

        const items = (await ghResp.json()) as Array<{
          id: number;
          full_name: string;
          name: string;
          owner?: { login?: string };
          description?: string | null;
          private?: boolean;
          default_branch?: string;
          updated_at?: string;
          language?: string | null;
          html_url?: string;
        }>;

        for (const item of items) {
          allRepos.push({
            id: item.id,
            fullName: item.full_name,
            owner: item.owner?.login || item.full_name.split('/')[0] || '',
            name: item.name,
            description: item.description || '',
            isPrivate: Boolean(item.private),
            defaultBranch: item.default_branch || 'main',
            updatedAt: item.updated_at || '',
            language: item.language || null,
            htmlUrl: item.html_url || `https://github.com/${item.full_name}`,
          });
        }

        if (items.length < 100) break;
      }

      res.json({ repos: allRepos });
    } catch {
      res.status(502).json({ error: 'Kunde inte nå GitHub API just nu. Försök igen.' });
    }
  });

  // ── Free Website Hosting API ──────────────────────────────────────────────
  app.get('/api/sites', (_req: Request, res: Response) => {
    const sites = readSites().sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    );
    res.json({ sites });
  });

  app.get('/api/sites/:slug', (req: Request, res: Response) => {
    const slug = normalizeSlug(req.params.slug);
    if (!VALID_SLUG_RE.test(slug)) {
      res.status(400).json({ error: 'Ogiltig sidaddress.' });
      return;
    }
    const site = readSites().find((s) => s.slug === slug);
    if (!site) {
      res.status(404).json({ error: 'Webbsidan hittades inte.' });
      return;
    }
    res.json({ site });
  });

  app.post('/api/sites', (req: Request, res: Response) => {
    const {
      title,
      slug: rawSlug,
      description,
      category,
      html,
      thumbnailUrl,
      sourceType,
      sourceUrl,
      githubRepo,
      githubBranch,
      githubPath,
      ownerId,
    } = req.body ?? {};
    const slug = normalizeSlug(rawSlug || title);
    if (!slug || !VALID_SLUG_RE.test(slug) || RESERVED_SLUGS.has(slug)) {
      res.status(400).json({
        error: 'Ogiltigt webbadressnamn. Använd endast a–z, 0–9 och bindestreck (minst 2 tecken).',
      });
      return;
    }
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 100) {
      res.status(400).json({ error: 'Ange en sidtitel (1–100 tecken).' });
      return;
    }
    if (typeof html !== 'string' || !html.trim()) {
      res.status(400).json({ error: 'Webbsidan måste innehålla HTML-kod.' });
      return;
    }
    if (Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) {
      res.status(413).json({ error: 'HTML-filen får vara max 1,5 MB.' });
      return;
    }

    const sites = readSites();
    const existingIdx = sites.findIndex((s) => s.slug === slug);
    if (existingIdx !== -1) {
      res.status(409).json({
        error: `Adressen /s/${slug} används redan. Välj ett annat namn eller redigera den befintliga sidan.`,
      });
      return;
    }

    const safeThumb =
      typeof thumbnailUrl === 'string' && thumbnailUrl.startsWith('/src/assets/images/')
        ? thumbnailUrl
        : undefined;

    const now = new Date().toISOString();
    const allowedSources = new Set(['ai', 'html', 'github', 'url', 'template']);
    const newSite: StoredSite = {
      slug,
      title: title.trim(),
      description: typeof description === 'string' ? description.trim().slice(0, 260) : '',
      category: typeof category === 'string' && ALLOWED_CATEGORIES.has(category) ? category : 'Övrigt',
      html,
      views: 0,
      createdAt: now,
      updatedAt: now,
      thumbnailUrl: safeThumb,
      sourceType:
        typeof sourceType === 'string' && allowedSources.has(sourceType) ? sourceType : undefined,
      sourceUrl: typeof sourceUrl === 'string' && sourceUrl.trim() ? sourceUrl.trim().slice(0, 500) : undefined,
      githubRepo:
        typeof githubRepo === 'string' && githubRepo.trim() ? githubRepo.trim().slice(0, 140) : undefined,
      githubBranch:
        typeof githubBranch === 'string' && githubBranch.trim()
          ? githubBranch.trim().slice(0, 100)
          : undefined,
      githubPath:
        typeof githubPath === 'string' && githubPath.trim() ? githubPath.trim().slice(0, 240) : undefined,
      ownerId:
        typeof ownerId === 'string' && /^[a-zA-Z0-9_-]{4,128}$/.test(ownerId.trim())
          ? ownerId.trim()
          : undefined,
    };

    sites.unshift(newSite);
    atomicWriteJson(SITES_FILE, sites);

    const rawCopyFrom = typeof req.body?.copyAssetsFromSlug === 'string' ? normalizeSlug(req.body.copyAssetsFromSlug) : '';
    if (rawCopyFrom && rawCopyFrom !== slug && VALID_SLUG_RE.test(rawCopyFrom)) {
      copySiteAssetsDir(rawCopyFrom, slug);
    }

    res.status(201).json({ site: newSite });
  });

  app.post('/api/sites/:slug/assets/copy', (req: Request, res: Response) => {
    const toSlug = normalizeSlug(req.params.slug);
    const fromSlug = normalizeSlug(req.body?.fromSlug);
    if (!VALID_SLUG_RE.test(toSlug) || !VALID_SLUG_RE.test(fromSlug)) {
      res.status(400).json({ error: 'Ogiltig sidaddress.' });
      return;
    }
    const copied = copySiteAssetsDir(fromSlug, toSlug);
    res.json({ ok: true, copied, slug: toSlug });
  });

  app.put('/api/sites/:slug', (req: Request, res: Response) => {
    const slug = normalizeSlug(req.params.slug);
    if (!VALID_SLUG_RE.test(slug)) {
      res.status(400).json({ error: 'Ogiltig sidaddress.' });
      return;
    }
    const { title, description, category, html } = req.body ?? {};
    const sites = readSites();
    const idx = sites.findIndex((s) => s.slug === slug);
    if (idx === -1) {
      res.status(404).json({ error: 'Webbsidan hittades inte.' });
      return;
    }
    if (typeof html === 'string' && Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) {
      res.status(413).json({ error: 'HTML-filen får vara max 1,5 MB.' });
      return;
    }

    const current = sites[idx];
    const updated: StoredSite = {
      ...current,
      title: typeof title === 'string' && title.trim() ? title.trim().slice(0, 100) : current.title,
      description:
        typeof description === 'string' ? description.trim().slice(0, 260) : current.description,
      category:
        typeof category === 'string' && ALLOWED_CATEGORIES.has(category)
          ? category
          : current.category,
      html: typeof html === 'string' && html.trim() ? html : current.html,
      updatedAt: new Date().toISOString(),
    };
    sites[idx] = updated;
    atomicWriteJson(SITES_FILE, sites);
    res.json({ site: updated });
  });

  app.delete('/api/sites/:slug', (req: Request, res: Response) => {
    const slug = normalizeSlug(req.params.slug);
    if (!VALID_SLUG_RE.test(slug)) {
      res.status(400).json({ error: 'Ogiltig sidaddress.' });
      return;
    }
    const sites = readSites();
    const next = sites.filter((s) => s.slug !== slug);
    if (next.length === sites.length) {
      res.status(404).json({ error: 'Webbsidan hittades inte.' });
      return;
    }
    atomicWriteJson(SITES_FILE, next);
    removeSiteAssetsDir(slug);
    res.json({ deleted: slug });
  });

  // ── Live Hosted Website Delivery (/s/:slug) ───────────────────────────────
  // Serves local seeded sites AND public Firestore websites directly as HTML
  // (with a 30s in-memory cache) so visitors don't wait for the full SPA bundle.
  // Private or unavailable slugs fall through to the SPA for authenticated viewing.
  const FIRESTORE_SITE_CACHE_TTL_MS = 30_000;
  const FIRESTORE_SITE_CACHE_MAX = 200;
  const firestoreSiteCache = new Map<string, { expiresAt: number; html: string }>();

  let firebasePublicCfg: { projectId: string; firestoreDatabaseId: string } | null = null;
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Record<string, unknown>;
      if (
        typeof parsed.projectId === 'string' &&
        parsed.projectId.trim() &&
        typeof parsed.firestoreDatabaseId === 'string' &&
        parsed.firestoreDatabaseId.trim()
      ) {
        firebasePublicCfg = {
          projectId: parsed.projectId.trim(),
          firestoreDatabaseId: parsed.firestoreDatabaseId.trim(),
        };
      }
    }
  } catch {
    firebasePublicCfg = null;
  }

  function sendSandboxedSiteHtml(res: Response, html: string, cacheSec = 0) {
    // Isolate untrusted hosted sites in a unique opaque (null) origin without allow-same-origin
    // so hosted HTML/CSS/JS/forms work while remaining blocked from NordVärd cookies, storage, and APIs.
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (cacheSec > 0) {
      res.setHeader('Cache-Control', `public, max-age=${cacheSec}`);
    }
    res.setHeader(
      'Content-Security-Policy',
      "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox; frame-ancestors 'self';"
    );
    res.send(html);
  }

  async function fetchPublicFirestoreSiteHtml(
    slug: string,
    bypassCache: boolean
  ): Promise<string | null> {
    if (!firebasePublicCfg || !VALID_SLUG_RE.test(slug)) return null;
    const now = Date.now();
    if (!bypassCache) {
      const cached = firestoreSiteCache.get(slug);
      if (cached && cached.expiresAt > now) {
        return cached.html;
      }
      if (cached) firestoreSiteCache.delete(slug);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const url =
        `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(firebasePublicCfg.projectId)}` +
        `/databases/${encodeURIComponent(firebasePublicCfg.firestoreDatabaseId)}` +
        `/documents/sites/${encodeURIComponent(slug)}`;
      const resp = await fetch(url, { signal: controller.signal });
      if (!resp.ok) return null;
      const docJson = (await resp.json()) as {
        fields?: Record<string, { stringValue?: string; booleanValue?: boolean }>;
      };
      const fields = docJson.fields;
      if (!fields || fields.isPublic?.booleanValue === false) return null;
      const html = typeof fields.html?.stringValue === 'string' ? fields.html.stringValue : '';
      if (!html.trim()) return null;

      for (const [k, v] of firestoreSiteCache.entries()) {
        if (v.expiresAt <= now) firestoreSiteCache.delete(k);
      }
      while (firestoreSiteCache.size >= FIRESTORE_SITE_CACHE_MAX) {
        const oldest = firestoreSiteCache.keys().next().value;
        if (!oldest) break;
        firestoreSiteCache.delete(oldest);
      }
      firestoreSiteCache.set(slug, {
        expiresAt: now + FIRESTORE_SITE_CACHE_TTL_MS,
        html,
      });
      return html;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  // ── Live Hosted Site Assets (/s/:slug/*) ──────────────────────────────────
  // Serves per-site JS/CSS/JSON/images/fonts directly at /s/:slug/<path>
  // with CORS/CORP headers so scripts & ES modules work inside the opaque-origin sandbox.
  // Missing assets always return a real 404 (never NordVärd's SPA index.html).
  app.get('/s/:slug/*', (req: Request, res: Response) => {
    const slug = normalizeSlug(req.params.slug);
    const rawRel = typeof req.params[0] === 'string' ? req.params[0] : '';
    const target = resolveSiteAssetFile(slug, rawRel);
    if (!target) {
      res.status(404).type('text/plain; charset=utf-8').send('Filen hittades inte.');
      return;
    }
    try {
      const stat = fs.statSync(target.filePath);
      if (!stat.isFile()) {
        res.status(404).type('text/plain; charset=utf-8').send('Filen hittades inte.');
        return;
      }
      res.setHeader('Content-Type', target.mime);
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.sendFile(target.filePath);
    } catch {
      res.status(404).type('text/plain; charset=utf-8').send('Filen hittades inte.');
    }
  });

  app.get('/s/:slug', async (req: Request, res: Response, next) => {
    const slug = normalizeSlug(req.params.slug);
    if (!VALID_SLUG_RE.test(slug)) {
      next();
      return;
    }
    const rewriteIfAssets = (html: string) =>
      rewriteSiteAssetPathsInHtml(html, slug, (rel) => hasSiteAsset(slug, rel));

    const sites = readSites();
    const site = sites.find((s) => s.slug === slug);
    if (site) {
      // Increment real view counter (ignore preview query param)
      if (req.query.preview !== '1') {
        site.views += 1;
        try {
          atomicWriteJson(SITES_FILE, sites);
        } catch {
          // Non-fatal if counter write fails transiently
        }
      }
      sendSandboxedSiteHtml(res, rewriteIfAssets(site.html));
      return;
    }

    const cloudHtml = await fetchPublicFirestoreSiteHtml(slug, req.query.refresh === '1');
    if (cloudHtml) {
      sendSandboxedSiteHtml(res, rewriteIfAssets(cloudHtml), 30);
      return;
    }

    next();
  });

  // ── Hosted Video Library API ──────────────────────────────────────────────
  app.get('/api/videos', (_req: Request, res: Response) => {
    const videos = readVideos().sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
    res.json({ videos });
  });

  app.post('/api/videos', (req: Request, res: Response) => {
    const { title, prompt, aspectRatio, durationSec, style, mimeType, dataBase64 } = req.body ?? {};
    if (typeof title !== 'string' || !title.trim()) {
      res.status(400).json({ error: 'Ange en titel för videon.' });
      return;
    }
    if (typeof dataBase64 !== 'string' || !dataBase64.trim()) {
      res.status(400).json({ error: 'Videodata saknas.' });
      return;
    }
    const cleanMime = mimeType === 'video/mp4' ? 'video/mp4' : 'video/webm';
    const ext = cleanMime === 'video/mp4' ? '.mp4' : '.webm';

    const base64Payload = dataBase64.includes(',') ? dataBase64.split(',')[1] : dataBase64;
    let videoBuffer: Buffer;
    try {
      videoBuffer = Buffer.from(base64Payload, 'base64');
    } catch {
      res.status(400).json({ error: 'Ogiltig videodata.' });
      return;
    }
    if (videoBuffer.length === 0 || videoBuffer.length > MAX_VIDEO_BYTES) {
      res.status(413).json({ error: 'Videon måste vara mellan 1 byte och 50 MB.' });
      return;
    }

    const id = `vid-${crypto.randomBytes(6).toString('hex')}`;
    const fileName = safeBaseName(id, ext);
    const targetPath = path.resolve(VIDEOS_DIR, fileName);
    if (!isSafeResolvedPath(VIDEOS_DIR, targetPath)) {
      res.status(400).json({ error: 'Ogiltig filsökväg.' });
      return;
    }

    fs.writeFileSync(targetPath, videoBuffer);

    const record: StoredVideo = {
      id,
      title: title.trim().slice(0, 100),
      prompt: typeof prompt === 'string' ? prompt.trim().slice(0, 500) : '',
      aspectRatio: aspectRatio === '9:16' ? '9:16' : '16:9',
      durationSec: Math.min(600, Math.max(2, Number(durationSec) || 12)),
      style: typeof style === 'string' && ALLOWED_STYLES.has(style) ? style : 'nordic',
      mimeType: cleanMime,
      fileName,
      sizeBytes: videoBuffer.length,
      createdAt: new Date().toISOString(),
      url: `/v/${id}`,
    };

    const videos = readVideos();
    videos.unshift(record);
    atomicWriteJson(VIDEOS_FILE, videos);
    res.status(201).json({ video: record });
  });

  app.get('/v/:id', (req: Request, res: Response) => {
    const rawId = typeof req.params.id === 'string' ? req.params.id : '';
    if (!/^vid-[a-f0-9]{12}$/.test(rawId)) {
      res.status(404).type('text/plain').send('Videon hittades inte.');
      return;
    }
    const video = readVideos().find((v) => v.id === rawId);
    if (!video) {
      res.status(404).type('text/plain').send('Videon hittades inte.');
      return;
    }
    const filePath = path.resolve(VIDEOS_DIR, video.fileName);
    if (!isSafeResolvedPath(VIDEOS_DIR, filePath) || !fs.existsSync(filePath)) {
      res.status(404).type('text/plain').send('Videofilen saknas.');
      return;
    }

    const stat = fs.statSync(filePath);
    const total = stat.size;
    res.setHeader('Content-Type', video.mimeType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const range = req.headers.range;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match) {
        const start = match[1] ? parseInt(match[1], 10) : 0;
        const end = match[2] ? Math.min(parseInt(match[2], 10), total - 1) : total - 1;
        if (start <= end && start < total) {
          res.status(206);
          res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
          res.setHeader('Content-Length', String(end - start + 1));
          fs.createReadStream(filePath, { start, end }).pipe(res);
          return;
        }
      }
    }

    res.setHeader('Content-Length', String(total));
    fs.createReadStream(filePath).pipe(res);
  });

  app.delete('/api/videos/:id', (req: Request, res: Response) => {
    const rawId = typeof req.params.id === 'string' ? req.params.id : '';
    if (!/^vid-[a-f0-9]{12}$/.test(rawId)) {
      res.status(400).json({ error: 'Ogiltigt video-ID.' });
      return;
    }
    const videos = readVideos();
    const target = videos.find((v) => v.id === rawId);
    if (!target) {
      res.status(404).json({ error: 'Videon hittades inte.' });
      return;
    }
    const filePath = path.resolve(VIDEOS_DIR, target.fileName);
    if (isSafeResolvedPath(VIDEOS_DIR, filePath) && fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
    atomicWriteJson(
      VIDEOS_FILE,
      videos.filter((v) => v.id !== rawId)
    );
    res.json({ deleted: rawId });
  });

  // ── AI Website Generator (gemini-helium) ──────────────────────────────────
  app.post('/api/ai/generate-site', async (req: Request, res: Response) => {
    const { prompt, style } = req.body ?? {};
    if (typeof prompt !== 'string' || prompt.trim().length < 6) {
      res.status(400).json({ error: 'Beskriv din webbsida med minst några ord.' });
      return;
    }
    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({
        error: 'GEMINI_API_KEY saknas på servern. Kontrollera Settings > Secrets.',
      });
      return;
    }

    try {
      const styleGuidance =
        style === 'dark'
          ? 'Mörkt skandinaviskt tema (#0F172A bakgrund, #F8FAFC text, subtil cobalt accent #3B82F6).'
          : style === 'warm'
            ? 'Varmt redaktionellt tema (#FDFCFB bakgrund, #1F2421 text, subtil sten- och träton).'
            : 'Ljust nordiskt minimalt tema (#F8F9FA/#FFFFFF bakgrund, #111827 text, accent #1D4ED8).';

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        store: false,
        system_instruction:
          'Du är en senior nordisk webbdesigner och frontendutvecklare. Svara alltid med giltig JSON enligt schemat. All synlig text på webbsidan ska vara på naturlig, idiomatisk svenska. Skapa en komplett, fristående, responsiv HTML5-sida med inbäddad <style> (Google Fonts: Plus Jakarta Sans och DM Sans). Inkludera INGA <script>-taggar, INGA externa bilder (använd snygga CSS-gradienter, rena geometriska SVG-illustrationer eller kortfattade typografiska sektioner istället), och INGA formulär med externa action-adresser.',
        input: `Skapa en komplett webbsida på svenska utifrån följande önskemål: "${prompt.trim().slice(0, 1200)}". Stil: ${styleGuidance} Inkludera tydlig header, hero-sektion, 2–3 genomarbetade innehållssektioner och en stilren footer.`,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              title: { type: 'string', description: 'Kort projekttitel på svenska' },
              slug: { type: 'string', description: 'URL-slug med endast a-z, 0-9 och bindestreck' },
              description: { type: 'string', description: 'Kort beskrivning på en mening' },
              category: {
                type: 'string',
                enum: ['Portfölj', 'Restaurang', 'Företag', 'Produkt', 'Övrigt'],
              },
              html: {
                type: 'string',
                description: 'Komplett <!doctype html>...</html> med inbäddad CSS, inga scripts.',
              },
            },
            required: ['title', 'slug', 'description', 'category', 'html'],
          },
        },
      });

      const raw = interaction.output_text?.trim();
      if (!raw) {
        res.status(502).json({ error: 'AI-tjänsten returnerade inget svar. Försök igen.' });
        return;
      }

      const parsed = JSON.parse(raw) as {
        title: string;
        slug: string;
        description: string;
        category: string;
        html: string;
      };

      const cleanedHtml = extractHtmlBlock(parsed.html || '');
      if (!cleanedHtml.toLowerCase().includes('<html')) {
        res.status(502).json({ error: 'Genererad HTML var ofullständig. Försök igen.' });
        return;
      }

      res.json({
        title: (parsed.title || 'Ny webbsida').slice(0, 100),
        slug: normalizeSlug(parsed.slug || parsed.title || 'ny-sida'),
        description: (parsed.description || '').slice(0, 260),
        category: ALLOWED_CATEGORIES.has(parsed.category) ? parsed.category : 'Övrigt',
        html: cleanedHtml,
      });
    } catch (err) {
      const { status, message } = getGeminiErrorMessage(err);
      res.status(status).json({ error: message });
    }
  });

  // ── AI Video Storyboard Director (gemini-helium) ──────────────────────────
  app.post('/api/ai/generate-storyboard', async (req: Request, res: Response) => {
    const { prompt, style, aspectRatio, targetDuration } = req.body ?? {};
    if (typeof prompt !== 'string' || prompt.trim().length < 5) {
      res.status(400).json({ error: 'Beskriv videon med minst några ord.' });
      return;
    }
    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({
        error: 'GEMINI_API_KEY saknas på servern. Kontrollera Settings > Secrets.',
      });
      return;
    }

    const safeStyle = typeof style === 'string' && ALLOWED_STYLES.has(style) ? style : 'nordic';
    const safeRatio = aspectRatio === '9:16' ? '9:16' : '16:9';
    const totalSec = Math.min(180, Math.max(8, Number(targetDuration) || 60));
    const sceneCount = Math.min(18, Math.max(3, Math.round(totalSec / 8)));

    try {
      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        store: false,
        system_instruction:
          'Du är en erfaren svensk filmregissör och motion designer. Skriv korta, slagkraftiga texter på idiomatisk svenska för en animerad presentationsvideo med exakt angivet antal scener. Varje rubrik ska vara kort (max 6 ord), varje underrubrik koncis (max 14 ord) och varje kicker max 3 ord. Returnera endast giltig JSON enligt schemat.',
        input: `Regissera en ${totalSec} sekunder lång ${safeRatio}-video med ${sceneCount} scener baserad på denna idé: "${prompt.trim().slice(0, 800)}". Visuell stil: ${safeStyle}. Fördela durationSec så att summan blir cirka ${totalSec} sekunder (minst 3 sekunder per scen). Variera motion och layout mellan scenerna för dynamiskt tempo.`,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              title: { type: 'string' },
              scenes: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    kicker: { type: 'string' },
                    headline: { type: 'string' },
                    subtitle: { type: 'string' },
                    durationSec: { type: 'number' },
                    motion: {
                      type: 'string',
                      enum: ['zoom-in', 'zoom-out', 'pan-left', 'pan-right', 'drift'],
                    },
                    layout: {
                      type: 'string',
                      enum: ['centered', 'editorial-left', 'split-accent', 'minimal-bottom'],
                    },
                  },
                  required: ['kicker', 'headline', 'subtitle', 'durationSec', 'motion', 'layout'],
                },
              },
            },
            required: ['title', 'scenes'],
          },
        },
      });

      const raw = interaction.output_text?.trim();
      if (!raw) {
        res.status(502).json({ error: 'AI-tjänsten returnerade ingen filmplan.' });
        return;
      }

      const parsed = JSON.parse(raw) as {
        title: string;
        scenes: Array<{
          kicker: string;
          headline: string;
          subtitle: string;
          durationSec: number;
          motion: string;
          layout: string;
        }>;
      };

      const palettes: Record<string, Record<string, string>> = {
        nordic: {
          bgPrimary: '#F8F9FA',
          bgSecondary: '#E5E7EB',
          textPrimary: '#111827',
          textMuted: '#4B5563',
          accent: '#1D4ED8',
        },
        editorial_dark: {
          bgPrimary: '#0F172A',
          bgSecondary: '#1E293B',
          textPrimary: '#F8FAFC',
          textMuted: '#CBD5E1',
          accent: '#60A5FA',
        },
        architect: {
          bgPrimary: '#F5F3EF',
          bgSecondary: '#E2DDD4',
          textPrimary: '#1C1917',
          textMuted: '#57534E',
          accent: '#292524',
        },
        cobalt_studio: {
          bgPrimary: '#0B1E4A',
          bgSecondary: '#1E3A8A',
          textPrimary: '#FFFFFF',
          textMuted: '#DBEAFE',
          accent: '#93C5FD',
        },
      };

      const scenes = (parsed.scenes || []).slice(0, 18).map((s, idx) => ({
        id: `scene-${idx + 1}-${crypto.randomBytes(2).toString('hex')}`,
        kicker: (s.kicker || `Scen ${idx + 1}`).slice(0, 32),
        headline: (s.headline || 'Ny scen').slice(0, 80),
        subtitle: (s.subtitle || '').slice(0, 160),
        durationSec: Math.min(20, Math.max(2.5, Math.round((Number(s.durationSec) || 6) * 2) / 2)),
        motion: ['zoom-in', 'zoom-out', 'pan-left', 'pan-right', 'drift'].includes(s.motion)
          ? s.motion
          : 'zoom-in',
        layout: ['centered', 'editorial-left', 'split-accent', 'minimal-bottom'].includes(s.layout)
          ? s.layout
          : 'centered',
      }));

      res.json({
        storyboard: {
          title: (parsed.title || 'Ny AI-video').slice(0, 80),
          style: safeStyle,
          aspectRatio: safeRatio,
          palette: palettes[safeStyle] || palettes.nordic,
          scenes,
        },
      });
    } catch (err) {
      const { status, message } = getGeminiErrorMessage(err);
      res.status(status).json({ error: message });
    }
  });

  // ── Real AI Video Generation (gemini-omni-1.2-flash on v1beta) ────────────
  app.post(
    '/api/ai/generate-video',
    express.json({ limit: '12mb' }),
    async (req: Request, res: Response) => {
      const { prompt, title, aspectRatio, duration, resolution, imageBase64, imageMimeType } =
        req.body ?? {};
      if (typeof prompt !== 'string' || prompt.trim().length < 5) {
        res.status(400).json({ error: 'Beskriv videon du vill skapa med minst några ord.' });
        return;
      }
      const videoApiKey = getVideoApiKey();
      if (!videoApiKey) {
        res.status(503).json({
          error: 'VIDEO_API_KEY / GEMINI_API_KEY saknas på servern. Kontrollera nyckeln under Settings > Secrets eller i Render Environment.',
        });
        return;
      }

      const safeRatio = aspectRatio === '9:16' ? '9:16' : '16:9';
      const allowedDurations = new Set(['3s', '5s', '6s', '8s', '10s', '12s', '15s']);
      const safeDuration =
        typeof duration === 'string' && allowedDurations.has(duration) ? duration : '8s';
      const allowedResolutions = new Set(['360p', '720p', '1080p']);
      const safeResolution =
        typeof resolution === 'string' && allowedResolutions.has(resolution) ? resolution : '720p';

      const allowedImageMimes = new Set(['image/png', 'image/jpeg', 'image/webp']);
      const hasImage =
        typeof imageBase64 === 'string' &&
        imageBase64.trim().length > 0 &&
        typeof imageMimeType === 'string' &&
        allowedImageMimes.has(imageMimeType);

      const cleanBase64 = hasImage
        ? (imageBase64.includes(',') ? imageBase64.split(',')[1] : imageBase64).trim()
        : '';

      const interactionInput = hasImage
        ? [
            { type: 'image' as const, mime_type: imageMimeType, data: cleanBase64 },
            { type: 'text' as const, text: prompt.trim().slice(0, 1200) },
          ]
        : prompt.trim().slice(0, 1200);

      try {
        const interaction = await mediaBetaAi.interactions.create(
          {
            model: 'gemini-omni-1.2-flash',
            input: interactionInput,
            background: false,
            store: true,
            stream: false,
            response_format: {
              type: 'video',
              aspect_ratio: safeRatio,
              duration: safeDuration,
              resolution: safeResolution,
            },
          },
          { timeout: 300_000 }
        );

        const videoPart = interaction.output_video;
        let videoBuffer: Buffer;
        if (videoPart?.data) {
          videoBuffer = Buffer.from(videoPart.data, 'base64');
        } else if (videoPart?.uri) {
          // Strict host validation before fetching upstream video URI
          const parsedUri = new URL(videoPart.uri);
          if (
            parsedUri.protocol !== 'https:' ||
            parsedUri.hostname !== 'generativelanguage.googleapis.com'
          ) {
            throw new Error(`Oväntad videohost: ${parsedUri.origin}`);
          }
          const upstream = await fetch(parsedUri, {
            headers: { 'x-goog-api-key': videoApiKey },
          });
          if (!upstream.ok) {
            throw new Error(`Videonedladdning misslyckades: HTTP ${upstream.status}`);
          }
          videoBuffer = Buffer.from(await upstream.arrayBuffer());
        } else {
          throw new Error(
            `Ingen videofil returnerades (status: ${interaction.status ?? 'okänd'}).`
          );
        }

        if (videoBuffer.length === 0 || videoBuffer.length > MAX_VIDEO_BYTES * 2) {
          res.status(502).json({ error: 'Den genererade videofilen var tom eller för stor.' });
          return;
        }

        const id = `vid-${crypto.randomBytes(6).toString('hex')}`;
        const mimeType =
          videoPart?.mime_type && videoPart.mime_type.includes('webm') ? 'video/webm' : 'video/mp4';
        const ext = mimeType === 'video/webm' ? '.webm' : '.mp4';
        const fileName = safeBaseName(id, ext);
        const targetPath = path.resolve(VIDEOS_DIR, fileName);
        if (!isSafeResolvedPath(VIDEOS_DIR, targetPath)) {
          res.status(400).json({ error: 'Ogiltig filsökväg.' });
          return;
        }

        fs.writeFileSync(targetPath, videoBuffer);

        const numericDuration = parseInt(safeDuration, 10) || 15;
        const record: StoredVideo = {
          id,
          title:
            typeof title === 'string' && title.trim()
              ? title.trim().slice(0, 100)
              : prompt.trim().slice(0, 60),
          prompt: prompt.trim().slice(0, 500),
          aspectRatio: safeRatio,
          durationSec: numericDuration,
          style: 'nordic',
          mimeType,
          fileName,
          sizeBytes: videoBuffer.length,
          createdAt: new Date().toISOString(),
          url: `/v/${id}`,
          interactionId: interaction.id,
        };

        const videos = readVideos();
        videos.unshift(record);
        atomicWriteJson(VIDEOS_FILE, videos);
        res.status(201).json({ video: record });
      } catch (err) {
        const { status, message } = getGeminiErrorMessage(err);
        res.status(status).json({ error: message });
      }
    }
  );

  // ── Real AI Video Extension (gemini-omni-1.2-flash, up to 30s total) ──────
  app.post('/api/ai/extend-video', async (req: Request, res: Response) => {
    const { videoId, prompt, extendSeconds } = req.body ?? {};
    if (typeof videoId !== 'string' || !/^vid-[a-f0-9]{12}$/.test(videoId)) {
      res.status(400).json({ error: 'Ogiltigt video-ID.' });
      return;
    }
    const videoApiKey = getVideoApiKey();
    if (!videoApiKey) {
      res.status(503).json({
        error: 'VIDEO_API_KEY / GEMINI_API_KEY saknas på servern. Kontrollera nyckeln under Settings > Secrets eller i Render Environment.',
      });
      return;
    }

    const videos = readVideos();
    const source = videos.find((v) => v.id === videoId);
    if (!source) {
      res.status(404).json({ error: 'Videon hittades inte.' });
      return;
    }
    if (!source.interactionId) {
      res.status(400).json({
        error:
          'Den här videon kan inte förlängas direkt. Använd sammanfogning i biblioteket eller skapa ett nytt AI-klipp.',
      });
      return;
    }
    if (source.durationSec >= 30) {
      res.status(400).json({
        error:
          'Maxlängden för ett sammanhängande AI-klipp (30 sek) är nådd. Skapa ett nytt klipp och sammanfoga dem i biblioteket för 1 min+.',
      });
      return;
    }

    const maxAdd = Math.min(10, 30 - source.durationSec);
    if (maxAdd < 3) {
      res.status(400).json({
        error: 'Videon har för lite kvar till 30-sekundersgränsen för en ny förlängning.',
      });
      return;
    }
    const requested = Number(extendSeconds);
    const safeExtend = Number.isFinite(requested)
      ? Math.max(3, Math.min(maxAdd, Math.round(requested)))
      : maxAdd;
    const extendPrompt =
      typeof prompt === 'string' && prompt.trim().length > 0
        ? prompt.trim().slice(0, 1000)
        : 'Fortsätt scenen sömlöst i samma stil, ljus, kamera och tempo.';

    try {
      const interaction = await mediaBetaAi.interactions.create(
        {
          model: 'gemini-omni-1.2-flash',
          previous_interaction_id: source.interactionId,
          input: extendPrompt,
          background: false,
          store: true,
          stream: false,
          response_format: {
            type: 'video',
            duration: `${safeExtend}s`,
          },
        },
        { timeout: 300_000 }
      );

      const videoPart = interaction.output_video;
      let videoBuffer: Buffer;
      if (videoPart?.data) {
        videoBuffer = Buffer.from(videoPart.data, 'base64');
      } else if (videoPart?.uri) {
        const parsedUri = new URL(videoPart.uri);
        if (
          parsedUri.protocol !== 'https:' ||
          parsedUri.hostname !== 'generativelanguage.googleapis.com'
        ) {
          throw new Error(`Oväntad videohost: ${parsedUri.origin}`);
        }
        const upstream = await fetch(parsedUri, {
          headers: { 'x-goog-api-key': videoApiKey },
        });
        if (!upstream.ok) {
          throw new Error(`Videonedladdning misslyckades: HTTP ${upstream.status}`);
        }
        videoBuffer = Buffer.from(await upstream.arrayBuffer());
      } else {
        throw new Error(
          `Ingen videofil returnerades (status: ${interaction.status ?? 'okänd'}).`
        );
      }

      if (videoBuffer.length === 0 || videoBuffer.length > MAX_VIDEO_BYTES * 2) {
        res.status(502).json({ error: 'Den förlängda videofilen var tom eller för stor.' });
        return;
      }

      const id = `vid-${crypto.randomBytes(6).toString('hex')}`;
      const mimeType =
        videoPart?.mime_type && videoPart.mime_type.includes('webm') ? 'video/webm' : 'video/mp4';
      const ext = mimeType === 'video/webm' ? '.webm' : '.mp4';
      const fileName = safeBaseName(id, ext);
      const targetPath = path.resolve(VIDEOS_DIR, fileName);
      if (!isSafeResolvedPath(VIDEOS_DIR, targetPath)) {
        res.status(400).json({ error: 'Ogiltig filsökväg.' });
        return;
      }

      fs.writeFileSync(targetPath, videoBuffer);

      const newDuration = Math.min(30, source.durationSec + safeExtend);
      const baseTitle = source.title.replace(/\s*\(förlängd.*\)$/i, '');
      const record: StoredVideo = {
        id,
        title: `${baseTitle} (förlängd ${newDuration}s)`.slice(0, 100),
        prompt: `${source.prompt}\n[Förlängning]: ${extendPrompt}`.slice(0, 500),
        aspectRatio: source.aspectRatio,
        durationSec: newDuration,
        style: source.style || 'nordic',
        mimeType,
        fileName,
        sizeBytes: videoBuffer.length,
        createdAt: new Date().toISOString(),
        url: `/v/${id}`,
        interactionId: interaction.id,
      };

      const freshVideos = readVideos();
      freshVideos.unshift(record);
      atomicWriteJson(VIDEOS_FILE, freshVideos);
      res.status(201).json({ video: record });
    } catch (err) {
      const { status, message } = getGeminiErrorMessage(err);
      res.status(status).json({ error: message });
    }
  });

  // ── Public GitHub Repository Importer ─────────────────────────────────────
  function parseGithubTarget(rawRepo: unknown): {
    owner: string;
    repo: string;
    branchFromUrl?: string;
    subPathFromUrl?: string;
  } | null {
    if (typeof rawRepo !== 'string') return null;
    const trimmed = rawRepo.trim().replace(/\.git$/i, '');
    if (!trimmed) return null;

    let owner = '';
    let repo = '';
    let branchFromUrl: string | undefined;
    let subPathFromUrl: string | undefined;

    if (/^https?:\/\//i.test(trimmed)) {
      let parsed: URL;
      try {
        parsed = new URL(trimmed);
      } catch {
        return null;
      }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
      const host = parsed.hostname.toLowerCase();
      if (host !== 'github.com' && host !== 'www.github.com') return null;
      const parts = parsed.pathname.split('/').filter(Boolean);
      if (parts.length < 2) return null;
      owner = parts[0];
      repo = parts[1];
      if (parts[2] === 'tree' && parts[3]) {
        branchFromUrl = parts[3];
        if (parts.length > 4) {
          subPathFromUrl = parts.slice(4).join('/');
        }
      }
    } else {
      const parts = trimmed.replace(/^\/+|\/+$/g, '').split('/');
      if (parts.length < 2) return null;
      owner = parts[0];
      repo = parts[1];
    }

    if (!/^[a-zA-Z0-9-]{1,39}$/.test(owner)) return null;
    if (
      !/^[a-zA-Z0-9._-]{1,100}$/.test(repo) ||
      repo === '.' ||
      repo === '..' ||
      repo.includes('..')
    ) {
      return null;
    }
    return { owner, repo, branchFromUrl, subPathFromUrl };
  }

  function safeRepoPath(p: string): string | null {
    const cleaned = p.replace(/^\/+|\/+$/g, '');
    if (!cleaned) return '';
    if (cleaned.includes('..') || cleaned.includes('\\') || cleaned.length > 240) return null;
    if (!/^[a-zA-Z0-9._\/-]+$/.test(cleaned)) return null;
    return cleaned;
  }

  function resolveRelativeRepoPath(baseFile: string, ref: string): string | null {
    const cleanRef = ref.split('#')[0].split('?')[0].trim();
    if (
      !cleanRef ||
      /^(https?:|data:|blob:|mailto:|tel:|\/\/)/i.test(cleanRef)
    ) {
      return null;
    }
    const baseDir = path.posix.dirname(baseFile);
    const joined = cleanRef.startsWith('/')
      ? path.posix.normalize(cleanRef.slice(1))
      : path.posix.normalize(baseDir === '.' ? cleanRef : `${baseDir}/${cleanRef}`);
    if (joined.startsWith('..') || joined.includes('..')) return null;
    return joined;
  }

  async function fetchGithubRaw(
    owner: string,
    repo: string,
    branch: string,
    filePath: string,
    accessToken?: string | null
  ): Promise<string | null> {
    const safePath = safeRepoPath(filePath);
    if (!safePath) return null;
    const encodedPath = safePath
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');

    const url = accessToken
      ? new URL(
          `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}?ref=${encodeURIComponent(branch)}`
        )
      : new URL(
          `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}/${encodedPath}`
        );

    const allowedHost = accessToken ? 'api.github.com' : 'raw.githubusercontent.com';
    if (url.protocol !== 'https:' || url.hostname !== allowedHost) {
      return null;
    }

    const reqHeaders: Record<string, string> = { 'User-Agent': 'NordVard-Host' };
    if (accessToken) {
      reqHeaders.Authorization = `Bearer ${accessToken}`;
      reqHeaders.Accept = 'application/vnd.github.raw+json';
    }

    const resp = await fetch(url, {
      headers: reqHeaders,
      signal: AbortSignal.timeout(12_000),
      redirect: 'error',
    });
    if (!resp.ok) return null;
    const text = await resp.text();
    return text.length <= 700_000 ? text : null;
  }

  async function fetchGithubRawBuffer(
    owner: string,
    repo: string,
    branch: string,
    filePath: string,
    accessToken?: string | null
  ): Promise<Buffer | null> {
    const encodedPath = filePath
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    const url = accessToken
      ? new URL(
          `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}?ref=${encodeURIComponent(branch)}`
        )
      : new URL(
          `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(branch)}/${encodedPath}`
        );

    const allowedHost = accessToken ? 'api.github.com' : 'raw.githubusercontent.com';
    if (url.protocol !== 'https:' || url.hostname !== allowedHost) {
      return null;
    }

    const reqHeaders: Record<string, string> = { 'User-Agent': 'NordVard-Host' };
    if (accessToken) {
      reqHeaders.Authorization = `Bearer ${accessToken}`;
      reqHeaders.Accept = 'application/vnd.github.raw+json';
    }

    const resp = await fetch(url, {
      headers: reqHeaders,
      signal: AbortSignal.timeout(12_000),
      redirect: 'error',
    });
    if (!resp.ok) return null;
    const arr = await resp.arrayBuffer();
    if (arr.byteLength > MAX_SITE_ASSET_BYTES) return null;
    return Buffer.from(arr);
  }

  app.post('/api/github/import', async (req: Request, res: Response) => {
    const {
      repoUrl,
      branch: requestedBranch,
      filePath: requestedFile,
      slug: requestedSlug,
    } = req.body ?? {};
    const target = parseGithubTarget(repoUrl);
    if (!target) {
      res.status(400).json({
        error: 'Ange en giltig GitHub-adress, t.ex. https://github.com/anvandare/projekt eller anvandare/projekt.',
      });
      return;
    }

    const sid = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const rawSessionToken = getSessionToken(sid);
    // Strict CSRF check: only attach cookie-backed GitHub token on exact same-origin requests
    const accessToken =
      rawSessionToken && isAllowedRequestOrigin(req.headers.origin) ? rawSessionToken : null;

    const { owner, repo, branchFromUrl, subPathFromUrl } = target;
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'NordVard-Host',
    };
    if (accessToken) {
      headers.Authorization = `Bearer ${accessToken}`;
    }

    try {
      // 1. Read repository metadata (default branch + description)
      const metaUrl = new URL(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
      );
      if (metaUrl.protocol !== 'https:' || metaUrl.hostname !== 'api.github.com') {
        res.status(400).json({ error: 'Ogiltig GitHub-adress.' });
        return;
      }

      const metaResp = await fetch(metaUrl, {
        headers,
        signal: AbortSignal.timeout(12_000),
        redirect: 'error',
      });

      if (metaResp.status === 404) {
        res.status(404).json({
          error: 'GitHub-repot hittades inte. Kontrollera att adressen stämmer och att repot är publikt.',
        });
        return;
      }
      if (metaResp.status === 403 || metaResp.status === 429) {
        res.status(429).json({
          error: 'GitHubs temporära gräns för förfrågningar nåddes. Försök igen om en stund.',
        });
        return;
      }
      if (!metaResp.ok) {
        res.status(502).json({ error: `Kunde inte läsa GitHub-repot (HTTP ${metaResp.status}).` });
        return;
      }

      const meta = (await metaResp.json()) as {
        default_branch?: string;
        description?: string | null;
        name?: string;
      };

      const candidateBranch =
        (typeof requestedBranch === 'string' && requestedBranch.trim()) ||
        branchFromUrl ||
        meta.default_branch ||
        'main';
      const branch = safeRepoPath(candidateBranch);
      if (!branch) {
        res.status(400).json({ error: 'Ogiltigt branchnamn.' });
        return;
      }

      // 2. List repository files via Git Trees API
      const treeUrl = new URL(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(branch)}?recursive=1`
      );
      if (treeUrl.protocol !== 'https:' || treeUrl.hostname !== 'api.github.com') {
        res.status(400).json({ error: 'Ogiltig GitHub-adress.' });
        return;
      }

      const treeResp = await fetch(treeUrl, {
        headers,
        signal: AbortSignal.timeout(12_000),
        redirect: 'error',
      });
      if (!treeResp.ok) {
        res.status(treeResp.status === 404 ? 404 : 502).json({
          error: `Kunde inte lista filer i branchen "${branch}".`,
        });
        return;
      }

      const treeData = (await treeResp.json()) as {
        tree?: Array<{ path: string; type: string; size?: number }>;
      };
      const allBlobs = (treeData.tree || []).filter(
        (item) => item.type === 'blob' && typeof item.path === 'string'
      );

      const safeSub = subPathFromUrl ? safeRepoPath(subPathFromUrl) : '';
      const scopedBlobs = safeSub
        ? allBlobs.filter((item) => item.path.startsWith(`${safeSub}/`))
        : allBlobs;

      const htmlFiles = scopedBlobs
        .map((item) => item.path)
        .filter((p) => /\.html?$/i.test(p) && !p.includes('node_modules/'))
        .slice(0, 60);

      if (htmlFiles.length === 0) {
        res.status(404).json({
          error:
            'Hittade ingen .html-fil i repot. Kontrollera att repot innehåller en färdig webbsida (t.ex. index.html eller dist/index.html).',
        });
        return;
      }

      // Pick requested file or prioritize root/dist/public index.html
      let selectedFile = htmlFiles[0];
      if (typeof requestedFile === 'string' && htmlFiles.includes(requestedFile.trim())) {
        selectedFile = requestedFile.trim();
      } else {
        const preferred = [
          'index.html',
          'public/index.html',
          'dist/index.html',
          'docs/index.html',
          'src/index.html',
        ];
        const found =
          preferred.find((p) => htmlFiles.includes(p)) ||
          htmlFiles.find((p) => path.posix.basename(p).toLowerCase() === 'index.html');
        if (found) selectedFile = found;
      }

      const rawHtml = await fetchGithubRaw(owner, repo, branch, selectedFile, accessToken);
      if (!rawHtml) {
        res.status(502).json({ error: `Kunde inte ladda ned ${selectedFile} från GitHub.` });
        return;
      }

      const importedFiles: string[] = [selectedFile];
      const existingSet = new Set(allBlobs.map((b) => b.path));
      const baseDir = path.posix.dirname(selectedFile);
      const rawCandidateSlug =
        typeof requestedSlug === 'string' && requestedSlug.trim()
          ? normalizeSlug(requestedSlug)
          : normalizeSlug(repo);
      const assetSlug =
        VALID_SLUG_RE.test(rawCandidateSlug) && !RESERVED_SLUGS.has(rawCandidateSlug)
          ? rawCandidateSlug
          : normalizeSlug(repo);

      const findRepoAsset = (baseFile: string, ref: string): string | null => {
        const cleanRef = ref.split('#')[0].split('?')[0].trim();
        if (!cleanRef || /^(https?:|data:|blob:|mailto:|tel:|\/\/)/i.test(cleanRef)) {
          return null;
        }
        // For web-root paths like "/portal.js" inside "public/index.html", check "public/portal.js" first.
        if (cleanRef.startsWith('/')) {
          const dir = path.posix.dirname(baseFile);
          if (dir && dir !== '.') {
            const relCandidate = path.posix.normalize(`${dir}/${cleanRef.slice(1)}`);
            if (!relCandidate.startsWith('..') && !relCandidate.includes('..') && existingSet.has(relCandidate)) {
              return relCandidate;
            }
          }
        }
        const resolved = resolveRelativeRepoPath(baseFile, ref);
        return resolved && existingSet.has(resolved) ? resolved : null;
      };

      const toWebRelPath = (repoPath: string): string | null => {
        if (baseDir && baseDir !== '.' && repoPath.startsWith(`${baseDir}/`)) {
          return normalizeAssetRelPath(repoPath.slice(baseDir.length + 1));
        }
        return normalizeAssetRelPath(repoPath);
      };

      const warnings: string[] = [];
      const servedAssets: string[] = [];
      const savedRelSet = new Set<string>();
      const savedRepoSet = new Set<string>();

      const persistRepoAsset = async (repoPath: string): Promise<string | null> => {
        if (savedRepoSet.size >= MAX_SITE_ASSETS_PER_IMPORT && !savedRepoSet.has(repoPath)) {
          return null;
        }
        const webRel = toWebRelPath(repoPath);
        if (!webRel || !getSiteAssetExtMime(webRel)) return null;
        if (savedRepoSet.has(repoPath)) return webRel;

        const buf = await fetchGithubRawBuffer(owner, repo, branch, repoPath, accessToken);
        if (!buf) return null;
        const storedRel = saveSiteAsset(assetSlug, webRel, buf);
        if (!storedRel) return null;

        savedRepoSet.add(repoPath);
        savedRelSet.add(storedRel);
        if (!importedFiles.includes(repoPath)) importedFiles.push(repoPath);
        servedAssets.push(`/s/${assetSlug}/${storedRel}`);

        if (/\.(js|mjs)$/i.test(storedRel)) {
          const jsText = buf.toString('utf8');
          if (/fetch\(\s*['"`]\/api\//i.test(jsText)) {
            warnings.push(
              `Skriptet "${storedRel}" anropar en egen backend (/api/...). NordVärd serverar filen på /s/${assetSlug}/${storedRel}, men backend-anrop kräver en körande server via Tunnelhotellet eller Cloudflare Tunnel.`
            );
          }
        }
        return storedRel;
      };

      // Reset stale assets for this slug before syncing fresh files from GitHub
      if (VALID_SLUG_RE.test(assetSlug) && !RESERVED_SLUGS.has(assetSlug)) {
        removeSiteAssetsDir(assetSlug);
      }

      // 3. Collect and persist referenced local JS/CSS/images + sibling web-root assets
      const webRootPrefix = baseDir && baseDir !== '.' ? `${baseDir}/` : '';
      const candidateRepoPaths = new Set<string>();

      // Explicit refs inside index.html (script/link/img/source/video/audio)
      for (const m of rawHtml.matchAll(/\b(?:src|href|poster)=["']([^"']+)["']/gi)) {
        const found = findRepoAsset(selectedFile, m[1]);
        if (found && getSiteAssetExtMime(found)) candidateRepoPaths.add(found);
      }

      // Sibling static assets inside the same directory as index.html (e.g. public/portal.js, public/chunks/*)
      for (const blob of scopedBlobs) {
        if (candidateRepoPaths.size >= MAX_SITE_ASSETS_PER_IMPORT) break;
        if (blob.path === selectedFile || blob.path.includes('node_modules/')) continue;
        if (webRootPrefix && !blob.path.startsWith(webRootPrefix)) continue;
        if (getSiteAssetExtMime(blob.path)) candidateRepoPaths.add(blob.path);
      }

      for (const repoPath of candidateRepoPaths) {
        await persistRepoAsset(repoPath);
      }

      // Warn if any local <script src="..."> could not be found in the repo
      for (const m of rawHtml.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)) {
        const src = m[1].trim();
        if (/^(https?:|data:|blob:|\/\/)/i.test(src)) continue;
        const resolved = findRepoAsset(selectedFile, src);
        if (!resolved || !savedRepoSet.has(resolved)) {
          warnings.push(`Skriptet "${src}" hittades inte i repot.`);
        }
      }

      // 4. Rewrite local asset URLs in index.html to /s/<slug>/<path>
      let processedHtml = rewriteSiteAssetPathsInHtml(rawHtml, assetSlug, (rel) =>
        savedRelSet.has(rel)
      );

      // Fallback rewrite if an asset lived outside webRootPrefix (e.g. at repo root while index.html is in public/)
      processedHtml = processedHtml.replace(
        /\b(src|href|poster)=(["'])([^"']+)\2/gi,
        (whole, attr: string, quote: string, rawRef: string) => {
          const trimmed = rawRef.trim();
          if (
            !trimmed ||
            /^(https?:|data:|blob:|mailto:|tel:|javascript:|#|\/\/)/i.test(trimmed) ||
            trimmed.startsWith(`/s/${assetSlug}/`)
          ) {
            return whole;
          }
          const resolved = findRepoAsset(selectedFile, trimmed);
          if (!resolved || !savedRepoSet.has(resolved)) return whole;
          const webRel = toWebRelPath(resolved);
          if (!webRel || !savedRelSet.has(webRel)) return whole;
          const suffixMatch = trimmed.match(/([?#].*)$/);
          const suffix = suffixMatch ? suffixMatch[1] : '';
          return `${attr}=${quote}/s/${assetSlug}/${webRel}${suffix}${quote}`;
        }
      );

      // 5. Extract <title> from HTML if present
      const titleMatch = processedHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const extractedTitle = titleMatch?.[1]?.replace(/\s+/g, ' ').trim();

      if (processedHtml.length > 745_000) {
        res.status(413).json({
          error: 'HTML-filen överskrider 745 KB. Välj en mindre HTML-fil.',
        });
        return;
      }

      res.json({
        title: (extractedTitle || meta.name || repo).slice(0, 100),
        slug: assetSlug,
        assetSlug,
        description: (meta.description || `Importerad från github.com/${owner}/${repo}.`).slice(
          0,
          260
        ),
        html: processedHtml,
        branch,
        htmlFiles,
        selectedFile,
        importedFiles,
        servedAssets,
        warnings: warnings.length > 0 ? warnings : undefined,
        owner,
        repo,
      });
    } catch {
      res.status(502).json({
        error: 'Kunde inte ansluta till GitHub just nu. Kontrollera adressen och försök igen.',
      });
    }
  });

  // ── Safe Public Website URL Importer (DNS-pinned SSRF protection) ─────────
  const DOMAIN_RE =
    /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
  const VERIFY_TOKEN_RE = /^[a-f0-9]{16,32}$/;

  function isPrivateIpv4(ip: string): boolean {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b, c] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 127) return true; // Loopback 127.0.0.0/8
    if (a === 169 && b === 254) return true; // Link-local / metadata 169.254.0.0/16
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF / TEST-NET-1
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking
    if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
    if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
    if (a >= 224) return true; // Multicast & reserved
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
      if (/^(fc|fd)[0-9a-f]{2}:/i.test(lower)) return false; // ULA fc00::/7
      if (/^fe[89ab][0-9a-f]:/i.test(lower)) return false; // Link-local fe80::/10
      if (/^ff[0-9a-f]{2}:/i.test(lower)) return false; // Multicast ff00::/8
      if (lower.startsWith('2001:db8:')) return false; // Documentation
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
        setTimeout(() => reject(new Error('DNS timeout')), 5000)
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

  function safeParsePublicUrl(rawUrl: string): URL | null {
    let trimmed = rawUrl.trim();
    if (!trimmed) return null;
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

  async function safePublicFetchText(
    initialUrl: string,
    allowedContentTypes: string[],
    maxBytes: number
  ): Promise<{ finalUrl: string; body: string; contentType: string }> {
    let currentUrl = safeParsePublicUrl(initialUrl);
    if (!currentUrl) {
      throw new Error('Ogiltig webbadress. Ange en publik https://-adress.');
    }

    for (let hop = 0; hop <= 3; hop += 1) {
      const resolved = await resolvePublicHost(currentUrl.hostname);
      if (!resolved) {
        throw new Error('Endast publika domäner får importeras av säkerhetsskäl.');
      }

      const targetUrl = currentUrl;
      const result = await new Promise<{
        status: number;
        headers: http.IncomingHttpHeaders;
        body: string;
      }>((resolve, reject) => {
        const transport = targetUrl.protocol === 'https:' ? https : http;
        const reqOut = transport.request(
          targetUrl,
          {
            method: 'GET',
            headers: {
              'User-Agent': 'NordVard-Host/1.0',
              Accept: allowedContentTypes.join(', '),
              'Accept-Encoding': 'identity',
            },
            timeout: 10_000,
            lookup: (_hostname, _opts, cb) => {
              cb(null, resolved.address, resolved.family);
            },
          },
          (resp) => {
            const status = resp.statusCode || 0;
            if (status >= 300 && status < 400 && resp.headers.location) {
              resp.resume();
              resolve({ status, headers: resp.headers, body: '' });
              return;
            }
            if (status < 200 || status >= 300) {
              resp.resume();
              reject(new Error(`Kunde inte hämta sidan (HTTP ${status}).`));
              return;
            }
            const ct = String(resp.headers['content-type'] || '').toLowerCase();
            if (!allowedContentTypes.some((allowed) => ct.includes(allowed))) {
              resp.resume();
              reject(new Error('Adressen svarade inte med en giltig HTML- eller CSS-fil.'));
              return;
            }

            const chunks: Buffer[] = [];
            let total = 0;
            resp.on('data', (chunk: Buffer) => {
              total += chunk.length;
              if (total > maxBytes) {
                resp.destroy();
                reject(new Error('Sidan är för stor (max 700 KB).'));
                return;
              }
              chunks.push(chunk);
            });
            resp.on('end', () => {
              resolve({
                status,
                headers: resp.headers,
                body: Buffer.concat(chunks).toString('utf8'),
              });
            });
            resp.on('error', reject);
          }
        );
        reqOut.on('timeout', () => {
          reqOut.destroy(new Error('Tidsgränsen för anslutningen överskreds.'));
        });
        reqOut.on('error', reject);
        reqOut.end();
      });

      if (result.status >= 300 && result.status < 400 && result.headers.location) {
        if (hop === 3) {
          throw new Error('För många omdirigeringar på den angivna adressen.');
        }
        const nextUrl = new URL(result.headers.location, targetUrl);
        if (nextUrl.protocol !== 'https:' && nextUrl.protocol !== 'http:') {
          throw new Error('Ogiltig omdirigering.');
        }
        currentUrl = nextUrl;
        continue;
      }

      return {
        finalUrl: targetUrl.toString(),
        body: result.body,
        contentType: String(result.headers['content-type'] || ''),
      };
    }

    throw new Error('Kunde inte hämta webbsidan.');
  }

  function toAbsoluteSafeUrl(ref: string, baseUrl: string): string | null {
    const trimmed = ref.trim();
    if (!trimmed || /^(data:|blob:|mailto:|tel:|javascript:|#)/i.test(trimmed)) {
      return null;
    }
    try {
      const abs = new URL(trimmed, baseUrl);
      if (abs.protocol !== 'https:' && abs.protocol !== 'http:') return null;
      return abs.toString();
    } catch {
      return null;
    }
  }

  app.post('/api/site/import-url', async (req: Request, res: Response) => {
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!rawUrl || rawUrl.length > 400) {
      res.status(400).json({ error: 'Ange en giltig webbadress, t.ex. https://exempel.se.' });
      return;
    }

    try {
      const fetched = await safePublicFetchText(
        rawUrl,
        ['text/html', 'application/xhtml+xml'],
        700_000
      );
      const finalUrl = fetched.finalUrl;
      const finalParsed = new URL(finalUrl);
      let processedHtml = fetched.body;
      const importedAssets: string[] = [finalUrl];

      // Strip <base> tags so relative URL rewriting remains deterministic
      processedHtml = processedHtml.replace(/<base\b[^>]*>/gi, '');

      // Inline up to 4 same-origin linked CSS stylesheets
      const cssMatches = [
        ...Array.from(
          processedHtml.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/gi)
        ),
        ...Array.from(
          processedHtml.matchAll(/<link\b[^>]*href=["']([^"']+)["'][^>]*rel=["']stylesheet["'][^>]*>/gi)
        ),
      ].slice(0, 4);

      for (const match of cssMatches) {
        const fullTag = match[0];
        const absCss = toAbsoluteSafeUrl(match[1], finalUrl);
        if (!absCss) continue;
        try {
          const cssUrl = new URL(absCss);
          if (cssUrl.origin !== finalParsed.origin) {
            processedHtml = processedHtml.replace(fullTag, () =>
              fullTag.replace(match[1], absCss)
            );
            continue;
          }
          const cssFetched = await safePublicFetchText(absCss, ['text/css'], 200_000);
          const rewrittenCss = cssFetched.body
            .replace(/url\((['"]?)([^'")]+)\1\)/gi, (whole, quote: string, assetRef: string) => {
              const absAsset = toAbsoluteSafeUrl(assetRef, absCss);
              return absAsset ? `url(${quote}${absAsset}${quote})` : whole;
            })
            .replace(/<\/style/gi, '<\\/style');
          if (processedHtml.length + rewrittenCss.length < 720_000) {
            processedHtml = processedHtml.replace(
              fullTag,
              () => `<style>/* ${cssUrl.pathname} */\n${rewrittenCss}\n</style>`
            );
            importedAssets.push(cssUrl.pathname || absCss);
          }
        } catch {
          // Keep absolute link fallback if stylesheet fails to inline
          processedHtml = processedHtml.replace(fullTag, () =>
            fullTag.replace(match[1], absCss)
          );
        }
      }

      // Rewrite relative src, poster, and srcset media attributes to absolute URLs
      processedHtml = processedHtml.replace(
        /\b(src|poster)=["']([^"']+)["']/gi,
        (whole, attr: string, ref: string) => {
          const abs = toAbsoluteSafeUrl(ref, finalUrl);
          return abs ? `${attr}="${abs}"` : whole;
        }
      );

      // Rewrite relative <a href="..."> links to absolute URLs
      processedHtml = processedHtml.replace(
        /(<a\b[^>]*\bhref=)(["'])([^"']+)\2/gi,
        (whole, prefix: string, quote: string, ref: string) => {
          if (ref.startsWith('#')) return whole;
          const abs = toAbsoluteSafeUrl(ref, finalUrl);
          return abs ? `${prefix}${quote}${abs}${quote}` : whole;
        }
      );

      if (processedHtml.length > 745_000) {
        res.status(413).json({
          error: 'Webbsidan överskrider 745 KB och kunde inte sparas permanent i molnet.',
        });
        return;
      }

      const titleMatch = processedHtml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const descMatch = processedHtml.match(
        /<meta\b[^>]*name=["']description["'][^>]*content=["']([^"']*)["'][^>]*>/i
      );
      const hostSlug = normalizeSlug(finalParsed.hostname.replace(/^www\./i, '').split('.')[0]);

      res.json({
        title: (titleMatch?.[1]?.replace(/\s+/g, ' ').trim() || finalParsed.hostname).slice(0, 100),
        slug: hostSlug || 'kopplad-sida',
        description: (
          descMatch?.[1]?.replace(/\s+/g, ' ').trim() ||
          `Kopplad från ${finalParsed.hostname}.`
        ).slice(0, 260),
        html: processedHtml,
        sourceUrl: finalUrl,
        hostname: finalParsed.hostname,
        importedAssets,
      });
    } catch (err) {
      res.status(400).json({
        error:
          err instanceof Error
            ? err.message
            : 'Kunde inte hämta webbsidan. Kontrollera adressen och försök igen.',
      });
    }
  });

  // ── Live Custom Domain DNS Verification ───────────────────────────────────
  app.post('/api/domains/verify', async (req: Request, res: Response) => {
    const rawDomain = typeof req.body?.domain === 'string' ? req.body.domain : '';
    const cleanDomain = rawDomain
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '')
      .replace(/\.$/, '');
    const verifyToken =
      typeof req.body?.verifyToken === 'string' ? req.body.verifyToken.trim().toLowerCase() : '';
    const rawExpectedHost =
      typeof req.body?.expectedHost === 'string' ? req.body.expectedHost.trim().toLowerCase() : '';
    const expectedHost = rawExpectedHost
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '')
      .replace(/:\d+$/, '');

    if (!DOMAIN_RE.test(cleanDomain) || net.isIP(cleanDomain) !== 0) {
      res.status(400).json({ error: 'Ange en giltig domän, t.ex. minsida.se eller www.minsida.se.' });
      return;
    }
    if (
      cleanDomain.endsWith('.local') ||
      cleanDomain.endsWith('.internal') ||
      cleanDomain.endsWith('.localhost')
    ) {
      res.status(400).json({ error: 'Interna adresser kan inte verifieras.' });
      return;
    }
    if (!VERIFY_TOKEN_RE.test(verifyToken)) {
      res.status(400).json({ error: 'Ogiltig verifieringskod.' });
      return;
    }

    const withTimeout = <T,>(promise: Promise<T>): Promise<T> =>
      Promise.race([
        promise,
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
      ]);

    const txtHost = `_nordvard.${cleanDomain}`;
    const expectedTxtValue = `nordvard-verify=${verifyToken}`;

    const [cnameRes, txtRes, apexTxtRes, aRes] = await Promise.allSettled([
      withTimeout(dns.promises.resolveCname(cleanDomain)),
      withTimeout(dns.promises.resolveTxt(txtHost)),
      withTimeout(dns.promises.resolveTxt(cleanDomain)),
      withTimeout(dns.promises.resolve4(cleanDomain)),
    ]);

    const foundCnames =
      cnameRes.status === 'fulfilled'
        ? cnameRes.value.map((c) => c.toLowerCase().replace(/\.$/, ''))
        : [];
    const foundTxt = [
      ...(txtRes.status === 'fulfilled' ? txtRes.value.map((parts) => parts.join('')) : []),
      ...(apexTxtRes.status === 'fulfilled'
        ? apexTxtRes.value.map((parts) => parts.join(''))
        : []),
    ];
    const foundA = aRes.status === 'fulfilled' ? aRes.value : [];

    const txtOk = foundTxt.some((entry) => entry.trim() === expectedTxtValue);
    const cnameOk = expectedHost
      ? foundCnames.some((c) => c === expectedHost || c.endsWith(`.${expectedHost}`))
      : foundCnames.length > 0;

    res.json({
      domain: cleanDomain,
      verified: txtOk,
      txtOk,
      cnameOk,
      expectedHost: expectedHost || req.hostname,
      foundCnames: foundCnames.slice(0, 5),
      foundA: foundA.slice(0, 5),
      foundTxt: foundTxt.filter((t) => t.startsWith('nordvard-')).slice(0, 5),
      checkedAt: new Date().toISOString(),
    });
  });

  // ── Built-in SQLite Persistent Store (node:sqlite, WAL mode) ─────────────
  const sqliteStore = registerSqliteRoutes(app, DATA_DIR, createSqliteStore(DATA_DIR));

  // ── Helper: serve a NordVärd-hosted site (/s/:slug or asset) inside /t/:tunnel ─
  const serveHostedSiteDirect = async (
    rawSlug: string,
    req: Request,
    res: Response,
    assetSubPath?: string
  ): Promise<boolean> => {
    const slug = normalizeSlug(rawSlug);
    if (!VALID_SLUG_RE.test(slug)) return false;
    if (assetSubPath) {
      const target = resolveSiteAssetFile(slug, assetSubPath);
      if (!target) return false;
      try {
        const stat = fs.statSync(target.filePath);
        if (!stat.isFile()) return false;
        res.setHeader('Content-Type', target.mime);
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'public, max-age=300');
        res.sendFile(target.filePath);
        return true;
      } catch {
        return false;
      }
    }

    const rewriteIfAssets = (html: string) =>
      rewriteSiteAssetPathsInHtml(html, slug, (rel) => hasSiteAsset(slug, rel));

    const localSite = readSites().find((s) => s.slug === slug);
    if (localSite) {
      sendSandboxedSiteHtml(res, rewriteIfAssets(localSite.html));
      return true;
    }

    const cloudHtml = await fetchPublicFirestoreSiteHtml(slug, req.query.refresh === '1');
    if (cloudHtml) {
      sendSandboxedSiteHtml(res, rewriteIfAssets(cloudHtml), 30);
      return true;
    }
    return false;
  };

  // ── 24/7 Webbhotell & Tunnelhotell Routes ─────────────────────────────────
  let localhostHotelRef: ReturnType<typeof registerLocalhostHotelRoutes> | null = null;
  const hosting247 = registerHosting247Routes(app, {
    dataDir: DATA_DIR,
    getAppOrigin: getAppUrl,
    hasLocalSite: (slug) => readSites().some((s) => s.slug === slug),
    serveHostedSite: serveHostedSiteDirect,
    isLocalhostRoomOnline: (slug) => localhostHotelRef?.isRoomOnline(slug) ?? null,
    forwardToLocalhostRoom: async (slug, req, res, subPath) =>
      localhostHotelRef ? localhostHotelRef.forwardToRoom(slug, req, res, subPath) : false,
    createLocalhostRoom: (input) =>
      localhostHotelRef
        ? localhostHotelRef.createOrGetRoom(input)
        : { ok: false, error: 'Localhost-hotell är inte redo.' },
    getSqliteStatus: () => sqliteStore.getStatus(),
  });

  // ── Website VPN (Server-Side Private Web Proxy) ───────────────────────────
  registerWebVpnRoutes(app, {
    getAppOrigin: getAppUrl,
  });

  // ── Cloudflare Tunnel Token Connector ─────────────────────────────────────
  const cfTunnel = registerCloudflareTunnelRoutes(app, DATA_DIR, (type, detail) => {
    sqliteStore.logEvent(type, detail);
  });

  // ── Localhost Server Hotel (/l/:slug relay) ───────────────────────────────
  const localhostHotel = registerLocalhostHotelRoutes(app, DATA_DIR, {
    getAppOrigin: getAppUrl,
    onEvent: (type, detail) => {
      sqliteStore.logEvent(type, detail);
    },
    links: {
      upsertMonitor: (input) => hosting247.upsertLocalhostMonitor(input),
      upsertTunnel: (input) => hosting247.upsertLocalhostTunnel(input),
      connectCloudflare: (rawToken, port) => cfTunnel.connectWithToken(rawToken, port),
      getCloudflareStatus: () => cfTunnel.getStatus(),
    },
  });
  localhostHotelRef = localhostHotel;

  // ── Full Server Backup & Restore (non-destructive merge) ──────────────────
  registerBackupRoutes(app, {
    dataDir: DATA_DIR,
    dataDirDisplay: DATA_DIR_DISPLAY,
    dataDirWritable: DATA_DIR_INFO.writable,
    customDataDir: CUSTOM_DATA_DIR,
    exportSqliteItems: () => sqliteStore.exportKvItems(),
    mergeSqliteItems: (items) => sqliteStore.mergeKvItems(items),
    onEvent: (type, detail) => {
      sqliteStore.logEvent(type, detail);
    },
  });

  // ── Vite Dev Middleware / Production Static Fallback ──────────────────────
  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      '/assets',
      express.static(path.resolve(distDir, 'assets'), {
        maxAge: '1y',
        immutable: true,
      })
    );
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          } else {
            res.setHeader('Cache-Control', 'public, max-age=3600');
          }
        },
      })
    );
    app.get('*', (_req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`NordVärd körs på http://localhost:${PORT}`);
  });

  // Stable keep-alive tuning for Cloudflare Tunnel / reverse proxies (no idle shutdown)
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 300_000;

  let shuttingDown = false;
  const gracefulShutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    sqliteStore.logEvent('server_shutdown', `Stänger ner säkert (${signal})`);
    cfTunnel.stop();
    localhostHotel.stop();
    server.close(() => {
      sqliteStore.close();
      process.exit(0);
    });
    const forceTimer = setTimeout(() => {
      sqliteStore.close();
      process.exit(0);
    }, 8_000);
    if (typeof forceTimer.unref === 'function') forceTimer.unref();
  };

  process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.once('SIGINT', () => gracefulShutdown('SIGINT'));

  process.on('unhandledRejection', (reason) => {
    const msg = reason instanceof Error ? reason.message : String(reason);
    console.error('[unhandledRejection]', msg);
    sqliteStore.logEvent('unhandled_rejection', msg.slice(0, 300));
  });

  process.on('uncaughtException', (err) => {
    console.error('[uncaughtException]', err?.message || err);
    sqliteStore.logEvent('uncaught_exception', String(err?.message || err).slice(0, 300));
    sqliteStore.close();
    // Exit non-zero so systemd (Restart=always) or PM2 (autorestart: true) restarts cleanly
    process.exit(1);
  });
}

startServer().catch((err) => {
  console.error('Kunde inte starta servern:', err);
  process.exit(1);
});
