import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password TEXT NOT NULL,
  city TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  is_banned INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS resets (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS books (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  isbn TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL,
  language TEXT NOT NULL,
  condition TEXT NOT NULL,
  price INTEGER NOT NULL,                      -- rupees, 0 = free
  handover TEXT NOT NULL,
  courier_cost TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'available',    -- available | reserved | given | removed
  reserved_chat_id INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS books_browse ON books(status, created_at DESC);
CREATE INDEX IF NOT EXISTS books_owner ON books(user_id);
CREATE TABLE IF NOT EXISTS photos (
  id INTEGER PRIMARY KEY,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  file TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS photos_book ON photos(book_id);
CREATE TABLE IF NOT EXISTS chats (
  id INTEGER PRIMARY KEY,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  taker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  owner_read INTEGER NOT NULL DEFAULT 0,       -- id of the last message seen
  taker_read INTEGER NOT NULL DEFAULT 0,
  UNIQUE(book_id, taker_id)
);
CREATE INDEX IF NOT EXISTS chats_owner ON chats(owner_id);
CREATE INDEX IF NOT EXISTS chats_taker ON chats(taker_id);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                          -- text | offer | status
  amount INTEGER,                              -- for offers, rupees, 0 = free
  body TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat_id, id);
CREATE TABLE IF NOT EXISTS blocks (
  blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (blocker_id, blocked_id)
);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY,
  reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reported_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id INTEGER REFERENCES books(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0
);
`;

// Columns added after the site went live. Existing databases get them on the next start.
const NEW_COLUMNS = [
  ['books', 'exchange', "TEXT NOT NULL DEFAULT 'no'"],  // no | also (price or exchange) | only
  ['books', 'wants', "TEXT NOT NULL DEFAULT ''"],       // books the owner would like in exchange
  ['chats', 'swap_book_id', 'INTEGER'],                 // the other book, once an exchange is agreed
  ['messages', 'swap_book_id', 'INTEGER'],              // for messages of kind 'swap'
];

function addColumns(db) {
  db.transaction(() => {
    for (const [table, column, type] of NEW_COLUMNS) {
      const exists = db.pragma(`table_info(${table})`).some((c) => c.name === column);
      if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
  })();
}

export function openDb(dataDir) {
  fs.mkdirSync(path.join(dataDir, 'photos'), { recursive: true });
  const db = new Database(path.join(dataDir, 'takemybook.db'));
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  addColumns(db);
  return db;
}
