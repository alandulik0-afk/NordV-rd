import { useCallback, useEffect, useState } from 'react';
import { Check, Copy, Download, Plus, Terminal, Trash2 } from 'lucide-react';
import type { SqliteItem } from '../types';

interface ServiceStartCommandsProps {
  port: string;
  onNotify: (message: string) => void;
}

const NAMESPACE = 'start-commands';

const PRESETS = [
  { name: 'NordVärd (Node.js)', cmd: 'npm start' },
  { name: 'PM2 24/7', cmd: 'pm2 start ecosystem.config.cjs && pm2 save' },
  { name: 'systemd Autostart', cmd: 'sudo systemctl enable --now nordvard' },
  { name: 'Cloudflare Tunnel', cmd: 'cloudflared tunnel --no-autoupdate run --token <DIN_TOKEN>' },
];

export function ServiceStartCommands({ port, onNotify }: ServiceStartCommandsProps) {
  const [commands, setCommands] = useState<SqliteItem[]>([]);
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const safePort = /^\d{1,5}$/.test(port.trim()) ? port.trim() : '3000';

  const loadCommands = useCallback(async () => {
    try {
      const res = await fetch(`/api/sqlite/items?namespace=${encodeURIComponent(NAMESPACE)}`);
      if (!res.ok) return;
      const data = await res.json();
      setCommands(Array.isArray(data.items) ? data.items : []);
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    void loadCommands();
  }, [loadCommands]);

  const makeSafeKey = (label: string): string => {
    const slug = label
      .toLowerCase()
      .trim()
      .replace(/å/g, 'a')
      .replace(/ä/g, 'a')
      .replace(/ö/g, 'o')
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
    return slug || `cmd-${Date.now()}`;
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCmd = command.trim();
    if (!cleanCmd) {
      setError('Skriv in ett startkommando först.');
      return;
    }
    const cleanLabel = name.trim() || 'Min tjänst';
    setError(null);
    setSaving(true);
    try {
      const key = makeSafeKey(cleanLabel);
      const res = await fetch('/api/sqlite/items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          namespace: NAMESPACE,
          key,
          value: JSON.stringify({ name: cleanLabel, command: cleanCmd, port: safePort }),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Kunde inte spara kommandot.');
      setName('');
      setCommand('');
      onNotify(`Sparade startkommandot "${cleanLabel}" i SQLite.`);
      await loadCommands();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Kunde inte spara.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (key: string) => {
    try {
      const res = await fetch(
        `/api/sqlite/items/${encodeURIComponent(key)}?namespace=${encodeURIComponent(NAMESPACE)}`,
        { method: 'DELETE' }
      );
      if (res.ok) {
        onNotify('Startkommandot togs bort.');
        await loadCommands();
      }
    } catch {
      setError('Kunde inte ta bort kommandot.');
    }
  };

  const copyText = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      onNotify('Startkommando kopierat.');
      window.setTimeout(() => setCopiedId((c) => (c === id ? null : c)), 1800);
    } catch {
      onNotify('Kunde inte kopiera automatiskt.');
    }
  };

  const downloadFile = (filename: string, content: string, type = 'text/plain;charset=utf-8') => {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const downloadAsScript = (label: string, cmd: string, kind: 'sh' | 'bat' | 'service') => {
    const base = makeSafeKey(label);
    if (kind === 'bat') {
      downloadFile(
        `start-${base}.bat`,
        `@echo off\r\nset PORT=${safePort}\r\necho Startar ${label}...\r\n${cmd}\r\n`
      );
      return;
    }
    if (kind === 'service') {
      const unit = `[Unit]
Description=${label} (NordVard 24/7)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/nordvard
Environment=PORT=${safePort}
ExecStart=/bin/sh -c '${cmd.replace(/'/g, "'\\''")}'
Restart=always
RestartSec=3
StartLimitIntervalSec=0

[Install]
WantedBy=multi-user.target
`;
      downloadFile(`${base}.service`, unit);
      return;
    }
    downloadFile(
      `start-${base}.sh`,
      `#!/usr/bin/env bash\nset -euo pipefail\nexport PORT="${safePort}"\necho "Startar ${label}..."\nexec ${cmd}\n`,
      'text/x-shellscript;charset=utf-8'
    );
  };

  const parseEntry = (item: SqliteItem): { name: string; command: string; port: string } => {
    try {
      const p = JSON.parse(item.value) as { name?: string; command?: string; port?: string };
      return {
        name: p.name || item.key,
        command: p.command || item.value,
        port: p.port || safePort,
      };
    } catch {
      return { name: item.key, command: item.value, port: safePort };
    }
  };

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
      <div>
        <div className="flex items-center gap-2">
          <Terminal className="w-4 h-4 text-[#1D4ED8]" />
          <h3 className="font-display text-base font-semibold text-slate-900">
            Egna startkommandon för tjänsten (cmds)
          </h3>
        </div>
        <p className="mt-1 text-sm text-slate-600">
          Skriv in kommandot som startar din tjänst, spara det i SQLite och ladda ner färdig
          startfil (<strong>.sh</strong>, <strong>.bat</strong> eller{' '}
          <strong>systemd .service</strong> med automatisk omstart vid krasch och serveromstart).
        </p>
      </div>

      {/* Quick presets */}
      <div className="flex flex-wrap items-center gap-2">
        {PRESETS.map((preset) => (
          <button
            key={preset.name}
            type="button"
            onClick={() => {
              setName(preset.name);
              setCommand(preset.cmd);
            }}
            className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 hover:border-slate-400 rounded-md cursor-pointer"
          >
            {preset.name}
          </button>
        ))}
      </div>

      {error && (
        <div className="px-3.5 py-2 text-xs text-red-800 bg-red-50 border border-red-200 rounded-md">
          {error}
        </div>
      )}

      <form onSubmit={handleSave} className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
        <div className="md:col-span-3">
          <label className="block text-xs font-medium text-slate-700 mb-1">Namn på tjänst</label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="t.ex. Min webbserver"
            className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
          />
        </div>
        <div className="md:col-span-7">
          <label className="block text-xs font-medium text-slate-700 mb-1">Startkommando</label>
          <input
            type="text"
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder={`t.ex. npm start eller node server.ts`}
            className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
          />
        </div>
        <div className="md:col-span-2">
          <button
            type="submit"
            disabled={saving}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer disabled:opacity-60 whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            {saving ? 'Sparar...' : 'Spara cmd'}
          </button>
        </div>
      </form>

      {commands.length > 0 && (
        <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg overflow-hidden">
          {commands.map((item) => {
            const entry = parseEntry(item);
            return (
              <div key={item.key} className="p-4 space-y-2.5 bg-white">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-sm font-semibold text-slate-900">
                    {entry.name}{' '}
                    <span className="font-mono text-xs font-normal text-slate-500">
                      (port {entry.port})
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void copyText(entry.command, item.key)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded cursor-pointer"
                    >
                      {copiedId === item.key ? (
                        <Check className="w-3 h-3" />
                      ) : (
                        <Copy className="w-3 h-3" />
                      )}
                      Kopiera
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadAsScript(entry.name, entry.command, 'sh')}
                      className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded cursor-pointer"
                    >
                      <Download className="w-3 h-3" />
                      .sh
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadAsScript(entry.name, entry.command, 'bat')}
                      className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded cursor-pointer"
                    >
                      <Download className="w-3 h-3" />
                      .bat
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadAsScript(entry.name, entry.command, 'service')}
                      className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 border border-slate-300 hover:bg-slate-50 rounded cursor-pointer"
                    >
                      <Download className="w-3 h-3" />
                      .service
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(item.key)}
                      title="Ta bort"
                      className="p-1 text-slate-400 hover:text-red-600 rounded cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <code className="block text-[11px] font-mono bg-slate-900 text-slate-100 rounded p-2.5 break-all">
                  {entry.command}
                </code>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
