import type { Express, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);

interface SqliteStatement {
  run: (...params: unknown[]) => { changes?: number };
  get: (...params: unknown[]) => Record<string, unknown> | undefined;
  all: (...params: unknown[]) => Array<Record<string, unknown>>;
}

interface SqliteDatabase {
  exec: (sql: string) => void;
  prepare: (sql: string) => SqliteStatement;
  close: () => void;
}

export interface SqliteStoreHandle {
  isReady: () => boolean;
  getStatus: () => {
    ready: boolean;
    engine: string;
    fileName: string;
    journalMode: string;
    sizeBytes: number;
    kvCount: number;
    eventCount: number;
    error?: string;
  };
  logEvent: (eventType: string, detail: string) => void;
  exportKvItems: () => Array<{ namespace: string; key: string; value: string; updatedAt: string }>;
  mergeKvItems: (
    items: Array<{ namespace: string; key: string; value: string; updatedAt?: string }>
  ) => number;
  close: () => void;
}

const MAX_KV_ITEMS = 500;
const MAX_VALUE_LENGTH = 32_000;
const MAX_KEY_LENGTH = 120;
const MAX_NAMESPACE_LENGTH = 60;
const KEY_RE = /^[a-zA-Z0-9._:/-]+$/;
const NS_RE = /^[a-zA-Z0-9._-]+$/;

function isSafeResolvedPath(baseDir: string, targetPath: string): boolean {
  const resolved = path.resolve(targetPath);
  return resolved.startsWith(baseDir + path.sep);
}

export function createSqliteStore(dataDir: string): SqliteStoreHandle {
  const dbFileName = 'nordvard.sqlite';
  const dbPath = path.resolve(dataDir, dbFileName);

  let db: SqliteDatabase | null = null;
  let initError: string | undefined;
  let journalMode = 'unknown';

  try {
    if (!isSafeResolvedPath(dataDir, dbPath)) {
      throw new Error('Ogiltig SQLite-sökväg.');
    }
    fs.mkdirSync(dataDir, { recursive: true });
    const sqliteModule = require('node:sqlite') as {
      DatabaseSync: new (filename: string) => SqliteDatabase;
    };
    const instance = new sqliteModule.DatabaseSync(dbPath);
    instance.exec('PRAGMA journal_mode = WAL;');
    instance.exec('PRAGMA synchronous = NORMAL;');
    instance.exec('PRAGMA busy_timeout = 5000;');
    instance.exec('PRAGMA foreign_keys = ON;');

    instance.exec(`
      CREATE TABLE IF NOT EXISTS kv_store (
        namespace TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (namespace, key)
      );
      CREATE TABLE IF NOT EXISTS server_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_type TEXT NOT NULL,
        detail TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_server_events_created_at
        ON server_events (created_at DESC);
    `);

    const jmRow = instance.prepare('PRAGMA journal_mode;').get();
    journalMode = typeof jmRow?.journal_mode === 'string' ? jmRow.journal_mode : 'wal';
    db = instance;
  } catch (err) {
    initError =
      err instanceof Error
        ? err.message
        : 'Kunde inte starta node:sqlite (kräver Node.js 22+).';
    db = null;
  }

  const logEvent = (eventType: string, detail: string) => {
    if (!db) return;
    try {
      const safeType = eventType.slice(0, 48);
      const safeDetail = detail.slice(0, 400);
      db.prepare(
        'INSERT INTO server_events (event_type, detail, created_at) VALUES (?, ?, ?)'
      ).run(safeType, safeDetail, new Date().toISOString());
      // Keep the latest 200 events so database stays lean year-round
      db.prepare(
        'DELETE FROM server_events WHERE id NOT IN (SELECT id FROM server_events ORDER BY id DESC LIMIT 200)'
      ).run();
    } catch {
      // non-fatal event logging
    }
  };

  const getStatus = () => {
    if (!db) {
      return {
        ready: false,
        engine: 'node:sqlite',
        fileName: dbFileName,
        journalMode: 'unavailable',
        sizeBytes: 0,
        kvCount: 0,
        eventCount: 0,
        error: initError,
      };
    }

    let sizeBytes = 0;
    try {
      if (fs.existsSync(dbPath)) sizeBytes += fs.statSync(dbPath).size;
      if (fs.existsSync(`${dbPath}-wal`)) sizeBytes += fs.statSync(`${dbPath}-wal`).size;
    } catch {
      // ignore
    }

    const kvRow = db.prepare('SELECT COUNT(*) AS count FROM kv_store').get();
    const evRow = db.prepare('SELECT COUNT(*) AS count FROM server_events').get();
    return {
      ready: true,
      engine: 'node:sqlite (WAL)',
      fileName: dbFileName,
      journalMode,
      sizeBytes,
      kvCount: Number(kvRow?.count ?? 0),
      eventCount: Number(evRow?.count ?? 0),
    };
  };

  const close = () => {
    if (!db) return;
    try {
      db.close();
    } catch {
      // ignore
    }
    db = null;
  };

  if (db) {
    logEvent('server_start', `Node.js ${process.version} · SQLite (${journalMode}) redo`);
  }

  const exportKvItems = () => {
    if (!db) return [];
    try {
      const rows = db
        .prepare('SELECT namespace, key, value, updated_at FROM kv_store ORDER BY updated_at DESC LIMIT ?')
        .all(MAX_KV_ITEMS);
      return rows.map((r) => ({
        namespace: String(r.namespace || 'default'),
        key: String(r.key || ''),
        value: String(r.value || ''),
        updatedAt: String(r.updated_at || new Date().toISOString()),
      }));
    } catch {
      return [];
    }
  };

  const mergeKvItems = (
    items: Array<{ namespace: string; key: string; value: string; updatedAt?: string }>
  ): number => {
    if (!db || !Array.isArray(items)) return 0;
    const stmt = db.prepare(
      'INSERT INTO kv_store (namespace, key, value, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at'
    );
    let count = 0;
    for (const item of items.slice(0, MAX_KV_ITEMS)) {
      const ns = typeof item?.namespace === 'string' ? item.namespace.trim().slice(0, MAX_NAMESPACE_LENGTH) : 'default';
      const key = typeof item?.key === 'string' ? item.key.trim().slice(0, MAX_KEY_LENGTH) : '';
      const value = typeof item?.value === 'string' ? item.value.slice(0, MAX_VALUE_LENGTH) : '';
      if (!ns || !NS_RE.test(ns) || !key || !KEY_RE.test(key)) continue;
      const updatedAt =
        typeof item?.updatedAt === 'string' && item.updatedAt ? item.updatedAt : new Date().toISOString();
      try {
        stmt.run(ns, key, value, updatedAt);
        count += 1;
      } catch {
        // skip invalid item
      }
    }
    return count;
  };

  return {
    isReady: () => Boolean(db),
    getStatus,
    logEvent,
    exportKvItems,
    mergeKvItems,
    close,
  };
}

