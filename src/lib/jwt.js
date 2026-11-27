import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from './env.js';

// Every sign-in token is made with one fixed method (HS256) and marked as issued by and for this portal, so a token
// made any other way, or for another system, is refused.
const OPTIONS = { algorithm: 'HS256', issuer: 'ilc-portal', audience: 'ilc-portal' };

export function signToken(payload) {
  // A random id makes every token unique. Without it, signing out and in again within the same second
  // gave the SAME token, and it was already on the blacklist.
  return jwt.sign(payload, env.JWT_SECRET, { ...OPTIONS, expiresIn: env.JWT_EXPIRES_IN, jwtid: crypto.randomUUID() });
}

// Returns the payload (with exp and iat) or throws.
export function verifyToken(token) {
  return jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'], issuer: OPTIONS.issuer, audience: OPTIONS.audience });
}

// Blacklist stores only the SHA-256 of the token, never the token itself.
export function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}
