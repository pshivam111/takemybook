import {
  CATEGORIES, CONDITIONS, COURIER_COST, HANDOVERS, LANGUAGES, MAX_PHOTOS, MAX_PRICE, PAGE_SIZE, PRICE_TYPES,
} from './constants.js';
import { needLogin } from './auth.js';
import { amount, block, limiter, line } from './forms.js';
import { BadPhoto, deletePhotos, savePhotos, upload } from './photos.js';
import { fold } from './db.js';
import { priceTypeOf } from './format.js';
import { COUNTRIES, CURRENCIES, CURRENCY_OF } from './places.js';
import { isBlocked } from './chats.js';
import { booksToOffer, endSwap, noMoney, SWAPS_DONE } from './swaps.js';

const CARD = `
  SELECT b.*, u.name AS owner_name, u.swaps_only AS owner_swaps_only, u.looking_for AS owner_looking_for,
    (SELECT file FROM photos p WHERE p.book_id = b.id ORDER BY p.id LIMIT 1) AS photo
  FROM books b JOIN users u ON u.id = b.user_id`;

const pick = (value, allowed) => (allowed.includes(value) ? value : '');
export const likeWord = (word) => `%${word.replace(/[\\%_]/g, '\\$&')}%`;

// With an owner, searches only that person's shelf. The viewer's own country comes first.
export function searchBooks(db, query, { owner = null, viewer = null } = {}) {
  const filters = {
    q: line(query.q, 100),
    city: line(query.city, 60),
    country: pick(query.country, COUNTRIES),
    category: pick(query.category, CATEGORIES),
    language: pick(query.language, Object.keys(LANGUAGES)),
    free: query.free === '1' ? '1' : '',
    courier: query.courier === '1' ? '1' : '',
    exchange: query.exchange === '1' ? '1' : '',
    abroad: query.abroad === '1' ? '1' : '',
    sort: pick(query.sort, ['price']),
  };
  const where = ["b.status = 'available'", 'u.is_banned = 0'];
  const args = [];
  if (owner) { where.push('b.user_id = ?'); args.push(owner); }
  for (const word of filters.q.split(' ').filter(Boolean).slice(0, 8)) {
    where.push("fold(b.title || ' ' || b.author || ' ' || b.category || ' ' || b.language || ' ' || b.isbn) LIKE ? ESCAPE '\\'");
    // ISBNs are stored without dashes, so match them typed either way.
    args.push(likeWord(fold(/^[\d-]{10,}x?$/i.test(word) ? word.replace(/-/g, '') : word)));
  }
  if (filters.city) { where.push("fold(b.city) LIKE ? ESCAPE '\\'"); args.push(likeWord(fold(filters.city))); }
  if (filters.country) { where.push('b.country = ?'); args.push(filters.country); }
  if (filters.abroad) where.push("b.abroad = 1 AND b.handover IN ('both', 'courier')");
  if (filters.category) { where.push('b.category = ?'); args.push(filters.category); }
  if (filters.language) { where.push('b.language = ?'); args.push(filters.language); }
  if (filters.free) where.push("b.price = 0 AND b.exchange != 'only'");
  if (filters.exchange) where.push("b.exchange != 'no'");
  if (filters.courier) where.push("b.handover IN ('both', 'courier')");

  const clause = `WHERE ${where.join(' AND ')}`;
  const total = db.prepare(`SELECT COUNT(*) FROM books b JOIN users u ON u.id = b.user_id ${clause}`).pluck().get(...args);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, Number.parseInt(query.page, 10) || 1));
  // Amounts in different currencies cannot be compared, so prices are sorted within each currency.
  const order = filters.sort === 'price' ? "b.exchange = 'only', b.price > 0, b.currency, b.price, b.id DESC" : 'b.id DESC';
  const books = db.prepare(`${CARD} ${clause} ORDER BY b.country = ? DESC, ${order} LIMIT ? OFFSET ?`)
    .all(...args, viewer?.country || '', PAGE_SIZE, (page - 1) * PAGE_SIZE);
  const pageUrl = (n) => {
    const params = new URLSearchParams(Object.entries(filters).filter(([, v]) => v));
    if (n > 1) params.set('page', n);
    return `${owner ? `/people/${owner}` : '/books'}?${params}`;
  };
  return { books, total, page, pages, filters, pageUrl };
}

