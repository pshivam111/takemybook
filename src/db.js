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
  price INTEGER NOT NULL,                      -- whole units of the currency, 0 = free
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
  amount INTEGER,                              -- for offers, 0 = free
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
CREATE TABLE IF NOT EXISTS help_threads (         -- chats with the admin
  id INTEGER PRIMARY KEY,
  user_id INTEGER UNIQUE REFERENCES users(id) ON DELETE CASCADE, -- NULL when they were not logged in
  token_hash TEXT UNIQUE,                         -- then this cookie shows them the chat
  email TEXT NOT NULL DEFAULT '',                 -- as they typed it, not checked
  created_at INTEGER NOT NULL,
  admin_read INTEGER NOT NULL DEFAULT 0,
  asker_read INTEGER NOT NULL DEFAULT 0,
  reset_until INTEGER NOT NULL DEFAULT 0          -- they may choose a new password until then
);
CREATE TABLE IF NOT EXISTS help_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id INTEGER NOT NULL REFERENCES help_threads(id) ON DELETE CASCADE,
  from_admin INTEGER NOT NULL,
  kind TEXT NOT NULL,                             -- text | reset
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS help_messages_thread ON help_messages(thread_id, id);
CREATE TABLE IF NOT EXISTS visits (               -- one row per visitor per day
  day TEXT NOT NULL,
  code TEXT NOT NULL,
  pages INTEGER NOT NULL,
  PRIMARY KEY (day, code)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS page_visits (
  day TEXT NOT NULL,
  page TEXT NOT NULL,
  opened INTEGER NOT NULL,
  PRIMARY KEY (day, page)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS visit_key (            -- only ever today's key
  id INTEGER PRIMARY KEY CHECK (id = 1),
  day TEXT NOT NULL,
  key TEXT NOT NULL
);
`;

// Columns added after the site went live. Existing databases get them on the next start.
const NEW_COLUMNS = [
  ['books', 'exchange', "TEXT NOT NULL DEFAULT 'no'"],  // no | also (price or exchange) | only
  ['books', 'wants', "TEXT NOT NULL DEFAULT ''"],       // books the owner would like in exchange
  ['chats', 'swap_book_id', 'INTEGER'],                 // the other book, once an exchange is agreed
  ['messages', 'swap_book_id', 'INTEGER'],              // for messages of kind 'swap'
  // The site was only for India at first, so that is what older rows mean.
  ['users', 'country', "TEXT NOT NULL DEFAULT 'IN'"],
  ['users', 'lang', "TEXT NOT NULL DEFAULT 'en'"],      // for emails
  ['books', 'country', "TEXT NOT NULL DEFAULT 'IN'"],
  ['books', 'currency', "TEXT NOT NULL DEFAULT 'INR'"],
  ['books', 'abroad', 'INTEGER NOT NULL DEFAULT 0'],    // can be posted to other countries
  ['messages', 'currency', 'TEXT'],                     // for offers; NULL means INR
  ['users', 'swaps_only', 'INTEGER NOT NULL DEFAULT 0'],  // only exchanges books: no money offers
  ['users', 'looking_for', "TEXT NOT NULL DEFAULT ''"],   // shown on their profile
  ['chats', 'swapped', 'INTEGER NOT NULL DEFAULT 0'],     // 1 once the exchange is done
  ['messages', 'params', 'TEXT'],                       // for status messages: values for the text, as JSON
];

function addColumns(db) {
  db.transaction(() => {
    for (const [table, column, type] of NEW_COLUMNS) {
      const exists = db.pragma(`table_info(${table})`).some((c) => c.name === column);
      if (exists) continue;
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
      if (column === 'swapped') { // exchanges finished before this was recorded
        db.exec(`UPDATE chats SET swapped = 1 WHERE swap_book_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM books b WHERE b.id = chats.book_id AND b.status = 'given' AND b.reserved_chat_id = chats.id)`);
      }
    }
    db.prepare("UPDATE books SET category = 'School books' WHERE category = 'School & NCERT'").run();
  })();
}

// For searching: ignores upper and lower case in every script, and accents on Latin, Greek and Cyrillic letters.
export const fold = (text) => String(text ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export function openDb(dataDir) {
  fs.mkdirSync(path.join(dataDir, 'photos'), { recursive: true });
  const db = new Database(path.join(dataDir, 'takemybook.db'));
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('secure_delete = ON'); // what is deleted is also wiped from the file
  db.function('fold', { deterministic: true }, fold);
  db.exec(SCHEMA);
  addColumns(db);
  return db;
}
