const day = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
const time = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });

export const formatDay = (ms) => day.format(ms);
export const formatTime = (ms) =>
  (day.format(ms) === day.format(Date.now()) ? time.format(ms) : `${day.format(ms)}, ${time.format(ms)}`);
export const rupees = (n) => (n === 0 ? 'Free' : `₹${n.toLocaleString('en-IN')}`);
export const priceLabel = (book) => {
  if (book.exchange === 'only') return 'Exchange';
  return book.exchange === 'also' ? `${rupees(book.price)} or exchange` : rupees(book.price);
};
export const isFree = (book) => book.price === 0 && book.exchange !== 'only';
export const priceTypeOf = (book) => {
  if (book.exchange === 'only') return 'exchange';
  if (book.exchange === 'also') return 'either';
  return book.price ? 'price' : 'free';
};
export const coverClass = (id) => `cover-${id % 6}`;