function readBookForm(body, { t, number }) {
  const priceType = pick(body.price_type, Object.keys(PRICE_TYPES)) || 'free';
  const priced = priceType === 'price' || priceType === 'either';
  const exchange = { exchange: 'only', either: 'also' }[priceType] || 'no';
  const form = {
    title: line(body.title, 150),
    author: line(body.author, 100),
    isbn: line(body.isbn, 20).replace(/[^0-9Xx]/g, '').toUpperCase(),
    category: pick(body.category, CATEGORIES),
    language: pick(body.language, Object.keys(LANGUAGES)),
    condition: pick(body.condition, Object.keys(CONDITIONS)),
    price: priced ? amount(body.price, MAX_PRICE) : 0,
    exchange,
    wants: exchange === 'no' ? '' : line(body.wants, 200),
    currency: pick(body.currency, CURRENCIES),
    handover: pick(body.handover, Object.keys(HANDOVERS)),
    courier_cost: pick(body.courier_cost, Object.keys(COURIER_COST)) || 'discuss',
    description: block(body.description, 2000),
    city: line(body.city, 60),
    country: pick(body.country, COUNTRIES),
  };
  form.abroad = body.abroad === '1' && form.handover !== 'pickup' ? 1 : 0;
  form.currency ||= CURRENCY_OF[form.country] || 'USD';
  let error = null;
  if (!form.title) error = t('Please enter the name of the book.');
  else if (!form.category) error = t('Please choose a category.');
  else if (!form.language) error = t('Please choose the language.');
  else if (!form.condition) error = t('Please choose the condition of the book.');
  else if (priced && !form.price) error = t('Enter a whole amount from 1 to {max}, without decimals.', { max: number(MAX_PRICE) });
  else if (!form.handover) error = t('Please choose how you can hand over the book.');
  else if (!form.city) error = t('Please enter the city or town where the book is.');
  else if (!form.country) error = t('Please choose the country where the book is.');
  return { form, error, priceType };
}

