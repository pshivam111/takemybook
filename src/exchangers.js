// People who have a book open to exchange, and the exchange part of each person's profile.
import { PAGE_SIZE } from './constants.js';
import { needLogin } from './auth.js';
import { fold } from './db.js';
import { likeWord } from './books.js';
import { line } from './forms.js';
import { COUNTRIES } from './places.js';
import { SWAPS_DONE } from './swaps.js';

const OPEN = "b.status = 'available' AND b.exchange != 'no'";
export function exchangeRoutes(app, { db }) {
  app.get('/exchange', (req, res) => {
    const filters = {
      q: line(req.query.q, 100),
      city: line(req.query.city, 60),
      country: COUNTRIES.includes(req.query.country) ? req.query.country : '',
    };
    const where = ['u.is_banned = 0', `EXISTS (SELECT 1 FROM books b WHERE b.user_id = u.id AND ${OPEN})`];
    const args = [];
    for (const word of filters.q.split(' ').filter(Boolean).slice(0, 8)) {
      where.push(`fold(u.looking_for || ' ' || (SELECT group_concat(b.title || ' ' || b.author || ' ' || b.wants, ' ') FROM books b
        WHERE b.user_id = u.id AND ${OPEN})) LIKE ? ESCAPE '\\'`);
      args.push(likeWord(fold(word)));
    }
    if (filters.city) { where.push("fold(u.city) LIKE ? ESCAPE '\\'"); args.push(likeWord(fold(filters.city))); }
    if (filters.country) { where.push('u.country = ?'); args.push(filters.country); }

    const clause = `FROM users u WHERE ${where.join(' AND ')}`;
    const total = db.prepare(`SELECT COUNT(*) ${clause}`).pluck().get(...args);
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const page = Math.min(pages, Math.max(1, Number.parseInt(req.query.page, 10) || 1));
    // An exchange is easiest close to home: the viewer's own city first, then their country.
    const people = db.prepare(`
      SELECT u.id, u.name, u.city, u.country, u.swaps_only, u.looking_for, ${SWAPS_DONE} AS swaps,
        (SELECT COUNT(*) FROM books b WHERE b.user_id = u.id AND ${OPEN}) AS open_books,
        (SELECT MAX(b.id) FROM books b WHERE b.user_id = u.id AND ${OPEN}) AS newest
      ${clause} ORDER BY u.country = ? AND fold(u.city) = ? DESC, u.country = ? DESC, u.swaps_only DESC, newest DESC LIMIT ? OFFSET ?`)
      .all(...args, req.user?.country || '', fold(req.user?.city), req.user?.country || '', PAGE_SIZE, (page - 1) * PAGE_SIZE);
    const booksOf = db.prepare(`
      SELECT b.id, b.title, b.author, (SELECT file FROM photos p WHERE p.book_id = b.id ORDER BY p.id LIMIT 1) AS photo
      FROM books b WHERE b.user_id = ? AND ${OPEN} ORDER BY b.id DESC LIMIT 4`);
    for (const person of people) person.books = booksOf.all(person.id);
    const pageUrl = (n) => {
      const params = new URLSearchParams(Object.entries(filters).filter(([, v]) => v));
      if (n > 1) params.set('page', n);
      return `/exchange?${params}`;
    };
    res.render('exchange', { title: req.t('People who exchange'), people, total, page, pages, filters, pageUrl });
  });

  app.post('/account/exchange', needLogin, (req, res) => {
    db.prepare('UPDATE users SET swaps_only = ?, looking_for = ? WHERE id = ?')
      .run(req.body.swaps_only === '1' ? 1 : 0, line(req.body.looking_for, 300), req.user.id);
    res.redirect('/account?saved=1');
  });

  // Books already promised to someone keep what was agreed.
  app.post('/account/exchange-books', needLogin, (req, res) => {
    db.prepare("UPDATE books SET exchange = 'only', price = 0 WHERE user_id = ? AND status = 'available' AND exchange != 'only'").run(req.user.id);
    res.redirect('/account?saved=1');
  });
}
