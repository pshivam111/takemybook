import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import sharp from 'sharp';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { amount, safeNext } from '../src/forms.js';
import { getLocale, preferredLanguage, UI_LANGUAGES } from '../src/i18n.js';
import { bars, visitStats } from '../src/visits.js';
import { siteTexts } from './texts.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmb-'));
const mails = [];
const mailTransport = {
  name: 'test', version: '1',
  send(mail, done) { mails.push(mail.data); done(null, { messageId: 'x' }); },
};
let app; let server; let base;

before(async () => {
  app = createApp({ dataDir, baseUrl: 'https://takemybook.in', mailTransport, rateLimits: false });
  server = app.listen(0);
  await new Promise((resolve) => { server.once('listening', resolve); });
  base = `http://localhost:${server.address().port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
  app.locals.db.close();
  fs.rmSync(dataDir, { recursive: true });
});

class Visitor {
  cookie = '';

  async go(url, { form, multipart, headers = {} } = {}) {
    const body = form ? new URLSearchParams(form) : multipart;
    const res = await fetch(base + url, {
      method: body ? 'POST' : 'GET', body, redirect: 'manual', headers: { cookie: this.cookie, origin: base, ...headers },
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    return { status: res.status, to: res.headers.get('location'), text: await res.text(), setCookie: set };
  }

  static async join(name, extra = {}) {
    const v = new Visitor();
    v.email = `${name.toLowerCase()}@example.com`;
    const res = await v.go('/signup', { form: { name, email: v.email, city: 'Pune', country: 'IN', password: 'long enough', ...extra } });
    assert.equal(res.status, 302, res.text);
    return v;
  }

  async list(fields = {}, photos = []) {
    const data = new FormData();
    const all = {
      title: 'Godan', author: 'Premchand', category: 'Novels & stories', language: 'Hindi', condition: 'good',
      price_type: 'free', handover: 'both', courier_cost: 'discuss', city: 'Pune', country: 'IN', currency: 'INR', ...fields,
    };
    for (const [k, v] of Object.entries(all)) data.set(k, v);
    for (const p of photos) data.append('photos', new Blob([p]), 'p.jpg');
    const res = await this.go('/books', { multipart: data });
    return { ...res, id: Number(res.to?.match(/^\/books\/(\d+)/)?.[1]) };
  }
}
const photo = () => sharp({ create: { width: 3000, height: 2000, channels: 3, background: 'red' } })
  .withExif({ IFD0: { Copyright: 'secret-metadata' } }).jpeg().toBuffer();

test('every public page opens, including with an empty shelf', async () => {
  const v = new Visitor();
  for (const url of ['/', '/books', '/login', '/signup', '/forgot', '/safety', '/privacy', '/exchange', '/help', '/robots.txt', '/sitemap.xml', '/static/style.css', '/fonts/mukta/mukta-latin-400-normal.woff2']) {
    assert.equal((await v.go(url)).status, 200, url);
  }
  assert.equal((await v.go('/nope')).status, 404);
  assert.equal((await v.go('/admin')).status, 404);
  assert.equal((await v.go('/books/new')).to, '/login?next=%2Fbooks%2Fnew');
});

test('list, search, request, chat, keep and give a book', async () => {
  const owner = await Visitor.join('Owner');
  const taker = await Visitor.join('Taker');
  const nosy = await Visitor.join('Nosy');
  const { id } = await owner.list({ title: 'गोदान 100%', price_type: 'price', price: '120', isbn: '978-81-7028-001-9' }, [await photo()]);
  assert.ok(id);

  const finds = async (query) => (await taker.go(`/books?${query}`)).text.includes(`href="/books/${id}"`);
  assert.ok(await finds(`q=${encodeURIComponent('गोदान')}`));
  assert.ok(await finds('q=premchand'));
  assert.ok(await finds('q=978-8170280019'));
  assert.ok(await finds('q=100%25&city=pun&courier=1'));
  assert.ok(!await finds('q=100_'));
  assert.ok(!await finds('city=Delhi'));
  assert.ok(!await finds('free=1'));

  const page = await taker.go(`/books/${id}`);
  assert.match(page.text, /₹120/);
  assert.ok(!page.text.includes(owner.email), 'emails stay private');

  mails.length = 0;
  const asked = await taker.go(`/books/${id}/request`, { form: { want: 'offer', amount: '80', body: 'Courier to Delhi?' } });
  const chat = asked.to;
  assert.match(chat, /^\/chats\/\d+$/);
  await taker.go(`${chat}/messages`, { form: { body: 'Second <b>message</b>' } });
  await new Promise((r) => { setTimeout(r, 50); });
  assert.deepEqual(mails.map((m) => m.to), [owner.email], 'one email, not one per message');

  assert.match((await owner.go('/')).text, /class="count">1</);
  const seen = await owner.go(chat);
  assert.match(seen.text, /₹80/);
  assert.match(seen.text, /&lt;b&gt;message/);
  assert.doesNotMatch((await owner.go('/')).text, /class="count"/);

  for (const url of [chat, `${chat}/messages`]) assert.equal((await nosy.go(url)).status, 404);
  assert.equal((await nosy.go(`${chat}/messages`, { form: { body: 'hi' } })).status, 404);
  assert.equal((await taker.go(`${chat}/book`, { form: { status: 'given' } })).status, 404, 'only the owner decides');

  await owner.go(`${chat}/book`, { form: { status: 'reserved' } });
  assert.match((await taker.go(chat)).text, /Kept for you/);
  assert.ok(!await finds('q=premchand'));
  await owner.go(`${chat}/book`, { form: { status: 'given' } });
  assert.match((await taker.go(`/books/${id}`)).text, /Already given/);
  assert.equal((await nosy.go(`/books/${id}/request`, { form: { want: 'asking' } })).status, 404);
});

test('photos are shrunk and lose their metadata; fake photos are refused', async () => {
  const v = await Visitor.join('Snap');
  const { id } = await v.list({}, [await photo()]);
  const file = (await v.go(`/books/${id}`)).text.match(/\/photos\/([a-f0-9]+\.webp)/)[1];
  const saved = fs.readFileSync(path.join(dataDir, 'photos', file));
  const meta = await sharp(saved).metadata();
  assert.equal(meta.width, 1200);
  assert.ok(!saved.includes('secret-metadata'));
  const bad = await v.list({}, ['<script>alert(1)</script>']);
  assert.equal(bad.status, 400);
  assert.match(bad.text, /could not be read/);
  assert.equal((await v.list({}, Array(5).fill('x'))).status, 413);
  await v.go(`/books/${id}/delete`, { form: {} });
  assert.ok(!fs.existsSync(path.join(dataDir, 'photos', file)));
  assert.equal((await v.go(`/books/${id}`)).status, 404);
});

test('people can change only their own books', async () => {
  const a = await Visitor.join('Mine');
  const b = await Visitor.join('Other');
  const { id } = await a.list();
  for (const action of ['edit', 'status', 'delete']) {
    assert.equal((await b.go(`/books/${id}/${action}`, { form: { status: 'given' } })).status, 404, action);
  }
  assert.equal((await a.go(`/books/${id}/request`, { form: { want: 'asking' } })).status, 404, 'cannot ask for your own book');
  const edit = await a.go(`/books/${id}/edit`, { multipart: (() => {
    const d = new FormData();
    for (const [k, v] of Object.entries({ title: 'Gaban', category: 'Other', language: 'Hindi', condition: 'worn', price_type: 'price', price: '50', handover: 'pickup', city: 'Agra', country: 'IN', currency: 'INR' })) d.set(k, v);
    return d;
  })() });
  assert.equal(edit.to, `/books/${id}`);
  assert.match((await b.go(`/books/${id}`)).text, /Gaban[\s\S]*₹50[\s\S]*Agra/);
});

test('bad listings are explained and keep what was typed', async () => {
  const v = await Visitor.join('Typo');
  const res = await v.list({ price_type: 'price', price: '-5' });
  assert.equal(res.status, 400);
  assert.match(res.text, /Enter a whole amount from 1 to/);
  assert.match(res.text, /value="Godan"/);
});

test('blocking stops messages both ways, and can be undone', async () => {
  const a = await Visitor.join('Blocker');
  const b = await Visitor.join('Blocked');
  const { id } = await a.list();
  const { id: second } = await a.list({ title: 'Another' });
  const chat = (await b.go(`/books/${id}/request`, { form: { want: 'asking' } })).to;
  await a.go(`${chat}/block`, { form: { x: 1 } });
  assert.equal((await b.go(`${chat}/messages`, { form: { body: 'hey' } })).status, 400);
  assert.equal((await b.go(`/books/${second}/request`, { form: { want: 'asking' } })).status, 400);
  await b.go(`${chat}/block`, { form: { undo: 1 } });
  assert.equal((await b.go(`${chat}/messages`, { form: { body: 'hey' } })).status, 400, 'only the blocker can undo');
  await a.go(`${chat}/block`, { form: { undo: 1 } });
  assert.equal((await b.go(`${chat}/messages`, { form: { body: 'hey' } })).status, 302);
});

test('reports reach the admin, who can remove a book and ban a person', async () => {
  const admin = await Visitor.join('Boss');
  const bad = await Visitor.join('Spammer');
  const { db } = app.locals;
  db.prepare('UPDATE users SET is_admin = 1 WHERE email = ?').run(admin.email);
  const { id } = await bad.list({ title: 'Not a book' });
  assert.equal((await admin.go(`/books/${id}/report`, { form: { reason: 'Spam listing' } })).status, 302);
  const page = await admin.go('/admin');
  assert.match(page.text, /Spam listing/);
  assert.ok(page.text.includes(bad.email), 'the admin can see who has joined');
  assert.match(page.text, /1 book listed, 0 books asked for/);
  const report = page.text.match(/\/admin\/reports\/(\d+)/)[0];
  assert.equal((await bad.go(report, { form: { action: 'dismiss' } })).status, 404);
  await admin.go(report, { form: { action: 'ban' } });
  assert.equal((await bad.go('/my-books')).status, 302);
  assert.match((await admin.go('/admin')).text, /Spammer<\/strong>[^]*?Banned/);
  assert.equal((await bad.go('/admin')).status, 404, 'nobody else can');
  assert.equal((await admin.go(`/books/${id}`)).status, 404);
  assert.equal((await bad.go('/login', { form: { email: bad.email, password: 'long enough' } })).status, 400);
});

test('login, password reset and logout', async () => {
  const v = await Visitor.join('Forgetful');
  const old = v.cookie;
  const wrong = await new Visitor().go('/login', { form: { email: v.email, password: 'nope nope' } });
  assert.equal(wrong.status, 400);
  const good = await new Visitor().go('/login', { form: { email: v.email.toUpperCase(), password: 'long enough', next: '//evil.example' } });
  assert.equal(good.to, '/');
  assert.match(good.setCookie, /HttpOnly; Secure; SameSite=Lax/);

  mails.length = 0;
  await v.go('/forgot', { form: { email: v.email } });
  await v.go('/forgot', { form: { email: 'nobody@example.com' } });
  await new Promise((r) => { setTimeout(r, 50); });
  assert.equal(mails.length, 1);
  const link = mails[0].text.match(/https:\/\/takemybook\.in(\/reset\/\S+)/)[1];
  assert.equal((await v.go(link)).status, 200);
  assert.equal((await v.go(link, { form: { password: 'brand new pass' } })).to, '/login?reset=1');
  assert.equal((await v.go(link)).status, 400, 'works once');
  v.cookie = old;
  assert.equal((await v.go('/my-books')).status, 302, 'old logins are closed');
  assert.equal((await v.go('/login', { form: { email: v.email, password: 'brand new pass' } })).status, 302);
  const live = v.cookie;
  await v.go('/logout', { form: { x: 1 } });
  v.cookie = live;
  assert.equal((await v.go('/my-books')).status, 302);
});

test('an account can be changed and deleted', async () => {
  const v = await Visitor.join('Leaver');
  const { id } = await v.list();
  await v.go('/account', { form: { name: 'New Name', city: 'Goa' } });
  assert.match((await v.go('/account')).text, /value="New Name"/);
  assert.equal((await v.go('/account/delete', { form: { password: 'wrong' } })).status, 400);
  assert.equal((await v.go('/account/delete', { form: { password: 'long enough' } })).to, '/');
  assert.equal((await new Visitor().go(`/books/${id}`)).status, 404);
});

test('exchange: offer, agree, call off, finish', async () => {
  const a = await Visitor.join('Anu');
  const b = await Visitor.join('Bela');
  const c = await Visitor.join('Chetan');
  const status = (id) => app.locals.db.prepare('SELECT status FROM books WHERE id = ?').pluck().get(id);
  const { id: want } = await a.list({ title: 'Wanted book', price_type: 'exchange', wants: 'Any mystery' });
  const { id: either } = await a.list({ title: 'Either book', price_type: 'either', price: '70' });
  const { id: plain } = await a.list({ title: 'Plain free book' });
  assert.equal((await a.list({ price_type: 'either' })).status, 400, 'either needs a price');

  const free = (await b.go('/books?free=1')).text;
  assert.ok(free.includes(`/books/${plain}"`) && !free.includes(`/books/${want}"`), 'an exchange is not free');
  const open = (await b.go('/books?exchange=1')).text;
  assert.ok(open.includes(`/books/${want}"`) && open.includes('₹70 or exchange') && !open.includes(`/books/${plain}"`));

  // Someone with no books is sent to list one, and comes straight back.
  assert.match((await b.go(`/books/${want}`)).text, new RegExp(`swap_for=${want}`));
  const listed = await b.list({ title: 'Bela mystery', price_type: 'exchange', swap_for: want });
  assert.match(listed.to, new RegExp(`^/books/${want}\\?offer=\\d+#ask$`));
  const mystery = Number(listed.to.match(/offer=(\d+)/)[1]);
  const { id: second } = await b.list({ title: 'Bela second' });
  assert.equal((await b.go(`/books/${want}/request`, { form: { want: 'swap', swap_book: plain } })).status, 400, 'only your own books');

  const chat = (await b.go(`/books/${want}/request`, { form: { want: 'swap', swap_book: mystery, body: 'Swap?' } })).to;
  const lastMessage = () => app.locals.db.prepare('SELECT MAX(id) FROM messages WHERE chat_id = ?').pluck().get(chat.split('/')[2]);
  const first = lastMessage();
  assert.match((await a.go('/chats')).text, /Exchange: Bela mystery/);
  assert.match((await a.go(chat)).text, />Agree to exchange</);
  assert.doesNotMatch((await b.go(chat)).text, />Agree to exchange</);
  const agree = (who, message) => who.go(`${chat}/swap`, { form: { action: 'agree', message } });
  assert.equal((await agree(b, first)).status, 400, 'you cannot agree to your own offer');
  assert.equal((await agree(c, first)).status, 404);

  // The owner looks through the other shelf and asks for a different book.
  const shelf = (path) => c.go(path);
  const bela = (await a.go(chat)).text.match(/\/people\/\d+/)[0];
  assert.ok((await shelf(`${bela}?q=second`)).text.includes('Bela second'));
  assert.ok(!(await shelf(`${bela}?q=second`)).text.includes('Bela mystery'));
  await a.go(`${chat}/messages`, { form: { kind: 'swap', swap_book: second } });
  assert.equal((await agree(b, lastMessage())).status, 302);
  assert.deepEqual([status(want), status(second), status(mystery)], ['reserved', 'reserved', 'available']);
  assert.match((await a.go(chat)).text, /Exchange agreed for[^]*Bela second/);
  assert.equal((await agree(a, first)).status, 400, 'one exchange at a time');

  // Taking one book back frees the other.
  await b.go(`/books/${second}/status`, { form: { status: 'available' } });
  assert.deepEqual([status(want), status(second)], ['available', 'available']);
  assert.match((await a.go(chat)).text, /called off/);
  await agree(a, first);
  await a.go(`${chat}/swap`, { form: { action: 'cancel' } });
  assert.deepEqual([status(want), status(mystery)], ['available', 'available']);

  // Keeping the book for someone else also frees the other one.
  await agree(a, first);
  const other = (await c.go(`/books/${want}/request`, { form: { want: 'offer', amount: '90' } })).to;
  await a.go(`${other}/book`, { form: { status: 'reserved' } });
  assert.deepEqual([status(want), status(mystery)], ['reserved', 'available']);
  assert.equal((await agree(a, first)).status, 400, 'it is kept for someone else now');
  await a.go(`${other}/book`, { form: { status: 'available' } });

  await agree(a, first);
  await b.go(`${chat}/swap`, { form: { action: 'done' } });
  assert.deepEqual([status(want), status(mystery)], ['given', 'given']);
  assert.match((await b.go(chat)).text, /Exchange done/);

  // Deleting a held book frees the other one too.
  const again = (await b.go(`/books/${either}/request`, { form: { want: 'swap', swap_book: second } })).to;
  const id = app.locals.db.prepare('SELECT MAX(id) FROM messages').pluck().get();
  await a.go(`${again}/swap`, { form: { action: 'agree', message: id } });
  assert.equal(status(either), 'reserved');
  await b.go(`/books/${second}/delete`, { form: {} });
  assert.deepEqual([status(either), status(second)], ['available', 'removed']);
  assert.equal((await a.go(again)).status, 200);
});

