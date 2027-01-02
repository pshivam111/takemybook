import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { deletePhotos } from './photos.js';
import { line, limiter, safeNext } from './forms.js';
import { getLocale } from './i18n.js';
import { COUNTRIES } from './places.js';

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const SESSION_MS = 60 * 24 * 60 * 60 * 1000;
const RESET_MS = 60 * 60 * 1000;
const COOKIE = 'tmb_session';

const sha = (token) => crypto.createHash('sha256').update(token).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('base64url');

// A new link to choose a password, replacing any older one.
export function newReset(db, userId) {
  const token = newToken();
  db.prepare('DELETE FROM resets WHERE user_id = ? OR expires_at < ?').run(userId, Date.now());
  db.prepare('INSERT INTO resets VALUES (?, ?, ?)').run(sha(token), userId, Date.now() + RESET_MS);
  return token;
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password.normalize('NFKC'), salt, 32, SCRYPT);
  return `${salt.toString('base64')}.${key.toString('base64')}`;
}

async function checkPassword(password, stored) {
  const [salt, key] = stored.split('.').map((part) => Buffer.from(part, 'base64'));
  return crypto.timingSafeEqual(key, await scrypt(password.normalize('NFKC'), salt, 32, SCRYPT));
}
const decoy = hashPassword(newToken());

export function readCookie(req, wanted = COOKIE) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const [name, value] = part.trim().split('=');
    if (name === wanted) return value;
  }
  return null;
}

export function loadUser({ db }) {
  const find = db.prepare(`
    SELECT u.id, u.name, u.email, u.city, u.country, u.lang, u.is_admin, u.swaps_only, u.looking_for FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ? AND u.is_banned = 0`);
  return (req, res, next) => {
    const token = readCookie(req);
    req.user = (token && find.get(sha(token), Date.now())) || null;
    res.locals.user = req.user;
    next();
  };
}

export function needLogin(req, res, next) {
  if (req.user) return next();
  if (req.get('accept') === 'application/json') return res.status(401).json({ error: req.t('Please log in again.') });
  res.redirect(`/login?next=${encodeURIComponent(req.method === 'GET' ? req.originalUrl : '/')}`);
}

