// Starts a SECOND backend (port 4011) on the throwaway test database only, for clicking through the screens.
// Run: node scripts/test-server.mjs   (the real database is never used; emails go nowhere)
import 'dotenv/config';

const u = new URL(process.env.DATABASE_URL);
u.pathname = '/ilc_autotest';
Object.assign(process.env, {
  DATABASE_URL: u.toString(),
  PORT: '4011',
  NODE_ENV: 'development',
  FRONTEND_URL: 'http://localhost:5190',
  DEV_SEND_TO_REAL_RECIPIENTS: 'false',
  SMTP_HOST: '127.0.0.1',
  SMTP_PORT: '9',
});
await import('../src/index.js');