test('people with nothing listed are not shown to strangers', async () => {
  const quiet = await Visitor.join('Quiet');
  const id = app.locals.db.prepare('SELECT id FROM users WHERE email = ?').pluck().get(quiet.email);
  assert.equal((await new Visitor().go(`/people/${id}`)).status, 404);
  assert.equal((await quiet.go(`/people/${id}`)).status, 200);
});

test('forms sent from other sites are refused', async () => {
  const v = await Visitor.join('Careful');
  for (const headers of [{ origin: 'https://evil.example' }, { 'sec-fetch-site': 'cross-site' }, { origin: 'null' }]) {
    assert.equal((await v.go('/logout', { form: { x: 1 }, headers })).status, 403);
  }
  assert.equal(safeNext('/books/3?a=b'), '/books/3?a=b');
  for (const bad of ['//x.com', '/\\x.com', 'https://x.com', '/a\nb', undefined, ['/a']]) assert.equal(safeNext(bad), '/');
});

test('every language has every text, with the same values and links', () => {
  const texts = siteTexts();
  assert.ok(texts.length > 250);
  const marks = (text) => (text.match(/\{\w+\}|[[\]]/g) || []).sort().join();
  for (const lang of Object.keys(UI_LANGUAGES).filter((code) => code !== 'en')) {
    const lines = JSON.parse(fs.readFileSync(new URL(`../src/locales/${lang}.json`, import.meta.url), 'utf8'));
    assert.deepEqual(texts.filter((text) => !lines[text]), [], `missing in ${lang}`);
    assert.deepEqual(Object.keys(lines).filter((text) => !texts.includes(text)), [], `no longer used in ${lang}`);
    for (const [text, line] of Object.entries(lines)) {
      if (typeof line === 'string') assert.equal(marks(line), marks(text), `${lang}: ${text}`);
      else for (const n of [0, 1, 2, 3, 11, 100]) assert.ok(getLocale(lang).count(n, '', text), `${lang}: ${text} ${n}`);
    }
  }
  assert.equal(preferredLanguage('de-DE,pt-BR;q=0.8,en;q=0.9'), 'en');
  assert.equal(preferredLanguage('de,constructor'), 'en');
});

