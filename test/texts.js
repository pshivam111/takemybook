// Finds every text on the site that needs a translation.
import fs from 'node:fs';
import { CATEGORIES, CONDITIONS, COURIER_COST, HANDOVERS, PRICE_TYPES } from '../src/constants.js';

const read = (dir) => fs.readdirSync(new URL(dir, import.meta.url), { recursive: true })
  .filter((name) => /\.(js|ejs)$/.test(name)).map((name) => fs.readFileSync(new URL(dir + name, import.meta.url), 'utf8'));

export function siteTexts() {
  const code = [...read('../src/'), ...read('../views/')].join('\n');
  const found = new Set([CATEGORIES, CONDITIONS, COURIER_COST, HANDOVERS, PRICE_TYPES].flatMap((list) => Object.values(list)));
  const patterns = [
    /\b(?:t|linked)\('([^']+)'/g,
    /\bt\([^'()]+\? '([^']+)' : '[^']+'/g,
    /\bt\([^'()]+\? '[^']+' : '([^']+)'/g,
    /new BadPhoto\('([^']+)'/g,
    /'(\{(?:owner|name)\} [^']+)'/g, // status messages in chats
    /addStatus\(db, [^']*'([^']+)'/g,
    /count\([^']*'[^']+', '([^']+)'/g,
  ];
  for (const pattern of patterns) for (const match of code.matchAll(pattern)) found.add(match[1]);
  return [...found];
}
