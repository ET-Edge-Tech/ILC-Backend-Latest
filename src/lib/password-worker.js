// Runs inside a worker thread: checks and scrambles passwords, so this heavy work never blocks the main server.
// See password-pool.js. Messages: { id, op: 'compare' | 'hash', plain, hash?, rounds? } -> { id, ok, value | error }.
import { parentPort } from 'node:worker_threads';
import bcrypt from 'bcryptjs';

parentPort.on('message', async ({ id, op, plain, hash, rounds }) => {
  try {
    const value = op === 'compare' ? await bcrypt.compare(plain, hash) : await bcrypt.hash(plain, rounds);
    parentPort.postMessage({ id, ok: true, value });
  } catch (err) {
    parentPort.postMessage({ id, ok: false, error: err.message });
  }
});
