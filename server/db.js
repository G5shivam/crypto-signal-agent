// ═══════════════════════════════════════════════════════════════
// SQLite storage (Node's built-in node:sqlite — no extra service to run).
// File lives in DATA_DIR (default ./data, gitignored). Tests use ":memory:".
// ═══════════════════════════════════════════════════════════════

import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "fs";
import { resolve } from "path";

// Each entry runs once, in order. Never edit a shipped migration — add a new one.
const MIGRATIONS = [
  `CREATE TABLE users (
     id            INTEGER PRIMARY KEY,
     email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
     name          TEXT NOT NULL,
     password_hash TEXT NOT NULL,
     role          TEXT NOT NULL CHECK (role IN ('admin','trader','viewer')),
     disabled      INTEGER NOT NULL DEFAULT 0,
     failed_logins INTEGER NOT NULL DEFAULT 0,
     locked_until  INTEGER NOT NULL DEFAULT 0,
     account_size  REAL NOT NULL DEFAULT 1000,
     risk_pct      REAL NOT NULL DEFAULT 1,
     created_at    INTEGER NOT NULL
   );
   CREATE TABLE sessions (
     token_hash TEXT PRIMARY KEY,
     user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     created_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL,
     last_seen  INTEGER NOT NULL,
     ip         TEXT,
     user_agent TEXT
   );
   CREATE INDEX sessions_user ON sessions(user_id);
   CREATE TABLE watchlist (
     user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     symbol   TEXT NOT NULL,
     position INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (user_id, symbol)
   );
   CREATE TABLE alerts (
     id           INTEGER PRIMARY KEY,
     user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     symbol       TEXT NOT NULL,
     direction    TEXT NOT NULL CHECK (direction IN ('above','below')),
     price        REAL NOT NULL,
     note         TEXT NOT NULL DEFAULT '',
     created_at   INTEGER NOT NULL,
     triggered_at INTEGER,
     triggered_price REAL,
     seen         INTEGER NOT NULL DEFAULT 0
   );
   CREATE INDEX alerts_active ON alerts(triggered_at, symbol);
   CREATE TABLE signals (
     id          INTEGER PRIMARY KEY,
     user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
     created_at  INTEGER NOT NULL,
     symbol      TEXT NOT NULL,
     timeframe   TEXT NOT NULL,
     mode        TEXT NOT NULL,
     engine      TEXT NOT NULL,
     side        TEXT NOT NULL CHECK (side IN ('LONG','SHORT','NONE')),
     confidence  REAL,
     entry       REAL NOT NULL,
     stop        REAL,
     tp1         REAL,
     tp2         REAL,
     expires_at  INTEGER NOT NULL,
     reason      TEXT,
     warning     TEXT,
     status      TEXT NOT NULL DEFAULT 'open',
     outcome     TEXT,
     result_r    REAL,
     closed_at   INTEGER
   );
   CREATE INDEX signals_status ON signals(status);
   CREATE INDEX signals_symbol ON signals(symbol, timeframe);
   CREATE TABLE audit_log (
     id         INTEGER PRIMARY KEY,
     at         INTEGER NOT NULL,
     user_id    INTEGER,
     action     TEXT NOT NULL,
     detail     TEXT,
     ip         TEXT
   );`,
];

export function openDb(file = process.env.DB_FILE) {
  let path = file;
  if (!path) {
    const dir = resolve(process.env.DATA_DIR || "data");
    mkdirSync(dir, { recursive: true });
    path = resolve(dir, "app.db");
  }
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL;");
  migrate(db);
  return db;
}

function migrate(db) {
  db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
  const row = db.prepare("SELECT version FROM schema_version").get();
  let version = row ? row.version : 0;
  if (!row) db.prepare("INSERT INTO schema_version (version) VALUES (0)").run();
  while (version < MIGRATIONS.length) {
    db.exec("BEGIN");
    try {
      db.exec(MIGRATIONS[version]);
      version += 1;
      db.prepare("UPDATE schema_version SET version = ?").run(version);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
}

export function audit(db, { userId = null, action, detail = null, ip = null }) {
  db.prepare("INSERT INTO audit_log (at, user_id, action, detail, ip) VALUES (?, ?, ?, ?, ?)")
    .run(Date.now(), userId, action, detail === null ? null : String(detail).slice(0, 500), ip);
}
