# TakeMyBook

The website for takemybook.in. People list old books (free, with a price, or to exchange for another book), others search for them, ask for one, and the two agree on price and delivery in chat. There is no payment system.

## Run it on your computer

Needs Node.js 20.12 or newer.

```bash
npm install
```

```bash
npm start
```

Open http://localhost:3000. To see it with made-up books first, run `npm run demo-data` before adding anything. `npm test` runs the tests.

## Put it on takemybook.in

**On AWS:** follow [deploy/AWS.md](deploy/AWS.md). One script sets up the server. The rest of this section is for other hosts.

The site is one Node.js program. Its database (SQLite) and photos are files in one folder, `DATA_DIR`, so it needs a host that offers a **persistent disk**. Hosts for static pages only, such as GitHub Pages, will not work.

1. Create a service from this repository on a host that builds a `Dockerfile` and offers a disk (Railway, Render, Fly.io, or any VPS).
2. Attach a disk mounted at `/data`. **Without it, every book and account is lost at each restart.**
3. Set the settings below, then point the domain at the host from your domain seller's DNS page. Turn on HTTPS.
4. Sign up on the live site, then make yourself admin by running this in the host's shell: `npm run make-admin -- you@example.com`. The `/admin` page shows reports, and lets you remove a book or ban a person.

Run only one copy of the program at a time, since the database is a file.

| Setting | Value |
| --- | --- |
| `BASE_URL` | `https://takemybook.in` |
| `TRUST_PROXY` | `1` behind a host's proxy, Nginx or Caddy; `0` when there is none |
| `DATA_DIR` | `/data` (already set in the Dockerfile) |
| `PORT` | Usually set by the host; otherwise 3000 |
| `HOST` | Leave empty, unless only this machine should reach the program: `127.0.0.1` |
| `SMTP_URL` | Your mail account, e.g. `smtps://user:password@smtp.example.com:465` |
| `MAIL_FROM` | `TakeMyBook <hello@takemybook.in>` |
| `CONTACT_EMAIL`, `SITE_OWNER` | Optional. Shown to everyone on the privacy page |

Without `SMTP_URL` the site works, but "Forgot password" and new-message emails are off. Keep passwords in the host's settings, never in this repository.

**Backups:** copy the whole `DATA_DIR` folder regularly, with the program stopped, or use the host's disk snapshots.

## Where things are

- `src/books.js`: listing and search. `src/chats.js`: requests and chat. `src/swaps.js`: exchanges. `src/auth.js`: accounts. `src/admin.js`: reports.
- `src/constants.js`: categories, languages and limits.
- `deploy/`: the AWS guide and server setup script.
- `views/`: pages. `public/`: styles and browser script.

## Languages and countries

The site opens in the visitor's language (English, Hindi, Spanish, French, Portuguese, Arabic or Chinese) and has a
language menu at the top. English text is written in the pages themselves as `t('…')`; the other languages are in
`src/locales/`, looked up by the English text. After changing any text, change it in every file there too: `npm test`
lists what is missing. To add a language, add it to `UI_LANGUAGES` in `src/i18n.js` and add its file.

Countries and their currencies are in `src/places.js`. Prices are whole amounts in the currency the owner chose, and are
never converted.

## Counting visitors

The admin page shows visitors since the counter was added (`src/visits.js`). Each day a visitor's IP address and browser
are turned into a code with a key that is replaced every day, so nobody can be followed between days. Counts are never
deleted. Days start at midnight in India. Admins and known bots are left out.
