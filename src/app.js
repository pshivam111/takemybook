import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import multer from 'multer';
import * as constants from './constants.js';
import { openDb } from './db.js';
import { createMailer } from './mail.js';
import { authRoutes, loadUser, readCookie } from './auth.js';
import { bookRoutes } from './books.js';
import { exchangeRoutes } from './exchangers.js';
import { chatRoutes, unreadCount } from './chats.js';
import { helpRoutes, helpUnread } from './help.js';
import { adminRoutes } from './admin.js';
import * as format from './format.js';
import { getLocale, preferredLanguage, UI_LANGUAGES } from './i18n.js';
import { safeNext } from './forms.js';
import { visitRoutes } from './visits.js';

const LANG_COOKIE = 'tmb_lang';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export function createApp({
  dataDir, baseUrl, trustProxy = 0, smtpUrl, mailFrom, mailTransport, rateLimits = true, contactEmail, siteOwner,
}) {
  const app = express();
  const db = openDb(dataDir);
  const secure = baseUrl.startsWith('https:');
  const ctx = {
    db,
    baseUrl: baseUrl.replace(/\/+$/, ''),
    secure,
    rateLimits,
    photoDir: path.resolve(dataDir, 'photos'),
    unread: (user) => unreadCount(db, user.id) + helpUnread(db, user),
    mailer: createMailer({ smtpUrl, mailFrom, transport: mailTransport }),
  };

  app.set('trust proxy', trustProxy);
  app.set('view engine', 'ejs');
  app.set('views', path.join(root, 'views'));
  if (process.env.NODE_ENV === 'production') app.enable('view cache');
  // Changes whenever the styles or script change, so phones never pair a new page with an old script.
  const assetVersion = crypto.createHash('sha256')
    .update(fs.readFileSync(path.join(root, 'public/app.js')))
    .update(fs.readFileSync(path.join(root, 'public/style.css')))
    .digest('hex').slice(0, 10);
  Object.assign(app.locals, constants, format, { UI_LANGUAGES, db, baseUrl: ctx.baseUrl, assetVersion });

  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    strictTransportSecurity: secure,
    referrerPolicy: { policy: 'same-origin' },
  }));

  const setLanguage = (req, res, lang) => {
    const locale = getLocale(lang);
    req.t = locale.t;
    req.locale = locale;
    Object.assign(res.locals, locale);
  };
  app.use((req, res, next) => {
    // Defaults come first so error pages can always be drawn.
    Object.assign(res.locals, { user: null, unread: 0, here: req.method === 'GET' ? safeNext(req.originalUrl) : '/' });
    setLanguage(req, res, readCookie(req, LANG_COOKIE) || preferredLanguage(req.get('accept-language')));
    res.vary('Accept-Language');
    next();
  });

  app.get('/healthz', (req, res) => res.send('ok'));
  app.use('/static', express.static(path.join(root, 'public'), { maxAge: '1h' }));
  for (const font of ['mukta', 'rozha-one']) {
    app.use(`/fonts/${font}`, express.static(
      path.join(root, 'node_modules/@fontsource', font, 'files'), { maxAge: '1y', immutable: true },
    ));
  }
  app.use('/photos', express.static(ctx.photoDir, { maxAge: '1y', immutable: true }));

  // Forms may only be submitted from our own pages (CSRF protection).
  app.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    const site = req.get('sec-fetch-site');
    let sameOrigin = site === 'same-origin';
    if (!site) {
      try { sameOrigin = new URL(req.get('origin')).host === req.get('host'); } catch { /* not ours */ }
    }
    if (sameOrigin) return next();
    res.status(403).render('message', {
      title: req.t('Please try again'), text: req.t('This form was sent from outside TakeMyBook. Open the page here and send it again.'),
    });
  });

  app.use(express.urlencoded({ extended: false, limit: '64kb' }));
  app.use(loadUser(ctx));
  app.use((req, res, next) => {
    if (req.user) {
      res.locals.unread = ctx.unread(req.user);
      if (!readCookie(req, LANG_COOKIE)) setLanguage(req, res, req.user.lang);
    }
    next();
  });

  app.post('/language', (req, res) => {
    const { lang } = req.body;
    if (typeof lang === 'string' && Object.hasOwn(UI_LANGUAGES, lang)) {
      res.cookie(LANG_COOKIE, lang, { httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: 365 * 24 * 60 * 60 * 1000 });
      if (req.user) db.prepare('UPDATE users SET lang = ? WHERE id = ?').run(lang, req.user.id);
    }
    res.redirect(safeNext(req.body.next));
  });

  app.get('/robots.txt', (req, res) => {
    res.type('text/plain').send(
      `User-agent: *\nDisallow: /chats\nDisallow: /help\nDisallow: /my-books\nDisallow: /admin\nSitemap: ${ctx.baseUrl}/sitemap.xml\n`,
    );
  });
  app.get('/sitemap.xml', (req, res) => {
    const ids = db.prepare(
      "SELECT id FROM books WHERE status = 'available' ORDER BY id DESC LIMIT 40000",
    ).pluck().all();
    const urls = ['/', '/books', '/exchange', '/safety', '/privacy', ...ids.map((id) => `/books/${id}`)];
    res.type('application/xml').send(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${
        urls.map((u) => `<url><loc>${ctx.baseUrl}${u}</loc></url>`).join('')}</urlset>`,
    );
  });
  app.get('/safety', (req, res) => res.render('safety', { title: req.t('Stay safe') }));
  // Keep this page true: change it, and the date, whenever the site stores something new.
  app.get('/privacy', (req, res) => res.render('privacy', {
    title: req.t('Privacy'), updated: Date.UTC(2027, 0, 2, 12), mailOn: ctx.mailer.enabled, contactEmail, siteOwner,
  }));

  visitRoutes(app, ctx);
  authRoutes(app, ctx);
  bookRoutes(app, ctx);
  exchangeRoutes(app, ctx);
  chatRoutes(app, ctx);
  helpRoutes(app, ctx);
  adminRoutes(app, ctx);

  app.use((req, res) => {
    res.status(404).render('message', {
      title: req.t('Page not found'), text: req.t('This page does not exist, or the book has been taken down.'),
    });
  });

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    let status = err.status || 500;
    let text = req.t('Something went wrong on our side. Please try again in a minute.');
    if (err instanceof multer.MulterError) {
      status = 413;
      text = req.t('Please add at most {max} photos, each smaller than {mb} MB.', { max: constants.MAX_PHOTOS, mb: constants.MAX_PHOTO_MB });
    } else if (status >= 500) console.error(err);
    else text = req.t('That request could not be understood. Please go back and try again.');
    res.status(status).render('message', { title: req.t('That did not work'), text });
  });

  return app;
}
