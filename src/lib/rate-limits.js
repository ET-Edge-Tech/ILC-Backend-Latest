import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { verifyToken } from './jwt.js';

const WINDOW = 15 * 60 * 1000;
const tooMany = (message) => (_req, res) => res.status(429).json({ error: message });

// The signed-in person (from a valid token), or null. A forged or expired token counts as "not signed in".
function signedInId(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  try {
    return verifyToken(header.slice(7)).id ?? null;
  } catch {
    return null;
  }
}

const emailOf = (req) =>
  String(req.body?.email ?? '')
    .trim()
    .toLowerCase() || 'none';

// All the limits in one place. In production they are real; in development they are relaxed, because manual testing
// means signing in as many different people from one computer.
//
// Why per person and not per network: people in one office or at one event share a network address, and a normal
// session already makes dozens of requests (the bell checks every minute). A per-network limit of 100 would lock
// colleagues out of each other's sessions. So a signed-in person gets their own allowance, and only visitors who
// are not signed in share one per network.
export function buildLimits(prod, override = {}) {
  const n = {
    // Generous on purpose: a member who stays signed in all day makes only a few requests a minute. These numbers
    // stop scripts and attacks, never a real person. Each member has their own count; a whole venue signing in on
    // one wifi shares the "visitor" and "loginByIp" counts, so those are high.
    signedIn: prod ? 3_000 : 10_000,
    visitor: prod ? 5_000 : 10_000, // before sign-in a whole venue shares one address: 500 people signing in, retries, second devices
    loginByEmailAndIp: prod ? 10 : 200,
    loginByEmail: prod ? 30 : 200,
    loginByIp: prod ? 3_000 : 3_000, // a whole venue on one wifi signs in together, often on two devices
    ...override,
  };

  const global = rateLimit({
    windowMs: WINDOW,
    limit: (req) => (signedInId(req) ? n.signedIn : n.visitor),
    keyGenerator: (req) => {
      const id = signedInId(req);
      return id ? `user:${id}` : `ip:${ipKeyGenerator(req.ip ?? '')}`;
    },
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: tooMany('Too many requests. Please try again later.'),
  });

  const loginMessage = 'Too many login attempts. Please wait 15 minutes before trying again.';
  // Three nets, so one account cannot be guessed at from many places, and one place cannot try many accounts.
  // Only FAILED attempts count against the two per-email nets, so signing in normally never uses them up.
  const login = [
    rateLimit({
      windowMs: WINDOW,
      limit: n.loginByIp,
      keyGenerator: (req) => `ip:${ipKeyGenerator(req.ip ?? '')}`,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      handler: tooMany(loginMessage),
    }),
    rateLimit({
      windowMs: WINDOW,
      limit: n.loginByEmailAndIp,
      keyGenerator: (req) => `${emailOf(req)}|${ipKeyGenerator(req.ip ?? '')}`,
      skipSuccessfulRequests: true,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      handler: tooMany(loginMessage),
    }),
    rateLimit({
      windowMs: WINDOW,
      limit: n.loginByEmail,
      keyGenerator: emailOf,
      skipSuccessfulRequests: true,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      validate: { ip: false },
      handler: tooMany(loginMessage),
    }),
  ];

  return { global, login };
}
