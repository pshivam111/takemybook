// Counts visitors without knowing who they are. Each day a visitor's IP address and browser are
// turned into a code with a secret key. The key is replaced every day, so a code cannot be linked to
// the same person on another day. Counts are never deleted.
import crypto from 'node:crypto';
import { ipKeyGenerator } from 'express-rate-limit';
import { limiter } from './forms.js';

const TIME_ZONE = 'Asia/Kolkata'; // when a new day starts in the counts
const BOTS = /bot|crawl|spider|slurp|preview|scan|monitor|headless|lighthouse|python|curl|wget|facebookexternalhit/i;
const DAY_MS = 24 * 60 * 60 * 1000;
const PAGES = {
  '/': 'Home page', '/books': 'Find a book', '/books/new': 'Give a book', '/exchange': 'People who exchange', '/signup': 'Create account', '/login': 'Log in',
  '/safety': 'Stay safe', '/privacy': 'Privacy', '/my-books': 'My books', '/chats': 'Chats', '/account': 'Account', '/help': 'Write to the admin',
};

const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE });
export const dayOf = (ms) => calendar.format(ms); // 2027-01-31
const label = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const monthLabel = new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const shift = (day, days) => new Date(Date.parse(day) + days * DAY_MS).toISOString().slice(0, 10);

// Only the kind of page is kept: never whose chat or shelf it was, or what was searched for.
function pageKey(path) {
  if (Object.hasOwn(PAGES, path)) return path;
  const book = path.match(/^\/books\/(\d{1,12})$/);
  if (book) return `book ${Number(book[1])}`;
  if (/^\/chats\/\d+$/.test(path)) return 'chat';
  if (/^\/people\/\d+$/.test(path)) return 'shelf';
  return 'other';
}

export function visitRoutes(app, ctx) {
  const { db } = ctx;
  const keyFor = (day) => {
    const saved = db.prepare('SELECT * FROM visit_key').get();
    if (saved?.day === day) return saved.key;
    const key = crypto.randomBytes(32).toString('hex');
    db.prepare('INSERT INTO visit_key (id, day, key) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET day = excluded.day, key = excluded.key')
      .run(day, key);
    return key;
  };

  // Sent by the script on each page, which leaves out most programs that only pretend to be a browser.
  app.post('/visit', limiter(ctx, { minutes: 1, max: 120 }), (req, res) => {
    const browser = req.get('user-agent') || '';
    const { page } = req.body;
    res.status(204).end();
    if (!browser || BOTS.test(browser) || req.user?.is_admin || typeof page !== 'string') return;
    const day = dayOf(Date.now());
    db.transaction(() => {
      const code = crypto.createHmac('sha256', keyFor(day)).update(`${ipKeyGenerator(req.ip)} ${browser}`).digest('hex').slice(0, 32);
      db.prepare('INSERT INTO visits VALUES (?, ?, 1) ON CONFLICT DO UPDATE SET pages = pages + 1').run(day, code);
      db.prepare('INSERT INTO page_visits VALUES (?, ?, 1) ON CONFLICT DO UPDATE SET opened = opened + 1').run(day, pageKey(page));
    })();
  });
}

// One bar per day, then per week after three months and per month after two years, so that the
// whole history always fits. `days` maps a day to its numbers.
export function bars(days, first, last) {
  const length = Math.round((Date.parse(last) - Date.parse(first)) / DAY_MS) + 1;
  const unit = length <= 92 ? 'day' : length <= 731 ? 'week' : 'month';
  const out = [];
  let current;
  for (let i = 0; i < length; i += 1) {
    const day = shift(first, i);
    const start = { day: true, week: i % 7 === 0, month: i === 0 || day.endsWith('-01') }[unit];
    if (start) {
      const name = { day: label.format(Date.parse(day)), week: `Week from ${label.format(Date.parse(day))}`, month: monthLabel.format(Date.parse(day)) }[unit];
      current = { name, short: unit === 'month' ? name : label.format(Date.parse(day)), value: 0, extra: 0 };
      out.push(current);
    }
    current.value += days.get(day)?.value || 0;
    current.extra += days.get(day)?.extra || 0;
  }
  const most = Math.max(...out.map((b) => b.value));
  const step = 10 ** Math.floor(Math.log10(Math.max(most, 1)));
  const top = [2, 4, 6, 10, 20].map((n) => (n * step)).find((n) => n >= most);
  return { unit, bars: out, top };
}

export function visitStats(db) {
  const today = dayOf(Date.now());
  const since = db.prepare('SELECT MIN(day) FROM visits').pluck().get();
  const total = (from) => db.prepare('SELECT COUNT(*) AS visitors, COALESCE(SUM(pages), 0) AS pages FROM visits WHERE day >= ?').get(from);
  const daily = new Map(db.prepare('SELECT day, COUNT(*) AS value, SUM(pages) AS extra FROM visits GROUP BY day').all().map((d) => [d.day, d]));

  const joined = new Map();
  const signUps = db.prepare('SELECT created_at FROM users ORDER BY created_at').pluck().all().map(dayOf);
  for (const day of signUps) joined.set(day, { value: (joined.get(day)?.value || 0) + 1 });

  const title = db.prepare("SELECT title, status FROM books WHERE id = ?");
  const pages = db.prepare(`
    SELECT page, SUM(opened) AS opened FROM page_visits WHERE day >= ? GROUP BY page ORDER BY opened DESC, page LIMIT 10`)
    .all(shift(today, -29)).map(({ page, opened }) => {
      if (!page.startsWith('book ')) return { opened, name: PAGES[page] || { chat: 'A chat', shelf: 'Someone’s shelf' }[page] || 'Other pages' };
      const book = title.get(page.slice(5));
      if (!book || book.status === 'removed') return { opened, name: book ? `${book.title} (deleted)` : 'A deleted book' };
      return { opened, name: book.title, link: `/books/${page.slice(5)}` };
    });
  return {
    since: since && label.format(Date.parse(since)),
    totals: [['Today', today], ['Last 7 days', shift(today, -6)], ['Last 30 days', shift(today, -29)], ['Since the start', '0']]
      .map(([name, from]) => ({ name, ...total(from) })),
    visitors: since && bars(daily, since, today),
    signUps: signUps.length ? bars(joined, signUps[0], today) : null,
    pages,
  };
}
