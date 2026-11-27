import { badRequest } from './errors.js';

// Text the database cannot store (a hidden NUL character, or half an emoji) used to crash saves with a 500.
// Refuse it up front with a plain message.
const NUL = String.fromCharCode(0);

const bad = (v) => {
  if (typeof v === 'string') return v.includes(NUL) || !v.isWellFormed();
  if (Array.isArray(v)) return v.some(bad);
  if (v && typeof v === 'object') return Object.entries(v).some(([k, x]) => bad(k) || bad(x));
  return false;
};

export function inputGuard(req, _res, next) {
  let url;
  try {
    url = decodeURIComponent(req.url);
  } catch {
    return next(badRequest('The address contains invalid characters'));
  }
  if (bad(url) || bad(req.body) || bad(req.query)) {
    return next(badRequest('The text contains characters that cannot be saved'));
  }
  return next();
}
