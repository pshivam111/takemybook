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
import { authRoutes, loadUser } from './auth.js';
import { bookRoutes } from './books.js';
import { chatRoutes, unreadCount } from './chats.js';
import { adminRoutes } from './admin.js';
import * as format from './format.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

export function createApp({
  dataDir, baseUrl, trustProxy = 0, smtpUrl, mailFrom, mailTransport, rateLimits = true,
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
  Object.assign(app.locals, constants, format, { db, baseUrl: ctx.baseUrl, assetVersion });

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

  app.use((req, res, next) => {
    // Defaults come first so error pages can always be drawn.
    Object.assign(res.locals, { user: null, unread: 0 });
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
      title: 'Please try again', text: 'This form was sent from outside TakeMyBook. Open the page here and send it again.',
    });
  });

  app.use(express.urlencoded({ extended: false, limit: '64kb' }));
  app.use(loadUser(ctx));
  app.use((req, res, next) => {
    if (req.user) res.locals.unread = unreadCount(db, req.user.id);
    next();
  });

  app.get('/robots.txt', (req, res) => {
    res.type('text/plain').send(
      `User-agent: *\nDisallow: /chats\nDisallow: /my-books\nDisallow: /admin\nSitemap: ${ctx.baseUrl}/sitemap.xml\n`,
    );
  });
  app.get('/sitemap.xml', (req, res) => {
    const ids = db.prepare(
      "SELECT id FROM books WHERE status = 'available' ORDER BY id DESC LIMIT 40000",
    ).pluck().all();
    const urls = ['/', '/books', '/safety', ...ids.map((id) => `/books/${id}`)];
    res.type('application/xml').send(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${
        urls.map((u) => `<url><loc>${ctx.baseUrl}${u}</loc></url>`).join('')}</urlset>`,
    );
  });
  app.get('/safety', (req, res) => res.render('safety', { title: 'Stay safe' }));

  authRoutes(app, ctx);
  bookRoutes(app, ctx);
  chatRoutes(app, ctx);
  adminRoutes(app, ctx);

  app.use((req, res) => {
    res.status(404).render('message', {
      title: 'Page not found', text: 'This page does not exist, or the book has been taken down.',
    });
  });

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    let status = err.status || 500;
    let text = 'Something went wrong on our side. Please try again in a minute.';
    if (err instanceof multer.MulterError) {
      status = 413;
      text = `Please add at most ${constants.MAX_PHOTOS} photos, each smaller than ${constants.MAX_PHOTO_MB} MB.`;
    } else if (status >= 500) console.error(err);
    else text = 'That request could not be understood. Please go back and try again.';
    res.status(status).render('message', { title: 'That did not work', text });
  });

  return app;
}
