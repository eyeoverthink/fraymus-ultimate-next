// The core's own database: built-in node:sqlite, so there is no MySQL, Redis or native module to install.

import { DatabaseSync } from 'node:sqlite';

export type Db = DatabaseSync;

const MIGRATIONS: string[] = [
  `CREATE TABLE users (
     id INTEGER PRIMARY KEY,
     username TEXT NOT NULL UNIQUE COLLATE NOCASE,
     role TEXT NOT NULL CHECK (role IN ('owner', 'guest')),
     password_hash TEXT NOT NULL,
     created_at INTEGER NOT NULL
   );
   CREATE TABLE sessions (
     token_sha256 TEXT PRIMARY KEY,
     user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     csrf TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL
   );
   CREATE TABLE api_tokens (
     id INTEGER PRIMARY KEY,
     name TEXT NOT NULL,
     token_sha256 TEXT NOT NULL UNIQUE,
     role TEXT NOT NULL CHECK (role IN ('agent')),
     created_by INTEGER NOT NULL REFERENCES users(id),
     created_at INTEGER NOT NULL,
     revoked_at INTEGER
   );
   CREATE TABLE chain_head (
     id INTEGER PRIMARY KEY CHECK (id = 1),
     seq INTEGER NOT NULL,
     hash TEXT NOT NULL
   );`,
  // Step 5: installed apps and their secrets.
  `CREATE TABLE app_installs (
     app_id TEXT PRIMARY KEY,
     manifest TEXT NOT NULL,
     previous_manifest TEXT,
     status TEXT NOT NULL CHECK (status IN ('running', 'stopped')),
     installed_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );
   CREATE TABLE app_secrets (
     scope TEXT NOT NULL,
     name TEXT NOT NULL,
     value TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     PRIMARY KEY (scope, name)
   );`,
  // Step 6: apps from the owner's repos added with a gate pass after start-up.
  `CREATE TABLE verified_apps (
     app_id TEXT PRIMARY KEY,
     manifest TEXT NOT NULL,
     gate_pass TEXT NOT NULL,
     key_id TEXT NOT NULL,
     added_at INTEGER NOT NULL
   );`,
  // Step 7: the model gateway's provider settings and routes. One local-only route to start.
  `CREATE TABLE provider_values (
     provider_id TEXT NOT NULL,
     key TEXT NOT NULL,
     value_json TEXT NOT NULL,
     PRIMARY KEY (provider_id, key)
   );
   CREATE TABLE provider_secrets (
     provider_id TEXT NOT NULL,
     key TEXT NOT NULL,
     value TEXT NOT NULL,
     PRIMARY KEY (provider_id, key)
   );
   CREATE TABLE model_routes (
     name TEXT PRIMARY KEY,
     local_only INTEGER NOT NULL CHECK (local_only IN (0, 1)),
     targets_json TEXT NOT NULL,
     updated_at INTEGER NOT NULL
   );
   INSERT INTO model_routes (name, local_only, targets_json, updated_at)
     VALUES ('fraymus-local', 1, '[{"provider":"ollama","model":"llama3.1:8b"}]', 0);`,
  // Step 14: settings, chat history and dashboard links (the original kept them in MySQL), and what
  // an import from an existing box brought over. origin names the old row ("nomad:<dump>:<id>"),
  // so importing the same rows twice never makes copies.
  `CREATE TABLE settings (
     key TEXT PRIMARY KEY,
     value TEXT,
     source TEXT NOT NULL,
     updated_at INTEGER NOT NULL
   );
   CREATE TABLE chat_sessions (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     title TEXT NOT NULL,
     model TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     origin TEXT UNIQUE
   );
   CREATE TABLE chat_messages (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     session_id INTEGER NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
     role TEXT NOT NULL CHECK (role IN ('system', 'user', 'assistant')),
     content TEXT NOT NULL,
     sources_json TEXT,
     created_at TEXT NOT NULL,
     origin TEXT UNIQUE
   );
   CREATE INDEX chat_messages_session ON chat_messages (session_id, id);
   CREATE TABLE home_links (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     url TEXT NOT NULL,
     description TEXT,
     icon TEXT,
     color TEXT
   );
   CREATE TABLE imports (
     id TEXT PRIMARY KEY,
     kind TEXT NOT NULL,
     digest TEXT NOT NULL UNIQUE,
     at INTEGER NOT NULL,
     who TEXT NOT NULL,
     report_json TEXT NOT NULL
   );
   CREATE TABLE imported_apps (
     app_id TEXT PRIMARY KEY,
     import_id TEXT NOT NULL REFERENCES imports(id),
     kind TEXT NOT NULL,
     name TEXT NOT NULL,
     old_image TEXT NOT NULL,
     old_status TEXT NOT NULL,
     custom_url TEXT,
     auto_update INTEGER NOT NULL,
     manifest TEXT,
     note TEXT
   );`,
  // Step 16: which device a session is on, and how it reached the box (this machine or the local network).
  `ALTER TABLE sessions ADD COLUMN label TEXT;
   ALTER TABLE sessions ADD COLUMN via TEXT NOT NULL DEFAULT 'local';
   ALTER TABLE sessions ADD COLUMN last_seen INTEGER;`,
];

export function openDb(file: string): Db {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
  const row = db.prepare('SELECT version FROM schema_version').get() as { version: number } | undefined;
  let version = row?.version ?? 0;
  if (!row) db.prepare('INSERT INTO schema_version (version) VALUES (0)').run();
  for (; version < MIGRATIONS.length; version++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[version]);
      db.prepare('UPDATE schema_version SET version = ?').run(version + 1);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  return db;
}