test('pages open in every language, and the choice is kept', async () => {
  const v = await Visitor.join('Polyglot');
  const { id } = await v.list({ title: 'Kokoro', price_type: 'either', price: '5' });
  for (const lang of Object.keys(UI_LANGUAGES)) {
    const headers = { 'accept-language': lang };
    for (const url of ['/', '/books', `/books/${id}`, '/signup', '/login', '/forgot', '/safety', '/privacy', '/exchange?q=a', '/help', '/nope']) {
      const { text } = await new Visitor().go(url, { headers });
      assert.match(text, new RegExp(`<html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}"`), url);
      assert.doesNotMatch(text, /undefined|\[object/, `${lang} ${url}`);
    }
  }
  const session = v.cookie;
  const set = await v.go('/language', { form: { lang: 'es', next: '/my-books' } });
  assert.equal(set.to, '/my-books');
  for (const cookie of [`${session}; ${set.setCookie.split(';')[0]}`, session]) {
    v.cookie = cookie;
    for (const url of ['/my-books', '/books/new', `/books/${id}/edit`, '/chats', '/account']) {
      assert.match((await v.go(url)).text, /<html lang="es"/, 'also on another device');
    }
  }
  assert.equal((await v.go('/language', { form: { lang: 'constructor', next: '//evil.example' } })).to, '/');
});

test('people in different countries and languages can deal with each other', async () => {
  const yuki = await Visitor.join('Yuki', { city: 'Ōsaka', country: 'JP' });
  const lucia = await Visitor.join('Lucía', { city: 'Madrid', country: 'ES' });
  assert.equal((await new Visitor().go('/signup', { form: { name: 'X', email: 'x@example.com', city: 'Y', password: 'long enough' } })).status, 400);
  app.locals.db.prepare("UPDATE users SET lang = 'es' WHERE email = ?").run(lucia.email);

  const form = (await yuki.go('/books/new')).text;
  assert.match(form, /value="JPY" selected/);
  const { id } = await yuki.list({ title: 'ÉTRANGER', city: 'Ōsaka', country: 'JP', currency: 'JPY', price_type: 'price', price: '1,500', abroad: '1' });
  const { id: near } = await yuki.list({ title: 'Étranger near', city: 'Kyoto', country: 'JP', handover: 'pickup', abroad: '1' });
  const finds = async (query) => {
    const { text } = await lucia.go(`/books?${query}`);
    return [id, near].map((n) => text.includes(`href="/books/${n}"`));
  };
  assert.deepEqual(await finds('q=etranger'), [true, true], 'accents and capitals do not matter');
  assert.deepEqual(await finds('city=osaka&country=JP'), [true, false]);
  assert.deepEqual(await finds('country=ES'), [false, false]);
  assert.deepEqual(await finds('abroad=1&q=etranger'), [true, false], 'meeting only cannot go abroad');

  const page = (await lucia.go(`/books/${id}`)).text;
  assert.match(page, /1500\s*JPY/);
  assert.match(page, /Ōsaka, Japón/);
  assert.doesNotMatch((await yuki.go(`/books/${id}`)).text, /Ōsaka, Japan<\/bdi>/, 'no country for people who live there');

  const chat = (await lucia.go(`/books/${id}/request`, { form: { want: 'offer', amount: '900' } })).to;
  mails.length = 0;
  await yuki.go(`${chat}/book`, { form: { status: 'reserved' } });
  await new Promise((done) => { setTimeout(done, 50); });
  assert.match(mails[0].subject, /te ha escrito sobre/, 'emails are in the reader’s language');
  assert.match((await lucia.go(chat)).text, /Yuki ha reservado este libro para Lucía\./);
  assert.match((await yuki.go(chat)).text, /Offer: JP¥900[^]*Yuki kept this book for Lucía\./);
});

test('amounts are read safely in every style', () => {
  for (const [typed, value] of [['1200', 1200], ['1,200', 1200], ['1.200', 1200], ['1,20,000', 120000], ['1 200', 1200], ['€ 15', 15], ['१२०', 120], ['١٬٢٠٠', 1200]]) {
    assert.equal(amount(typed, 1e8), value, typed);
  }
  for (const typed of ['4.50', '4,5', '-5', '', 'abc', '1e5', '999999999']) assert.equal(amount(typed, 1e8 - 1), null, typed);
});

test('a database from when the site was only for India still works', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmb-old-'));
  const old = openDb(dir);
  for (const [table, column] of [['users', 'country'], ['users', 'lang'], ['books', 'country'], ['books', 'currency'], ['books', 'abroad'], ['messages', 'currency'], ['messages', 'params'], ['users', 'swaps_only'], ['users', 'looking_for'], ['chats', 'swapped']]) {
    old.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  }
  old.exec(`INSERT INTO users (name, email, password, city, created_at) VALUES ('A', 'a@example.com', 'x', 'Pune', 1);
    INSERT INTO books (user_id, title, category, language, condition, price, handover, courier_cost, city, created_at)
    VALUES (1, 'B', 'School & NCERT', 'Hindi', 'good', 50, 'both', 'discuss', 'Pune', 1);
    INSERT INTO users (name, email, password, city, created_at) VALUES ('C', 'c@example.com', 'x', 'Pune', 1);
    INSERT INTO chats (book_id, owner_id, taker_id, swap_book_id) VALUES (1, 1, 2, 1);
    UPDATE books SET status = 'given', reserved_chat_id = 1`);
  old.close();
  const db = openDb(dir);
  const book = db.prepare('SELECT price, currency, country, category FROM books').get();
  assert.deepEqual(book, { price: 50, currency: 'INR', country: 'IN', category: 'School books' });
  assert.equal(db.prepare('SELECT swapped FROM chats').pluck().get(), 1, 'finished exchanges are still counted');
  assert.deepEqual(db.prepare('SELECT country, lang FROM users').get(), { country: 'IN', lang: 'en' });
  db.close();
  fs.rmSync(dir, { recursive: true });
});

