// SQLite storage via better-sqlite3. The database file lives in data/ (git-ignored).
// Phase 2: a small key-value table for settings and connection state (Zoho tokens).
// Later phases add tables for sent invoices and the message template.

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

// PORTAL_DATA_DIR lets tests use a throwaway database
const DATA_DIR = path.resolve(process.env.PORTAL_DATA_DIR || path.join(__dirname, '..', 'data'));
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'portal.db'));
db.pragma('journal_mode = WAL'); // safe concurrent reads, survives crashes better

db.exec(`
  CREATE TABLE IF NOT EXISTS kv (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

const stmtGet = db.prepare('SELECT value FROM kv WHERE key = ?');
const stmtSet = db.prepare(`
  INSERT INTO kv (key, value, updated_at) VALUES (?, ?, datetime('now'))
  ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
`);
const stmtDel = db.prepare('DELETE FROM kv WHERE key = ?');

// Read a JSON value (or null if missing)
function getJSON(key) {
  const row = stmtGet.get(key);
  return row ? JSON.parse(row.value) : null;
}

// Write a JSON value
function setJSON(key, value) {
  stmtSet.run(key, JSON.stringify(value));
}

function remove(key) {
  stmtDel.run(key);
}

module.exports = { db, getJSON, setJSON, remove };
