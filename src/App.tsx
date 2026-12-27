import { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut } from 'firebase/auth';
import type { User } from 'firebase/auth';
import { auth, formatFirebaseAuthError, googleProvider } from './lib/firebase';
import {
  deleteCloudSite,
  listUserSites,
  updateCloudSite,
} from './lib/sitesStore';
import {
  restoreServerBackupFromCloud,
  saveServerBackupToCloud,
} from './lib/cloudBackup';
import { Header } from './components/Header';
import { OverviewView } from './components/OverviewView';
import { SitesView } from './components/SitesView';
import { TemplatesView } from './components/TemplatesView';
import { VideoStudioView } from './components/VideoStudioView';
import { TunnelHostingView } from './components/TunnelHostingView';
import type { HostingSubTab } from './components/TunnelHostingView';
import { SiteBuilderModal } from './components/SiteBuilderModal';
import { SitePreviewModal } from './components/SitePreviewModal';
import { DomainConnectModal } from './components/DomainConnectModal';
import { PublicSiteViewer } from './components/PublicSiteViewer';
import { SITE_TEMPLATES } from './data/templates';
import type { HostedSite, HostedVideo, NavTab, SiteTemplate } from './types';

function detectPublicSlug(): string | null {
  if (typeof window === 'undefined') return null;
  const match = window.location.pathname.match(/^\/s\/([a-z0-9-]+)\/?$/i);
  return match ? match[1].toLowerCase() : null;
}

export default function App() {
  const publicSlug = detectPublicSlug();
  if (publicSlug) {
    return <PublicSiteViewer slug={publicSlug} />;
  }

  return <WorkspaceApp />;
}

