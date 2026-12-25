import { useState } from 'react';
import { Activity, ArrowRight, ArrowUpRight, Film, Globe, LayoutTemplate, Shield, Wand2 } from 'lucide-react';
import type { HostedSite, HostedVideo, NavTab, SiteTemplate } from '../types';
import type { HostingSubTab } from './TunnelHostingView';
import { HERO_IMAGE } from '../data/templates';

interface OverviewViewProps {
  sites: HostedSite[];
  videos: HostedVideo[];
  templates: SiteTemplate[];
  onNavigate: (tab: NavTab) => void;
  onCreateSite: () => void;
  onQuickAiBuild: (prompt: string) => void;
  onConnectUrl: () => void;
  onImportGithub: () => void;
  onPreviewSite: (site: HostedSite) => void;
  onUseTemplate: (template: SiteTemplate) => void;
  onOpenHostingSubTab: (subTab: HostingSubTab) => void;
  isSignedIn: boolean;
  onSignIn: () => Promise<unknown>;
}

export function OverviewView({
  sites,
  videos,
  templates,
  onNavigate,
  onCreateSite,
  onQuickAiBuild,
  onConnectUrl,
  onImportGithub,
  onPreviewSite,
  onUseTemplate,
  onOpenHostingSubTab,
  isSignedIn,
  onSignIn,
}: OverviewViewProps) {
  const [quickPrompt, setQuickPrompt] = useState('');
  const totalViews = sites.reduce((sum, s) => sum + (s.views || 0), 0);

  const handleQuickSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = quickPrompt.trim();
    if (!trimmed) {
      onCreateSite();
      return;
    }
    onQuickAiBuild(trimmed);
  };

  return (
    <div className="space-y-20 pb-24">
      {/* Hero Split */}
      <section className="max-w-[1200px] mx-auto px-6 pt-12 lg:pt-16">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-stretch">
          <div className="lg:col-span-6 flex flex-col justify-center">
            <h1 className="font-display text-[clamp(2.25rem,4vw,3.4rem)] font-bold tracking-[-0.03em] leading-[1.08] text-slate-900">
              Skapa med AI, publicera gratis och hosta permanent.
            </h1>
            <p className="mt-5 text-[16px] leading-relaxed text-slate-600 max-w-[520px]">
              Beskriv webbsidan du vill ha så bygger AI den direkt. Publicera den gratis i molnet
              med egen länk under <span className="font-mono text-sm text-slate-800">/s/ditt-namn</span>{' '}
              — eller importera filer från GitHub.
            </p>

            {/* Direct AI website creator input on landing page */}
            <form
              onSubmit={handleQuickSubmit}
              className="mt-7 bg-white border border-slate-300 focus-within:border-[#1D4ED8] rounded-xl p-2 flex flex-col sm:flex-row gap-2 max-w-[540px]"
            >
              <input
                type="text"
                value={quickPrompt}
                onChange={(e) => setQuickPrompt(e.target.value)}
                placeholder="Beskriv din webbsida, t.ex. ett bageri i Malmö..."
                className="flex-1 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 bg-transparent focus:outline-none min-w-0"
              />
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Wand2 className="w-4 h-4" />
                Bygg med AI
              </button>
            </form>

            <div className="mt-5 flex flex-wrap items-center gap-5 text-sm">
              <button
                type="button"
                onClick={onConnectUrl}
                className="font-medium text-slate-800 hover:text-[#1D4ED8] inline-flex items-center gap-1 cursor-pointer"
              >
                Koppla webbsida
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onImportGithub}
                className="font-medium text-slate-700 hover:text-slate-900 inline-flex items-center gap-1 cursor-pointer"
              >
                Importera från GitHub
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onOpenHostingSubTab('always-on')}
                className="font-medium text-slate-700 hover:text-slate-900 inline-flex items-center gap-1 cursor-pointer"
              >
                24/7 & Tunnelhotell
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onOpenHostingSubTab('vpn')}
                className="font-medium text-[#1D4ED8] hover:text-[#1E40AF] inline-flex items-center gap-1 cursor-pointer"
              >
                Website VPN
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="lg:col-span-6">
            <div className="relative w-full h-full min-h-[280px] lg:min-h-[380px] rounded-xl overflow-hidden bg-slate-200 border border-slate-200">
              <img
                src={HERO_IMAGE}
                alt="Minimalistisk nordisk arbetsplats med skärm för webbdesign och videoredigering i dagsljus"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </div>
          </div>
        </div>

        {/* Full-width summary metrics strip below hero */}
        <div className="mt-12 grid grid-cols-2 lg:grid-cols-4 gap-8 py-6 border-y border-slate-200">
          <div>
            <div className="font-display text-2xl font-bold text-slate-900 tabular-nums">
              {sites.length}
            </div>
            <div className="mt-1 text-sm text-slate-600">Aktiva gratis webbsidor</div>
          </div>
          <div>
            <div className="font-display text-2xl font-bold text-slate-900 tabular-nums">
              {totalViews.toLocaleString('sv-SE')}
            </div>
            <div className="mt-1 text-sm text-slate-600">Sidvisningar totalt</div>
          </div>
          <div>
            <div className="font-display text-2xl font-bold text-slate-900 tabular-nums">
              {videos.length}
            </div>
            <div className="mt-1 text-sm text-slate-600">Sparade videor</div>
          </div>
          <div>
            <div className="font-display text-2xl font-bold text-slate-900 tabular-nums">
              0 kr
            </div>
            <div className="mt-1 text-sm text-slate-600">Kostnad för webbhotell</div>
          </div>
        </div>
      </section>

      {/* Capabilities Asymmetric Bento */}
      <section className="max-w-[1200px] mx-auto px-6">
        <div className="max-w-xl mb-10">
          <h2 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
            Allt som behövs för att synas på webben
          </h2>
          <p className="mt-2.5 text-slate-600 text-[15px]">
            Bygg själv i kod, låt AI ta fram ett första utkast eller starta från en färdig nordisk
            mall. Varje sida får en delbar adress omedelbart.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-7 flex flex-col justify-between">
            <div>
              <Globe className="w-5 h-5 text-[#1D4ED8] mb-5" />
              <h3 className="font-display text-xl font-semibold text-slate-900">
                01. Gratis webbhotell med egen länk direkt
              </h3>
              <p className="mt-2.5 text-[15px] text-slate-600 max-w-xl leading-relaxed">
                Ladda upp en HTML-fil, klistra in din egen kod eller generera en hel webbsida på
                svenska med AI. Sidan publiceras omedelbart på en egen adress under{' '}
                <span className="font-mono text-sm text-slate-800">/s/ditt-namn</span> och visas i
                en isolerad, säker sandlådemiljö.
              </p>
            </div>
            <div className="mt-7 pt-5 border-t border-slate-100 flex items-center justify-between gap-4">
              <span className="text-xs text-slate-500">
                Obegränsade redigeringar · Mobilanpassad förhandsgranskning
              </span>
              <button
                type="button"
                onClick={() => onNavigate('sites')}
                className="text-sm font-medium text-[#1D4ED8] hover:text-[#1E40AF] inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Visa sidor
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-7 flex flex-col justify-between">
            <div>
              <Film className="w-5 h-5 text-[#1D4ED8] mb-5" />
              <h3 className="font-display text-xl font-semibold text-slate-900">
                02. AI-videostudio
              </h3>
              <p className="mt-2.5 text-[15px] text-slate-600 leading-relaxed">
                Beskriv din idé på svenska. AI skapar filmplan, scener, texter och rörelse — som
                spelas in och laddas ner som färdig videofil direkt i webbläsaren och kan bäddas in
                på dina sidor.
              </p>
            </div>
            <div className="mt-7 pt-5 border-t border-slate-100">
              <button
                type="button"
                onClick={() => onNavigate('video')}
                className="text-sm font-medium text-[#1D4ED8] hover:text-[#1E40AF] inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
              >
                Skapa video
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mt-6">
          <div className="bg-white border border-slate-200 rounded-xl p-7 flex flex-col justify-between">
            <div>
              <Activity className="w-5 h-5 text-[#1D4ED8] mb-5" />
              <h3 className="font-display text-xl font-semibold text-slate-900">
                03. 24/7 Webbhotell & Tunnelhotell
              </h3>
              <p className="mt-2.5 text-[15px] text-slate-600 leading-relaxed">
                Övervaka dina sidor automatiskt dygnet runt med keep-alive mot vilande servrar, och
                vidarebefordra publika webbtjänster via egna{' '}
                <span className="font-mono text-sm text-slate-800">/t/namn</span>-tunnlar med
                valfri åtkomstnyckel.
              </p>
            </div>
            <div className="mt-6 pt-5 border-t border-slate-100 flex items-center gap-5">
              <button
                type="button"
                onClick={() => onOpenHostingSubTab('always-on')}
                className="text-sm font-medium text-[#1D4ED8] hover:text-[#1E40AF] inline-flex items-center gap-1 cursor-pointer"
              >
                24/7-övervakning
                <ArrowRight className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => onOpenHostingSubTab('tunnels')}
                className="text-sm font-medium text-slate-700 hover:text-slate-900 inline-flex items-center gap-1 cursor-pointer"
              >
                Tunnelhotell
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-7 flex flex-col justify-between">
            <div>
              <Shield className="w-5 h-5 text-[#1D4ED8] mb-5" />
              <h3 className="font-display text-xl font-semibold text-slate-900">
                04. Website VPN (Privat serverproxy)
              </h3>
              <p className="mt-2.5 text-[15px] text-slate-600 leading-relaxed">
                Öppna publika webbsidor privat genom NordVärds server. Din IP-adress döljs,
                spårningscookies rensas och Referer-headers tas bort i en isolerad sandlådemiljö.
              </p>
            </div>
            <div className="mt-6 pt-5 border-t border-slate-100">
              <button
                type="button"
                onClick={() => onOpenHostingSubTab('vpn')}
                className="text-sm font-medium text-[#1D4ED8] hover:text-[#1E40AF] inline-flex items-center gap-1 cursor-pointer"
              >
                Öppna Website VPN
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Live Hosted Sites Preview */}
      <section className="max-w-[1200px] mx-auto px-6">
        <div className="flex flex-wrap items-end justify-between gap-4 mb-8">
          <div>
            <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
              {isSignedIn ? 'Dina senast publicerade webbsidor' : 'Dina webbsidor'}
            </h2>
            <p className="mt-1.5 text-sm text-slate-600">
              {isSignedIn
                ? 'Varje kort nedan är en riktig sida som hostas direkt av NordVärd.'
                : 'Logga in med Google för att se, hantera och ta bort dina webbsidor.'}
            </p>
          </div>
          {isSignedIn && (
            <button
              type="button"
              onClick={() => onNavigate('sites')}
              className="text-sm font-medium text-slate-800 hover:text-[#1D4ED8] inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
            >
              Alla {sites.length} sidor
              <ArrowRight className="w-4 h-4" />
            </button>
          )}
        </div>

        {!isSignedIn ? (
          <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-4">
            <h3 className="font-display text-lg font-semibold text-slate-900">
              Logga in för att se dina hostade webbplatser
            </h3>
            <p className="text-sm text-slate-600 max-w-md mx-auto">
              Dina webbplatser visas bara när du är inloggad så att ingen annan kan se eller ta
              bort dina sidor.
            </p>
            <button
              type="button"
              onClick={() => void onSignIn().catch(() => {})}
              className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer"
            >
              Logga in med Google
            </button>
          </div>
        ) : sites.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
            <h3 className="font-display text-lg font-semibold text-slate-900">
              Du har inga webbsidor ännu
            </h3>
            <button
              type="button"
              onClick={onCreateSite}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer"
            >
              Skapa din första sida
            </button>
          </div>
        ) : (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {sites.slice(0, 3).map((site) => (
            <article
              key={site.slug}
              className="group bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col"
            >
              <button
                type="button"
                onClick={() => onPreviewSite(site)}
                className="block w-full aspect-[4/3] bg-slate-100 overflow-hidden text-left cursor-pointer border-b border-slate-200"
              >
                {site.thumbnailUrl ? (
                  <img
                    src={site.thumbnailUrl}
                    alt={site.title}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-300"
                  />
                ) : (
                  <div className="w-full h-full p-5 flex flex-col justify-between bg-gradient-to-br from-slate-50 to-slate-100">
                    <span className="font-mono text-xs text-slate-500">/s/{site.slug}</span>
                    <span className="font-display text-xl font-semibold text-slate-800 line-clamp-2">
                      {site.title}
                    </span>
                  </div>
                )}
              </button>
              <div className="p-5 flex-1 flex flex-col">
                <div className="text-xs text-slate-500 flex items-center gap-2">
                  <span>{site.category}</span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{site.views} visningar</span>
                </div>
                <h3 className="mt-2 font-display text-lg font-semibold text-slate-900">
                  {site.title}
                </h3>
                <p className="mt-1.5 text-sm text-slate-600 line-clamp-2 flex-1">
                  {site.description || 'Publicerad gratis med NordVärd.'}
                </p>
                <div className="mt-4 pt-4 border-t border-slate-100 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onPreviewSite(site)}
                    className="text-sm font-medium text-slate-900 hover:text-[#1D4ED8] cursor-pointer whitespace-nowrap"
                  >
                    Förhandsgranska
                  </button>
                  <a
                    href={`/s/${site.slug}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs font-mono text-slate-500 hover:text-slate-900 inline-flex items-center gap-1 truncate"
                  >
                    /s/{site.slug}
                    <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
                  </a>
                </div>
              </div>
            </article>
          ))}
        </div>
        )}
      </section>

      {/* Starter Templates Row */}
      <section className="max-w-[1200px] mx-auto px-6">
        <div className="flex flex-wrap items-end justify-between gap-4 mb-8">
          <div>
            <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
              Kom igång snabbt med en mall
            </h2>
            <p className="mt-1.5 text-sm text-slate-600">
              Välj en färdig layout, anpassa texten och publicera gratis på under en minut.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('templates')}
            className="text-sm font-medium text-slate-800 hover:text-[#1D4ED8] inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <LayoutTemplate className="w-4 h-4" />
            Alla mallar
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          {templates.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              onClick={() => onUseTemplate(tpl)}
              className="group text-left bg-white border border-slate-200 hover:border-slate-300 rounded-xl overflow-hidden flex flex-col cursor-pointer"
            >
              <div className="aspect-[4/3] bg-slate-100 overflow-hidden border-b border-slate-100">
                <img
                  src={tpl.thumbnailUrl}
                  alt={tpl.title}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                />
              </div>
              <div className="p-4">
                <div className="text-xs text-slate-500">{tpl.category}</div>
                <div className="mt-1 font-display text-[15px] font-semibold text-slate-900">
                  {tpl.title}
                </div>
              </div>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
