import { MAX_PRICE } from './constants.js';
import { needLogin } from './auth.js';
import { amount, block, limiter } from './forms.js';
import { formatTime, rupees } from './format.js';
import {
  addStatus, agreeSwap, booksToOffer, endSwap, finishSwap, swapIsOn,
} from './swaps.js';

export const isBlocked = (db, a, b) => Boolean(db.prepare(`
  SELECT 1 FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)`).get(a, b, b, a));

export const unreadCount = (db, userId) => db.prepare(`
  SELECT COUNT(*) FROM chats c WHERE (c.owner_id = @me OR c.taker_id = @me) AND EXISTS (
    SELECT 1 FROM messages m WHERE m.chat_id = c.id AND m.sender_id != @me
      AND m.id > CASE WHEN c.owner_id = @me THEN c.owner_read ELSE c.taker_read END)`).pluck().get({ me: userId });

export function chatRoutes(app, ctx) {
  const { db, mailer, baseUrl } = ctx;
  const sending = limiter(ctx, { minutes: 1, max: 30 });
  const newRequests = limiter(ctx, { minutes: 60, max: 30 });

  const loadChat = (req, res, next) => {
    const chat = db.prepare(`
      SELECT c.*, b.title, b.price, b.exchange, b.status, x.title AS swap_title, b.reserved_chat_id, b.city, b.handover, o.name AS owner_name, t.name AS taker_name,
        (SELECT file FROM photos p WHERE p.book_id = b.id ORDER BY p.id LIMIT 1) AS photo
      FROM chats c JOIN books b ON b.id = c.book_id JOIN users o ON o.id = c.owner_id JOIN users t ON t.id = c.taker_id
        LEFT JOIN books x ON x.id = c.swap_book_id
      WHERE c.id = @id AND (c.owner_id = @me OR c.taker_id = @me)`).get({ id: req.params.id, me: req.user.id });
    if (!chat) return next('route');
    chat.iAmOwner = chat.owner_id === req.user.id;
    chat.otherId = chat.iAmOwner ? chat.taker_id : chat.owner_id;
    chat.otherName = chat.iAmOwner ? chat.taker_name : chat.owner_name;
    req.chat = chat;
    next();
  };

  const MESSAGE = `
    SELECT m.*, x.title AS swap_title, x.status AS swap_status FROM messages m LEFT JOIN books x ON x.id = m.swap_book_id`;
  const messagesAfter = (chatId, after) =>
    db.prepare(`${MESSAGE} WHERE m.chat_id = ? AND m.id > ? ORDER BY m.id LIMIT 500`).all(chatId, after);
  const forClient = (userId, chat) => (m) => ({
    id: m.id,
    mine: m.sender_id === userId,
    kind: m.kind,
    offer: m.kind === 'offer' ? rupees(m.amount) : null,
    swap: m.kind === 'swap' ? {
      title: m.swap_title || 'A book that was taken down',
      link: m.swap_title && m.swap_status !== 'removed' ? `/books/${m.swap_book_id}` : null,
      wanted: chat.title,
      canAgree: m.sender_id !== userId && m.swap_status === 'available' && !swapIsOn(chat)
        && (chat.status === 'available' || (chat.status === 'reserved' && chat.reserved_chat_id === chat.id)),
    } : null,
    body: m.body,
    time: formatTime(m.created_at),
  });
  const markRead = (chat, messages) => {
    if (!messages.length) return;
    const column = chat.iAmOwner ? 'owner_read' : 'taker_read';
    db.prepare(`UPDATE chats SET ${column} = MAX(${column}, ?) WHERE id = ?`).run(messages.at(-1).id, chat.id);
  };

  // Saves a message and emails the other person, but only for the first one they have not read yet.
  const send = (chat, sender, { kind, body = '', value = null, swapBook = null }) => {
    const alreadyWaiting = db.prepare('SELECT 1 FROM messages WHERE chat_id = ? AND sender_id = ? AND id > ? LIMIT 1')
      .get(chat.id, sender.id, chat.iAmOwner ? chat.taker_read : chat.owner_read);
    db.prepare('INSERT INTO messages (chat_id, sender_id, kind, amount, swap_book_id, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(chat.id, sender.id, kind, value, swapBook, body, Date.now());
    if (alreadyWaiting || !mailer.enabled) return;
    const other = db.prepare('SELECT name, email FROM users WHERE id = ? AND is_banned = 0').get(chat.otherId);
    if (other) {
      mailer.send(other.email, `${sender.name} wrote to you about “${chat.title}”`,
        `Hello ${other.name},\n\n${sender.name} sent you a message about the book “${chat.title}”.\n\nRead and reply here:\n${baseUrl}/chats/${chat.id}\n\nTakeMyBook`);
    }
  };

  // Reads a message, a price offer or an exchange offer from a form. Returns null when there is nothing to send.
  const readMessage = (body, takerId) => {
    const text = block(body.body, 2000);
    if (body.kind === 'swap') {
      const book = db.prepare("SELECT id FROM books WHERE id = ? AND user_id = ? AND status = 'available'")
        .get(String(body.swap_book), takerId);
      return book ? { kind: 'swap', swapBook: book.id, body: text } : { error: 'Choose a book that is still available.' };
    }
    if (body.kind === 'offer') {
      const value = amount(body.amount, MAX_PRICE);
      return value === null
        ? { error: `Enter an amount from 0 (free) to ₹${MAX_PRICE.toLocaleString('en-IN')}.` }
        : { kind: 'offer', value, body: text };
    }
    return text ? { kind: 'text', body: text } : { error: 'Write a message first.' };
  };

  app.post('/books/:id/request', needLogin, newRequests, (req, res, next) => {
    const book = db.prepare(`
      SELECT b.* FROM books b JOIN users u ON u.id = b.user_id
      WHERE b.id = ? AND b.status IN ('available', 'reserved') AND u.is_banned = 0`).get(req.params.id);
    if (!book || book.user_id === req.user.id) return next();
    const stop = (text) => res.status(400).render('message', { title: 'Request not sent', text });
    if (isBlocked(db, req.user.id, book.user_id)) return stop('You cannot message this person.');
    let input = req.body;
    if (input.want === 'asking' && book.exchange !== 'only') input = { ...input, kind: 'offer', amount: book.price };
    else if (input.want === 'free') input = { ...input, kind: 'offer', amount: 0 };
    else if (input.want === 'swap') input = { ...input, kind: 'swap' };
    else if (input.want === 'offer') input = { ...input, kind: 'offer' };
    const message = readMessage(input, req.user.id);
    if (message.error) return stop(message.error);

    db.prepare('INSERT OR IGNORE INTO chats (book_id, owner_id, taker_id) VALUES (?, ?, ?)').run(book.id, book.user_id, req.user.id);
    const chat = db.prepare('SELECT * FROM chats WHERE book_id = ? AND taker_id = ?').get(book.id, req.user.id);
    send({ ...chat, title: book.title, iAmOwner: false, otherId: book.user_id }, req.user, message);
    res.redirect(`/chats/${chat.id}`);
  });

  app.get('/chats', needLogin, (req, res) => {
    const chats = db.prepare(`
      SELECT c.id, b.id AS book_id, b.title, b.status, m.body, m.kind, m.amount, x.title AS swap_title, m.created_at, m.sender_id,
        CASE WHEN c.owner_id = @me THEN t.name ELSE o.name END AS other_name, c.owner_id = @me AS mine,
        (SELECT file FROM photos p WHERE p.book_id = b.id ORDER BY p.id LIMIT 1) AS photo,
        EXISTS (SELECT 1 FROM messages x WHERE x.chat_id = c.id AND x.sender_id != @me
          AND x.id > CASE WHEN c.owner_id = @me THEN c.owner_read ELSE c.taker_read END) AS unread
      FROM chats c JOIN books b ON b.id = c.book_id JOIN users o ON o.id = c.owner_id JOIN users t ON t.id = c.taker_id
      JOIN messages m ON m.id = (SELECT MAX(id) FROM messages WHERE chat_id = c.id)
      LEFT JOIN books x ON x.id = m.swap_book_id
      WHERE c.owner_id = @me OR c.taker_id = @me ORDER BY m.id DESC LIMIT 200`).all({ me: req.user.id });
    res.render('chats', { title: 'Chats', chats });
  });

  app.get('/chats/:id', needLogin, loadChat, (req, res) => {
    const { chat } = req;
    const messages = db.prepare(`SELECT * FROM (${MESSAGE} WHERE m.chat_id = ? ORDER BY m.id DESC LIMIT 500) ORDER BY id`).all(chat.id);
    markRead(chat, messages);
    res.locals.unread = unreadCount(db, req.user.id);
    res.render('chat', {
      title: `${chat.otherName}, ${chat.title}`, chat, messages: messages.map(forClient(req.user.id, chat)),
      swapOn: swapIsOn(chat), swapBooks: booksToOffer(db, chat.taker_id),
      blocked: isBlocked(db, req.user.id, chat.otherId),
      iBlocked: Boolean(db.prepare('SELECT 1 FROM blocks WHERE blocker_id = ? AND blocked_id = ?').get(req.user.id, chat.otherId)),
      reported: req.query.reported === '1',
    });
  });

  app.get('/chats/:id/messages', needLogin, loadChat, (req, res) => {
    const messages = messagesAfter(req.chat.id, Number.parseInt(req.query.after, 10) || 0);
    markRead(req.chat, messages);
    res.set('Cache-Control', 'no-store').json({ messages: messages.map(forClient(req.user.id, req.chat)) });
  });

  app.post('/chats/:id/messages', needLogin, sending, loadChat, (req, res) => {
    const { chat } = req;
    const json = req.get('accept') === 'application/json';
    const message = isBlocked(db, req.user.id, chat.otherId)
      ? { error: 'You can no longer message each other.' } : readMessage(req.body, chat.taker_id);
    if (message.error) {
      return json ? res.status(400).json({ error: message.error })
        : res.status(400).render('message', { title: 'Message not sent', text: message.error });
    }
    send(chat, req.user, message);
    if (json) return res.status(201).json({ ok: true });
    res.redirect(`/chats/${chat.id}`);
  });

  // The owner decides who the book goes to.
  app.post('/chats/:id/book', needLogin, sending, loadChat, (req, res, next) => {
    const { chat } = req;
    if (!chat.iAmOwner || chat.status === 'removed') return next();
    const notes = {
      reserved: `${chat.owner_name} kept this book for ${chat.taker_name}.`,
      given: `${chat.owner_name} marked this book as given.`,
      available: `${chat.owner_name} made this book available again.`,
    };
    const status = Object.hasOwn(notes, req.body.status) ? req.body.status : null;
    if (status === 'given' && swapIsOn(chat)) {
      finishSwap(db, chat);
    } else if (status === 'reserved' && swapIsOn(chat)) {
      return res.redirect(`/chats/${chat.id}`); // already kept for them, by the exchange
    } else if (status) {
      endSwap(db, { id: chat.book_id, status: chat.status, reserved_chat_id: chat.reserved_chat_id }, req.user.id);
      db.prepare('UPDATE chats SET swap_book_id = NULL WHERE id = ?').run(chat.id);
      db.prepare('UPDATE books SET status = ?, reserved_chat_id = ? WHERE id = ?')
        .run(status, status === 'available' ? null : chat.id, chat.book_id);
    }
    if (status) {
      if (!isBlocked(db, req.user.id, chat.otherId)) send(chat, req.user, { kind: 'status', body: notes[status] });
    }
    res.redirect(`/chats/${chat.id}`);
  });

  // Either person can agree to the other's exchange offer, call it off, or say it is done.
  app.post('/chats/:id/swap', needLogin, sending, loadChat, (req, res) => {
    const { chat } = req;
    const stop = (text) => res.status(400).render('message', { title: 'Exchange not changed', text });
    if (req.body.action === 'agree') {
      if (isBlocked(db, req.user.id, chat.otherId)) return stop('You can no longer message each other.');
      const note = agreeSwap(db, chat, String(req.body.message), req.user);
      if (!note) return stop('One of the two books is no longer available. Go back to the chat and choose another.');
      send(chat, req.user, { kind: 'status', body: note });
    } else if (swapIsOn(chat) && req.body.action === 'done') {
      finishSwap(db, chat);
      addStatus(db, chat.id, req.user.id, `${req.user.name} marked the exchange as done.`);
    } else if (swapIsOn(chat) && req.body.action === 'cancel') {
      endSwap(db, { id: chat.book_id, status: chat.status, reserved_chat_id: chat.reserved_chat_id }, req.user.id);
    }
    res.redirect(`/chats/${chat.id}`);
  });

  app.post('/chats/:id/block', needLogin, loadChat, (req, res) => {
    db.prepare(req.body.undo
      ? 'DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?'
      : 'INSERT OR IGNORE INTO blocks (blocker_id, blocked_id) VALUES (?, ?)').run(req.user.id, req.chat.otherId);
    res.redirect(`/chats/${req.chat.id}`);
  });

  app.post('/chats/:id/report', needLogin, limiter(ctx, { minutes: 60, max: 10 }), loadChat, (req, res) => {
    db.prepare('INSERT INTO reports (reporter_id, reported_id, book_id, reason, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(req.user.id, req.chat.otherId, req.chat.book_id, `In chat: ${block(req.body.reason, 500) || 'No reason given'}`, Date.now());
    res.redirect(`/chats/${req.chat.id}?reported=1`);
  });
}
