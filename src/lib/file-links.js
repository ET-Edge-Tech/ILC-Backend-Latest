import crypto from 'node:crypto';
import { env } from './env.js';

// Short-lived "tickets" for opening a private file through the portal's own address (/api/uploads/open/<ticket>),
// so the browser never sees a storage (amazonaws.com) link. A ticket names one file, says view or download, and
// expires after a few minutes. It is signed with a key made from JWT_SECRET for this one purpose, so it cannot be
// changed or reused as a sign-in token.

const KEY = crypto.createHmac('sha256', env.JWT_SECRET).update('ilc-file-open-v1').digest();
export const OPEN_SECONDS = 5 * 60;

const sign = (body) => crypto.createHmac('sha256', KEY).update(body).digest('base64url');

export function makeOpenTicket(fileId, { download = false, seconds = OPEN_SECONDS } = {}) {
  const body = Buffer.from(JSON.stringify({ f: fileId, d: download ? 1 : 0, e: Math.floor(Date.now() / 1000) + seconds })).toString('base64url');
  return `${body}.${sign(body)}`;
}

// { fileId, download } for a good, unexpired ticket; null otherwise.
export function readOpenTicket(ticket) {
  const [body, mac] = String(ticket ?? '').split('.');
  if (!body || !mac) return null;
  const good = Buffer.from(sign(body));
  const given = Buffer.from(mac);
  if (good.length !== given.length || !crypto.timingSafeEqual(good, given)) return null;
  try {
    const { f, d, e } = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (typeof f !== 'string' || typeof e !== 'number' || e < Math.floor(Date.now() / 1000)) return null;
    return { fileId: f, download: d === 1 };
  } catch {
    return null;
  }
}
