// Chats with the admin. People who cannot log in can write too: a cookie in their browser keeps their chat.
import crypto from 'node:crypto';
import { needLogin, newReset, readCookie } from './auth.js';
import { block, limiter, line } from './forms.js';

const COOKIE = 'tmb_help';
const COOKIE_MS = 90 * 24 * 60 * 60 * 1000;
const RESET_MS = 60 * 60 * 1000;
const sha = (token) => crypto.createHash('sha256').update(token).digest('hex');
const last = (fromAdmin) => `(SELECT COALESCE(MAX(id), 0) FROM help_messages m WHERE m.thread_id = h.id AND m.from_admin = ${fromAdmin})`;

// Chats with something new for this person; for an admin, those waiting for an answer.
export const helpUnread = (db, user) => (user.is_admin
  ? db.prepare(`SELECT COUNT(*) FROM help_threads h WHERE ${last(0)} > h.admin_read`).pluck().get()
  : db.prepare(`SELECT COUNT(*) FROM help_threads h WHERE h.user_id = ? AND ${last(1)} > h.asker_read`).pluck().get(user.id));

export const hasHelp = (db, user) => Boolean(user.is_admin || db.prepare('SELECT 1 FROM help_threads WHERE user_id = ?').get(user.id));

export const helpThreads = (db) => db.prepare(`
  SELECT h.id, h.email, u.name, m.body, m.kind, m.from_admin, m.created_at, ${last(0)} > h.admin_read AS unread
  FROM help_threads h LEFT JOIN users u ON u.id = h.user_id
  JOIN help_messages m ON m.id = (SELECT MAX(id) FROM help_messages WHERE thread_id = h.id)
  ORDER BY unread DESC, m.id DESC LIMIT 200`).all();

