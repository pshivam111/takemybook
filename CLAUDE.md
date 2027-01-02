# TakeMyBook: context for a new chat

Read this first, then `README.md` (setup, settings, languages). Keep this file current: when a decision here changes or a
feature is added, update it in the same commit. This repository is **public**: no names, emails, passwords, keys or
server addresses, here or anywhere else in it.

## What it is

takemybook.in, live with real users. People list used books free, for a price, for an exchange, or "price or exchange".
Others search, send a request, and the two settle price, postage and handover in chat. It began for India and is now open
to every country, in seven languages.

## Working with the owner

- The owner is not a programmer. Explain in plain words, briefly, with one command per code block. They write in English,
  Hindi or Marathi: answer in the language of the message. The site's own base language is English.
- They want few words on the site, and a simple, good-looking home page.
- They want no personal details of theirs in the repository.
- Work goes straight to `main`, without a pull request.
- Show a screenshot after a visible change.

## Going live

Pushing to `main` does **not** change the live site. The owner runs this on the server:

    sudo takemybook update

So do not assume that the newest commit is live; ask. Before an update that changes the database, tell them to take a
manual snapshot in Lightsail first. Other commands: `sudo takemybook restart | logs | admin <email>`.

- Server: AWS Lightsail, Ubuntu 24.04, Sydney (the account can only use that region), Caddy for HTTPS, systemd service
  `takemybook`. Domain at GoDaddy.
- On the server: data in `/var/lib/takemybook`, settings in `/etc/takemybook.env`, Node in `/opt/takemybook-node`.
- Claude cannot reach the server.

## Decisions, and why

- **No payments and no delivery by the site.** The two people agree on both in chat.
- **Prices** are whole amounts in the owner's currency and are never converted. `4.50` is refused, not read as 450.
- **Privacy page must stay true.** The owner once asked it to say that no personal data is kept; that is false (names,
  emails, cities, chats), so it says "as little as we can". When the site stores something new, update
  `views/privacy.ejs`, its date in `src/app.js`, and the translations.
- **Contact on the privacy page** comes from `CONTACT_EMAIL` and `SITE_OWNER` on the server, never from the repository.
- **18 or older** to have an account; parents can use it for their children. Only stated, not checked.
- **Visitor counts** are anonymous (code from IP and browser, with a key replaced daily) and never deleted. No permanent
  visitor IDs. MAC addresses cannot be seen by a website.
- **Exchange only** is a switch on the Account page, not another type of account. It blocks money offers for that
  person's exchange-only books, and never changes books already listed unless they press the button for it.
- **Help is a chat with the admin** (`/help`, `src/help.js`), not email, by the owner's choice. People who cannot log in can
  write too, and the admin can let them choose a new password there. Never for an admin's account.
- **Emails are private**: shown only to an admin and the person themselves.
- **Deleted books** keep their row so that chats still make sense; their photos are deleted. Deleting an account deletes
  everything of that person.

## How the code works

Node, Express 5, EJS pages made on the server, SQLite (`better-sqlite3`), no build step. The content security policy allows
no inline scripts or styles: use `public/app.js` and `public/style.css`.

- **Database changes:** new tables in `SCHEMA`, new columns in `NEW_COLUMNS` (`src/db.js`). They are added at the next
  start and must never lose live data. Extend the old-database test.
- **Text:** every visible text goes through `t('…')` and needs a line in all six files in `src/locales/`; the tests fail
  otherwise. The admin page is English only. Chat status messages are stored in English with their values.
- **Arabic is right to left:** use `margin-inline-start` and the like, never `left` or `right`, and `<bdi>` or `dir="auto"` around what
  people typed.
- **Exchanges:** `src/swaps.js` holds both books until the exchange is done or called off. `src/exchangers.js` has the
  profiles and the `/exchange` page.
- **`.npmrc` has `ignore-scripts=true`** on purpose: without it the install fails on the server, which has no build tools.

## Before pushing

1. `npm test` must pass.
2. Look at changed pages in a browser at phone (360 px) and computer width, in English, Arabic and a long language such as
   French, logged in and out. `npm run demo-data` fills an empty local database (log in as `asha@example.com`,
   `demo-password`). The site limits logins to 20 in 15 minutes, also in tests by browser.

## Open points (2 January 2027)

- Email sending (`SMTP_URL`) is off on the live site (checked on 2 January 2027). Forgotten passwords go through the help
  chat, but owners get no notice of a new request until they open the site.
- The translations were written by Claude and have not been read by native speakers.
- The privacy page has not been read by a lawyer.
- Ideas, not decided: matching ("they have what you want, and want what you have") once there are a few hundred books;
  ratings; a wish list with alerts.
