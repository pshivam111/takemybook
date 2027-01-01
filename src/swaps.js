// Exchanges: in a chat about the owner's book, the other person's book is offered for it.
// Once agreed, both books are reserved for that chat and chats.swap_book_id holds the offered one.
const HELD = "status = 'reserved' AND reserved_chat_id = ?";

// Exchanges someone has finished, as the owner of either book.
export const SWAPS_DONE = '(SELECT COUNT(*) FROM chats c WHERE c.swapped = 1 AND (c.owner_id = u.id OR c.taker_id = u.id))';

// The text is stored in English with its values, and each person reads it in their own language.
export const addStatus = (db, chatId, senderId, body, params = {}) =>
  db.prepare("INSERT INTO messages (chat_id, sender_id, kind, body, params, created_at) VALUES (?, ?, 'status', ?, ?, ?)")
    .run(chatId, senderId, body, JSON.stringify(params), Date.now());

// Someone who only exchanges cannot be offered money for their exchange-only books.
export const noMoney = (book) => Boolean(book.owner_swaps_only && book.exchange === 'only');

export const swapIsOn = (chat) =>
  Boolean(chat.swap_book_id && chat.status === 'reserved' && chat.reserved_chat_id === chat.id);

// Books of the other person that can be offered in this chat.
export const booksToOffer = (db, userId) =>
  db.prepare("SELECT id, title FROM books WHERE user_id = ? AND status = 'available' ORDER BY id DESC LIMIT 300").all(userId);

export function agreeSwap(db, chat, messageId, user) {
  return db.transaction(() => {
    const offer = db.prepare("SELECT swap_book_id FROM messages WHERE id = ? AND chat_id = ? AND kind = 'swap' AND sender_id != ?")
      .get(messageId, chat.id, user.id);
    const free = "(status = 'available' OR (status = 'reserved' AND reserved_chat_id = ?))";
    const mine = db.prepare(`SELECT title FROM books WHERE id = ? AND ${free}`).get(chat.book_id, chat.id);
    const theirs = offer && db.prepare(`SELECT title FROM books WHERE id = ? AND user_id = ? AND ${free}`)
      .get(offer.swap_book_id, chat.taker_id, chat.id);
    if (!mine || !theirs || swapIsOn(chat)) return null;
    db.prepare("UPDATE books SET status = 'reserved', reserved_chat_id = ? WHERE id IN (?, ?)")
      .run(chat.id, chat.book_id, offer.swap_book_id);
    db.prepare('UPDATE chats SET swap_book_id = ? WHERE id = ?').run(offer.swap_book_id, chat.id);
    return { name: user.name, one: mine.title, two: theirs.title };
  })();
}

export function finishSwap(db, chat) {
  db.prepare(`UPDATE books SET status = 'given' WHERE id IN (?, ?) AND ${HELD}`).run(chat.book_id, chat.swap_book_id, chat.id);
  db.prepare('UPDATE chats SET swapped = 1 WHERE id = ?').run(chat.id);
}

// Call before a book stops being held. Frees the other book too, and says so in the chat.
export function endSwap(db, book, actorId) {
  if (book.status !== 'reserved' || !book.reserved_chat_id) return;
  const chat = db.prepare('SELECT * FROM chats WHERE id = ? AND swap_book_id IS NOT NULL').get(book.reserved_chat_id);
  if (!chat) return;
  db.prepare(`UPDATE books SET status = 'available', reserved_chat_id = NULL WHERE id IN (?, ?) AND ${HELD}`)
    .run(chat.book_id, chat.swap_book_id, chat.id);
  db.prepare('UPDATE chats SET swap_book_id = NULL WHERE id = ?').run(chat.id);
  addStatus(db, chat.id, actorId, 'The exchange was called off. Both books are free again.');
}
