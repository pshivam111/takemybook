import {
  CATEGORIES, CONDITIONS, COURIER_COST, HANDOVERS, LANGUAGES, MAX_PHOTOS, MAX_PRICE, PAGE_SIZE,
} from './constants.js';
import { needLogin } from './auth.js';
import { amount, block, limiter, line } from './forms.js';
import { BadPhoto, deletePhotos, savePhotos, upload } from './photos.js';
import { isBlocked } from './chats.js';

const CARD = `
  SELECT b.*, u.name AS owner_name,
    (SELECT file FROM photos p WHERE p.book_id = b.id ORDER BY p.id LIMIT 1) AS photo
  FROM books b JOIN users u ON u.id = b.user_id`;

const pick = (value, allowed) => (allowed.includes(value) ? value : '');
const likeWord = (word) => `%${word.replace(/[\\%_]/g, '\\$&')}%`;

export function searchBooks(db, query) {
  const filters = {
    q: line(query.q, 100),
    city: line(query.city, 60),
    category: pick(query.category, CATEGORIES),
    language: pick(query.language, LANGUAGES),
    free: query.free === '1' ? '1' : '',
    courier: query.courier === '1' ? '1' : '',
    sort: pick(query.sort, ['price']),
  };
  const where = ["b.status = 'available'", 'u.is_banned = 0'];
  const args = [];
  for (const word of filters.q.split(' ').filter(Boolean).slice(0, 8)) {
    where.push("(b.title || ' ' || b.author || ' ' || b.category || ' ' || b.language || ' ' || b.isbn) LIKE ? ESCAPE '\\'");
    // ISBNs are stored without dashes, so match them typed either way.
    args.push(likeWord(/^[\d-]{10,}x?$/i.test(word) ? word.replace(/-/g, '') : word));
  }
  if (filters.city) { where.push("b.city LIKE ? ESCAPE '\\'"); args.push(likeWord(filters.city)); }
  if (filters.category) { where.push('b.category = ?'); args.push(filters.category); }
  if (filters.language) { where.push('b.language = ?'); args.push(filters.language); }
  if (filters.free) where.push('b.price = 0');
  if (filters.courier) where.push("b.handover IN ('both', 'courier')");

  const clause = `WHERE ${where.join(' AND ')}`;
  const total = db.prepare(`SELECT COUNT(*) FROM books b JOIN users u ON u.id = b.user_id ${clause}`).pluck().get(...args);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, Number.parseInt(query.page, 10) || 1));
  const order = filters.sort === 'price' ? 'b.price, b.id DESC' : 'b.id DESC';
  const books = db.prepare(`${CARD} ${clause} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .all(...args, PAGE_SIZE, (page - 1) * PAGE_SIZE);
  const pageUrl = (n) => {
    const params = new URLSearchParams(Object.entries(filters).filter(([, v]) => v));
    if (n > 1) params.set('page', n);
    return `/books?${params}`;
  };
  return { books, total, page, pages, filters, pageUrl };
}

function readBookForm(body) {
  const free = body.price_type !== 'price';
  const form = {
    title: line(body.title, 150),
    author: line(body.author, 100),
    isbn: line(body.isbn, 20).replace(/[^0-9Xx]/g, '').toUpperCase(),
    category: pick(body.category, CATEGORIES),
    language: pick(body.language, LANGUAGES),
    condition: pick(body.condition, Object.keys(CONDITIONS)),
    price: free ? 0 : amount(body.price, MAX_PRICE),
    handover: pick(body.handover, Object.keys(HANDOVERS)),
    courier_cost: pick(body.courier_cost, Object.keys(COURIER_COST)) || 'discuss',
    description: block(body.description, 2000),
    city: line(body.city, 60),
  };
  let error = null;
  if (!form.title) error = 'Please enter the name of the book.';
  else if (!form.category) error = 'Please choose a category.';
  else if (!form.language) error = 'Please choose the language.';
  else if (!form.condition) error = 'Please choose the condition of the book.';
  else if (!free && !form.price) error = `Enter a price between ₹1 and ₹${MAX_PRICE.toLocaleString('en-IN')}, or choose Free.`;
  else if (!form.handover) error = 'Please choose how you can hand over the book.';
  else if (!form.city) error = 'Please enter the city or town where the book is.';
  return { form, error, priceType: free ? 'free' : 'price' };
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
    const books = db.prepare(`${CARD} WHERE b.status = 'available' AND u.is_banned = 0 ORDER BY b.id DESC LIMIT 12`).all();
    res.render('home', { title: null, books });
  });

  app.get('/books', (req, res) => {
    const result = searchBooks(db, req.query);
    res.render('browse', { title: result.filters.q ? `“${result.filters.q}”` : 'Find a book', ...result });
  });

  const renderForm = (res, status, { book, form, priceType, photos = [], error = null }) =>
    res.status(status).render('book-form', { title: book ? 'Edit book' : 'Give a book', book, form, priceType, photos, error });

  app.get('/books/new', needLogin, (req, res) =>
    renderForm(res, 200, { book: null, priceType: 'free', form: { city: req.user.city, handover: 'both', courier_cost: 'discuss' } }));

  app.post('/books', needLogin, listing, upload, async (req, res) => {
    const { form, error, priceType } = readBookForm(req.body);
    if (error) return renderForm(res, 400, { book: null, form, priceType, error });
    let files;
    try {
      files = await savePhotos(photoDir, req.files);
    } catch (err) {
      if (!(err instanceof BadPhoto)) throw err;
      return renderForm(res, 400, { book: null, form, priceType, error: err.message });
    }
    const id = db.transaction(() => {
      const bookId = db.prepare(`
        INSERT INTO books (user_id, title, author, isbn, category, language, condition, price, handover, courier_cost, description, city, created_at)
        VALUES (@user_id, @title, @author, @isbn, @category, @language, @condition, @price, @handover, @courier_cost, @description, @city, @created_at)`)
        .run({ ...form, user_id: req.user.id, created_at: Date.now() }).lastInsertRowid;
      for (const file of files) db.prepare('INSERT INTO photos (book_id, file) VALUES (?, ?)').run(bookId, file);
      return bookId;
    })();
    res.redirect(`/books/${id}?new=1`);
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
      title: book.title, book, mine, chat, more, photos: photosOf(book.id), justAdded: mine && req.query.new === '1',
      requests: mine ? db.prepare('SELECT COUNT(*) FROM chats WHERE book_id = ?').pluck().get(book.id) : 0,
      blocked: Boolean(req.user && !mine && isBlocked(db, req.user.id, book.user_id)),
      reported: req.query.reported === '1', error: null,
    });
  });

  app.get('/my-books', needLogin, (req, res) => {
    const books = db.prepare(`
      SELECT b.*, (SELECT file FROM photos p WHERE p.book_id = b.id ORDER BY p.id LIMIT 1) AS photo,
        (SELECT COUNT(*) FROM chats c WHERE c.book_id = b.id) AS requests
      FROM books b WHERE b.user_id = ? AND b.status != 'removed' ORDER BY b.status = 'given', b.id DESC`).all(req.user.id);
    res.render('my-books', { title: 'My books', books });
  });

  app.get('/books/:id/edit', needLogin, ownBook, (req, res) =>
    renderForm(res, 200, {
      book: req.book, form: req.book, priceType: req.book.price ? 'price' : 'free', photos: photosOf(req.book.id),
    }));

  app.post('/books/:id/edit', needLogin, listing, ownBook, upload, async (req, res) => {
    const { book } = req;
    const { form, error, priceType } = readBookForm(req.body);
    const current = photosOf(book.id);
    const again = (message) => renderForm(res, 400, { book, form, priceType, photos: current, error: message });
    if (error) return again(error);
    const removeIds = [].concat(req.body.remove_photo || []).map(Number);
    const removed = current.filter((photo) => removeIds.includes(photo.id));
    if (current.length - removed.length + req.files.length > MAX_PHOTOS) {
      return again(`A book can have at most ${MAX_PHOTOS} photos. Remove one before adding another.`);
    }
    let files;
    try {
      files = await savePhotos(photoDir, req.files);
    } catch (err) {
      if (!(err instanceof BadPhoto)) throw err;
      return again(err.message);
    }
    db.transaction(() => {
      db.prepare(`
        UPDATE books SET title=@title, author=@author, isbn=@isbn, category=@category, language=@language, condition=@condition,
          price=@price, handover=@handover, courier_cost=@courier_cost, description=@description, city=@city WHERE id=@id`)
        .run({ ...form, id: book.id });
      for (const photo of removed) db.prepare('DELETE FROM photos WHERE id = ?').run(photo.id);
      for (const file of files) db.prepare('INSERT INTO photos (book_id, file) VALUES (?, ?)').run(book.id, file);
    })();
    await deletePhotos(photoDir, removed.map((photo) => photo.file));
    res.redirect(`/books/${book.id}`);
  });

  app.post('/books/:id/status', needLogin, ownBook, (req, res) => {
    const status = pick(req.body.status, ['available', 'given']);
    if (status) db.prepare('UPDATE books SET status = ?, reserved_chat_id = NULL WHERE id = ?').run(status, req.book.id);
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
      .run(req.user.id, book.user_id, book.id, block(req.body.reason, 500) || 'No reason given', Date.now());
    res.redirect(`/books/${book.id}?reported=1`);
  });
}

// The row stays so that people can still read their chats about the book.
export async function removeBook({ db, photoDir }, id) {
  const files = db.prepare('SELECT file FROM photos WHERE book_id = ?').pluck().all(id);
  db.transaction(() => {
    db.prepare("UPDATE books SET status = 'removed', reserved_chat_id = NULL WHERE id = ?").run(id);
    db.prepare('DELETE FROM photos WHERE book_id = ?').run(id);
  })();
  await deletePhotos(photoDir, files);
}