test('the privacy page shows a contact only when one is set', async () => {
  const plain = (await new Visitor().go('/privacy')).text;
  assert.doesNotMatch(plain, /mailto:|This site is run by/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmb-privacy-'));
  const other = createApp({ dataDir: dir, baseUrl: 'http://localhost', contactEmail: 'privacy@example.com', siteOwner: 'A <b>' });
  const listening = other.listen(0);
  await new Promise((done) => { listening.once('listening', done); });
  const text = await (await fetch(`http://localhost:${listening.address().port}/privacy`)).text();
  listening.closeAllConnections();
  listening.close();
  other.locals.db.close();
  fs.rmSync(dir, { recursive: true });
  assert.match(text, /href="mailto:privacy@example\.com">privacy@example\.com</);
  assert.match(text, /run by A &lt;b&gt;\./);
  assert.match(plain, /An email company/);
  assert.doesNotMatch(text, /An email company/, 'only when email is switched on');
});

test('visitors are counted once a day, without admins or bots, and the counts stay', async () => {
  const { db } = app.locals;
  const before = visitStats(db).totals[0];
  assert.deepEqual(before, { name: 'Today', visitors: 0, pages: 0 });
  const visit = (v, page, agent) => v.go('/visit', { form: { page }, headers: { 'user-agent': agent } });
  const [a, b] = [new Visitor(), new Visitor()];
  const seller = await Visitor.join('Counted');
  const { id } = await seller.list({ title: 'Counted book' });
  assert.equal((await visit(a, '/', 'Phone A')).status, 204);
  await visit(a, `/books/${id}`, 'Phone A');
  await visit(b, '/reset/secret-token', 'Phone B');
  await visit(b, '/', 'Googlebot/2.1');
  const boss = await Visitor.join('Counter');
  db.prepare('UPDATE users SET is_admin = 1 WHERE email = ?').run(boss.email);
  await visit(boss, '/', 'Phone C');
  assert.equal((await new Visitor().go('/visit', { form: { page: '/' }, headers: { origin: 'https://evil.example' } })).status, 403);
  assert.deepEqual(visitStats(db).totals[0], { name: 'Today', visitors: 2, pages: 3 });
  const stored = JSON.stringify([db.prepare('SELECT * FROM visits').all(), db.prepare('SELECT * FROM page_visits').all()]);
  assert.doesNotMatch(stored, /secret-token|Phone|127\.0\.0|::/, 'nothing about the person is stored');

  // The next day the same phone gets another code, and the old count is still there.
  const key = db.prepare('SELECT key FROM visit_key').pluck().get();
  db.prepare("UPDATE visit_key SET day = '2020-01-01'").run();
  db.prepare("UPDATE visits SET day = '2020-01-01'").run();
  await visit(a, '/', 'Phone A');
  assert.notEqual(db.prepare('SELECT key FROM visit_key').pluck().get(), key);
  assert.equal(db.prepare('SELECT COUNT(DISTINCT code) FROM visits').pluck().get(), 3);
  const { totals, visitors, since } = visitStats(db);
  assert.equal(since, '1 Jan 2020');
  assert.deepEqual([totals[0].visitors, totals[3].visitors, totals[3].pages], [1, 3, 4]);
  assert.equal(visitors.unit, 'month');
  assert.equal(visitors.bars.reduce((sum, bar) => sum + bar.value, 0), 3);
  const page = (await boss.go('/admin')).text;
  assert.match(page, /Counted book/);
  assert.doesNotMatch(page, /NaN|undefined/);
});

test('the graph covers every day, week or month from the first to the last', () => {
  const days = new Map([['2027-01-01', { value: 3 }], ['2027-03-01', { value: 41 }]]);
  for (const [last, unit, count] of [['2027-01-01', 'day', 1], ['2027-04-02', 'day', 92], ['2027-04-03', 'week', 14], ['2029-01-01', 'month', 25]]) {
    const chart = bars(days, '2027-01-01', last);
    assert.deepEqual([chart.unit, chart.bars.length], [unit, count], last);
    assert.ok(chart.top >= Math.max(...chart.bars.map((b) => b.value)) && Number.isInteger(chart.top / 2));
  }
});

test('an exchange-only profile: no money offers, a wish list, and a place among people who exchange', async () => {
  const { db } = app.locals;
  const esha = await Visitor.join('Esha', { city: 'Nashik' });
  const farid = await Visitor.join('Farid', { city: 'Nashik' });
  const gita = await Visitor.join('Gita', { city: 'Oslo', country: 'NO' });
  const idOf = (v) => db.prepare('SELECT id FROM users WHERE email = ?').pluck().get(v.email);
  const people = async (v, query = '') => [...(await v.go(`/exchange?${query}`)).text.matchAll(/<h2><a href="\/people\/(\d+)"/g)].map((m) => Number(m[1]));

  const { id: priced } = await esha.list({ title: 'Priced before', price_type: 'price', price: '90' });
  assert.ok(!(await people(farid)).includes(idOf(esha)), 'only people with a book open to exchange');
  assert.match((await esha.go('/books/new')).text, /value="free" checked/);
  await esha.go('/account/exchange', { form: { swaps_only: '1', looking_for: 'Byomkesh  Bakshi <b>' } });
  assert.match((await esha.go('/books/new')).text, /value="exchange" checked/);
  assert.match((await esha.go('/account')).text, /action="\/account\/exchange-books"/);
  assert.match((await farid.go(`/books/${priced}`)).text, /I’ll pay ₹90/, 'a price stays until the owner changes it');
  await esha.go('/account/exchange-books', { form: { x: 1 } });
  assert.deepEqual(db.prepare('SELECT price, exchange FROM books WHERE id = ?').get(priced), { price: 0, exchange: 'only' });
  assert.doesNotMatch((await esha.go('/account')).text, /action="\/account\/exchange-books"/);

  // Without a book of their own, people can only write. With one, they can only offer that.
  const bare = (await farid.go(`/books/${priced}`)).text;
  assert.match(bare, /list a book you have/);
  assert.match(bare, /Byomkesh Bakshi &lt;b&gt;/);
  assert.doesNotMatch(bare, /name="amount"|offer a price|name="want"/);
  const { id: mine } = await farid.list({ title: 'Farid book', price_type: 'exchange', wants: 'Cookery' });
  assert.match((await farid.go(`/books/${priced}`)).text, /type="hidden" name="want" value="swap"/);
  for (const want of ['offer', 'free']) {
    const refused = await farid.go(`/books/${priced}/request`, { form: { want, amount: '50' } });
    assert.equal(refused.status, 400);
    assert.match(refused.text, /only exchanges books/);
  }
  const chat = (await farid.go(`/books/${priced}/request`, { form: { want: 'swap', swap_book: mine } })).to;
  assert.doesNotMatch((await farid.go(chat)).text, /Offer a price/);
  assert.equal((await farid.go(`${chat}/messages`, { form: { kind: 'offer', amount: '5' } })).status, 400);

  // The list: search covers what people have and want; the nearest come first.
  await gita.list({ title: 'Gita book', price_type: 'exchange', city: 'Oslo', country: 'NO' });
  assert.ok((await people(gita)).indexOf(idOf(gita)) === 0);
  assert.deepEqual((await people(farid)).slice(0, 2), [idOf(esha), idOf(farid)]);
  assert.deepEqual(await people(farid, 'q=byomkesh'), [idOf(esha)]);
  assert.deepEqual(await people(farid, 'q=cookery'), [idOf(farid)]);
  assert.deepEqual(await people(farid, 'country=NO'), [idOf(gita)]);

  const message = db.prepare('SELECT MAX(id) FROM messages').pluck().get();
  await esha.go(`${chat}/swap`, { form: { action: 'agree', message } });
  assert.doesNotMatch((await farid.go(chat)).text, /exchanges? done</);
  await farid.go(`${chat}/swap`, { form: { action: 'done' } });
  await esha.list({ title: 'Next', price_type: 'exchange' });
  assert.match((await farid.go(`/people/${idOf(esha)}`)).text, /1 exchange done[^]*Exchange only[^]*Byomkesh/);
  await esha.go('/account/exchange', { form: { looking_for: '' } });
  assert.doesNotMatch((await farid.go(`/people/${idOf(esha)}`)).text, /Exchange only|Byomkesh/);
});

test('people can chat with the admin, and get a new password there without email', async () => {
  const { db } = app.locals;
  const admin = await Visitor.join('Keeper');
  db.prepare('UPDATE users SET is_admin = 1 WHERE email = ?').run(admin.email);
  const owner = await Visitor.join('Lender');
  const lost = await Visitor.join('Lost');
  const { id: book } = await owner.list({ title: 'Secret check book' });
  await lost.go(`/books/${book}/request`, { form: { want: 'asking' } });

  // Without logging in: the cookie is what shows the chat, and only in that browser.
  const guest = new Visitor();
  const sent = await guest.go('/help', { form: { email: lost.email, body: 'I forgot my password <b>' } });
  assert.equal(sent.to, '/help');
  assert.match(sent.setCookie, /HttpOnly; Secure; SameSite=Lax/);
  assert.match((await guest.go('/help')).text, /I forgot my password &lt;b&gt;/);
  assert.doesNotMatch((await new Visitor().go('/help')).text, /I forgot my password/);
  assert.equal((await guest.go('/help/reset', { form: { x: 1 } })).status, 404, 'not before the admin allows it');

  const thread = (await admin.go('/admin')).text.match(/\/admin\/help\/\d+/)[0];
  assert.match((await admin.go('/')).text, /class="count">/);
  const view = (await admin.go(thread)).text;
  assert.match(view, /Secret check book \(from Lender\)/);
  for (const v of [guest, lost]) {
    assert.ok([302, 404].includes((await v.go(thread)).status));
    assert.equal((await v.go(`${thread}/messages`)).status, 404);
    assert.equal((await v.go(`${thread}/reset`, { form: { x: 1 } })).status, 404);
  }
  await admin.go(`${thread}/messages`, { form: { body: 'Which book did you ask for?' } });
  const json = JSON.parse((await guest.go('/help/messages?after=0')).text);
  assert.deepEqual(json.messages.map((m) => m.mine), [true, false]);
  await guest.go('/help/messages', { form: { body: 'Secret check book' } });
  await admin.go(`${thread}/reset`, { form: { x: 1 } });
  assert.match((await guest.go('/help')).text, /action="\/help\/reset"/);
  const link = (await guest.go('/help/reset', { form: { x: 1 } })).to;
  assert.match(link, /^\/reset\//);
  assert.equal((await guest.go('/help/reset', { form: { x: 1 } })).status, 404, 'works once');
  assert.equal((await new Visitor().go(link, { form: { password: 'a fresh password' } })).to, '/login?reset=1');
  assert.equal((await new Visitor().go('/login', { form: { email: lost.email, password: 'a fresh password' } })).status, 302);

  // An admin's own password can never be changed this way.
  const thief = new Visitor();
  await thief.go('/help', { form: { email: admin.email, body: 'It is me' } });
  const second = `/admin/help/${db.prepare('SELECT MAX(id) FROM help_threads').pluck().get()}`;
  await admin.go(`${second}/reset`, { form: { x: 1 } });
  assert.equal((await thief.go('/help/reset', { form: { x: 1 } })).status, 404);
  db.prepare('UPDATE help_threads SET reset_until = ?').run(Date.now() + 9e5);
  assert.equal((await thief.go('/help/reset', { form: { x: 1 } })).status, 404);

  // Logged in: the chat belongs to the account, and the answer shows up as unread.
  const asker = await Visitor.join('Asker');
  await asker.go('/help', { form: { body: 'How do I swap?' } });
  const third = `/admin/help/${db.prepare('SELECT MAX(id) FROM help_threads').pluck().get()}`;
  await admin.go(`${third}/messages`, { form: { body: 'Open a book and offer yours.' } });
  assert.match((await asker.go('/chats')).text, /href="\/help"[^]*>New</);
  await asker.go('/help');
  assert.doesNotMatch((await asker.go('/help')).text, /class="count"/);
  await admin.go(`${third}/delete`, { form: { x: 1 } });
  assert.match((await asker.go('/help')).text, /action="\/help"/);
});