function WorkspaceApp() {
  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [hostingSubTab, setHostingSubTab] = useState<HostingSubTab>('always-on');
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [sites, setSites] = useState<HostedSite[]>([]);
  const [videos, setVideos] = useState<HostedVideo[]>([]);
  const [isLoadingSites, setIsLoadingSites] = useState(true);

  // Modals
  const [builderState, setBuilderState] = useState<{
    open: boolean;
    site?: HostedSite | null;
    template?: SiteTemplate | null;
    videoEmbed?: HostedVideo | null;
    initialPrompt?: string;
    initialMode?: 'ai' | 'github' | 'url' | 'code';
  }>({ open: false });

  const [domainModalSite, setDomainModalSite] = useState<HostedSite | null>(null);
  const [syncingSlug, setSyncingSlug] = useState<string | null>(null);
  const [enabled247Slugs, setEnabled247Slugs] = useState<Set<string>>(new Set());
  const [monitorIdBySlug, setMonitorIdBySlug] = useState<Map<string, string>>(new Map());
  const [toggling247Slug, setToggling247Slug] = useState<string | null>(null);

  const [previewState, setPreviewState] = useState<{
    open: boolean;
    title: string;
    slug?: string;
    html: string;
    isLiveHosted: boolean;
    siteRef?: HostedSite;
  } | null>(null);

  const [toast, setToast] = useState<string | null>(null);

  const showToast = (message: string) => {
    setToast(message);
    setTimeout(() => setToast((curr) => (curr === message ? null : curr)), 3500);
  };

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  const loadSites = useCallback(async (currentUser: User | null) => {
    if (!currentUser) {
      setSites([]);
      setIsLoadingSites(false);
      return;
    }
    setIsLoadingSites(true);
    const merged = new Map<string, HostedSite>();

    const commit = () => {
      setSites(
        Array.from(merged.values()).sort(
          (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
        )
      );
    };

    const serverTask = fetch('/api/sites')
      .then((r) => (r.ok ? r.json() : { sites: [] }))
      .then((data) => {
        const serverSites: HostedSite[] = Array.isArray(data.sites) ? data.sites : [];
        serverSites.forEach((s) => {
          if ((!s.ownerId || s.ownerId === currentUser.uid) && !merged.has(s.slug)) {
            merged.set(s.slug, s);
          }
        });
        // Show local server sites immediately (3ms) without waiting for Firestore
        commit();
        setIsLoadingSites(false);
      })
      .catch(() => {});

    const cloudTask = listUserSites(currentUser.uid)
      .then((ownCloudSites) => {
        ownCloudSites.forEach((s) => merged.set(s.slug, s));
        commit();
      })
      .catch(() => {});

    await Promise.allSettled([serverTask, cloudTask]);
    setIsLoadingSites(false);
  }, []);

  const fetchVideos = useCallback(async () => {
    try {
      const res = await fetch('/api/videos');
      if (!res.ok) return;
      const data = await res.json();
      setVideos(Array.isArray(data.videos) ? data.videos : []);
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    if (!authReady) return;
    loadSites(user);
  }, [authReady, user, loadSites]);

  const fetchMonitors = useCallback(async () => {
    try {
      const res = await fetch('/api/hosting247');
      if (!res.ok) return;
      const data = (await res.json()) as {
        monitors?: Array<{ id: string; siteSlug?: string; enabled: boolean }>;
      };
      const nextSlugs = new Set<string>();
      const nextMap = new Map<string, string>();
      for (const m of data.monitors || []) {
        if (m.siteSlug) {
          nextMap.set(m.siteSlug, m.id);
          if (m.enabled) nextSlugs.add(m.siteSlug);
        }
      }
      setEnabled247Slugs(nextSlugs);
      setMonitorIdBySlug(nextMap);
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    fetchVideos();
    fetchMonitors();
  }, [fetchVideos, fetchMonitors]);

  useEffect(() => {
    if (activeTab === 'sites') {
      void fetchMonitors();
    }
  }, [activeTab, fetchMonitors]);

  // Automatic Firestore cloud backup & restore (no Persistent Disk required on Render Free)
  const restoredForUidRef = useRef<string | null>(null);
  const saveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!authReady) return;
    if (!user) {
      restoredForUidRef.current = null;
      return;
    }

    let cancelled = false;
    const uid = user.uid;

    const runSync = async () => {
      // Always restore from Firestore FIRST so an empty restarted Render server never overwrites saved data.
      if (restoredForUidRef.current !== uid) {
        try {
          const result = await restoreServerBackupFromCloud(uid);
          if (cancelled) return;
          restoredForUidRef.current = uid;
          const r = result.restored;
          const totalRestored =
            r.sites + r.monitors + r.tunnels + r.localhostRooms + r.sqliteItems;
          if (result.found && totalRestored > 0) {
            void fetchMonitors();
            void loadSites(user);
            window.dispatchEvent(new Event('nordvard:cloud-restored'));
          }
        } catch {
          // Wait for next attempt rather than risking an empty overwrite
          return;
        }
      }

      if (cancelled) return;
      try {
        await saveServerBackupToCloud(uid);
      } catch {
        // non-fatal background sync
      }
    };

    void runSync();

    const interval = window.setInterval(() => {
      if (restoredForUidRef.current === uid) {
        void saveServerBackupToCloud(uid).catch(() => {});
      }
    }, 90_000);

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden' && restoredForUidRef.current === uid) {
        void saveServerBackupToCloud(uid).catch(() => {});
      }
    };

    const handleServerChanged = () => {
      if (restoredForUidRef.current !== uid) return;
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = window.setTimeout(() => {
        void saveServerBackupToCloud(uid).catch(() => {});
      }, 2500);
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('nordvard:server-changed', handleServerChanged);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('nordvard:server-changed', handleServerChanged);
    };
  }, [authReady, user, fetchMonitors, loadSites]);

  // Automatically enable 24/7 hosting for all sites by default (respecting explicit opt-outs)
  useEffect(() => {
    if (!user || sites.length === 0) return;
    let optOut = new Set<string>();
    try {
      const raw = window.localStorage.getItem('nordvard_247_optout_v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) optOut = new Set(parsed.filter((x) => typeof x === 'string'));
      }
    } catch {
      // ignore storage errors
    }

    const toSync = sites
      .filter((s) => !optOut.has(s.slug) && !monitorIdBySlug.has(s.slug))
      .map((s) => ({ slug: s.slug, title: s.title }));

    if (toSync.length === 0) return;

    let cancelled = false;
    fetch('/api/monitors/sync-sites', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sites: toSync, intervalMinutes: 5 }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data || !Array.isArray(data.monitors)) return;
        const nextSlugs = new Set<string>();
        const nextMap = new Map<string, string>();
        for (const m of data.monitors as Array<{ id: string; siteSlug?: string; enabled: boolean }>) {
          if (m.siteSlug) {
            nextMap.set(m.siteSlug, m.id);
            if (m.enabled) nextSlugs.add(m.siteSlug);
          }
        }
        setEnabled247Slugs(nextSlugs);
        setMonitorIdBySlug(nextMap);
      })
      .catch(() => {
        // non-fatal background sync
      });

    return () => {
      cancelled = true;
    };
  }, [user, sites, monitorIdBySlug]);

  const update247OptOut = (slug: string, optedOut: boolean) => {
    try {
      const raw = window.localStorage.getItem('nordvard_247_optout_v1');
      const arr: string[] = raw ? JSON.parse(raw) : [];
      const set = new Set(Array.isArray(arr) ? arr : []);
      if (optedOut) set.add(slug);
      else set.delete(slug);
      window.localStorage.setItem('nordvard_247_optout_v1', JSON.stringify([...set]));
    } catch {
      // ignore
    }
  };

  const handleToggleSite247 = async (site: HostedSite) => {
    const existingId = monitorIdBySlug.get(site.slug);
    setToggling247Slug(site.slug);
    try {
      if (existingId) {
        const res = await fetch(`/api/monitors/${existingId}`, { method: 'DELETE' });
        if (!res.ok) throw new Error('Kunde inte stänga av 24/7.');
        update247OptOut(site.slug, true);
        setEnabled247Slugs((prev) => {
          const next = new Set(prev);
          next.delete(site.slug);
          return next;
        });
        setMonitorIdBySlug((prev) => {
          const next = new Map(prev);
          next.delete(site.slug);
          return next;
        });
        showToast(`24/7 stängdes av för "${site.title}".`);
      } else {
        update247OptOut(site.slug, false);
        const res = await fetch('/api/monitors', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: site.title,
            siteSlug: site.slug,
            intervalMinutes: 5,
            keepAlive: true,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Kunde inte aktivera 24/7.');
        const newId = data.monitor?.id as string | undefined;
        setEnabled247Slugs((prev) => new Set(prev).add(site.slug));
        if (newId) {
          setMonitorIdBySlug((prev) => new Map(prev).set(site.slug, newId));
        }
        showToast(`24/7 aktiverades för "${site.title}".`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Kunde inte uppdatera 24/7.');
    } finally {
      setToggling247Slug(null);
    }
  };

  const handleSignIn = async (): Promise<User | null> => {
    try {
      // Keep signInWithPopup as the first action inside the click gesture so browsers allow the popup
      const cred = await signInWithPopup(auth, googleProvider);
      showToast(`Inloggad som ${cred.user.displayName || cred.user.email}`);
      return cred.user;
    } catch (err) {
      console.error('Google sign-in error:', err);
      const message = formatFirebaseAuthError(err);
      showToast(message);
      throw new Error(message);
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
    showToast('Du har loggats ut.');
  };

  const handleSiteSaved = (saved: HostedSite) => {
    setSites((prev) => {
      const idx = prev.findIndex((s) => s.slug === saved.slug);
      if (idx === -1) return [saved, ...prev];
      const next = [...prev];
      next[idx] = saved;
      return next;
    });
    setBuilderState({ open: false });
    setActiveTab('sites');
    void fetchMonitors();
    showToast(
      saved.ownerId
        ? `Publicerad permanent i molnet! Live på /s/${saved.slug}`
        : `Hostad direkt på servern! Live på /s/${saved.slug}`
    );
  };

  const handleDeleteSite = async (site: HostedSite) => {
    if (!user) {
      showToast('Logga in för att ta bort webbsidor.');
      return;
    }
    try {
      const monitorId = monitorIdBySlug.get(site.slug);
      const tasks: Promise<unknown>[] = [
        fetch(`/api/sites/${encodeURIComponent(site.slug)}`, { method: 'DELETE' }),
      ];
      if (site.ownerId && site.ownerId === user.uid) {
        tasks.push(deleteCloudSite(site.slug));
      }
      if (monitorId) {
        tasks.push(fetch(`/api/monitors/${monitorId}`, { method: 'DELETE' }));
      }
      const results = await Promise.allSettled(tasks);
      const serverRes = results[0].status === 'fulfilled' ? (results[0].value as Response) : null;
      const cloudOk = site.ownerId && site.ownerId === user.uid && results[1]?.status === 'fulfilled';
      if (!serverRes?.ok && !cloudOk) {
        throw new Error('Kunde inte ta bort webbsidan.');
      }

      if (monitorId) {
        setEnabled247Slugs((prev) => {
          const next = new Set(prev);
          next.delete(site.slug);
          return next;
        });
        setMonitorIdBySlug((prev) => {
          const next = new Map(prev);
          next.delete(site.slug);
          return next;
        });
      }

      setSites((prev) => prev.filter((s) => s.slug !== site.slug));
      showToast(`Webbsidan "${site.title}" togs bort.`);
    } catch {
      showToast('Kunde inte ta bort webbsidan.');
    }
  };

  const handleSyncSite = async (site: HostedSite) => {
    if (!site.githubRepo && !site.sourceUrl) return;
    setSyncingSlug(site.slug);
    try {
      let nextHtml = site.html;
      let nextTitle = site.title;
      let nextDescription = site.description;
      if (site.githubRepo) {
        const res = await fetch('/api/github/import', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            repoUrl: site.githubRepo,
            branch: site.githubBranch || undefined,
            filePath: site.githubPath || undefined,
            slug: site.slug,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Kunde inte synka från GitHub.');
        nextHtml = data.html;
        nextTitle = data.title || site.title;
        nextDescription = data.description || site.description;
        await updateCloudSite(site.slug, {
          title: nextTitle,
          description: nextDescription,
          html: nextHtml,
          githubBranch: data.branch || site.githubBranch || '',
          githubPath: data.selectedFile || site.githubPath || '',
        });
      } else if (site.sourceUrl) {
        const res = await fetch('/api/site/import-url', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: site.sourceUrl }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Kunde inte synka från webbsidan.');
        nextHtml = data.html;
        nextTitle = data.title || site.title;
        nextDescription = data.description || site.description;
        await updateCloudSite(site.slug, {
          title: nextTitle,
          description: nextDescription,
          html: nextHtml,
          sourceUrl: data.sourceUrl || site.sourceUrl,
        });
      }

      const nowIso = new Date().toISOString();
      setSites((prev) =>
        prev.map((item) =>
          item.slug === site.slug
            ? { ...item, title: nextTitle, description: nextDescription, html: nextHtml, updatedAt: nowIso }
            : item
        )
      );
      showToast(`Synkade "${site.title}" och uppdaterade /s/${site.slug}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Synkroniseringen misslyckades.');
    } finally {
      setSyncingSlug(null);
    }
  };

  const handleVideoSaved = (video: HostedVideo) => {
    setVideos((prev) => [video, ...prev.filter((v) => v.id !== video.id)]);
    showToast(`Videon "${video.title}" sparades i ditt bibliotek.`);
  };

  const handleVideoDeleted = async (id: string) => {
    const res = await fetch(`/api/videos/${id}`, { method: 'DELETE' });
    if (res.ok) {
      setVideos((prev) => prev.filter((v) => v.id !== id));
      showToast('Videon togs bort.');
    }
  };

  const handleEmbedInSite = (video: HostedVideo) => {
    setBuilderState({
      open: true,
      videoEmbed: video,
      site: null,
      template: null,
    });
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F8F9FA] text-[#111827]">
      <Header
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onCreateSite={() => setBuilderState({ open: true })}
      />

      <main className="flex-1">
        {activeTab === 'overview' && (
          <OverviewView
            sites={sites}
            videos={videos}
            templates={SITE_TEMPLATES}
            onNavigate={setActiveTab}
            onCreateSite={() => setBuilderState({ open: true })}
            onQuickAiBuild={(promptText) =>
              setBuilderState({ open: true, initialPrompt: promptText, initialMode: 'ai' })
            }
            onConnectUrl={() =>
              setBuilderState({ open: true, initialMode: 'url' })
            }
            onImportGithub={() =>
              setBuilderState({ open: true, initialMode: 'github' })
            }
            onPreviewSite={(site) =>
              setPreviewState({
                open: true,
                title: site.title,
                slug: site.slug,
                html: site.html,
                isLiveHosted: true,
                siteRef: site,
              })
            }
            onUseTemplate={(template) => setBuilderState({ open: true, template })}
            onOpenHostingSubTab={(subTab) => {
              setHostingSubTab(subTab);
              setActiveTab('tunnel');
            }}
            isSignedIn={Boolean(user)}
            onSignIn={handleSignIn}
          />
        )}

        {activeTab === 'sites' && (
          <SitesView
            sites={sites}
            isLoading={isLoadingSites}
            user={user}
            syncingSlug={syncingSlug}
            enabled247Slugs={enabled247Slugs}
            toggling247Slug={toggling247Slug}
            onToggle247={handleToggleSite247}
            onSignIn={handleSignIn}
            onSignOut={handleSignOut}
            onCreateSite={() => setBuilderState({ open: true })}
            onEditSite={(site) => setBuilderState({ open: true, site })}
            onConnectDomain={(site) => setDomainModalSite(site)}
            onSyncSite={handleSyncSite}
            onPreviewSite={(site) =>
              setPreviewState({
                open: true,
                title: site.title,
                slug: site.slug,
                html: site.html,
                isLiveHosted: true,
                siteRef: site,
              })
            }
            onDeleteSite={handleDeleteSite}
          />
        )}

        {activeTab === 'tunnel' && (
          <TunnelHostingView
            sites={sites}
            initialSubTab={hostingSubTab}
            onNotify={showToast}
            userId={user?.uid ?? null}
            isSignedIn={Boolean(user)}
            onSignIn={handleSignIn}
          />
        )}

        {activeTab === 'video' && (
          <VideoStudioView
            videos={videos}
            onVideoSaved={handleVideoSaved}
            onVideoDeleted={handleVideoDeleted}
            onEmbedInSite={handleEmbedInSite}
          />
        )}

        {activeTab === 'templates' && (
          <TemplatesView
            templates={SITE_TEMPLATES}
            onUseTemplate={(template) => setBuilderState({ open: true, template })}
            onPreviewTemplate={(template) =>
              setPreviewState({
                open: true,
                title: template.title,
                html: template.html,
                isLiveHosted: false,
              })
            }
          />
        )}
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="max-w-[1200px] mx-auto px-6 py-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-sm text-slate-500">
          <div className="font-display font-semibold text-slate-900">NordVärd</div>
          <div className="flex items-center gap-6">
            <button
              type="button"
              onClick={() => setActiveTab('overview')}
              className="hover:text-slate-900 cursor-pointer"
            >
              Översikt
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('sites')}
              className="hover:text-slate-900 cursor-pointer"
            >
              Mina sidor
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('tunnel')}
              className="hover:text-slate-900 cursor-pointer"
            >
              24/7 & VPN
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('video')}
              className="hover:text-slate-900 cursor-pointer"
            >
              Videostudio
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('templates')}
              className="hover:text-slate-900 cursor-pointer"
            >
              Mallar
            </button>
          </div>
          <div className="text-xs text-slate-500">
            © {new Date().getFullYear()} NordVärd · Gratis webbhotell
          </div>
        </div>
      </footer>

      {builderState.open && (
        <SiteBuilderModal
          initialSite={builderState.site}
          initialTemplate={builderState.template}
          initialVideoEmbed={builderState.videoEmbed}
          initialPrompt={builderState.initialPrompt}
          initialMode={builderState.initialMode}
          user={user}
          onSignIn={handleSignIn}
          videos={videos}
          onClose={() => setBuilderState({ open: false })}
          onSaved={handleSiteSaved}
        />
      )}

      {previewState?.open && (
        <SitePreviewModal
          title={previewState.title}
          slug={previewState.slug}
          html={previewState.html}
          isLiveHosted={previewState.isLiveHosted}
          onClose={() => setPreviewState(null)}
          onEdit={
            previewState.siteRef &&
            user &&
            previewState.siteRef.ownerId === user.uid
              ? () => {
                  const target = previewState.siteRef;
                  setPreviewState(null);
                  setBuilderState({ open: true, site: target });
                }
              : undefined
          }
        />
      )}

      {domainModalSite && (
        <DomainConnectModal
          site={domainModalSite}
          onClose={() => setDomainModalSite(null)}
          onUpdated={(updated) => {
            setDomainModalSite(updated);
            setSites((prev) =>
              prev.map((item) => (item.slug === updated.slug ? updated : item))
            );
          }}
        />
      )}

      {toast && (
        <div
          role="status"
          className="fixed bottom-5 right-5 z-50 px-4 py-2.5 bg-slate-900 text-white text-sm rounded-lg shadow-lg"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
