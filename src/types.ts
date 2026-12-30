export type NavTab = 'overview' | 'sites' | 'tunnel' | 'video' | 'templates';

export type SiteCategory = 'Portfölj' | 'Restaurang' | 'Företag' | 'Produkt' | 'Övrigt';

export type SiteSourceType = 'ai' | 'html' | 'github' | 'url' | 'template';

export interface HostedSite {
  slug: string;
  title: string;
  description: string;
  category: SiteCategory;
  html: string;
  views: number;
  createdAt: string;
  updatedAt: string;
  thumbnailUrl?: string;
  ownerId?: string;
  isPublic?: boolean;
  sourceType?: SiteSourceType;
  sourceUrl?: string;
  githubRepo?: string;
  githubBranch?: string;
  githubPath?: string;
  customDomain?: string;
  domainVerified?: boolean;
  domainVerifyToken?: string;
}

export interface HostedVideo {
  id: string;
  title: string;
  prompt: string;
  aspectRatio: '16:9' | '9:16';
  durationSec: number;
  style: VideoStyleId;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  url: string;
  interactionId?: string;
}

export type VideoStyleId = 'nordic' | 'editorial_dark' | 'architect' | 'cobalt_studio';

export type SceneMotion = 'zoom-in' | 'zoom-out' | 'pan-left' | 'pan-right' | 'drift';

export interface VideoScene {
  id: string;
  kicker: string;
  headline: string;
  subtitle: string;
  durationSec: number;
  motion: SceneMotion;
  layout: 'centered' | 'editorial-left' | 'split-accent' | 'minimal-bottom';
  backgroundImage?: string;
}

export interface VideoPalette {
  bgPrimary: string;
  bgSecondary: string;
  textPrimary: string;
  textMuted: string;
  accent: string;
}

export interface VideoStoryboard {
  title: string;
  style: VideoStyleId;
  aspectRatio: '16:9' | '9:16';
  palette: VideoPalette;
  scenes: VideoScene[];
}

export interface SiteTemplate {
  id: string;
  title: string;
  slugSuggestion: string;
  category: SiteCategory;
  description: string;
  thumbnailUrl: string;
  html: string;
}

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
  siteSlug?: string;
  localhostRoomSlug?: string;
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

export interface Hosting247ServerInfo {
  uptimeSec: number;
  appOrigin: string;
  nodeVersion: string;
  aiConfigured?: boolean;
  videoAiConfigured?: boolean;
  sqliteReady?: boolean;
  sqliteEngine?: string;
  sqliteJournalMode?: string;
  sqliteSizeBytes?: number;
  sqliteKvCount?: number;
  sqliteEventCount?: number;
  crashProtection?: boolean;
  autoRestartReady?: boolean;
  idleShutdown?: boolean;
  keepAliveTimeoutMs?: number;
  cloudflareTunnelReady?: boolean;
  timestamp: string;
}

export interface SqliteItem {
  namespace: string;
  key: string;
  value: string;
  updatedAt: string;
}

export interface SqliteEvent {
  id: number;
  eventType: string;
  detail: string;
  createdAt: string;
}

