import fs from 'node:fs';
import { createApp } from './src/app.js';

if (fs.existsSync('.env')) process.loadEnvFile('.env');

const port = Number(process.env.PORT || 3000);
const app = createApp({
  dataDir: process.env.DATA_DIR || './data',
  baseUrl: process.env.BASE_URL || `http://localhost:${port}`,
  trustProxy: Number(process.env.TRUST_PROXY || 0),
  smtpUrl: process.env.SMTP_URL,
  mailFrom: process.env.MAIL_FROM,
  contactEmail: process.env.CONTACT_EMAIL,
  siteOwner: process.env.SITE_OWNER,
});

const server = app.listen(port, process.env.HOST || undefined, (err) => {
  if (err) throw err;
  console.log(`TakeMyBook is running on port ${port}`);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close(() => {
      app.locals.db.close();
      process.exit(0);
    });
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