export function registerSqliteRoutes(
  app: Express,
  dataDir: string,
  existingStore?: SqliteStoreHandle
): SqliteStoreHandle {
  const store = existingStore ?? createSqliteStore(dataDir);
  const dbPath = path.resolve(dataDir, 'nordvard.sqlite');

  app.get('/api/sqlite/status', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(store.getStatus());
  });

  app.get('/api/sqlite/items', (req: Request, res: Response) => {
    if (!store.isReady()) {
      res.status(503).json({ error: store.getStatus().error || 'SQLite är inte tillgänglig.' });
      return;
    }
    const rawNs = typeof req.query.namespace === 'string' ? req.query.namespace.trim() : '';
    const rawQ = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    try {
      const sqliteModule = require('node:sqlite') as {
        DatabaseSync: new (filename: string, options?: { readOnly?: boolean }) => SqliteDatabase;
      };
      const ro = new sqliteModule.DatabaseSync(dbPath, { readOnly: true });
      try {
        const clauses: string[] = [];
        const params: unknown[] = [];
        if (rawNs && NS_RE.test(rawNs)) {
          clauses.push('namespace = ?');
          params.push(rawNs);
        }
        if (rawQ) {
          clauses.push('(key LIKE ? OR value LIKE ? OR namespace LIKE ?)');
          const like = `%${rawQ.slice(0, 80)}%`;
          params.push(like, like, like);
        }
        const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
        const rows = ro
          .prepare(
            `SELECT namespace, key, value, updated_at AS updatedAt FROM kv_store ${where} ORDER BY updated_at DESC LIMIT 200`
          )
          .all(...params);
        res.json({ items: rows, status: store.getStatus() });
      } finally {
        ro.close();
      }
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Kunde inte läsa från SQLite.',
      });
    }
  });

  app.post('/api/sqlite/items', (req: Request, res: Response) => {
    if (!store.isReady()) {
      res.status(503).json({ error: store.getStatus().error || 'SQLite är inte tillgänglig.' });
      return;
    }
    const rawNs =
      typeof req.body?.namespace === 'string' && req.body.namespace.trim()
        ? req.body.namespace.trim()
        : 'default';
    const rawKey = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
    const rawVal = typeof req.body?.value === 'string' ? req.body.value : '';

    if (rawNs.length > MAX_NAMESPACE_LENGTH || !NS_RE.test(rawNs)) {
      res.status(400).json({
        error: 'Ogiltig namnrymd. Använd bokstäver, siffror, punkt, understreck eller bindestreck.',
      });
      return;
    }
    if (!rawKey || rawKey.length > MAX_KEY_LENGTH || !KEY_RE.test(rawKey)) {
      res.status(400).json({
        error: 'Ogiltig nyckel. Använd 1–120 tecken (a–z, 0–9, ., _, :, /, -).',
      });
      return;
    }
    if (rawVal.length > MAX_VALUE_LENGTH) {
      res.status(400).json({ error: 'Värdet får vara max 32 000 tecken.' });
      return;
    }

    try {
      const sqliteModule = require('node:sqlite') as {
        DatabaseSync: new (filename: string) => SqliteDatabase;
      };
      const rw = new sqliteModule.DatabaseSync(dbPath);
      rw.exec('PRAGMA busy_timeout = 5000;');
      try {
        const exists = rw
          .prepare('SELECT 1 FROM kv_store WHERE namespace = ? AND key = ?')
          .get(rawNs, rawKey);
        if (!exists) {
          const cnt = rw.prepare('SELECT COUNT(*) AS count FROM kv_store').get();
          if (Number(cnt?.count ?? 0) >= MAX_KV_ITEMS) {
            res.status(400).json({ error: `Max ${MAX_KV_ITEMS} poster tillåts i SQLite-lagret.` });
            return;
          }
        }
        const now = new Date().toISOString();
        rw.prepare(
          `INSERT INTO kv_store (namespace, key, value, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        ).run(rawNs, rawKey, rawVal, now);

        store.logEvent('sqlite_write', `${rawNs}/${rawKey}`);
        res.status(201).json({
          item: { namespace: rawNs, key: rawKey, value: rawVal, updatedAt: now },
          status: store.getStatus(),
        });
      } finally {
        rw.close();
      }
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Kunde inte skriva till SQLite.',
      });
    }
  });

  app.delete('/api/sqlite/items/:key', (req: Request, res: Response) => {
    if (!store.isReady()) {
      res.status(503).json({ error: store.getStatus().error || 'SQLite är inte tillgänglig.' });
      return;
    }
    const rawKey = typeof req.params.key === 'string' ? req.params.key.trim() : '';
    const rawNs =
      typeof req.query.namespace === 'string' && req.query.namespace.trim()
        ? req.query.namespace.trim()
        : 'default';

    if (!rawKey || !KEY_RE.test(rawKey) || !NS_RE.test(rawNs)) {
      res.status(400).json({ error: 'Ogiltig nyckel eller namnrymd.' });
      return;
    }

    try {
      const sqliteModule = require('node:sqlite') as {
        DatabaseSync: new (filename: string) => SqliteDatabase;
      };
      const rw = new sqliteModule.DatabaseSync(dbPath);
      rw.exec('PRAGMA busy_timeout = 5000;');
      try {
        const result = rw
          .prepare('DELETE FROM kv_store WHERE namespace = ? AND key = ?')
          .run(rawNs, rawKey);
        if (!result.changes) {
          res.status(404).json({ error: 'Posten hittades inte.' });
          return;
        }
        store.logEvent('sqlite_delete', `${rawNs}/${rawKey}`);
        res.json({ deleted: rawKey, namespace: rawNs, status: store.getStatus() });
      } finally {
        rw.close();
      }
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Kunde inte ta bort posten.',
      });
    }
  });

  app.get('/api/sqlite/events', (_req: Request, res: Response) => {
    if (!store.isReady()) {
      res.json({ events: [], status: store.getStatus() });
      return;
    }
    try {
      const sqliteModule = require('node:sqlite') as {
        DatabaseSync: new (filename: string, options?: { readOnly?: boolean }) => SqliteDatabase;
      };
      const ro = new sqliteModule.DatabaseSync(dbPath, { readOnly: true });
      try {
        const events = ro
          .prepare(
            'SELECT id, event_type AS eventType, detail, created_at AS createdAt FROM server_events ORDER BY id DESC LIMIT 30'
          )
          .all();
        res.json({ events, status: store.getStatus() });
      } finally {
        ro.close();
      }
    } catch {
      res.json({ events: [], status: store.getStatus() });
    }
  });

  app.get('/api/sqlite/export', (_req: Request, res: Response) => {
    if (!store.isReady()) {
      res.status(503).json({ error: 'SQLite är inte tillgänglig.' });
      return;
    }
    try {
      const sqliteModule = require('node:sqlite') as {
        DatabaseSync: new (filename: string, options?: { readOnly?: boolean }) => SqliteDatabase;
      };
      const ro = new sqliteModule.DatabaseSync(dbPath, { readOnly: true });
      try {
        const items = ro
          .prepare(
            'SELECT namespace, key, value, updated_at AS updatedAt FROM kv_store ORDER BY namespace, key'
          )
          .all();
        const events = ro
          .prepare(
            'SELECT id, event_type AS eventType, detail, created_at AS createdAt FROM server_events ORDER BY id DESC LIMIT 100'
          )
          .all();
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          'attachment; filename="nordvard-sqlite-backup.json"'
        );
        res.send(
          JSON.stringify(
            { exportedAt: new Date().toISOString(), status: store.getStatus(), items, events },
            null,
            2
          )
        );
      } finally {
        ro.close();
      }
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Kunde inte exportera SQLite-data.',
      });
    }
  });

  return store;
}
