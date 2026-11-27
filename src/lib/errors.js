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

export function errorHandler(err, _req, res, _next) {
  if (err instanceof ZodError) {
    const first = err.issues[0];
    // Messages we wrote are full sentences and need no field name. Built-in ones
    // ("Invalid input", "Required", ...) do, so people know which field is meant.
    const generic = /^(Invalid|Required|Too |Expected|String must|Number must)/i.test(
      first.message,
    );
    const where = generic && first.path.length ? `${first.path.join('.')}: ` : '';
    return res.status(400).json({ error: `${where}${first.message}` });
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
