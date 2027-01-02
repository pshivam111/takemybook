import { removeBook } from './books.js';
import { helpThreads } from './help.js';
import { visitStats } from './visits.js';

const PEOPLE_SHOWN = 500;

export function adminRoutes(app, ctx) {
  const { db } = ctx;
  // To everyone else the admin pages simply do not exist.
  const needAdmin = (req, res, next) => next(req.user?.is_admin ? undefined : 'route');

  app.get('/admin', needAdmin, (req, res) => {
    const reports = db.prepare(`
      SELECT r.*, a.name AS reporter, z.name AS reported, z.email AS reported_email, z.is_banned, z.is_admin AS reported_admin, b.title, b.status
      FROM reports r JOIN users a ON a.id = r.reporter_id JOIN users z ON z.id = r.reported_id LEFT JOIN books b ON b.id = r.book_id
      WHERE r.resolved = 0 ORDER BY r.id DESC LIMIT 200`).all();
    const people = db.prepare(`
      SELECT u.name, u.city, u.country, u.email, u.created_at, u.is_admin, u.is_banned,
        (SELECT COUNT(*) FROM books b WHERE b.user_id = u.id AND b.status != 'removed') AS books,
        (SELECT COUNT(*) FROM chats c WHERE c.taker_id = u.id) AS requests
      FROM users u ORDER BY u.id DESC LIMIT ?`).all(PEOPLE_SHOWN);
    const count = (sql) => db.prepare(sql).pluck().get();
    res.render('admin', {
      title: 'Admin', reports, people, visits: visitStats(db), help: helpThreads(db),
      stats: {
        People: count('SELECT COUNT(*) FROM users'),
        'Books available': count("SELECT COUNT(*) FROM books WHERE status = 'available'"),
        'Books given': count("SELECT COUNT(*) FROM books WHERE status = 'given'"),
        Chats: count('SELECT COUNT(*) FROM chats'),
      },
    });
  });

  app.post('/admin/reports/:id', needAdmin, async (req, res, next) => {
    const report = db.prepare('SELECT * FROM reports WHERE id = ?').get(req.params.id);
    if (!report) return next();
    if (req.body.action === 'remove-book' && report.book_id) await removeBook(ctx, report.book_id);
    if (req.body.action === 'ban') {
      db.prepare('UPDATE users SET is_banned = 1 WHERE id = ? AND is_admin = 0').run(report.reported_id);
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND user_id IN (SELECT id FROM users WHERE is_banned = 1)').run(report.reported_id);
    }
    db.prepare('UPDATE reports SET resolved = 1 WHERE id = ?').run(report.id);
    res.redirect('/admin');
  });
}
