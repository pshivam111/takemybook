import { rateLimit, ipKeyGenerator } from 'express-rate-limit';

// One tidy line of text: control characters and repeated spaces collapsed.
export const line = (value, max) =>
  (typeof value === 'string' ? value : '').replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, max);

// Text where line breaks matter.
export const block = (value, max) =>
  (typeof value === 'string' ? value : '').replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n]/gu, '')
    .replace(/\n{3,}/g, '\n\n').trim().slice(0, max);

// Digits of other scripts, by the code of their zero.
const ZEROS = [0x660, 0x6f0, 0x966, 0x9e6, 0xa66, 0xae6, 0xb66, 0xbe6, 0xc66, 0xce6, 0xd66, 0xe50, 0x1040, 0x17e0, 0xff10];
const plainDigits = (text) => text.replace(/\p{Nd}/gu, (d) => {
  const code = d.codePointAt(0);
  const zero = ZEROS.find((z) => code >= z && code <= z + 9);
  return zero ? code - zero : d;
});

// A whole amount of money, or null. 1,200 and 1.200 are both 1200 somewhere in the world, but
// 4,50 and 4.50 are refused: reading them as 450 would be a costly mistake.
export const amount = (value, max) => {
  const typed = plainDigits(String(value ?? '')).replace(/[\s'\p{Sc}]/gu, '').replace(/٬/g, ',');
  if (!/^(\d{1,9}|\d{1,3}([.,]\d{2,3})*[.,]\d{3})$/.test(typed)) return null;
  const n = Number(typed.replace(/[.,]/g, ''));
  return n <= max ? n : null;
};

// Where to go after logging in. Only paths on this site are allowed.
export const safeNext = (value) =>
  (typeof value === 'string' && /^\/(?![/\\])[^\s\\]*$/.test(value) ? value : '/');

export function limiter(ctx, { minutes, max }) {
  if (!ctx.rateLimits) return (req, res, next) => next();
  return rateLimit({
    windowMs: minutes * 60_000,
    limit: max,
    legacyHeaders: false,
    keyGenerator: (req) => (req.user ? `user-${req.user.id}` : ipKeyGenerator(req.ip)),
    handler: (req, res) => {
      const text = req.t('Too many tries in a short time. Please wait a few minutes and try again.');
      if (req.get('accept') === 'application/json') return res.status(429).json({ error: text });
      res.status(429).render('message', { title: req.t('Please slow down'), text });
    },
  });
}
