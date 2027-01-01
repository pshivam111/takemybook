export const isFree = (book) => book.price === 0 && book.exchange !== 'only';
export const priceTypeOf = (book) => {
  if (book.exchange === 'only') return 'exchange';
  if (book.exchange === 'also') return 'either';
  return book.price ? 'price' : 'free';
};
export const coverClass = (id) => `cover-${id % 6}`;