export function authRoutes(app, ctx) {
  const { db, mailer, secure, baseUrl } = ctx;
  const tries = limiter(ctx, { minutes: 15, max: 20 });
  const cookie = { httpOnly: true, sameSite: 'lax', secure, path: '/' };

  const startSession = (res, userId) => {
    const token = newToken();
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
    db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(sha(token), userId, Date.now() + SESSION_MS);
    res.cookie(COOKIE, token, { ...cookie, maxAge: SESSION_MS });
  };
  const passwordProblem = (password, t) => {
    if (password.length < 8) return t('Use at least 8 characters for the password.');
    if (password.length > 200) return t('That password is too long.');
    return null;
  };
  const text = (value) => (typeof value === 'string' ? value : '');

  app.get('/signup', (req, res) => {
    const next = safeNext(req.query.next);
    if (req.user) return res.redirect(next);
    res.render('signup', { title: req.t('Create your account'), next, form: {}, error: null });
  });

  app.post('/signup', tries, async (req, res) => {
    const next = safeNext(req.body.next);
    const form = {
      name: line(req.body.name, 60), email: line(req.body.email, 200).toLowerCase(), city: line(req.body.city, 60),
      country: COUNTRIES.includes(req.body.country) ? req.body.country : '',
    };
    const password = text(req.body.password);
    const fail = (error) =>
      res.status(400).render('signup', { title: req.t('Create your account'), next, form, error });
    if (!form.name) return fail(req.t('Please enter your name.'));
    if (!/^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/.test(form.email)) return fail(req.t('Please enter a valid email address.'));
    if (!form.city) return fail(req.t('Please enter your city or town.'));
    if (!form.country) return fail(req.t('Please choose your country.'));
    const problem = passwordProblem(password, req.t);
    if (problem) return fail(problem);
    const hash = await hashPassword(password);
    let id;
    try {
      id = db.prepare('INSERT INTO users (name, email, password, city, country, lang, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(form.name, form.email, hash, form.city, form.country, req.locale.lang, Date.now()).lastInsertRowid;
    } catch (err) {
      if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') return fail(req.t('This email already has an account. Log in instead.'));
      throw err;
    }
    startSession(res, id);
    res.redirect(next);
  });

  app.get('/login', (req, res) => {
    const next = safeNext(req.query.next);
    if (req.user) return res.redirect(next);
    res.render('login', { title: req.t('Log in'), next, email: '', error: null, notice: req.query.reset ? req.t('Your password is changed. Log in with the new one.') : null });
  });

  app.post('/login', tries, async (req, res) => {
    const next = safeNext(req.body.next);
    const email = line(req.body.email, 200);
    const user = db.prepare('SELECT id, password, is_banned FROM users WHERE email = ?').get(email);
    const ok = await checkPassword(text(req.body.password).slice(0, 200), user ? user.password : await decoy);
    if (!user || !ok || user.is_banned) {
      return res.status(400).render('login', {
        title: req.t('Log in'), next, email, notice: null,
        error: user && ok ? req.t('This account has been closed because of reports.') : req.t('The email or password is not right.'),
      });
    }
    startSession(res, user.id);
    res.redirect(next);
  });

  app.post('/logout', (req, res) => {
    const token = readCookie(req);
    if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(token));
    res.clearCookie(COOKIE, cookie);
    res.redirect('/');
  });

  app.get('/forgot', (req, res) =>
    res.render('forgot', { title: req.t('Forgot password'), sent: false, mailOn: mailer.enabled }));

  app.post('/forgot', tries, (req, res) => {
    const user = db.prepare('SELECT id, name, email, lang FROM users WHERE email = ? AND is_banned = 0')
      .get(line(req.body.email, 200));
    if (user && mailer.enabled) {
      const token = newReset(db, user.id);
      const { t } = getLocale(user.lang);
      mailer.send(user.email, t('Reset your TakeMyBook password'), [
        t('Hello {name},', { name: user.name }),
        `${t('Open this link to choose a new password. It works for one hour:')}\n${baseUrl}/reset/${token}`,
        t('If you did not ask for this, ignore this email.'),
      ].join('\n\n'));
    }
    res.render('forgot', { title: req.t('Forgot password'), sent: true, mailOn: mailer.enabled });
  });

  const findReset = (token) =>
    db.prepare('SELECT user_id FROM resets WHERE token_hash = ? AND expires_at > ?').pluck().get(sha(token), Date.now());
  const expired = (req, res) => res.status(400).render('message', {
    title: req.t('This link has expired'), text: req.t('Ask for a new one from the “Forgot password” page.'),
  });

  app.get('/reset/:token', (req, res) => {
    if (!findReset(req.params.token)) return expired(req, res);
    res.set('Referrer-Policy', 'no-referrer').render('reset', { title: req.t('Choose a new password'), token: req.params.token, error: null });
  });

  app.post('/reset/:token', tries, async (req, res) => {
    const { token } = req.params;
    if (!findReset(token)) return expired(req, res);
    const password = text(req.body.password);
    const error = passwordProblem(password, req.t);
    if (error) return res.status(400).render('reset', { title: req.t('Choose a new password'), token, error });
    const hash = await hashPassword(password);
    const userId = findReset(token);
    if (!userId) return expired(req, res);
    db.transaction(() => {
      db.prepare('UPDATE users SET password = ? WHERE id = ?').run(hash, userId);
      db.prepare('DELETE FROM resets WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    })();
    res.redirect('/login?reset=1');
  });

  const showAccount = (res, status, extra) =>
    res.status(status).render('account', {
      title: res.locals.t('Account'), saved: false, error: null, ...extra,
      notExchange: res.locals.user.swaps_only
        ? db.prepare("SELECT COUNT(*) FROM books WHERE user_id = ? AND status = 'available' AND exchange != 'only'").pluck().get(res.locals.user.id) : 0,
    });

  app.get('/account', needLogin, (req, res) => showAccount(res, 200, { saved: req.query.saved === '1' }));

  app.post('/account', needLogin, (req, res) => {
    const name = line(req.body.name, 60);
    const city = line(req.body.city, 60);
    const country = COUNTRIES.includes(req.body.country) ? req.body.country : req.user.country;
    if (!name || !city) return showAccount(res, 400, { error: req.t('Please enter both your name and your city.') });
    db.prepare('UPDATE users SET name = ?, city = ?, country = ? WHERE id = ?').run(name, city, country, req.user.id);
    res.redirect('/account?saved=1');
  });

  app.post('/account/delete', needLogin, tries, async (req, res) => {
    const stored = db.prepare('SELECT password FROM users WHERE id = ?').pluck().get(req.user.id);
    if (!await checkPassword(text(req.body.password).slice(0, 200), stored)) {
      return showAccount(res, 400, { error: req.t('The password is not right, so nothing was deleted.') });
    }
    const files = db.prepare('SELECT file FROM photos WHERE book_id IN (SELECT id FROM books WHERE user_id = ?)').pluck().all(req.user.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(req.user.id); // books, chats and the rest go with it
    await deletePhotos(ctx.photoDir, files);
    res.clearCookie(COOKIE, cookie);
    res.redirect('/');
  });
}
