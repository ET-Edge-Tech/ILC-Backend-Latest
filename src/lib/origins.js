import { env, isProd } from './env.js';

// Websites allowed to call the API and open the chat connection.
// The local addresses are only for development: in production they are not accepted.
export function buildOrigins({ prod, frontendUrl }) {
  return [
    frontendUrl,
    'https://member-dev.indialeadershipcouncil.com',
    'https://member.indialeadershipcouncil.com',
    'https://www.indialeadershipcouncil.com',
    'https://indialeadershipcouncil.com',
    'https://portal.ilc.in',
    ...(prod ? [] : ['http://localhost:5173', 'http://localhost:3000']),
  ];
}

export const allowedOrigins = buildOrigins({ prod: isProd, frontendUrl: env.FRONTEND_URL });
