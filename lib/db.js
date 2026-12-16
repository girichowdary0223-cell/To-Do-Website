'use strict';
// One small database layer that works with either:
//  - PostgreSQL, when the DATABASE_URL environment variable is set (recommended for hosting), or
//  - a SQLite file built into Node.js, stored in DATA_DIR (default ./data), for running on your own machine.
const fs = require('node:fs');
const path = require('node:path');

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
     id TEXT PRIMARY KEY,
     login TEXT NOT NULL UNIQUE,
     login_display TEXT NOT NULL,
     kind TEXT NOT NULL,
     name TEXT NOT NULL DEFAULT '',
     pass_hash TEXT NOT NULL,
     recovery_hash TEXT NOT NULL,
     created_at BIGINT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS sessions (
     token_hash TEXT PRIMARY KEY,
     user_id TEXT NOT NULL,
     expires_at BIGINT NOT NULL,
     created_at BIGINT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id)`,
  `CREATE TABLE IF NOT EXISTS items (
     user_id TEXT NOT NULL,
     coll TEXT NOT NULL,
     id TEXT NOT NULL,
     data TEXT NOT NULL,
     updated_at BIGINT NOT NULL,
     PRIMARY KEY (user_id, coll, id)
   )`
];

async function migrate(db) {
  for (const q of SCHEMA) await db.run(q);
}

async function openPostgres(url) {
  const { Pool, types } = require('pg');
  types.setTypeParser(20, (v) => Number(v)); // BIGINT and COUNT(*) as numbers
  const pool = new Pool({ connectionString: url, max: 5 });
  const conv = (sql) => { let i = 0; return sql.replace(/\?/g, () => '$' + (++i)); };
  const db = {
    kind: 'postgres',
    all: async (sql, p = []) => (await pool.query(conv(sql), p)).rows,
    get: async (sql, p = []) => (await pool.query(conv(sql), p)).rows[0],
    run: async (sql, p = []) => { await pool.query(conv(sql), p); },
    close: () => pool.end()
  };
  await migrate(db);
  return db;
}

async function openSqlite(dir) {
  const { DatabaseSync } = require('node:sqlite');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'planner.db');
  const s = new DatabaseSync(file);
  s.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  const cache = new Map();
  const prep = (q) => { let st = cache.get(q); if (!st) { st = s.prepare(q); cache.set(q, st); } return st; };
  const db = {
    kind: 'sqlite',
    file,
    all: async (q, p = []) => prep(q).all(...p),
    get: async (q, p = []) => prep(q).get(...p),
    run: async (q, p = []) => { prep(q).run(...p); },
    close: () => s.close()
  };
  await migrate(db);
  return db;
}

function openDb() {
  if (process.env.DATABASE_URL) return openPostgres(process.env.DATABASE_URL);
  return openSqlite(process.env.DATA_DIR || path.join(__dirname, '..', 'data'));
}

const isUniqueError = (e) => e && (e.code === '23505' || /UNIQUE constraint/i.test(e.message || ''));

module.exports = { openDb, isUniqueError };
