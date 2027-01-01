// The site's text. English is written in the pages themselves; src/locales holds the other
// languages, looked up by the English text. A missing line falls back to English.
import fs from 'node:fs';
import { LANGUAGES } from './constants.js';
import { COUNTRIES, CURRENCIES } from './places.js';

// To add a language: add it here and add src/locales/<code>.json. The tests list any missing lines.
export const UI_LANGUAGES = {
  en: { name: 'English', intl: 'en-GB' },
  hi: { name: 'हिन्दी', intl: 'hi-IN' },
  es: { name: 'Español', intl: 'es' },
  fr: { name: 'Français', intl: 'fr' },
  pt: { name: 'Português', intl: 'pt-BR' },
  ar: { name: 'العربية', intl: 'ar-u-nu-latn', dir: 'rtl' },
  zh: { name: '中文', intl: 'zh-CN' },
};

const escape = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function build(lang) {
  const { intl, dir = 'ltr' } = UI_LANGUAGES[lang];
  const lines = lang === 'en' ? {} : JSON.parse(fs.readFileSync(new URL(`./locales/${lang}.json`, import.meta.url), 'utf8'));
  const names = (type) => new Intl.DisplayNames([intl], { type });
  const regions = names('region');
  const currencies = names('currency');
  const tongues = names('language');
  const sorted = (pairs) => pairs.sort((a, b) => a[1].localeCompare(b[1], intl));
  const numbers = new Intl.NumberFormat(intl);
  const day = new Intl.DateTimeFormat(intl, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const time = new Intl.DateTimeFormat(intl, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });

  // In Arabic text, names, titles and amounts in other scripts need marks that keep them in one piece.
  const whole = (value) => (dir === 'rtl' ? `\u2068${value}\u2069` : value);

  const t = (text, values = {}) =>
    (Object.hasOwn(lines, text) ? lines[text] : text)
      .replace(/\{(\w+)\}/g, (all, key) => (Object.hasOwn(values, key) ? whole(String(values[key])) : all));
  // '{n} book' and '{n} books': other languages list a form for each plural category they use.
  const plurals = new Intl.PluralRules(intl);
  const count = (n, one, many) => {
    const forms = Object.hasOwn(lines, many) ? lines[many] : { one, other: many };
    return t(forms[plurals.select(n)] ?? forms.other, { n: numbers.format(n) });
  };
  // HTML for a sentence with links: each [part in brackets] becomes a link to the next address.
  const linked = (text, hrefs, values = {}) => {
    const safe = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, escape(String(value))]));
    const left = [...hrefs];
    return escape(Object.hasOwn(lines, text) ? lines[text] : text)
      .replace(/\[(.+?)\]/g, (all, label) => `<a href="${escape(left.shift())}">${label}</a>`)
      .replace(/\{(\w+)\}/g, (all, key) => (Object.hasOwn(safe, key) ? whole(safe[key]) : all));
  };
  const money = (amount, currency) => whole(new Intl.NumberFormat(dir === 'rtl' ? 'en-GB' : intl, {
    style: 'currency', currency: currency || 'INR', maximumFractionDigits: 0,
  }).format(amount));
  const country = (code) => regions.of(code);
  const bookLanguage = (name) => (LANGUAGES[name] ? tongues.of(LANGUAGES[name]) : t(name));

  return {
    lang,
    intl,
    dir,
    t,
    count,
    linked,
    money,
    country,
    bookLanguage,
    number: (n) => numbers.format(n),
    priceLabel: (book) => {
      if (book.exchange === 'only') return t('Exchange');
      if (book.price === 0) return t('Free');
      const price = money(book.price, book.currency);
      return book.exchange === 'also' ? t('{price} or exchange', { price }) : price;
    },
    // The country is left out for people who live there.
    place: (item, viewer) => (viewer?.country === item.country ? item.city : `${item.city}, ${country(item.country)}`),
    // Shown in UTC first; the script on the page changes it to the visitor's own time zone.
    when: (ms, kind = 'day') =>
      `<time datetime="${new Date(ms).toISOString()}" data-when="${kind}">${escape((kind === 'day' ? day : time).format(ms))}</time>`,
    countryList: sorted(COUNTRIES.map((code) => [code, country(code)])),
    currencyList: CURRENCIES.map((code) => [code, `${code} · ${currencies.of(code)}`]),
    bookLanguageList: [
      ...sorted(Object.keys(LANGUAGES).filter((name) => LANGUAGES[name]).map((name) => [name, bookLanguage(name)])),
      ['Other', t('Other')],
    ],
  };
}

const cache = {};
export const getLocale = (lang) => {
  const known = Object.hasOwn(UI_LANGUAGES, lang) ? lang : 'en';
  return (cache[known] ||= build(known));
};

// The first language in the browser's list that the site has.
export function preferredLanguage(header = '') {
  return header.split(',')
    .map((part) => {
      const [tag, ...rest] = part.trim().split(';');
      const q = Number(rest.find((r) => r.trim().startsWith('q='))?.split('=')[1] ?? 1);
      return { lang: tag.split('-')[0].toLowerCase(), q: Number.isNaN(q) ? 0 : q };
    })
    .filter(({ lang, q }) => q > 0 && Object.hasOwn(UI_LANGUAGES, lang))
    .sort((a, b) => b.q - a.q)[0]?.lang || 'en';
}