export function bookRoutes(app, ctx) {
  const { db, photoDir } = ctx;
  const listing = limiter(ctx, { minutes: 60, max: 60 });
  const photosOf = (id) => db.prepare('SELECT id, file FROM photos WHERE book_id = ? ORDER BY id').all(id);

  // Loads the book into req.book when it belongs to the logged-in user.
  const ownBook = (req, res, next) => {
    req.book = db.prepare("SELECT * FROM books WHERE id = ? AND user_id = ? AND status != 'removed'")
      .get(req.params.id, req.user.id);
    next(req.book ? undefined : 'route');
  };

  app.get('/', (req, res) => {
    const books = db.prepare(`${CARD} WHERE b.status = 'available' AND u.is_banned = 0 ORDER BY b.country = ? DESC, b.id DESC LIMIT 12`).all(req.user?.country || '');
    const open = "FROM books b JOIN users u ON u.id = b.user_id WHERE b.status = 'available' AND u.is_banned = 0";
    const counts = db.prepare(`
      SELECT COALESCE(SUM(b.price = 0 AND b.exchange != 'only'), 0) AS free, COALESCE(SUM(b.exchange != 'no'), 0) AS exchange ${open}`).get();
    const categories = db.prepare(`SELECT b.category, COUNT(*) AS n ${open} GROUP BY b.category ORDER BY n DESC, b.category`).all();
    res.render('home', { title: null, books, counts, categories });
  });

  app.get('/books', (req, res) => {
    const result = searchBooks(db, req.query, { viewer: req.user });
    res.render('browse', { title: result.filters.q ? `“${result.filters.q}”` : req.t('Find a book'), ...result });
  });

  // The book someone wants to get by exchange, when they come here to list one they can offer for it.
  const wantedBook = (id, user) => (id && db.prepare(`
    SELECT b.id, b.title FROM books b JOIN users u ON u.id = b.user_id
    WHERE b.id = ? AND b.user_id != ? AND b.exchange != 'no' AND b.status IN ('available', 'reserved') AND u.is_banned = 0`)
    .get(String(id), user.id)) || null;

  const renderForm = (res, status, { book, form, priceType, photos = [], error = null, swapFor = null }) =>
    res.status(status).render('book-form', {
      title: res.locals.t(book ? 'Edit book' : 'Give a book'), book, form, priceType, photos, error, swapFor,
    });

  app.get('/books/new', needLogin, (req, res) => {
    const swapFor = wantedBook(req.query.swap_for, req.user);
    renderForm(res, 200, {
      book: null, swapFor, priceType: swapFor || req.user.swaps_only ? 'exchange' : 'free',
      form: {
        city: req.user.city, country: req.user.country, currency: CURRENCY_OF[req.user.country], handover: 'both', courier_cost: 'discuss',
      },
    });
  });

  app.post('/books', needLogin, listing, upload, async (req, res) => {
    const { form, error, priceType } = readBookForm(req.body, req.locale);
    const swapFor = wantedBook(req.body.swap_for, req.user);
    if (error) return renderForm(res, 400, { book: null, form, priceType, error, swapFor });
    let files;
    try {
      files = await savePhotos(photoDir, req.files);
    } catch (err) {
      if (!(err instanceof BadPhoto)) throw err;
      return renderForm(res, 400, { book: null, form, priceType, error: req.t(err.message), swapFor });
    }
    const id = db.transaction(() => {
      const bookId = db.prepare(`
        INSERT INTO books (user_id, title, author, isbn, category, language, condition, price, exchange, wants, handover, courier_cost, description, city, country, currency, abroad, created_at)
        VALUES (@user_id, @title, @author, @isbn, @category, @language, @condition, @price, @exchange, @wants, @handover, @courier_cost, @description, @city, @country, @currency, @abroad, @created_at)`)
        .run({ ...form, user_id: req.user.id, created_at: Date.now() }).lastInsertRowid;
      for (const file of files) db.prepare('INSERT INTO photos (book_id, file) VALUES (?, ?)').run(bookId, file);
      return bookId;
    })();
    res.redirect(swapFor ? `/books/${swapFor.id}?offer=${id}#ask` : `/books/${id}?new=1`);
  });

  app.get('/books/:id', (req, res, next) => {
    const book = db.prepare(`${CARD} WHERE b.id = ? AND b.status != 'removed' AND u.is_banned = 0`).get(req.params.id);
    if (!book) return next();
    const mine = req.user?.id === book.user_id;
    const chat = req.user && !mine
      ? db.prepare('SELECT id FROM chats WHERE book_id = ? AND taker_id = ?').get(book.id, req.user.id) : null;
    const more = db.prepare(`${CARD} WHERE b.user_id = ? AND b.id != ? AND b.status = 'available' ORDER BY b.id DESC LIMIT 6`)
      .all(book.user_id, book.id);
    res.render('book', {
      title: book.title, book, mine, noMoney: noMoney(book), chat, more, photos: photosOf(book.id), justAdded: mine && req.query.new === '1',
      requests: mine ? db.prepare('SELECT COUNT(*) FROM chats WHERE book_id = ?').pluck().get(book.id) : 0,
      blocked: Boolean(req.user && !mine && isBlocked(db, req.user.id, book.user_id)),
      reported: req.query.reported === '1',
      myBooks: req.user && !mine ? booksToOffer(db, req.user.id) : [], offer: Number(req.query.offer) || 0,
    });
  });

  // Someone's shelf. People with nothing listed are only shown to those they are chatting with.
  app.get('/people/:id', (req, res, next) => {
    const person = db.prepare(`SELECT id, name, city, country, created_at, swaps_only, looking_for, ${SWAPS_DONE} AS swaps FROM users u WHERE id = ? AND is_banned = 0`).get(req.params.id);
    if (!person) return next();
    const result = searchBooks(db, { q: req.query.q, page: req.query.page }, { owner: person.id });
    const me = req.user?.id;
    const known = result.total || me === person.id
      || db.prepare("SELECT 1 FROM books WHERE user_id = ? AND status = 'available' LIMIT 1").get(person.id)
      || (me && db.prepare('SELECT 1 FROM chats WHERE (owner_id = ? AND taker_id = ?) OR (owner_id = ? AND taker_id = ?)')
        .get(me, person.id, person.id, me));
    if (!known) return next();
    res.render('person', { title: req.t('Books from {name}', { name: person.name }), person, ...result });
  });

  app.get('/my-books', needLogin, (req, res) => {
    const books = db.prepare(`
      SELECT b.*, (SELECT file FROM photos p WHERE p.book_id = b.id ORDER BY p.id LIMIT 1) AS photo,
        (SELECT COUNT(*) FROM chats c WHERE c.book_id = b.id) AS requests
      FROM books b WHERE b.user_id = ? AND b.status != 'removed' ORDER BY b.status = 'given', b.id DESC`).all(req.user.id);
    res.render('my-books', { title: req.t('My books'), books });
  });

  app.get('/books/:id/edit', needLogin, ownBook, (req, res) =>
    renderForm(res, 200, {
      book: req.book, form: req.book, priceType: priceTypeOf(req.book), photos: photosOf(req.book.id),
    }));

  app.post('/books/:id/edit', needLogin, listing, ownBook, upload, async (req, res) => {
    const { book } = req;
    const { form, error, priceType } = readBookForm(req.body, req.locale);
    const current = photosOf(book.id);
    const again = (message) => renderForm(res, 400, { book, form, priceType, photos: current, error: message });
    if (error) return again(error);
    const removeIds = [].concat(req.body.remove_photo || []).map(Number);
    const removed = current.filter((photo) => removeIds.includes(photo.id));
    if (current.length - removed.length + req.files.length > MAX_PHOTOS) {
      return again(req.t('A book can have at most {max} photos. Remove one before adding another.', { max: MAX_PHOTOS }));
    }
    let files;
    try {
      files = await savePhotos(photoDir, req.files);
    } catch (err) {
      if (!(err instanceof BadPhoto)) throw err;
      return again(req.t(err.message));
    }
    db.transaction(() => {
      db.prepare(`
        UPDATE books SET title=@title, author=@author, isbn=@isbn, category=@category, language=@language, condition=@condition,
          price=@price, exchange=@exchange, wants=@wants, handover=@handover, courier_cost=@courier_cost, description=@description, city=@city,
          country=@country, currency=@currency, abroad=@abroad WHERE id=@id`)
        .run({ ...form, id: book.id });
      for (const photo of removed) db.prepare('DELETE FROM photos WHERE id = ?').run(photo.id);
      for (const file of files) db.prepare('INSERT INTO photos (book_id, file) VALUES (?, ?)').run(book.id, file);
    })();
    await deletePhotos(photoDir, removed.map((photo) => photo.file));
    res.redirect(`/books/${book.id}`);
  });

  app.post('/books/:id/status', needLogin, ownBook, (req, res) => {
    const status = pick(req.body.status, ['available', 'given']);
    if (status) {
      db.transaction(() => {
        endSwap(db, req.book, req.user.id);
        db.prepare('UPDATE books SET status = ?, reserved_chat_id = NULL WHERE id = ?').run(status, req.book.id);
      })();
    }
    res.redirect('/my-books');
  });

  app.post('/books/:id/delete', needLogin, ownBook, async (req, res) => {
    await removeBook(ctx, req.book.id);
    res.redirect('/my-books');
  });

  app.post('/books/:id/report', needLogin, limiter(ctx, { minutes: 60, max: 10 }), (req, res, next) => {
    const book = db.prepare("SELECT id, user_id FROM books WHERE id = ? AND status != 'removed'").get(req.params.id);
    if (!book || book.user_id === req.user.id) return next();
    db.prepare('INSERT INTO reports (reporter_id, reported_id, book_id, reason, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(req.user.id, book.user_id, book.id, block(req.body.reason, 500) || '-', Date.now());
    res.redirect(`/books/${book.id}?reported=1`);
  });
}

// The row stays so that people can still read their chats about the book.
export async function removeBook({ db, photoDir }, id) {
  const files = db.prepare('SELECT file FROM photos WHERE book_id = ?').pluck().all(id);
  const book = db.prepare('SELECT * FROM books WHERE id = ?').get(id);
  db.transaction(() => {
    if (book) endSwap(db, book, book.user_id);
    db.prepare("UPDATE books SET status = 'removed', reserved_chat_id = NULL WHERE id = ?").run(id);
    db.prepare('DELETE FROM photos WHERE book_id = ?').run(id);
  })();
  await deletePhotos(photoDir, files);
}
