import os from 'node:os';
import { Worker } from 'node:worker_threads';

// Password checking is deliberately slow (that is what makes stolen password lists hard to crack). Done on the main
// thread, 500 sign-ins at once queued for about 100 seconds and froze every other page. This pool spreads the work over
// the processor cores, in worker threads, so pages stay fast and many sign-ins run side by side. No library needed.

const SIZE = Math.max(1, Math.min(16, (os.availableParallelism?.() ?? os.cpus().length) - 1));
const workers = [];
const waiting = new Map(); // message id -> { resolve, reject }
const queue = []; // jobs waiting for a free worker
let nextId = 1;

function start() {
  const w = new Worker(new URL('./password-worker.js', import.meta.url), { execArgv: [] });
  w.busy = false;
  w.unref(); // an idle worker never keeps the process alive (tests and scripts can exit)
  w.on('message', ({ id, ok, value, error }) => {
    const job = waiting.get(id);
    waiting.delete(id);
    w.busy = false;
    w.unref();
    if (job) (ok ? job.resolve(value) : job.reject(new Error(error)));
    pump();
  });
  w.on('error', (err) => {
    console.error('Password worker stopped:', err.message);
    // Any job it held fails cleanly; a fresh worker takes its place.
    for (const [id, job] of waiting) if (job.worker === w) {
      waiting.delete(id);
      job.reject(new Error('Password check failed'));
    }
    workers.splice(workers.indexOf(w), 1, start());
    pump();
  });
  return w;
}

function pump() {
  while (queue.length) {
    const w = workers.find((x) => !x.busy);
    if (!w) return;
    const job = queue.shift();
    w.busy = true;
    w.ref(); // a worker with a job keeps the process alive until the answer comes back
    waiting.set(job.msg.id, { ...job, worker: w });
    w.postMessage(job.msg);
  }
}

function run(msg) {
  if (workers.length === 0) for (let i = 0; i < SIZE; i += 1) workers.push(start());
  return new Promise((resolve, reject) => {
    queue.push({ msg: { ...msg, id: nextId++ }, resolve, reject });
    pump();
  });
}

export const comparePassword = (plain, hash) => run({ op: 'compare', plain: String(plain), hash: String(hash) });
export const hashWithRounds = (plain, rounds) => run({ op: 'hash', plain: String(plain), rounds });
export const poolSize = SIZE;

// Stops the workers (for scripts that want to exit straight away).
export async function closePasswordPool() {
  await Promise.all(workers.splice(0).map((w) => w.terminate()));
}
