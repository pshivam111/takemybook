// Fills an EMPTY local database with made-up books so you can see the site in use.
// Never run this on the live site.
import { openDb } from '../src/db.js';
import { hashPassword } from '../src/auth.js';

if (process.env.NODE_ENV === 'production') {
  console.error('Demo data is only for local use.');
  process.exit(1);
}
const db = openDb(process.env.DATA_DIR || './data');
if (db.prepare('SELECT COUNT(*) FROM users').pluck().get()) {
  console.error('This database already has people in it, so nothing was added.');
  process.exit(1);
}
const password = await hashPassword('demo-password');
const people = [['Asha (demo)', 'asha@example.com', 'Pune', 'IN', 'INR'], ['Imran (demo)', 'imran@example.com', 'Lucknow', 'IN', 'INR'], ['Meera (demo)', 'meera@example.com', 'Delhi', 'IN', 'INR'],
  ['Lucía (demo)', 'lucia@example.com', 'Madrid', 'ES', 'EUR'], ['Yuki (demo)', 'yuki@example.com', 'Osaka', 'JP', 'JPY']];
const ids = people.map(([name, email, city, country]) => db.prepare(
  'INSERT INTO users (name, email, password, city, country, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(name, email, password, city, country, Date.now()).lastInsertRowid);
const books = [
  [0, 'Concepts of Physics, Volume 1', 'H. C. Verma', 'Competitive exams', 'English', 'used', 180, 'both', 'taker', 'Some pencil marks in the solved examples. Binding is strong.'],
  [1, 'गोदान', 'मुंशी प्रेमचंद', 'Novels & stories', 'Hindi', 'good', 0, 'both', 'owner', 'दो बार पढ़ी है। अब किसी और की बारी।'],
  [2, 'Indian Polity', 'M. Laxmikanth', 'Competitive exams', 'English', 'used', 250, 'both', 'discuss', 'Older edition, highlighted in places.'],
  [0, 'Malgudi Days', 'R. K. Narayan', 'Novels & stories', 'English', 'good', 90, 'courier', 'taker', ''],
  [1, 'मधुशाला', 'हरिवंशराय बच्चन', 'Poetry & literature', 'Hindi', 'new', 60, 'both', 'discuss', ''],
  [2, 'Mathematics, Class 10', 'NCERT', 'School books', 'English', 'used', 0, 'pickup', 'discuss', 'My daughter finished class 10. Take it if your child needs it.'],
  [0, 'श्यामची आई', 'साने गुरुजी', 'Novels & stories', 'Marathi', 'good', 50, 'both', 'taker', ''],
  [1, 'Wings of Fire', 'A. P. J. Abdul Kalam', 'Biography & self-help', 'English', 'worn', 0, 'both', 'taker', 'Cover is torn at one corner.'],
  [3, 'La sombra del viento', 'Carlos Ruiz Zafón', 'Novels & stories', 'Spanish', 'good', 6, 'both', 'taker', ''],
  [4, '吾輩は猫である', '夏目漱石', 'Novels & stories', 'Japanese', 'good', 500, 'courier', 'taker', ''],
];
for (const [who, title, author, category, language, condition, price, handover, cost, description] of books) {
  db.prepare(`INSERT INTO books (user_id, title, author, category, language, condition, price, handover, courier_cost, description, city, country, currency, abroad, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(ids[who], title, author, category, language, condition, price, handover, cost, description, ...people[who].slice(2), who > 2 ? 1 : 0, Date.now());
}
db.prepare("UPDATE books SET exchange = 'also', wants = 'Any R. K. Narayan or Ruskin Bond' WHERE title = 'मधुशाला'").run();
db.prepare("UPDATE books SET exchange = 'only', price = 0, wants = 'Marathi novels' WHERE title = 'Malgudi Days'").run();
db.prepare("UPDATE users SET swaps_only = 1, looking_for = 'Marathi novels, Agatha Christie' WHERE name = 'Asha (demo)'").run();
console.log(`Added ${books.length} demo books. Log in as asha@example.com with the password demo-password.`);
