// Usage: npm run make-admin -- you@example.com
import fs from 'node:fs';
import { openDb } from '../src/db.js';

if (fs.existsSync('.env')) process.loadEnvFile('.env');
const email = process.argv[2];
if (!email) {
  console.error('Usage: npm run make-admin -- you@example.com');
  process.exit(1);
}
const db = openDb(process.env.DATA_DIR || './data');
const { changes } = db.prepare('UPDATE users SET is_admin = 1 WHERE email = ?').run(email);
console.log(changes ? `${email} is now an admin. Open /admin on the site.` : `No account uses ${email}. Sign up on the site first.`);
process.exit(changes ? 0 : 1);
