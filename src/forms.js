import { rateLimit, ipKeyGenerator } from 'express-rate-limit';

// One tidy line of text: control characters and repeated spaces collapsed.
export const line = (value, max) =>
  (typeof value === 'string' ? value : '').replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, max);

// Text where line breaks matter.
export const block = (value, max) =>
  (typeof value === 'string' ? value : '').replace(/\r\n?/g, '\n').replace(/[^\P{Cc}\n]/gu, '')
    .replace(/\n{3,}/g, '\n\n').trim().slice(0, max);

// Whole rupees, or null when it isn't a sensible amount.
export const amount = (value, max) => {
  const clean = String(value ?? '').replace(/[,\s₹]/g, '');
  if (!/^\d{1,7}$/.test(clean)) return null;
  const n = Number(clean);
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
      const text = 'Too many tries in a short time. Please wait a few minutes and try again.';
      if (req.get('accept') === 'application/json') return res.status(429).json({ error: text });
      res.status(429).render('message', { title: 'Please slow down', text });
    },
  });
}
