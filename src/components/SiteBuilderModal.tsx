import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  Film,
  GitBranch,
  Link2,
  Loader2,
  LogIn,
  Monitor,
  Smartphone,
  Terminal,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import { createCloudSite, updateCloudSite } from '../lib/sitesStore';
import { GitHubRepoPicker } from './GitHubRepoPicker';
import type {
  HostedSite,
  HostedVideo,
  SiteCategory,
  SiteSourceType,
  SiteTemplate,
} from '../types';

interface SiteBuilderModalProps {
  initialSite?: HostedSite | null;
  initialTemplate?: SiteTemplate | null;
  initialVideoEmbed?: HostedVideo | null;
  initialPrompt?: string;
  initialMode?: 'ai' | 'github' | 'url' | 'code';
  user: User | null;
  onSignIn: () => Promise<User | null>;
  videos: HostedVideo[];
  onClose: () => void;
  onSaved: (site: HostedSite) => void;
}

const DEFAULT_HTML = `<!doctype html>
<html lang="sv">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Min nya webbsida</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, -apple-system, sans-serif; background: #F8F9FA; color: #111827; line-height: 1.6; padding: 64px 24px; }
    .wrap { max-width: 720px; margin: 0 auto; background: #FFFFFF; padding: 48px; border-radius: 12px; border: 1px solid #E5E7EB; }
    h1 { font-size: 36px; letter-spacing: -0.025em; margin-bottom: 14px; line-height: 1.1; }
    p { color: #4B5563; font-size: 17px; margin-bottom: 24px; }
    a { display: inline-block; background: #1D4ED8; color: #FFF; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: 500; }
  </style>
</head>
<body>
  <div class="wrap">
    <h1>Välkommen till min webbsida</h1>
    <p>Denna sida hostas helt gratis med NordVärd. Redigera koden till vänster eller använd AI-assistenten för att skapa en ny layout.</p>
    <a href="mailto:hej@exempel.se">Kontakta mig</a>
  </div>
</body>
</html>`;

function slugify(value: string): string {
  return value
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

function parseLocalhostPort(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d{1,5}$/.test(trimmed)) {
    const n = Number(trimmed);
    return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
  }
  const m = trimmed.match(/^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|\[::1\]):(\d{1,5})(?:\/.*)?$/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null;
}

const CATEGORIES: SiteCategory[] = ['Portfölj', 'Restaurang', 'Företag', 'Produkt', 'Övrigt'];

