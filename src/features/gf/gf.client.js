import { AppError } from '../../lib/errors.js';
import { env } from '../../lib/env.js';

// The one place that talks to WordPress / Gravity Forms. The keys stay on the server.
// Returns { status, data }. Never logs request or response bodies (they hold personal data).
export async function gfRequest(method, path, body) {
  const auth = Buffer.from(`${env.GF_CONSUMER_KEY}:${env.GF_CONSUMER_SECRET}`).toString('base64');
  let res;
  try {
    res = await fetch(`${env.GF_URL.replace(/\/+$/, '')}${path}`, {
      method,
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new AppError(502, 'Could not reach the form service. Please try again.');
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* not JSON */
  }
  return { status: res.status, data };
}
