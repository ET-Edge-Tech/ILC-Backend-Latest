import crypto from 'node:crypto';
import { DeleteObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { AppError, badRequest } from './errors.js';
import { scan, scanEnabled } from './virus-scan.js';
import { env } from './env.js';
import { notifySecurity } from './security-alerts.js';

const s3 = new S3Client({
  region: env.AWS_REGION,
  credentials: { accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY },
});

export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const HOST = `${env.AWS_S3_BUCKET}.s3.${env.AWS_REGION}.amazonaws.com`;
const KEY_PREFIX = `${env.AWS_S3_PREFIX.replace(/^\/+|\/+$/g, '')}/`;

// What a file really is, judged from its first bytes (the name or claimed type can be faked).
function detectImage(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)
    return { type: 'image/jpeg', ext: 'jpg' };
  if (
    buf.length > 8 &&
    buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return { type: 'image/png', ext: 'png' };
  if (buf.length > 6 && buf.subarray(0, 4).toString('ascii') === 'GIF8')
    return { type: 'image/gif', ext: 'gif' };
  if (
    buf.length > 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  )
    return { type: 'image/webp', ext: 'webp' };
  return null;
}

export const isDataUrl = (v) => typeof v === 'string' && v.startsWith('data:');

// Checks a photo sent as a data URL and returns the real bytes. Throws a plain-words error if it is not acceptable.
export function decodePhoto(dataUrl) {
  const match = /^data:image\/(?:jpeg|jpg|png|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
  if (!match) throw badRequest('Photo must be a JPG, PNG, WebP or GIF image.');
  // Check the size from the text length before decoding, so a huge upload is refused cheaply.
  if (match[1].length > Math.ceil((MAX_PHOTO_BYTES * 4) / 3) + 16)
    throw badRequest('Photo must be smaller than 5 MB.');
  const buffer = Buffer.from(match[1], 'base64');
  if (buffer.length > MAX_PHOTO_BYTES) throw badRequest('Photo must be smaller than 5 MB.');
  const kind = detectImage(buffer);
  if (!kind) throw badRequest('That file is not a valid image.');
  return { buffer, ...kind };
}

// Uploads a validated photo and returns its permanent URL.
export async function uploadPhoto(dataUrl, folder = 'photos') {
  if (!env.PHOTO_UPLOADS_ENABLED) throw badRequest('Photo upload is not switched on yet.');
  const { buffer, type, ext } = decodePhoto(dataUrl);
  // Virus check first (when the scanner is set up): an infected or unchecked photo is never stored.
  if (scanEnabled()) {
    const r = await scan(buffer);
    if (r.virus) {
      console.warn(`Photo blocked: ${r.virus}`);
      notifySecurity('Virus blocked', `A photo was blocked because it contains a virus (${r.virus}). It was not stored.`);
      throw badRequest('This file was blocked because it contains a virus.');
    }
    if (!r.clean) throw new AppError(503, 'The file could not be checked for viruses right now. Please try again in a minute.');
  }
  const key = `${KEY_PREFIX}${folder}/${crypto.randomUUID()}.${ext}`;
  await s3.send(
    new PutObjectCommand({
      Bucket: env.AWS_S3_BUCKET,
      Key: key,
      Body: buffer,
      ContentType: type,
      CacheControl: 'public, max-age=31536000',
    }),
  );
  return publicUrlForKey(key);
}

// ---- picture links ----
// The web address of a public file. With PUBLIC_FILES_URL set (CloudFront on your own domain, whose origin path is the
// storage folder) it is https://files.<your domain>/photos/abc.jpg; otherwise the plain storage address.
export function publicUrlForKey(key) {
  if (env.PUBLIC_FILES_URL && key.startsWith(KEY_PREFIX)) return `${env.PUBLIC_FILES_URL}/${key.slice(KEY_PREFIX.length)}`;
  return `https://${HOST}/${key}`;
}

// The storage key behind one of OUR public links, in either form (own address or storage address). Null otherwise.
export function keyFromPublicUrl(url) {
  try {
    const parsed = new URL(url);
    const path = decodeURIComponent(parsed.pathname.slice(1));
    if (parsed.host === HOST) return path.startsWith(KEY_PREFIX) ? path : null;
    if (env.PUBLIC_FILES_URL && parsed.origin === new URL(env.PUBLIC_FILES_URL).origin) return `${KEY_PREFIX}${path}`;
    return null;
  } catch {
    return null;
  }
}

// Deletes one of OUR uploaded files by its URL. Anything else (other buckets, old-app files,
// outside links) is ignored. Never throws: a failed clean-up must not break the request.
export async function deleteByUrl(url) {
  try {
    if (!url) return;
    const key = keyFromPublicUrl(url);
    if (!key) return; // a link to somewhere else is none of our business
    await s3.send(new DeleteObjectCommand({ Bucket: env.AWS_S3_BUCKET, Key: key }));
  } catch (err) {
    console.error('S3 delete failed:', err.name);
  }
}

// Works out what to store in photo_url from what the client sent.
//   data URL  -> upload it, return the new URL
//   null / '' -> remove the photo (returns null)
//   anything else (undefined, or a plain link) -> leave the photo as it is (returns undefined)
// The caller deletes the old file with deleteByUrl AFTER the database update succeeds.
export async function resolvePhoto(input, folder = 'photos') {
  if (input === null || input === '') return null;
  if (isDataUrl(input)) return uploadPhoto(input, folder);
  return undefined;
}

export { s3 as s3Client, KEY_PREFIX, HOST };