export function SiteBuilderModal({
  initialSite,
  initialTemplate,
  initialVideoEmbed,
  initialPrompt,
  initialMode,
  user,
  onSignIn,
  videos,
  onClose,
  onSaved,
}: SiteBuilderModalProps) {
  const isEditing = Boolean(initialSite && initialSite.ownerId);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const autoRanRef = useRef(false);

  const [mode, setMode] = useState<'ai' | 'github' | 'url' | 'code'>(
    initialMode || (initialSite || initialTemplate || initialVideoEmbed ? 'code' : 'ai')
  );

  // Saved source connection metadata (persisted on Firestore doc)
  const [sourceType, setSourceType] = useState<SiteSourceType>(
    initialSite?.sourceType || (initialTemplate ? 'template' : 'ai')
  );
  const [connectedSourceUrl, setConnectedSourceUrl] = useState(initialSite?.sourceUrl || '');
  const [connectedGithubRepo, setConnectedGithubRepo] = useState(initialSite?.githubRepo || '');
  const [connectedGithubBranch, setConnectedGithubBranch] = useState(
    initialSite?.githubBranch || ''
  );
  const [connectedGithubPath, setConnectedGithubPath] = useState(initialSite?.githubPath || '');

  // GitHub import state
  const [githubUrl, setGithubUrl] = useState(
    initialSite?.githubRepo ? `https://github.com/${initialSite.githubRepo}` : ''
  );
  const [githubBranch, setGithubBranch] = useState(initialSite?.githubBranch || '');
  const [githubHtmlFiles, setGithubHtmlFiles] = useState<string[]>([]);
  const [githubSelectedFile, setGithubSelectedFile] = useState(initialSite?.githubPath || '');
  const [githubImportedFiles, setGithubImportedFiles] = useState<string[]>([]);
  const [importedAssetSlug, setImportedAssetSlug] = useState<string | null>(null);
  const [isImportingGithub, setIsImportingGithub] = useState(false);
  const [importingRepoName, setImportingRepoName] = useState<string | null>(null);

  // Live URL / localhost:PORT import state
  const [urlInput, setUrlInput] = useState(
    initialSite?.sourceType === 'url' ? initialSite.sourceUrl || '' : ''
  );
  const [localPortInput, setLocalPortInput] = useState(() => {
    if (initialSite?.sourceType === 'url' && initialSite.sourceUrl) {
      const p = parseLocalhostPort(initialSite.sourceUrl);
      return p ? String(p) : '3000';
    }
    return '3000';
  });
  const [localhostActivePort, setLocalhostActivePort] = useState<number | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [urlImportedAssets, setUrlImportedAssets] = useState<string[]>([]);
  const [isImportingUrl, setIsImportingUrl] = useState(false);

  const [title, setTitle] = useState(
    initialSite?.title || initialTemplate?.title || initialVideoEmbed?.title || ''
  );
  const [slug, setSlug] = useState(
    initialSite?.slug ||
      initialTemplate?.slugSuggestion ||
      (initialVideoEmbed ? slugify(initialVideoEmbed.title) : '')
  );
  const [slugTouched, setSlugTouched] = useState(Boolean(isEditing));
  const [description, setDescription] = useState(
    initialSite?.description ||
      initialTemplate?.description ||
      (initialVideoEmbed ? `Videosida för ${initialVideoEmbed.title}.` : '')
  );
  const [category, setCategory] = useState<SiteCategory>(
    initialSite?.category || initialTemplate?.category || 'Företag'
  );
  const [html, setHtml] = useState(() => {
    const base = initialSite?.html || initialTemplate?.html || DEFAULT_HTML;
    if (!initialVideoEmbed) return base;
    const snippet = `\n<section style="max-width:960px;margin:40px auto;padding:0 24px;">\n  <video src="${initialVideoEmbed.url}" controls playsinline style="width:100%;border-radius:10px;background:#0F172A;display:block;"></video>\n</section>\n`;
    return base.includes('</body>') ? base.replace('</body>', `${snippet}</body>`) : `${base}${snippet}`;
  });
  const [thumbnailUrl] = useState(
    initialSite?.thumbnailUrl || initialTemplate?.thumbnailUrl || undefined
  );

  // AI Builder controls
  const [aiPrompt, setAiPrompt] = useState(initialPrompt || '');
  const [aiStyle, setAiStyle] = useState<'light' | 'warm' | 'dark'>('light');
  const [isGenerating, setIsGenerating] = useState(false);

  // Preview & save states
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [selectedVideoId, setSelectedVideoId] = useState(initialVideoEmbed?.id || '');
  const [enable247, setEnable247] = useState(true);
  const [aiConfigured, setAiConfigured] = useState<boolean | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch('/api/hosting247')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (active && typeof data?.server?.aiConfigured === 'boolean') {
          setAiConfigured(data.server.aiConfigured);
        }
      })
      .catch(() => {
        // non-fatal
      });
    return () => {
      active = false;
    };
  }, []);

  const handleTitleChange = (value: string) => {
    setTitle(value);
    if (!slugTouched && !isEditing) {
      setSlug(slugify(value));
    }
  };

  const runAiGeneration = async (promptText: string) => {
    if (promptText.trim().length < 6) {
      setError('Beskriv vad du vill ha på webbsidan med minst några ord.');
      return;
    }
    setError(null);
    setNotice(null);
    setIsGenerating(true);
    try {
      const res = await fetch('/api/ai/generate-site', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: promptText.trim(), style: aiStyle }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Kunde inte generera webbsidan.');
      }
      setTitle(data.title || title || 'Min nya webbsida');
      if (!isEditing && !slugTouched) {
        setSlug(slugify(data.slug || data.title || 'ny-sida'));
      }
      setDescription(data.description || '');
      if (CATEGORIES.includes(data.category)) {
        setCategory(data.category);
      }
      setHtml(data.html);
      setSourceType('ai');
      setNotice('AI har skapat din webbsida. Granska den till höger och klicka på Publicera i molnet.');
      setMode('code');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Något gick fel vid AI-genereringen.');
    } finally {
      setIsGenerating(false);
    }
  };

  // Auto-generate when user submitted a prompt directly from the homepage
  useEffect(() => {
    if (initialPrompt && initialPrompt.trim().length >= 6 && !autoRanRef.current) {
      autoRanRef.current = true;
      runAiGeneration(initialPrompt);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPrompt]);

  const handleUploadHtml = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 750_000) {
      setError('HTML-filen får vara max 750 KB för permanent molnlagring.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      if (!content.trim()) {
        setError('Filen verkar vara tom.');
        return;
      }
      setHtml(content);
      if (!title.trim()) {
        const baseName = file.name.replace(/\.html?$/i, '');
        setTitle(baseName);
        if (!isEditing && !slugTouched) {
          setSlug(slugify(baseName));
        }
      }
      setSourceType('html');
      setNotice(`Laddade in ${file.name}.`);
      setError(null);
      setMode('code');
    };
    reader.readAsText(file, 'utf-8');
    event.target.value = '';
  };

  const handleInsertVideo = () => {
    const video = videos.find((v) => v.id === selectedVideoId);
    if (!video) return;
    const snippet = `\n<section style="max-width:960px;margin:40px auto;padding:0 24px;">\n  <video src="${video.url}" controls playsinline style="width:100%;border-radius:10px;background:#0F172A;display:block;"></video>\n</section>\n`;
    if (html.includes('</body>')) {
      setHtml(html.replace('</body>', `${snippet}</body>`));
    } else {
      setHtml(`${html}${snippet}`);
    }
    setNotice(`Videon "${video.title}" infogades i webbsidan.`);
  };

  const handleSignInClick = async () => {
    setIsSigningIn(true);
    setError(null);
    try {
      await onSignIn();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Inloggningen avbröts eller misslyckades.'
      );
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleGithubImport = async (
    overrideFile?: string,
    overrideRepo?: string,
    overrideBranch?: string
  ) => {
    const repoToFetch = (overrideRepo ?? githubUrl).trim();
    const branchToFetch = (overrideBranch ?? githubBranch).trim();
    if (!repoToFetch) {
      setError('Logga in med GitHub och välj ett repo — eller klistra in en GitHub-adress.');
      return;
    }
    setError(null);
    setNotice(null);
    setIsImportingGithub(true);
    setImportingRepoName(overrideRepo || null);
    try {
      const res = await fetch('/api/github/import', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repoUrl: repoToFetch,
          branch: branchToFetch || undefined,
          filePath: overrideFile || undefined,
          slug: (isEditing ? initialSite?.slug : slugTouched ? slugify(slug) : undefined) || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Kunde inte importera från GitHub.');
      }
      setHtml(data.html);
      setTitle(data.title || title || 'GitHub-webbsida');
      if (!isEditing && !slugTouched) {
        setSlug(slugify(data.slug || data.repo || 'github-sida'));
      }
      if (data.description) setDescription(data.description);
      setGithubUrl(`https://github.com/${data.owner}/${data.repo}`);
      setGithubBranch(data.branch || '');
      setGithubHtmlFiles(Array.isArray(data.htmlFiles) ? data.htmlFiles : []);
      setGithubSelectedFile(data.selectedFile || '');
      setGithubImportedFiles(Array.isArray(data.importedFiles) ? data.importedFiles : []);
      setImportedAssetSlug(typeof data.assetSlug === 'string' ? data.assetSlug : null);
      setSourceType('github');
      setConnectedGithubRepo(`${data.owner}/${data.repo}`);
      setConnectedGithubBranch(data.branch || '');
      setConnectedGithubPath(data.selectedFile || '');
      setConnectedSourceUrl(`https://github.com/${data.owner}/${data.repo}`);
      const importWarnings: string[] = Array.isArray(data.warnings)
        ? data.warnings.filter((w: unknown): w is string => typeof w === 'string' && w.trim().length > 0)
        : [];
      setNotice(
        importWarnings.length > 0
          ? `Kopplade ${data.owner}/${data.repo} (${data.branch}). Obs: ${importWarnings.join(' ')}`
          : `Kopplade ${data.owner}/${data.repo} (${data.branch}). Granska och klicka på Publicera i molnet — sedan kan du synka ändringar med ett klick.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'GitHub-importen misslyckades.');
    } finally {
      setIsImportingGithub(false);
      setImportingRepoName(null);
    }
  };

  const copyHelperCmd = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setNotice('Kommando kopierat till urklipp.');
      window.setTimeout(() => setCopiedKey((c) => (c === key ? null : c)), 1800);
    } catch {
      setError('Kunde inte kopiera automatiskt.');
    }
  };

  const applyLocalhostPortImport = async (targetPort: number) => {
    if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
      setError('Ange en giltig port mellan 1 och 65535.');
      return;
    }
    setError(null);
    setNotice(null);
    setIsImportingUrl(true);
    setLocalPortInput(String(targetPort));
    setUrlInput(`http://localhost:${targetPort}`);
    setLocalhostActivePort(targetPort);

    const nextSlug = slugify(slug || title || `localhost-${targetPort}`);
    if (!isEditing && !slugTouched && !slug) {
      setSlug(nextSlug);
    }
    if (!title.trim()) {
      setTitle(`Localhost ${targetPort}`);
    }
    setSourceType('url');
    setConnectedSourceUrl(`http://localhost:${targetPort}`);
    setConnectedGithubRepo('');
    setConnectedGithubBranch('');
    setConnectedGithubPath('');

    // First try a direct browser fetch (works when local server permits CORS on http)
    try {
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 3000);
      const localRes = await fetch(`http://localhost:${targetPort}/`, {
        method: 'GET',
        signal: controller.signal,
      });
      window.clearTimeout(timer);
      const text = await localRes.text();
      if (localRes.ok && text.trim()) {
        const titleMatch = text.match(/<title[^>]*>([^<]+)<\/title>/i);
        const extractedTitle = titleMatch?.[1]?.trim();
        setHtml(text);
        if (extractedTitle && !title.trim()) {
          setTitle(extractedTitle.slice(0, 80));
        }
        setNotice(
          `Hämtade sidan direkt från localhost:${targetPort}! Klicka på "${user ? 'Publicera i molnet' : 'Hosta direkt'}" för att lägga ut den.`
        );
        setIsImportingUrl(false);
        return;
      }
    } catch {
      // Expected on HTTPS pages or when localhost blocks CORS — show one-line push & tunnel options
    } finally {
      setIsImportingUrl(false);
    }

    // Populate a clean starter HTML so one-click publish works immediately if desired
    const safeTitle = (title.trim() || `Localhost:${targetPort}`).replace(/[<>&"]/g, '');
    setHtml(`<!doctype html>
<html lang="sv">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: system-ui, -apple-system, sans-serif; background: #F8F9FA; color: #0F172A; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 24px; }
    .card { max-width: 560px; width: 100%; background: #fff; border: 1px solid #E2E8F0; border-radius: 12px; padding: 36px; }
    .port { font-family: ui-monospace, monospace; font-size: 13px; color: #1D4ED8; font-weight: 600; margin-bottom: 10px; }
    h1 { font-size: 28px; margin-bottom: 10px; letter-spacing: -0.02em; }
    p { color: #475569; font-size: 15px; line-height: 1.6; }
  </style>
</head>
<body>
  <div class="card">
    <div class="port">localhost:${targetPort}</div>
    <h1>${safeTitle}</h1>
    <p>Den här molnsidan är kopplad till port ${targetPort}. Kör publiceringskommandot i NordVärd för att skicka upp din lokala HTML direkt, eller starta en Cloudflare Tunnel mot http://localhost:${targetPort}.</p>
  </div>
</body>
</html>`);
    setNotice(
      `Localhost:${targetPort} är redo! Webbläsaren blockerade direkt hämtning (CORS/HTTPS) — använd 1-radskommandot nedan för att skicka upp hela sidan direkt till molnet.`
    );
  };

  const handleUrlImport = async () => {
    const raw = urlInput.trim();
    if (!raw) {
      setError('Ange en webbadress (t.ex. https://exempel.se) eller localhost:PORT (t.ex. localhost:5173).');
      return;
    }
    const localPort = parseLocalhostPort(raw);
    if (localPort !== null) {
      await applyLocalhostPortImport(localPort);
      return;
    }
    setLocalhostActivePort(null);
    setError(null);
    setNotice(null);
    setIsImportingUrl(true);
    try {
      const res = await fetch('/api/site/import-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: raw }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Kunde inte hämta webbsidan.');
      }
      setHtml(data.html);
      setTitle(data.title || title || 'Kopplad webbsida');
      if (!isEditing && !slugTouched) {
        setSlug(slugify(data.slug || 'kopplad-sida'));
      }
      if (data.description) setDescription(data.description);
      setSourceType('url');
      setConnectedSourceUrl(data.sourceUrl || raw);
      setConnectedGithubRepo('');
      setConnectedGithubBranch('');
      setConnectedGithubPath('');
      setUrlImportedAssets(Array.isArray(data.importedAssets) ? data.importedAssets : []);
      setNotice(
        `Kopplade ${data.hostname}. Klicka på Publicera i molnet så hostas sidan direkt på /s/${slugify(slug || data.slug || 'kopplad-sida')}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunde inte koppla webbsidan.');
    } finally {
      setIsImportingUrl(false);
    }
  };

  const handlePublish = async (forceServerHost = false) => {
    const cleanTitle = title.trim();
    const cleanSlug = slugify(slug || cleanTitle);
    if (!cleanTitle) {
      setError('Ange en titel för webbsidan.');
      return;
    }
    if (!cleanSlug || cleanSlug.length < 2) {
      setError('Ange en giltig adress (minst 2 tecken, a–z, 0–9, bindestreck).');
      return;
    }

    setError(null);
    setIsSaving(true);
    try {
      const connectionPatch = {
        sourceType,
        ...(connectedSourceUrl ? { sourceUrl: connectedSourceUrl } : {}),
        ...(connectedGithubRepo ? { githubRepo: connectedGithubRepo } : {}),
        ...(connectedGithubBranch ? { githubBranch: connectedGithubBranch } : {}),
        ...(connectedGithubPath ? { githubPath: connectedGithubPath } : {}),
      };

      const shouldCopyAssets = Boolean(importedAssetSlug && importedAssetSlug !== cleanSlug);
      const finalHtml = shouldCopyAssets && importedAssetSlug
        ? html.split(`/s/${importedAssetSlug}/`).join(`/s/${cleanSlug}/`)
        : html;

      if (!user || forceServerHost) {
        const res = await fetch('/api/sites', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slug: cleanSlug,
            title: cleanTitle,
            description: description.trim(),
            category,
            html: finalHtml,
            thumbnailUrl,
            ...(shouldCopyAssets && importedAssetSlug
              ? { copyAssetsFromSlug: importedAssetSlug }
              : {}),
            ...(user ? { ownerId: user.uid } : {}),
            ...connectionPatch,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.site) {
          throw new Error(data.error || 'Kunde inte hosta sidan på servern.');
        }
        if (enable247) {
          await fetch('/api/monitors', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              name: cleanTitle,
              siteSlug: cleanSlug,
              intervalMinutes: 5,
              keepAlive: true,
            }),
          }).catch(() => {
            // Non-fatal if monitor creation fails
          });
        }
        onSaved(data.site as HostedSite);
        return;
      }

      const cloudTargetSlug = isEditing && initialSite ? initialSite.slug : cleanSlug;
      const shouldCopyCloudAssets = Boolean(
        importedAssetSlug && importedAssetSlug !== cloudTargetSlug
      );
      if (shouldCopyCloudAssets && importedAssetSlug) {
        await fetch(`/api/sites/${encodeURIComponent(cloudTargetSlug)}/assets/copy`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fromSlug: importedAssetSlug }),
        }).catch(() => {
          // Non-fatal if asset copy fails
        });
      }

      if (isEditing && initialSite) {
        const editHtml =
          importedAssetSlug && importedAssetSlug !== initialSite.slug
            ? html.split(`/s/${importedAssetSlug}/`).join(`/s/${initialSite.slug}/`)
            : html;
        await updateCloudSite(initialSite.slug, {
          title: cleanTitle,
          description: description.trim(),
          category,
          html: editHtml,
          ...connectionPatch,
        });
        onSaved({
          ...initialSite,
          title: cleanTitle,
          description: description.trim(),
          category,
          html: editHtml,
          ...connectionPatch,
          updatedAt: new Date().toISOString(),
        });
      } else {
        const created = await createCloudSite({
          slug: cleanSlug,
          title: cleanTitle,
          description: description.trim(),
          category,
          html: finalHtml,
          thumbnailUrl,
          isPublic: true,
          ...connectionPatch,
        });
        onSaved(created);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Kunde inte publicera sidan.';
      setError(msg.startsWith('{') ? 'Behörighet nekades eller anslutningen misslyckades.' : msg);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-[2px] flex items-center justify-center p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={isEditing ? 'Redigera webbsida' : 'Skapa ny webbsida'}
    >
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-[1360px] h-[94vh] flex flex-col overflow-hidden shadow-xl">
        {/* Top bar */}
        <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <h2 className="font-display text-base font-semibold text-slate-900 whitespace-nowrap truncate">
              {isEditing ? `Redigera: ${initialSite?.title}` : 'Skapa och hosta gratis webbsida'}
            </h2>
            <div className="hidden sm:inline-flex items-center gap-1 p-1 bg-slate-100 rounded-md">
              <button
                type="button"
                onClick={() => setMode('ai')}
                className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                  mode === 'ai' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                <Wand2 className="w-3.5 h-3.5" />
                Bygg med AI
              </button>
              <button
                type="button"
                onClick={() => setMode('url')}
                className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                  mode === 'url' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                <Link2 className="w-3.5 h-3.5" />
                Koppla webbsida
              </button>
              <button
                type="button"
                onClick={() => setMode('github')}
                className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                  mode === 'github' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                <GitBranch className="w-3.5 h-3.5" />
                GitHub
              </button>
              <button
                type="button"
                onClick={() => setMode('code')}
                className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                  mode === 'code' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                <Code2 className="w-3.5 h-3.5" />
                HTML
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {!user ? (
              <>
                <button
                  type="button"
                  onClick={handleSignInClick}
                  disabled={isSigningIn}
                  className="hidden sm:inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer whitespace-nowrap disabled:opacity-60"
                >
                  {isSigningIn ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <LogIn className="w-3.5 h-3.5" />
                  )}
                  Logga in (molnet)
                </button>
                <button
                  type="button"
                  onClick={() => handlePublish(true)}
                  disabled={isSaving || isGenerating}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer disabled:opacity-60 whitespace-nowrap"
                >
                  {isSaving ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Check className="w-4 h-4" />
                  )}
                  Hosta direkt
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => handlePublish(false)}
                disabled={isSaving || isGenerating}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs sm:text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer disabled:opacity-60 whitespace-nowrap"
              >
                {isSaving ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Check className="w-4 h-4" />
                )}
                {isEditing ? 'Spara ändringar' : 'Publicera i molnet'}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md cursor-pointer"
              aria-label="Stäng"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Status feedback */}
        {(error || notice) && (
          <div
            className={`px-5 py-2 text-xs font-medium border-b ${
              error
                ? 'bg-red-50 text-red-800 border-red-200'
                : 'bg-blue-50 text-blue-900 border-blue-200'
            }`}
          >
            {error || notice}
          </div>
        )}

        {/* Main split workspace */}
        <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0">
          {/* Left editor panel */}
          <div className="lg:col-span-5 border-r border-slate-200 flex flex-col min-h-0 overflow-y-auto p-5 space-y-5 bg-white">
            <div className="flex sm:hidden items-center gap-1 p-1 bg-slate-100 rounded-md">
              <button
                type="button"
                onClick={() => setMode('ai')}
                className={`flex-1 py-1.5 text-xs font-medium rounded cursor-pointer ${
                  mode === 'ai' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                AI
              </button>
              <button
                type="button"
                onClick={() => setMode('url')}
                className={`flex-1 py-1.5 text-xs font-medium rounded cursor-pointer ${
                  mode === 'url' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Länk
              </button>
              <button
                type="button"
                onClick={() => setMode('github')}
                className={`flex-1 py-1.5 text-xs font-medium rounded cursor-pointer ${
                  mode === 'github' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                GitHub
              </button>
              <button
                type="button"
                onClick={() => setMode('code')}
                className={`flex-1 py-1.5 text-xs font-medium rounded cursor-pointer ${
                  mode === 'code' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                HTML
              </button>
            </div>

            {mode === 'url' ? (
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-slate-900 mb-1.5">
                    Koppla webbsida eller localhost:PORT till molnet
                  </label>
                  <p className="text-xs text-slate-600 mb-3 leading-relaxed">
                    Klistra in en publik adress (<strong>https://exempel.se</strong>) eller din
                    lokala adress (<strong>localhost:PORT</strong>) så kan du publicera sidan under{' '}
                    <span className="font-mono text-slate-800">/s/ditt-namn</span>.
                  </p>
                  <input
                    type="text"
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    placeholder="https://exempel.se eller localhost:5173"
                    className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-md font-mono text-slate-900 placeholder:text-slate-400 placeholder:font-sans focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>

                {/* Quick localhost:PORT picker */}
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-2.5">
                  <div className="text-xs font-medium text-slate-800 flex items-center gap-1.5">
                    <Terminal className="w-3.5 h-3.5 text-[#1D4ED8]" />
                    Publicera direkt från localhost:PORT
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="flex-1 flex items-center border border-slate-300 rounded-md bg-white overflow-hidden focus-within:border-[#1D4ED8]">
                      <span className="px-2.5 py-1.5 text-xs font-mono text-slate-500 bg-slate-50 border-r border-slate-200 whitespace-nowrap">
                        localhost:
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={65535}
                        value={localPortInput}
                        onChange={(e) => setLocalPortInput(e.target.value)}
                        placeholder="3000"
                        className="w-full px-2.5 py-1.5 text-xs font-mono text-slate-900 focus:outline-none"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={isImportingUrl}
                      onClick={() => {
                        const parsed = parseLocalhostPort(localPortInput);
                        if (parsed === null) {
                          setError('Ange en giltig port mellan 1 och 65535.');
                          return;
                        }
                        void applyLocalhostPortImport(parsed);
                      }}
                      className="px-3 py-1.5 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer disabled:opacity-60 whitespace-nowrap"
                    >
                      Använd port
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleUrlImport}
                  disabled={isImportingUrl}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer disabled:opacity-60"
                >
                  {isImportingUrl ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Hämtar och kopplar...
                    </>
                  ) : (
                    <>
                      <Link2 className="w-4 h-4" />
                      Hämta & koppla till NordVärd
                    </>
                  )}
                </button>

                {localhostActivePort !== null && (() => {
                  const origin = typeof window !== 'undefined' ? window.location.origin : '';
                  const targetSlug = slugify(slug || title || `localhost-${localhostActivePort}`);
                  const targetTitle = (title.trim() || `Localhost ${localhostActivePort}`).replace(/['"]/g, '');
                  const pushCmd = `curl -fsS http://localhost:${localhostActivePort} | node -e "const h=require('fs').readFileSync(0,'utf8');fetch('${origin}/api/sites',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({slug:'${targetSlug}',title:'${targetTitle}',category:'${category}',html:h})}).then(r=>r.json()).then(console.log)"`;
                  const tunnelCmd = `cloudflared tunnel --url http://localhost:${localhostActivePort}`;
                  return (
                    <div className="p-3.5 bg-blue-50/70 border border-blue-200 rounded-lg space-y-3">
                      <div className="text-xs font-semibold text-blue-950">
                        Publicera localhost:{localhostActivePort} i molnet (valfri port)
                      </div>
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-700">
                          <span>1. Skicka upp sidan direkt till /s/{targetSlug}:</span>
                          <button
                            type="button"
                            onClick={() => void copyHelperCmd(pushCmd, 'push-local')}
                            className="inline-flex items-center gap-1 text-[#1D4ED8] font-medium hover:underline cursor-pointer"
                          >
                            {copiedKey === 'push-local' ? (
                              <Check className="w-3 h-3" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                            Kopiera
                          </button>
                        </div>
                        <code className="block text-[10px] font-mono bg-slate-900 text-slate-100 rounded p-2 break-all">
                          {pushCmd}
                        </code>
                      </div>
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-700">
                          <span>2. Eller exponera hela live-appen med tunnel:</span>
                          <button
                            type="button"
                            onClick={() => void copyHelperCmd(tunnelCmd, 'tunnel-local')}
                            className="inline-flex items-center gap-1 text-[#1D4ED8] font-medium hover:underline cursor-pointer"
                          >
                            {copiedKey === 'tunnel-local' ? (
                              <Check className="w-3 h-3" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                            Kopiera
                          </button>
                        </div>
                        <code className="block text-[10px] font-mono bg-slate-900 text-slate-100 rounded p-2 break-all">
                          {tunnelCmd}
                        </code>
                      </div>
                    </div>
                  );
                })()}

                {urlImportedAssets.length > 0 && (
                  <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-2">
                    <div className="text-xs font-medium text-slate-900">
                      Kopplade resurser ({urlImportedAssets.length})
                    </div>
                    <ul className="space-y-1 text-xs font-mono text-slate-600 max-h-40 overflow-y-auto">
                      {urlImportedAssets.map((a) => (
                        <li key={a} className="truncate">
                          {a}
                        </li>
                      ))}
                    </ul>
                    <button
                      type="button"
                      onClick={() => setMode('code')}
                      className="pt-1 text-xs font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                    >
                      Granska adress och HTML-kod
                    </button>
                  </div>
                )}

                <p className="text-xs text-slate-500 leading-relaxed pt-2 border-t border-slate-100">
                  Vill du även koppla ditt eget domännamn (t.ex. <span className="font-mono">www.minsida.se</span>)?
                  Publicera sidan först och klicka sedan på jordglobsikonen bredvid sidan under{' '}
                  <strong>Mina sidor</strong>.
                </p>
              </div>
            ) : mode === 'github' ? (
              <div className="space-y-4">
                <GitHubRepoPicker
                  importingRepo={importingRepoName}
                  onSelectRepo={(repoFullName, defaultBranch) => {
                    setGithubUrl(`https://github.com/${repoFullName}`);
                    setGithubBranch(defaultBranch);
                    handleGithubImport(undefined, repoFullName, defaultBranch);
                  }}
                />

                <div className="pt-4 border-t border-slate-200 space-y-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Eller ange en GitHub-adress manuellt
                    </label>
                    <input
                      type="text"
                      value={githubUrl}
                      onChange={(e) => setGithubUrl(e.target.value)}
                      placeholder="https://github.com/anvandare/mitt-projekt"
                      className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md font-mono text-slate-900 placeholder:text-slate-400 placeholder:font-sans focus:outline-none focus:border-[#1D4ED8]"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Branch (valfritt — standardbranch används automatiskt)
                    </label>
                    <input
                      type="text"
                      value={githubBranch}
                      onChange={(e) => setGithubBranch(e.target.value)}
                      placeholder="main"
                      className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={() => handleGithubImport()}
                    disabled={isImportingGithub}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer disabled:opacity-60"
                  >
                    {isImportingGithub && !importingRepoName ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Hämtar filer från GitHub...
                      </>
                    ) : (
                      <>
                        <GitBranch className="w-3.5 h-3.5" />
                        Hämta via adress
                      </>
                    )}
                  </button>
                </div>

                {githubHtmlFiles.length > 1 && (
                  <div className="pt-3 border-t border-slate-200 space-y-2">
                    <label className="block text-xs font-medium text-slate-700">
                      Välj HTML-sida att importera ({githubHtmlFiles.length} hittades)
                    </label>
                    <select
                      value={githubSelectedFile}
                      onChange={(e) => {
                        setGithubSelectedFile(e.target.value);
                        handleGithubImport(e.target.value);
                      }}
                      className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-md"
                    >
                      {githubHtmlFiles.map((file) => (
                        <option key={file} value={file}>
                          {file}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {githubImportedFiles.length > 0 && (
                  <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-2">
                    <div className="text-xs font-medium text-slate-900">
                      Importerade filer ({githubImportedFiles.length})
                    </div>
                    <ul className="space-y-1 text-xs font-mono text-slate-600 max-h-40 overflow-y-auto">
                      {githubImportedFiles.map((f) => (
                        <li key={f} className="truncate">
                          {f}
                        </li>
                      ))}
                    </ul>
                    <button
                      type="button"
                      onClick={() => setMode('code')}
                      className="pt-1 text-xs font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                    >
                      Redigera adress och HTML-kod
                    </button>
                  </div>
                )}
              </div>
            ) : mode === 'ai' ? (
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-slate-900 mb-1.5">
                    Beskriv webbsidan du vill skapa
                  </label>
                  <textarea
                    value={aiPrompt}
                    onChange={(e) => setAiPrompt(e.target.value)}
                    rows={5}
                    placeholder="T.ex. En stilren hemsida för en elbilsmekaniker i Uppsala med tydlig prislista, öppettider, garanti och kontaktuppgifter..."
                    className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#1D4ED8] resize-none"
                  />
                </div>

                <div>
                  <span className="block text-sm font-medium text-slate-900 mb-2">
                    Visuell stil
                  </span>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { id: 'light', label: 'Ljus nordisk' },
                      { id: 'warm', label: 'Varm sten' },
                      { id: 'dark', label: 'Mörk skifer' },
                    ].map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setAiStyle(item.id as 'light' | 'warm' | 'dark')}
                        className={`px-3 py-2 text-xs font-medium rounded-md border cursor-pointer ${
                          aiStyle === item.id
                            ? 'border-[#1D4ED8] bg-blue-50 text-[#1E3A8A]'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => runAiGeneration(aiPrompt)}
                  disabled={isGenerating}
                  className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer disabled:opacity-60"
                >
                  {isGenerating ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Skapar webbsida med AI...
                    </>
                  ) : (
                    <>
                      <Wand2 className="w-4 h-4" />
                      Generera webbsida
                    </>
                  )}
                </button>

                {aiConfigured === false && (
                  <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-900 leading-relaxed">
                    <strong>AI kräver .env:</strong> Fyll i{' '}
                    <span className="font-mono">GEMINI_API_KEY</span> i serverns miljövariabler
                    (Settings → Secrets eller Render → Environment) om du vill använda AI. Alla
                    övriga funktioner (länk, GitHub, HTML, 24/7, Tunnel & VPN) fungerar utan AI.
                  </div>
                )}

                <div className="pt-4 border-t border-slate-200">
                  <div className="text-xs text-slate-500 mb-2.5">
                    Har du redan en färdig HTML-fil?
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".html,.htm,text/html"
                    onChange={handleUploadHtml}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer"
                  >
                    <Upload className="w-4 h-4" />
                    Ladda upp HTML-fil
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-4 flex-1 flex flex-col">
                {(connectedGithubRepo || (sourceType === 'url' && connectedSourceUrl)) && (
                  <div className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-700 flex items-center justify-between gap-2">
                    <span className="truncate font-mono">
                      {connectedGithubRepo
                        ? `GitHub: ${connectedGithubRepo}${connectedGithubBranch ? ` (${connectedGithubBranch})` : ''}`
                        : `Källa: ${connectedSourceUrl}`}
                    </span>
                    <button
                      type="button"
                      onClick={() => setMode(connectedGithubRepo ? 'github' : 'url')}
                      className="text-[#1D4ED8] hover:underline font-sans font-medium whitespace-nowrap cursor-pointer"
                    >
                      Ändra
                    </button>
                  </div>
                )}
                {(!user || !isEditing) && (
                  <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={enable247}
                      onChange={(e) => setEnable247(e.target.checked)}
                      className="accent-[#1D4ED8]"
                    />
                    Aktivera 24/7-övervakning (keep-alive) när sidan hostas direkt på servern
                  </label>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Sidtitel
                    </label>
                    <input
                      type="text"
                      value={title}
                      onChange={(e) => handleTitleChange(e.target.value)}
                      placeholder="Mitt företag"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Kategori
                    </label>
                    <select
                      value={category}
                      onChange={(e) => setCategory(e.target.value as SiteCategory)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:border-[#1D4ED8]"
                    >
                      {CATEGORIES.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Webbadress (permanent molnlänk)
                  </label>
                  <div className="flex items-center border border-slate-300 rounded-md overflow-hidden focus-within:border-[#1D4ED8]">
                    <span className="px-3 py-2 text-xs font-mono text-slate-500 bg-slate-50 border-r border-slate-200 whitespace-nowrap">
                      /s/
                    </span>
                    <input
                      type="text"
                      value={slug}
                      disabled={isEditing}
                      onChange={(e) => {
                        setSlugTouched(true);
                        setSlug(slugify(e.target.value));
                      }}
                      placeholder="mitt-foretag"
                      className="w-full px-3 py-2 text-xs font-mono text-slate-900 bg-white focus:outline-none disabled:bg-slate-50 disabled:text-slate-500"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Kort beskrivning
                  </label>
                  <input
                    type="text"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="En kort mening om vad sidan handlar om"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>

                {videos.length > 0 && (
                  <div className="p-3 bg-slate-50 border border-slate-200 rounded-md">
                    <div className="flex items-center gap-1.5 text-xs font-medium text-slate-700 mb-2">
                      <Film className="w-3.5 h-3.5 text-[#1D4ED8]" />
                      Infoga sparad video från videostudion
                    </div>
                    <div className="flex items-center gap-2">
                      <select
                        value={selectedVideoId}
                        onChange={(e) => setSelectedVideoId(e.target.value)}
                        className="flex-1 min-w-0 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded focus:outline-none"
                      >
                        <option value="">Välj video...</option>
                        {videos.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.title} ({v.aspectRatio})
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={!selectedVideoId}
                        onClick={handleInsertVideo}
                        className="px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-100 rounded cursor-pointer disabled:opacity-40 whitespace-nowrap"
                      >
                        Infoga
                      </button>
                    </div>
                  </div>
                )}

                <div className="flex-1 flex flex-col min-h-[220px]">
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-medium text-slate-700">HTML & CSS-kod</label>
                    <div>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept=".html,.htm,text/html"
                        onChange={handleUploadHtml}
                        className="hidden"
                      />
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="text-xs text-[#1D4ED8] hover:underline cursor-pointer"
                      >
                        Ladda upp fil
                      </button>
                    </div>
                  </div>
                  <textarea
                    value={html}
                    onChange={(e) => setHtml(e.target.value)}
                    spellCheck={false}
                    className="flex-1 w-full p-3 font-mono text-xs leading-relaxed bg-slate-950 text-slate-100 rounded-md border border-slate-800 focus:outline-none focus:border-[#1D4ED8] resize-none"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Right live preview panel */}
          <div className="lg:col-span-7 bg-slate-100 flex flex-col min-h-[300px]">
            <div className="px-4 py-2.5 bg-white border-b border-slate-200 flex items-center justify-between">
              <span className="text-xs font-mono text-slate-500 truncate">
                Förhandsgranskning · /s/{slug || 'ny-sida'}
              </span>
              <div className="inline-flex items-center gap-1 p-0.5 bg-slate-100 rounded">
                <button
                  type="button"
                  onClick={() => setViewport('desktop')}
                  className={`p-1 rounded cursor-pointer ${
                    viewport === 'desktop' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'
                  }`}
                  title="Datorvy"
                >
                  <Monitor className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setViewport('mobile')}
                  className={`p-1 rounded cursor-pointer ${
                    viewport === 'mobile' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'
                  }`}
                  title="Mobilvy"
                >
                  <Smartphone className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
            <div className="flex-1 p-4 flex items-center justify-center overflow-auto">
              <div
                className={`bg-white border border-slate-200 rounded-lg overflow-hidden h-full transition-all duration-200 ${
                  viewport === 'mobile' ? 'w-[375px] max-w-full' : 'w-full'
                }`}
              >
                <iframe
                  title="Direktvisning av webbsida"
                  srcDoc={
                    typeof window !== 'undefined' &&
                    /["']\/s\/[a-z0-9-]+\//i.test(html) &&
                    !/<base\b/i.test(html)
                      ? html.replace(
                          /<head([^>]*)>/i,
                          `<head$1><base href="${window.location.origin}/">`
                        )
                      : html
                  }
                  sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"
                  referrerPolicy="no-referrer"
                  className="w-full h-full border-0 bg-white"
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
