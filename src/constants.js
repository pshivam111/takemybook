// The labels here are shown through t(), so each needs a line in src/locales.
export const CATEGORIES = [
  'School books',
  'Competitive exams',
  'College & textbooks',
  'Novels & stories',
  'Poetry & literature',
  'Children',
  'Comics',
  'Biography & self-help',
  'Religion & spirituality',
  'Other',
];

// Languages a book can be in. The code gives the name in the visitor's language.
export const LANGUAGES = {
  Afrikaans: 'af', Albanian: 'sq', Amharic: 'am', Arabic: 'ar', Armenian: 'hy', Assamese: 'as', Azerbaijani: 'az',
  Basque: 'eu', Belarusian: 'be', Bengali: 'bn', Bosnian: 'bs', Bulgarian: 'bg', Burmese: 'my', Catalan: 'ca',
  Chinese: 'zh', Croatian: 'hr', Czech: 'cs', Danish: 'da', Dutch: 'nl', English: 'en', Esperanto: 'eo', Estonian: 'et',
  Filipino: 'fil', Finnish: 'fi', French: 'fr', Galician: 'gl', Georgian: 'ka', German: 'de', Greek: 'el', Gujarati: 'gu',
  Hausa: 'ha', Hebrew: 'he', Hindi: 'hi', Hungarian: 'hu', Icelandic: 'is', Igbo: 'ig', Indonesian: 'id', Irish: 'ga',
  Italian: 'it', Japanese: 'ja', Kannada: 'kn', Kazakh: 'kk', Khmer: 'km', Konkani: 'kok', Korean: 'ko', Kurdish: 'ku',
  Lao: 'lo', Latin: 'la', Latvian: 'lv', Lithuanian: 'lt', Macedonian: 'mk', Malay: 'ms', Malayalam: 'ml', Marathi: 'mr',
  Mongolian: 'mn', Nepali: 'ne', Norwegian: 'no', Odia: 'or', Pashto: 'ps', Persian: 'fa', Polish: 'pl', Portuguese: 'pt',
  Punjabi: 'pa', Romanian: 'ro', Russian: 'ru', Sanskrit: 'sa', Serbian: 'sr', Sindhi: 'sd', Sinhala: 'si', Slovak: 'sk',
  Slovenian: 'sl', Somali: 'so', Spanish: 'es', Swahili: 'sw', Swedish: 'sv', Tamil: 'ta', Telugu: 'te', Thai: 'th',
  Tibetan: 'bo', Turkish: 'tr', Ukrainian: 'uk', Urdu: 'ur', Uzbek: 'uz', Vietnamese: 'vi', Welsh: 'cy', Yoruba: 'yo',
  Zulu: 'zu', Other: null,
};

export const CONDITIONS = {
  new: 'Like new',
  good: 'Good',
  used: 'Well used, all pages there',
  worn: 'Worn or marked, still readable',
};

export const HANDOVERS = {
  both: 'Meet up or post',
  pickup: 'Meet up only',
  courier: 'By post only',
};

export const COURIER_COST = {
  discuss: 'We’ll decide in chat',
  owner: 'I’ll pay the postage',
  taker: 'The person taking it pays',
};

export const PRICE_TYPES = {
  free: 'Free, just take it',
  price: 'I want a price for it',
  exchange: 'I want to exchange it for another book',
  either: 'A price or an exchange, either is fine',
};

export const MAX_PRICE = 99_999_999; // high enough for currencies such as the rupiah
export const MAX_PHOTOS = 4;
export const MAX_PHOTO_MB = 12;
export const PAGE_SIZE = 24;
