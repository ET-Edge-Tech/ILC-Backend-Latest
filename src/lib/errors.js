import { ZodError } from 'zod';

// Throw this from services. The error handler turns it into { "error": "message" }.
export class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const badRequest = (msg) => new AppError(400, msg);
export const unauthorized = (msg = 'Unauthorized') => new AppError(401, msg);
export const forbidden = (msg = 'Access denied. Insufficient permissions.') =>
  new AppError(403, msg);
export const notFound = (msg = 'Not found') => new AppError(404, msg);
export const conflict = (msg) => new AppError(409, msg);

export function notFoundHandler(_req, res) {
  res.status(404).json({ error: 'Route not found' });
}

// Turns one validation problem into a plain sentence a person can act on ("Name is too long (at most 60 characters)"),
// not Zod's wording ("name: Too big: expected string to have <=60 characters"). Sentences we wrote ourselves pass through.
const humanize = (key) => {
  const words = String(key).replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export function friendlyIssue(issue) {
  const path = issue.path ?? [];
  const names = path.filter((p) => typeof p === 'string');
  const last = names[names.length - 1] ?? '';
  const row = path.find((p) => typeof p === 'number');
  const label = last ? humanize(last) : 'This';
  const prefix = row !== undefined ? `Row ${row + 1}: ` : '';
  const say = (text) => `${prefix}${text}`;
  const isId = /(^|_)id$|Id$/.test(last);
  const msg = String(issue.message ?? '');

  if (isId && /invalid|expected number|expected string/i.test(msg)) return 'That link is not valid.';
  switch (issue.code) {
    case 'invalid_type': {
      const empty = /received (undefined|null)/i.test(msg);
      if (empty) return say(`${label} is required`);
      if (/received NaN/i.test(msg)) return say(`${label} must be a number`);
      return say(`${label} is not in the right format`);
    }
    case 'too_big':
      if (issue.origin === 'string') return say(`${label} is too long (at most ${issue.maximum} characters)`);
      if (issue.origin === 'array') return say(`${label} has too many items (at most ${issue.maximum})`);
      return say(`${label} must be at most ${issue.maximum}`);
    case 'too_small':
      if (issue.origin === 'string') return say(Number(issue.minimum) <= 1 ? `${label} is required` : `${label} is too short (at least ${issue.minimum} characters)`);
      if (issue.origin === 'array') return say(Number(issue.minimum) <= 1 ? `Choose at least one ${label.toLowerCase()}` : `${label} needs at least ${issue.minimum} items`);
      return say(`${label} must be at least ${issue.minimum}`);
    case 'invalid_value':
      return say(`Please choose a valid ${label.toLowerCase()}`);
    case 'invalid_format':
      if (issue.format === 'email') return say('Enter a valid email address');
      if (issue.format === 'uuid') return 'That link is not valid.';
      return say(`${label} is not in the right format`);
    default:
      // A sentence written in our own code needs no changes; a built-in one is made friendly above or named by field.
      if (/^(Invalid|Required|Too |Expected|String must|Number must)/i.test(msg)) return say(last ? `${label} is not valid` : 'The request is not valid');
      return say(msg);
  }
}

export function errorHandler(err, _req, res, _next) {
  if (err instanceof ZodError) {
    return res.status(400).json({ error: friendlyIssue(err.issues[0]) });
  }
  if (err instanceof AppError) {
    return res.status(err.status).json({ error: err.message });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request is too large' });
  }
  // A body that is not valid JSON (broken text, or a bare null or string) is the sender's mistake, not ours.
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'The request body is not valid JSON' });
  }
  // Two people saved the same unique thing at the same moment: tell the loser plainly (not a crash).
  if (err.code === 'P2002') {
    return res.status(409).json({ error: 'That already exists. Please refresh and try again.' });
  }
  // Log the message only, never request data (it may hold personal data).
  // A database error's text can contain the values being saved (names, emails), so only its kind and code are logged.
  const safe = String(err.name).startsWith('PrismaClient') ? `${err.name}${err.code ? ` ${err.code}` : ''}` : err.message;
  console.error('Unhandled error:', safe);
  return res.status(500).json({ error: 'Internal server error' });
}
