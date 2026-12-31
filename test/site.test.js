import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import sharp from 'sharp';
import { createApp } from '../src/app.js';
import { safeNext } from '../src/forms.js';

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
    const res = await v.go('/signup', { form: { name, email: v.email, city: 'Pune', password: 'long enough', ...extra } });
    assert.equal(res.status, 302, res.text);
    return v;
  }

  async list(fields = {}, photos = []) {
    const data = new FormData();
    const all = {
      title: 'Godan', author: 'Premchand', category: 'Novels & stories', language: 'Hindi', condition: 'good',
      price_type: 'free', handover: 'both', courier_cost: 'discuss', city: 'Pune', ...fields,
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
  for (const url of ['/', '/books', '/login', '/signup', '/forgot', '/safety', '/robots.txt', '/sitemap.xml', '/static/style.css', '/fonts/mukta/mukta-latin-400-normal.woff2']) {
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
  const { id } = await owner.list({ title: 'गोदान 100%', price_type: 'price', price: '1,20', isbn: '978-81-7028-001-9' }, [await photo()]);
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
    for (const [k, v] of Object.entries({ title: 'Gaban', category: 'Other', language: 'Hindi', condition: 'worn', price_type: 'price', price: '50', handover: 'pickup', city: 'Agra' })) d.set(k, v);
    return d;
  })() });
  assert.equal(edit.to, `/books/${id}`);
  assert.match((await b.go(`/books/${id}`)).text, /Gaban[\s\S]*₹50[\s\S]*Agra/);
});

test('bad listings are explained and keep what was typed', async () => {
  const v = await Visitor.join('Typo');
  const res = await v.list({ price_type: 'price', price: '-5' });
  assert.equal(res.status, 400);
  assert.match(res.text, /Enter a price between/);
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

test('forms sent from other sites are refused', async () => {
  const v = await Visitor.join('Careful');
  for (const headers of [{ origin: 'https://evil.example' }, { 'sec-fetch-site': 'cross-site' }, { origin: 'null' }]) {
    assert.equal((await v.go('/logout', { form: { x: 1 }, headers })).status, 403);
  }
  assert.equal(safeNext('/books/3?a=b'), '/books/3?a=b');
  for (const bad of ['//x.com', '/\\x.com', 'https://x.com', '/a\nb', undefined, ['/a']]) assert.equal(safeNext(bad), '/');
});
