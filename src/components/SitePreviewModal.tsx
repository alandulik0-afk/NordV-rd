import { useState } from 'react';
import { ArrowUpRight, Check, Copy, Monitor, Smartphone, X } from 'lucide-react';

interface SitePreviewModalProps {
  title: string;
  slug?: string;
  html: string;
  isLiveHosted: boolean;
  onClose: () => void;
  onEdit?: () => void;
}

export function SitePreviewModal({
  title,
  slug,
  html,
  isLiveHosted,
  onClose,
  onEdit,
}: SitePreviewModalProps) {
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [copied, setCopied] = useState(false);

  const liveUrl = slug ? `/s/${slug}` : undefined;

  const handleCopy = async () => {
    if (!slug) return;
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/s/${slug}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Förhandsgranskning av ${title}`}
    >
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-[1160px] h-[90vh] flex flex-col overflow-hidden shadow-xl">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 className="font-display text-base font-semibold text-slate-900 truncate">
              {title}
            </h2>
            {isLiveHosted && slug && (
              <div className="font-mono text-xs text-slate-500 truncate">/s/{slug}</div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="hidden sm:inline-flex items-center gap-1 p-1 bg-slate-100 rounded-md">
              <button
                type="button"
                onClick={() => setViewport('desktop')}
                className={`p-1.5 rounded cursor-pointer ${
                  viewport === 'desktop'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
                title="Datorvy"
              >
                <Monitor className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setViewport('mobile')}
                className={`p-1.5 rounded cursor-pointer ${
                  viewport === 'mobile'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
                title="Mobilvy"
              >
                <Smartphone className="w-4 h-4" />
              </button>
            </div>

            {isLiveHosted && slug && (
              <>
                <button
                  type="button"
                  onClick={handleCopy}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer whitespace-nowrap"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Kopierad' : 'Kopiera länk'}
                </button>
                <a
                  href={liveUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md whitespace-nowrap"
                >
                  Öppna sida
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </a>
              </>
            )}

            {onEdit && (
              <button
                type="button"
                onClick={onEdit}
                className="px-3 py-1.5 text-xs font-medium text-slate-800 border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer whitespace-nowrap"
              >
                Redigera
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md cursor-pointer"
              aria-label="Stäng förhandsgranskning"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 bg-slate-100 p-4 flex items-center justify-center overflow-auto">
          <div
            className={`bg-white border border-slate-200 rounded-lg overflow-hidden h-full transition-all duration-200 ${
              viewport === 'mobile' ? 'w-[390px] max-w-full' : 'w-full'
            }`}
          >
            <iframe
              title={`Förhandsgranskning: ${title}`}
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
  );
}
