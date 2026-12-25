import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { getSiteBySlug, incrementSiteViews } from '../lib/sitesStore';
import type { HostedSite } from '../types';

interface PublicSiteViewerProps {
  slug: string;
}

export function PublicSiteViewer({ slug }: PublicSiteViewerProps) {
  const [site, setSite] = useState<HostedSite | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);

  useEffect(() => {
    let active = true;
    const isPreview = new URLSearchParams(window.location.search).get('preview') === '1';

    (async () => {
      try {
        const docSite = await getSiteBySlug(slug);
        if (!active) return;
        if (!docSite) {
          setNotFound(true);
          return;
        }
        setSite(docSite);
        document.title = docSite.title;
        if (!isPreview) {
          incrementSiteViews(slug);
        }
      } catch {
        if (active) setNotFound(true);
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [slug]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F8F9FA] text-slate-600">
        <div className="flex items-center gap-2.5 text-sm">
          <Loader2 className="w-4 h-4 animate-spin text-[#1D4ED8]" />
          Laddar webbsidan...
        </div>
      </div>
    );
  }

  if (notFound || !site) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F8F9FA] p-6 text-center">
        <div className="max-w-md space-y-4">
          <h1 className="font-display text-2xl font-bold text-slate-900">
            Webbsidan hittades inte
          </h1>
          <p className="text-sm text-slate-600">
            Adressen <span className="font-mono text-slate-800">/s/{slug}</span> är ledig eller har
            tagits bort.
          </p>
          <a
            href="/"
            className="inline-block px-4 py-2 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md"
          >
            Tillbaka till NordVärd
          </a>
        </div>
      </div>
    );
  }

  return (
    <iframe
      title={site.title}
      srcDoc={site.html}
      sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      className="fixed inset-0 w-screen h-screen border-0 bg-white"
    />
  );
}
