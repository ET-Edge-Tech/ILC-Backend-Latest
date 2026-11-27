import net from 'node:net';
import { env, isProd } from './env.js';

// Virus check for uploaded files, using ClamAV (a free virus scanner that runs as its own small service, "clamd").
// The file is streamed to it over the network with its INSTREAM command; nothing is written to disk here.
// No library: the protocol is a few lines.
//
// Not configured (no CLAMAV_HOST): files are not scanned (local testing). Configured but not answering: the upload is
// REFUSED, so a broken scanner never lets files through unchecked.

const TIMEOUT_MS = 60_000;
const CHUNK = 64 * 1024;

export const scanEnabled = () => Boolean(env.CLAMAV_HOST);

// Sends `source` (a Buffer, or an async iterable of chunks such as an S3 body) to clamd.
// Returns { clean: true } | { clean: false, virus } | { error }.
export function scan(source) {
  return new Promise((resolve) => {
    let reply = '';
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(r);
    };
    const socket = net.connect({ host: env.CLAMAV_HOST, port: env.CLAMAV_PORT });
    socket.setTimeout(TIMEOUT_MS, () => finish({ error: 'timeout' }));
    socket.on('error', (err) => finish({ error: err.code || 'unreachable' }));
    socket.on('data', (d) => (reply += d.toString('utf8')));
    socket.on('end', () => {
      const text = reply.replace(/\0/g, '').trim(); // e.g. "stream: OK" or "stream: Eicar-Test-Signature FOUND"
      if (/:\s*OK$/.test(text)) finish({ clean: true });
      else if (/FOUND$/.test(text)) finish({ clean: false, virus: text.replace(/^stream:\s*/, '').replace(/\s*FOUND$/, '').slice(0, 100) });
      else finish({ error: 'bad_reply' });
    });
    socket.on('connect', async () => {
      try {
        socket.write('zINSTREAM\0');
        const send = (buf) => {
          for (let i = 0; i < buf.length; i += CHUNK) {
            const part = buf.subarray(i, i + CHUNK);
            const len = Buffer.alloc(4);
            len.writeUInt32BE(part.length);
            socket.write(len);
            socket.write(part);
          }
        };
        if (Buffer.isBuffer(source)) send(source);
        else for await (const chunk of source) send(Buffer.from(chunk));
        socket.end(Buffer.alloc(4)); // a zero length ends the stream
      } catch {
        finish({ error: 'read_failed' });
      }
    });
  });
}

// Called once at start-up: on the live site, say clearly when uploads are not being scanned.
export function warnIfUnscanned() {
  if (isProd && !scanEnabled()) console.warn('Virus check is OFF: set CLAMAV_HOST so uploaded files are scanned.');
}