export function helpRoutes(app, ctx) {
  const { db, secure } = ctx;
  const starting = limiter(ctx, { minutes: 60, max: 5 });
  const sending = limiter(ctx, { minutes: 5, max: 30 });
  const needAdmin = (req, res, next) => next(req.user?.is_admin ? undefined : 'route');

  const myThread = (req) => {
    if (req.user) return db.prepare('SELECT * FROM help_threads WHERE user_id = ?').get(req.user.id);
    const token = readCookie(req, COOKIE);
    return token && db.prepare('SELECT * FROM help_threads WHERE token_hash = ?').get(sha(token));
  };
  // Whose password this chat is about. Never an admin's: that would be a way to take over the site.
  const accountOf = (thread) => db.prepare(`
    SELECT id, name, email, city, country, created_at FROM users WHERE (id = ? OR (? IS NULL AND email = ?)) AND is_admin = 0 AND is_banned = 0`)
    .get(thread.user_id, thread.user_id, thread.email);
  const add = (thread, fromAdmin, body, kind = 'text') =>
    db.prepare('INSERT INTO help_messages (thread_id, from_admin, kind, body, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(thread.id, fromAdmin, kind, body, Date.now());
  const messages = (thread, asAdmin, { t }, after = 0) => {
    const rows = db.prepare('SELECT * FROM help_messages WHERE thread_id = ? AND id > ? ORDER BY id LIMIT 500').all(thread.id, after);
    if (rows.length) {
      const column = asAdmin ? 'admin_read' : 'asker_read';
      db.prepare(`UPDATE help_threads SET ${column} = MAX(${column}, ?) WHERE id = ?`).run(rows.at(-1).id, thread.id);
    }
    return rows.map((m) => ({
      id: m.id,
      mine: Boolean(m.from_admin) === asAdmin,
      kind: m.kind === 'reset' ? 'status' : 'text',
      body: m.kind === 'reset' ? t('You can now choose a new password. The button works for one hour.') : m.body,
      at: m.created_at,
    }));
  };
  const after = (req) => Number.parseInt(req.query.after, 10) || 0;
  const answer = (req, res, error, url) => {
    if (req.get('accept') === 'application/json') return error ? res.status(400).json({ error }) : res.status(201).json({ ok: true });
    if (error) return res.status(400).render('message', { title: req.t('Message not sent'), text: error });
    res.redirect(url);
  };

  app.get('/help', (req, res) => {
    if (req.user?.is_admin) return res.redirect('/admin#help');
    const thread = myThread(req);
    const list = thread ? messages(thread, false, req.locale) : [];
    if (req.user) res.locals.unread = ctx.unread(req.user);
    res.render('help', {
      title: req.t('Write to the admin'), thread, messages: list, asAdmin: false, account: null, url: '/help',
      canReset: Boolean(thread && thread.reset_until > Date.now() && accountOf(thread)),
    });
  });

  app.get('/help/messages', (req, res, next) => {
    const thread = myThread(req);
    if (!thread) return next();
    res.set('Cache-Control', 'no-store').json({ messages: messages(thread, false, req.locale, after(req)) });
  });

  const start = (req, res, next) => (myThread(req) ? next() : starting(req, res, next));
  app.post(['/help', '/help/messages'], start, sending, (req, res) => {
    if (req.user?.is_admin) return res.redirect('/admin#help');
    const body = block(req.body.body, 2000);
    if (!body) return answer(req, res, req.t('Write a message first.'));
    let thread = myThread(req);
    if (!thread) {
      const token = req.user ? null : crypto.randomBytes(32).toString('base64url');
      const id = db.prepare('INSERT INTO help_threads (user_id, token_hash, email, created_at) VALUES (?, ?, ?, ?)')
        .run(req.user?.id ?? null, token && sha(token), req.user ? '' : line(req.body.email, 200), Date.now()).lastInsertRowid;
      thread = { id };
      if (token) res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: COOKIE_MS });
    }
    add(thread, 0, body);
    answer(req, res, null, '/help');
  });

  // Works once, within an hour of the admin allowing it.
  app.post('/help/reset', sending, (req, res, next) => {
    const thread = myThread(req);
    const account = thread && thread.reset_until > Date.now() && accountOf(thread);
    if (!account) return next();
    db.prepare('UPDATE help_threads SET reset_until = 0 WHERE id = ?').run(thread.id);
    res.redirect(`/reset/${newReset(db, account.id)}`);
  });

  const adminThread = (req, res, next) => {
    req.thread = db.prepare('SELECT * FROM help_threads WHERE id = ?').get(req.params.id);
    next(req.thread ? undefined : 'route');
  };
  app.get('/admin/help/:id', needLogin, needAdmin, adminThread, (req, res) => {
    const { thread } = req;
    const account = accountOf(thread);
    // Things only the real owner would know, to check before allowing a new password.
    const askedFor = account ? db.prepare(`
      SELECT b.title, o.name FROM chats c JOIN books b ON b.id = c.book_id JOIN users o ON o.id = c.owner_id
      WHERE c.taker_id = ? ORDER BY c.id DESC LIMIT 3`).all(account.id) : [];
    const list = messages(thread, true, req.locale);
    res.locals.unread = ctx.unread(req.user);
    res.render('help', {
      title: 'Help chat', thread, messages: list, asAdmin: true, account, askedFor, url: `/admin/help/${thread.id}`, canReset: false,
    });
  });
  app.get('/admin/help/:id/messages', needAdmin, adminThread, (req, res) =>
    res.set('Cache-Control', 'no-store').json({ messages: messages(req.thread, true, req.locale, after(req)) }));
  app.post('/admin/help/:id/messages', needAdmin, adminThread, (req, res) => {
    const body = block(req.body.body, 2000);
    if (body) add(req.thread, 1, body);
    answer(req, res, body ? null : req.t('Write a message first.'), `/admin/help/${req.thread.id}`);
  });
  app.post('/admin/help/:id/reset', needAdmin, adminThread, (req, res) => {
    if (accountOf(req.thread)) {
      db.prepare('UPDATE help_threads SET reset_until = ? WHERE id = ?').run(Date.now() + RESET_MS, req.thread.id);
      add(req.thread, 1, '', 'reset');
    }
    res.redirect(`/admin/help/${req.thread.id}`);
  });
  app.post('/admin/help/:id/delete', needAdmin, adminThread, (req, res) => {
    db.prepare('DELETE FROM help_threads WHERE id = ?').run(req.thread.id);
    res.redirect('/admin#help');
  });
}
