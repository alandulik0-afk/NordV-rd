import { useState } from 'react';
import {
  ArrowUpRight,
  Check,
  Copy,
  Globe,
  Loader2,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { updateCloudSite } from '../lib/sitesStore';
import type { HostedSite } from '../types';

interface DomainConnectModalProps {
  site: HostedSite;
  onClose: () => void;
  onUpdated: (site: HostedSite) => void;
}

interface VerifyResult {
  domain: string;
  verified: boolean;
  txtOk: boolean;
  cnameOk: boolean;
  expectedHost: string;
  foundCnames: string[];
  foundA: string[];
  foundTxt: string[];
  checkedAt: string;
}

function generateVerifyToken(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function normalizeDomain(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '')
    .replace(/\.$/, '');
}

const DOMAIN_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function DomainConnectModal({ site, onClose, onUpdated }: DomainConnectModalProps) {
  const [domainInput, setDomainInput] = useState(site.customDomain || '');
  const [verifyToken, setVerifyToken] = useState(
    () => site.domainVerifyToken || generateVerifyToken()
  );
  const [isSaving, setIsSaving] = useState(false);
  const [isChecking, setIsChecking] = useState(false);
  const [isRemoving, setIsRemoving] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [verifyResult, setVerifyResult] = useState<VerifyResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const hostedUrl = `${window.location.origin}/s/${site.slug}`;
  const expectedHost = window.location.hostname;
  const savedDomain = site.customDomain || '';
  const activeDomain = savedDomain || normalizeDomain(domainInput);

  const handleCopy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 2000);
    } catch {
      setCopiedKey(null);
    }
  };

  const handleSaveDomain = async () => {
    const clean = normalizeDomain(domainInput);
    if (!DOMAIN_RE.test(clean)) {
      setError('Ange en giltig domän, t.ex. minsida.se eller www.minsida.se.');
      return;
    }
    setError(null);
    setNotice(null);
    setVerifyResult(null);
    setIsSaving(true);
    try {
      const nextToken =
        site.customDomain === clean && site.domainVerifyToken
          ? site.domainVerifyToken
          : generateVerifyToken();
      await updateCloudSite(site.slug, {
        customDomain: clean,
        domainVerifyToken: nextToken,
        domainVerified: false,
      });
      setVerifyToken(nextToken);
      const updated: HostedSite = {
        ...site,
        customDomain: clean,
        domainVerifyToken: nextToken,
        domainVerified: false,
        updatedAt: new Date().toISOString(),
      };
      onUpdated(updated);
      setNotice(
        `Domänen ${clean} sparades och kopplades till /s/${site.slug}. Lägg in DNS-posterna nedan och klicka på Kontrollera DNS.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunde inte spara domänen.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleVerifyDns = async () => {
    const targetDomain = savedDomain || normalizeDomain(domainInput);
    if (!DOMAIN_RE.test(targetDomain)) {
      setError('Spara en giltig domän först innan du kontrollerar DNS.');
      return;
    }
    setError(null);
    setNotice(null);
    setIsChecking(true);
    try {
      const res = await fetch('/api/domains/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domain: targetDomain,
          verifyToken,
          expectedHost,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Kunde inte kontrollera DNS.');
      }
      setVerifyResult(data as VerifyResult);
      if (data.verified) {
        await updateCloudSite(site.slug, {
          customDomain: targetDomain,
          domainVerifyToken: verifyToken,
          domainVerified: true,
        });
        onUpdated({
          ...site,
          customDomain: targetDomain,
          domainVerifyToken: verifyToken,
          domainVerified: true,
          updatedAt: new Date().toISOString(),
        });
        setNotice(`Ägarskapet för ${targetDomain} verifierades via DNS.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'DNS-kontrollen misslyckades.');
    } finally {
      setIsChecking(false);
    }
  };

  const handleRemoveDomain = async () => {
    setError(null);
    setNotice(null);
    setVerifyResult(null);
    setIsRemoving(true);
    try {
      await updateCloudSite(site.slug, {
        customDomain: '',
        domainVerified: false,
      });
      setDomainInput('');
      onUpdated({
        ...site,
        customDomain: undefined,
        domainVerified: false,
        updatedAt: new Date().toISOString(),
      });
      setNotice('Domänkopplingen togs bort. Sidan fortsätter att hostas gratis på sin NordVärd-länk.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunde inte ta bort domänen.');
    } finally {
      setIsRemoving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Koppla domän till hostad webbsida"
    >
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-2xl overflow-hidden shadow-xl max-h-[92vh] flex flex-col">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <Globe className="w-4 h-4 text-[#1D4ED8] shrink-0" />
            <h2 className="font-display text-base font-semibold text-slate-900 truncate">
              Koppla domän till {site.title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md cursor-pointer"
            aria-label="Stäng"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-6">
          {(error || notice) && (
            <div
              className={`px-4 py-2.5 text-xs font-medium rounded-lg border ${
                error
                  ? 'bg-red-50 text-red-800 border-red-200'
                  : 'bg-blue-50 text-blue-900 border-blue-200'
              }`}
            >
              {error || notice}
            </div>
          )}

          {/* Hosted NordVärd URL */}
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg">
            <div className="text-xs font-medium text-slate-600 mb-1.5">
              Aktiv NordVärd-adress (hostas gratis nu)
            </div>
            <div className="flex items-center justify-between gap-3">
              <a
                href={`/s/${site.slug}`}
                target="_blank"
                rel="noopener noreferrer"
                className="font-mono text-xs sm:text-sm text-[#1D4ED8] hover:underline truncate inline-flex items-center gap-1"
              >
                {hostedUrl}
                <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
              </a>
              <button
                type="button"
                onClick={() => handleCopy('hosted', hostedUrl)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded-md cursor-pointer shrink-0"
              >
                {copiedKey === 'hosted' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-700" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                Kopiera
              </button>
            </div>
          </div>

          {/* Custom domain form */}
          <div className="space-y-2.5">
            <label className="block text-sm font-medium text-slate-900">
              Egen domänadress
            </label>
            <p className="text-xs text-slate-600 leading-relaxed">
              Koppla ditt eget domännamn till den här NordVärd-sidan. När du har sparat domänen
              visas DNS-posterna du lägger in hos din domänleverantör (t.ex. Loopia, One.com eller
              Cloudflare).
            </p>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={domainInput}
                onChange={(e) => setDomainInput(e.target.value)}
                placeholder="www.minsida.se"
                className="flex-1 px-3.5 py-2.5 text-sm font-mono bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 placeholder:font-sans focus:outline-none focus:border-[#1D4ED8]"
              />
              <button
                type="button"
                onClick={handleSaveDomain}
                disabled={isSaving}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-sm font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer disabled:opacity-60 whitespace-nowrap"
              >
                {isSaving ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Globe className="w-4 h-4" />
                )}
                {savedDomain ? 'Uppdatera domän' : 'Koppla domän'}
              </button>
            </div>
            {savedDomain && (
              <div className="flex items-center justify-between pt-1 text-xs">
                <span className="text-slate-700">
                  Status:{' '}
                  <strong className={site.domainVerified ? 'text-emerald-700' : 'text-amber-700'}>
                    {site.domainVerified
                      ? 'Verifierad via DNS'
                      : 'Väntar på DNS-verifiering'}
                  </strong>
                </span>
                <button
                  type="button"
                  onClick={handleRemoveDomain}
                  disabled={isRemoving}
                  className="inline-flex items-center gap-1 text-slate-500 hover:text-red-600 cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Koppla bort
                </button>
              </div>
            )}
          </div>

          {/* DNS setup instructions */}
          {DOMAIN_RE.test(activeDomain) && (
            <div className="space-y-3 pt-4 border-t border-slate-200">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-sm font-medium text-slate-900">
                  DNS-poster för {activeDomain}
                </h3>
                <button
                  type="button"
                  onClick={handleVerifyDns}
                  disabled={isChecking}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-md cursor-pointer disabled:opacity-60 whitespace-nowrap"
                >
                  {isChecking ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" />
                  )}
                  Kontrollera DNS nu
                </button>
              </div>

              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-medium">
                        <th className="py-2.5 px-3">Typ</th>
                        <th className="py-2.5 px-3">Namn / Host</th>
                        <th className="py-2.5 px-3">Värde</th>
                        <th className="py-2.5 px-3 text-right">Kopiera</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-mono text-[11px] text-slate-800">
                      <tr>
                        <td className="py-3 px-3 font-semibold text-slate-900">TXT</td>
                        <td className="py-3 px-3 whitespace-nowrap">_nordvard.{activeDomain}</td>
                        <td className="py-3 px-3 break-all">nordvard-verify={verifyToken}</td>
                        <td className="py-3 px-3 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              handleCopy('txt', `nordvard-verify=${verifyToken}`)
                            }
                            className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded cursor-pointer"
                            title="Kopiera TXT-värde"
                          >
                            {copiedKey === 'txt' ? (
                              <Check className="w-3.5 h-3.5 text-emerald-700" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </td>
                      </tr>
                      <tr>
                        <td className="py-3 px-3 font-semibold text-slate-900">CNAME</td>
                        <td className="py-3 px-3 whitespace-nowrap">{activeDomain}</td>
                        <td className="py-3 px-3 break-all">{expectedHost}</td>
                        <td className="py-3 px-3 text-right">
                          <button
                            type="button"
                            onClick={() => handleCopy('cname', expectedHost)}
                            className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded cursor-pointer"
                            title="Kopiera CNAME-mål"
                          >
                            {copiedKey === 'cname' ? (
                              <Check className="w-3.5 h-3.5 text-emerald-700" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>

              {verifyResult && (
                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 space-y-1.5">
                  <div className="font-medium text-slate-900">Senaste DNS-kontroll</div>
                  <div>
                    Ägarskap (TXT):{' '}
                    <span className={verifyResult.txtOk ? 'text-emerald-700 font-medium' : 'text-amber-700'}>
                      {verifyResult.txtOk ? 'Hittades och matchade' : 'Hittades inte än'}
                    </span>
                  </div>
                  <div>
                    Pekning (CNAME):{' '}
                    <span className={verifyResult.cnameOk ? 'text-emerald-700 font-medium' : 'text-slate-600'}>
                      {verifyResult.cnameOk
                        ? `Pekar mot ${verifyResult.expectedHost}`
                        : verifyResult.foundCnames.length > 0
                        ? `Pekar just nu mot ${verifyResult.foundCnames.join(', ')}`
                        : 'Ingen CNAME-post hittades ännu'}
                    </span>
                  </div>
                  {verifyResult.foundA.length > 0 && (
                    <div className="text-slate-500">
                      Hittade A-poster: <span className="font-mono">{verifyResult.foundA.join(', ')}</span>
                    </div>
                  )}
                </div>
              )}

              <p className="text-xs text-slate-500 leading-relaxed">
                Obs: DNS-ändringar kan ta från några minuter upp till ett dygn att slå igenom.
                Din NordVärd-sida på <span className="font-mono text-slate-700">/s/{site.slug}</span>{' '}
                är alltid live direkt, och när DNS är pekad slutförs SSL-kopplingen i
                hostingplattformens domäninställningar.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
