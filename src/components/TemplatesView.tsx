import { ArrowRight } from 'lucide-react';
import type { SiteTemplate } from '../types';

interface TemplatesViewProps {
  templates: SiteTemplate[];
  onUseTemplate: (template: SiteTemplate) => void;
  onPreviewTemplate: (template: SiteTemplate) => void;
}

export function TemplatesView({
  templates,
  onUseTemplate,
  onPreviewTemplate,
}: TemplatesViewProps) {
  return (
    <div className="max-w-[1200px] mx-auto px-6 py-10 pb-24">
      <div className="max-w-2xl mb-10">
        <h1 className="font-display text-3xl font-bold tracking-tight text-slate-900">
          Nordiska startmallar
        </h1>
        <p className="mt-2 text-[15px] text-slate-600">
          Varje mall är en komplett, responsiv HTML-sida som du kan redigera i detalj och
          publicera gratis med egen länk.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
        {templates.map((tpl) => (
          <article
            key={tpl.id}
            className="group bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col"
          >
            <div className="aspect-[16/10] bg-slate-100 overflow-hidden border-b border-slate-200">
              <img
                src={tpl.thumbnailUrl}
                alt={tpl.title}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-300"
              />
            </div>
            <div className="p-6 flex-1 flex flex-col">
              <div className="text-xs text-slate-500">
                {tpl.category} · Responsiv HTML & CSS
              </div>
              <h2 className="mt-2 font-display text-xl font-semibold text-slate-900">
                {tpl.title}
              </h2>
              <p className="mt-2 text-sm text-slate-600 flex-1">{tpl.description}</p>
              <div className="mt-6 pt-4 border-t border-slate-100 flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => onUseTemplate(tpl)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer whitespace-nowrap"
                >
                  Använd mall
                  <ArrowRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onPreviewTemplate(tpl)}
                  className="px-4 py-2 text-sm font-medium text-slate-700 hover:text-slate-900 hover:bg-slate-100 rounded-md cursor-pointer whitespace-nowrap"
                >
                  Förhandsgranska
                </button>
              </div>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
