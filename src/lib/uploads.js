import crypto from 'node:crypto';
import { CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { prisma } from './db.js';
import { env } from './env.js';
import { AppError, badRequest, forbidden, notFound } from './errors.js';
import { KEY_PREFIX, keyFromPublicUrl, publicUrlForKey, s3Client } from './s3.js';
import { scan, scanEnabled } from './virus-scan.js';
import { audit } from './audit.js';
import { notifySecurity } from './security-alerts.js';

// File uploads to S3, safely. The browser sends the file straight to S3 using a one-time link, so big files and
// videos never pass through this server. Before a file is accepted we check it twice: the size S3 really holds, and
// the real kind of file (its first bytes), because a name or a claimed type can be faked.
//
//   request  -> a PENDING row and a one-time upload link (10 minutes)
//   confirm  -> the server checks the stored file; the row becomes READY
//   claim    -> saving the thing the file belongs to makes it ATTACHED
//   sweep    -> anything not attached within 24 hours is deleted

const MB = 1024 * 1024;
const UPLOAD_LINK_SECONDS = 10 * 60;
const OPEN_LINK_SECONDS = 5 * 60;

// content type -> file extension and a check on the first bytes of the file
const startsWith = (...bytes) => (b) => bytes.every((v, i) => b[i] === v);
const ZIP = startsWith(0x50, 0x4b, 0x03, 0x04);
const OLE = startsWith(0xd0, 0xcf, 0x11, 0xe0); // old Word, Excel and PowerPoint files
const isText = (b) => !b.includes(0); // text and CSV files have no zero bytes
const TYPES = {
  'image/jpeg': { ext: 'jpg', ok: startsWith(0xff, 0xd8, 0xff) },
  'image/png': { ext: 'png', ok: startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) },
  'image/gif': { ext: 'gif', ok: (b) => b.subarray(0, 4).toString('ascii') === 'GIF8' },
  'image/webp': { ext: 'webp', ok: (b) => b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' },
  'application/pdf': { ext: 'pdf', ok: (b) => b.subarray(0, 4).toString('ascii') === '%PDF' },
  'application/msword': { ext: 'doc', ok: OLE },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { ext: 'docx', ok: ZIP },
  'application/vnd.ms-excel': { ext: 'xls', ok: OLE },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': { ext: 'xlsx', ok: ZIP },
  'application/vnd.ms-powerpoint': { ext: 'ppt', ok: OLE },
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': { ext: 'pptx', ok: ZIP },
  'text/plain': { ext: 'txt', ok: isText },
  'text/csv': { ext: 'csv', ok: isText },
  'video/mp4': { ext: 'mp4', ok: (b) => b.subarray(4, 8).toString('ascii') === 'ftyp' },
  'video/webm': { ext: 'webm', ok: startsWith(0x1a, 0x45, 0xdf, 0xa3) },
};
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];
const DOC_TYPES = Object.keys(TYPES).filter((t) => !t.startsWith('image/') && !t.startsWith('video/'));

// What each kind of upload allows. Pictures are public (anyone with the link can see them); the rest is private.
export const KINDS = {
  image: { isPublic: true, folder: 'photos', max: 8 * MB, types: IMAGE_TYPES, roles: ['CEO', 'ADMIN', 'SUPER_ADMIN', 'SPOC'] },
  document: { isPublic: false, folder: 'files', max: 25 * MB, types: DOC_TYPES, roles: ['ADMIN', 'SUPER_ADMIN'] },
  // A member's own photo from an event. Private (its own folder) until it is approved into the gallery.
  event_photo: { isPublic: false, folder: 'pending', max: 8 * MB, types: IMAGE_TYPES, roles: ['CEO'] },
  chat: { isPublic: false, folder: 'chat', max: 14 * MB, types: [...IMAGE_TYPES, ...DOC_TYPES], roles: ['CEO'] },
  video: { isPublic: false, folder: 'video', max: 500 * MB, types: ['video/mp4', 'video/webm'], roles: ['ADMIN', 'SUPER_ADMIN'] },
};

const MAX_PENDING_PER_HOUR = 60;

export const uploadsEnabled = () => env.PHOTO_UPLOADS_ENABLED;
const publicUrlOf = (key) => publicUrlForKey(key);

// A safe name to show people. The file itself is stored under a random name, never this one.
const cleanName = (name) =>
  [...String(name ?? 'file').replace(/[\\/]/g, '_')]
    .filter((ch) => ch.charCodeAt(0) > 31 && ch.charCodeAt(0) !== 127 && ch !== '"') // no control characters or quotes
    .join('')
    .trim()
    .slice(0, 120) || 'file';

const summary = (f) => ({
  id: f.id,
  kind: f.kind,
  name: f.original_name,
  content_type: f.content_type,
  size: f.size,
  status: f.status,
});

// ---- 1. request ------------------------------------------------------------------------------------------------

export async function requestUpload(actor, { kind, filename, content_type, size }) {
  if (!uploadsEnabled()) throw badRequest('File upload is not switched on yet.');
  const rule = KINDS[kind];
  if (!rule) throw badRequest('Unknown kind of file.');
  if (!rule.roles.includes(actor.role)) throw forbidden('You cannot upload this kind of file.');
  const type = TYPES[content_type];
  if (!type || !rule.types.includes(content_type)) throw badRequest('This kind of file is not allowed here.');
  if (!Number.isInteger(size) || size < 1) throw badRequest('The file is empty.');
  if (size > rule.max) throw badRequest(`The file is too large. The limit is ${Math.round(rule.max / MB)} MB.`);

  const recent = await prisma.fileUpload.count({
    where: { uploaded_by: actor.id, created_at: { gte: new Date(Date.now() - 3_600_000) } },
  });
  if (recent >= MAX_PENDING_PER_HOUR) throw new AppError(429, 'Too many uploads. Please wait a little.');

  const key = `${KEY_PREFIX}${rule.folder}/${crypto.randomUUID()}.${type.ext}`;
  const row = await prisma.fileUpload.create({
    data: {
      key,
      kind,
      is_public: rule.isPublic,
      content_type,
      size,
      original_name: cleanName(filename),
      uploaded_by: actor.id,
      uploader_role: actor.role,
    },
  });
  // Everything except video is small enough to pass through this server (up to 25 MB). That way no setting is
  // needed on the bucket for the browser to be allowed to send the file. Only large videos go straight to S3.
  if (kind !== 'video') {
    return { id: row.id, via: 'server', content_path: `/uploads/${row.id}/content`, expires_in: UPLOAD_LINK_SECONDS };
  }

  // The link only works for exactly this type and this size: both headers are part of the signature, so S3 refuses
  // an upload that sends a different Content-Type or a body of a different length.
  const upload_url = await getSignedUrl(
    s3Client,
    new PutObjectCommand({ Bucket: env.AWS_S3_BUCKET, Key: key, ContentType: content_type, ContentLength: size }),
    {
      expiresIn: UPLOAD_LINK_SECONDS,
      signableHeaders: new Set(['content-type', 'content-length']),
      unhoistableHeaders: new Set(['content-type']),
    },
  );
  return {
    id: row.id,
    via: 'direct',
    upload_url,
    headers: { 'Content-Type': content_type },
    expires_in: UPLOAD_LINK_SECONDS,
  };
}

// The file itself, sent through this server (pictures, documents and chat files). It is checked BEFORE it is stored:
// the exact size and type that were announced, and the real first bytes of the file.
export async function storeContent(actor, id, buffer, contentType) {
  if (!uploadsEnabled()) throw badRequest('File upload is not switched on yet.');
  const row = await prisma.fileUpload.findFirst({ where: { id, uploaded_by: actor.id } });
  if (!row || row.status !== 'PENDING') throw notFound('Upload not found');
  if (row.kind === 'video') throw badRequest('Videos are sent straight to the file store.');
  if (String(contentType ?? '').split(';')[0].trim().toLowerCase() !== row.content_type)
    throw badRequest('The file type does not match what you chose.');
  if (!Buffer.isBuffer(buffer) || buffer.length !== row.size)
    throw badRequest('The uploaded file does not match what you chose.');
  if (!TYPES[row.content_type].ok(buffer.subarray(0, 512))) {
    await prisma.fileUpload.update({ where: { id }, data: { status: 'DELETED' } });
    throw badRequest('That file is not what it claims to be.');
  }
  await virusCheck(row, buffer, async () => prisma.fileUpload.update({ where: { id }, data: { status: 'DELETED' } }));
  try {
    await s3Client.send(
      new PutObjectCommand({
        Bucket: env.AWS_S3_BUCKET,
        Key: row.key,
        Body: buffer,
        ContentType: row.content_type,
        ContentLength: buffer.length,
      }),
    );
  } catch (err) {
    console.error('S3 upload failed:', err.name);
    throw new AppError(502, 'The file store did not accept the file. Please try again.');
  }
  return summary(row);
}

// ---- virus check ------------------------------------------------------------------------------------------------

// Scans the file when the scanner is set up. A virus: the file is thrown away and the upload refused. The scanner not
// answering: refused too ("try again"), so nothing unchecked gets through. Logs the file id and the virus name only.
async function virusCheck(row, source, discard) {
  if (!scanEnabled()) return;
  const r = await scan(source);
  if (r.clean) return;
  if (r.virus) {
    await discard();
    console.warn(`Upload blocked: file ${row.id}, ${r.virus}`);
    audit(null, null, 'UPLOAD_BLOCKED', { file_id: row.id, uploaded_by: row.uploaded_by, virus: r.virus });
    notifySecurity('Virus blocked', `An uploaded file was blocked because it contains a virus (${r.virus}). It was deleted. File id ${row.id}.`);
    throw badRequest('This file was blocked because it contains a virus.');
  }
  console.error(`Virus check failed for file ${row.id}: ${r.error}`);
  throw new AppError(503, 'The file could not be checked for viruses right now. Please try again in a minute.');
}

// ---- 2. confirm ------------------------------------------------------------------------------------------------

async function removeFromS3(key) {
  if (env.STORAGE_DRIVER === 'fake') return; // automatic tests: nothing is deleted from the real store
  try {
    await s3Client.send(new DeleteObjectCommand({ Bucket: env.AWS_S3_BUCKET, Key: key }));
  } catch (err) {
    console.error('S3 delete failed:', err.name); // never log file names or keys that may identify people
  }
}

async function reject(row, message) {
  await removeFromS3(row.key);
  await prisma.fileUpload.update({ where: { id: row.id }, data: { status: 'DELETED' } });
  throw badRequest(message);
}

export async function confirmUpload(actor, id) {
  const row = await prisma.fileUpload.findFirst({ where: { id, uploaded_by: actor.id } });
  if (!row || row.status === 'DELETED') throw notFound('Upload not found');
  if (row.status !== 'PENDING') return summary(row); // already confirmed

  let head;
  try {
    head = await s3Client.send(new HeadObjectCommand({ Bucket: env.AWS_S3_BUCKET, Key: row.key }));
  } catch (err) {
    if (err.name === 'NotFound' || err.$metadata?.httpStatusCode === 404) throw badRequest('The file was not uploaded. Please try again.');
    throw new AppError(502, 'The file store did not answer. Please try again.');
  }
  if (head.ContentLength !== row.size) return reject(row, 'The uploaded file does not match what you chose.');

  // Look at the real first bytes of the file.
  const out = await s3Client.send(new GetObjectCommand({ Bucket: env.AWS_S3_BUCKET, Key: row.key, Range: 'bytes=0-511' }));
  const first = Buffer.from(await out.Body.transformToByteArray());
  if (!TYPES[row.content_type].ok(first)) return reject(row, 'That file is not what it claims to be.');

  // The whole file goes through the virus check, straight from the store.
  if (scanEnabled()) {
    let body;
    try {
      body = (await s3Client.send(new GetObjectCommand({ Bucket: env.AWS_S3_BUCKET, Key: row.key }))).Body;
    } catch (err) {
      console.error('S3 read for the virus check failed:', err.name);
      throw new AppError(502, 'The file could not be checked. Please try again.');
    }
    await virusCheck(row, body, async () => {
      await removeFromS3(row.key);
      await prisma.fileUpload.update({ where: { id: row.id }, data: { status: 'DELETED' } });
    });
  }

  const updated = await prisma.fileUpload.update({ where: { id }, data: { status: 'READY' } });
  return summary(updated);
}

// ---- 3. claim (called when the thing the file belongs to is saved) --------------------------------------------

// Checks the file is the caller's own, confirmed and of an allowed kind, then marks it ATTACHED. Safe to call again
// for the same thing (saving a form twice). Returns the file row.
export async function claimFile(actor, id, { kinds, entityType, entityId = null }) {
  const row = await prisma.fileUpload.findUnique({ where: { id } });
  if (!row || row.status === 'DELETED') throw badRequest('That file is not available. Please upload it again.');
  if (!kinds.includes(row.kind)) throw badRequest('That kind of file cannot be used here.');
  // Saving the same thing again keeps its file, whoever saves it (another Admin may edit a resource).
  if (row.status === 'ATTACHED' && entityId !== null && row.entity_type === entityType && row.entity_id === entityId) return row;
  if (row.uploaded_by !== actor.id) throw badRequest('That file is not available. Please upload it again.');
  // One file belongs to exactly one thing.
  if (row.status === 'ATTACHED') throw badRequest('That file is already used somewhere else.');
  if (row.status !== 'READY') throw badRequest('That file has not finished uploading.');
  return prisma.fileUpload.update({
    where: { id },
    data: { status: 'ATTACHED', entity_type: entityType, entity_id: entityId, attached_at: new Date() },
  });
}

// Copies a private photo into the public gallery folder under a new random name, and records the copy.
// The caller removes the private original afterwards.
export async function copyToGallery(row) {
  const type = TYPES[row.content_type];
  const key = `${KEY_PREFIX}photos/${crypto.randomUUID()}.${type.ext}`;
  if (env.STORAGE_DRIVER !== 'fake') {
    try {
      await s3Client.send(
        new CopyObjectCommand({
          Bucket: env.AWS_S3_BUCKET,
          CopySource: `${env.AWS_S3_BUCKET}/${row.key.split('/').map(encodeURIComponent).join('/')}`,
          Key: key,
          ContentType: row.content_type,
          MetadataDirective: 'REPLACE',
        }),
      );
    } catch (err) {
      console.error('S3 copy failed:', err.name);
      throw new AppError(502, 'The file store did not accept the photo. Please try again.');
    }
  }
  return prisma.fileUpload.create({
    data: {
      key,
      kind: 'image',
      is_public: true,
      content_type: row.content_type,
      size: row.size,
      original_name: row.original_name,
      uploaded_by: row.uploaded_by,
      uploader_role: row.uploader_role,
      status: 'ATTACHED',
      entity_type: 'glimpse',
      attached_at: new Date(),
    },
  });
}

export const setFileEntity = (id, entityId) =>
  prisma.fileUpload.update({ where: { id }, data: { entity_id: String(entityId) } });

export const publicFileUrl = (row) => publicUrlOf(row.key);

// ---- opening a private file ---------------------------------------------------------------------------------------

// A short-lived link to a private file. `download` makes the browser save it; otherwise it shows it in the page.
export async function signedOpenUrl(row, { download = false } = {}) {
  const encoded = encodeURIComponent(row.original_name).replace(/['()]/g, escape);
  const disposition = `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encoded}`;
  return getSignedUrl(
    s3Client,
    new GetObjectCommand({
      Bucket: env.AWS_S3_BUCKET,
      Key: row.key,
      ResponseContentDisposition: disposition,
      ResponseContentType: row.content_type,
    }),
    { expiresIn: OPEN_LINK_SECONDS },
  );
}

// The bytes of a stored file (a magazine PDF, up to 25 MB). The automatic tests use a tiny one-page PDF instead.
export async function readFileBytes(row) {
  if (env.STORAGE_DRIVER === 'fake') {
    const { PDFDocument } = await import('pdf-lib');
    const doc = await PDFDocument.create();
    doc.addPage([400, 560]);
    return Buffer.from(await doc.save());
  }
  try {
    const out = await s3Client.send(new GetObjectCommand({ Bucket: env.AWS_S3_BUCKET, Key: row.key }));
    return Buffer.from(await out.Body.transformToByteArray());
  } catch (err) {
    console.error('S3 read failed:', err.name);
    throw new AppError(502, 'The file could not be read. Please try again.');
  }
}

export const findFile = (id) => prisma.fileUpload.findFirst({ where: { id, status: { not: 'DELETED' } } });

// ---- deleting -------------------------------------------------------------------------------------------------------

export async function deleteFileById(id) {
  if (!id) return;
  try {
    const row = await prisma.fileUpload.findUnique({ where: { id } });
    if (!row || row.status === 'DELETED') return;
    await removeFromS3(row.key);
    await prisma.fileUpload.update({ where: { id }, data: { status: 'DELETED' } });
  } catch (err) {
    console.error('File clean-up failed:', err.message);
  }
}

// For a public picture we only know its web address: find the file by its storage key.
export async function deleteFileByUrl(url) {
  try {
    if (!url) return;
    const key = keyFromPublicUrl(String(url));
    if (!key) return; // a link to somewhere else is none of our business
    const row = await prisma.fileUpload.findUnique({ where: { key } });
    if (row) await deleteFileById(row.id);
  } catch (err) {
    console.error('File clean-up failed:', err.message);
  }
}

// Deletes every file that belonged to something that was just removed (an event, a resource, a conversation ...).
export async function deleteFilesFor(entityType, entityIds) {
  try {
    const rows = await prisma.fileUpload.findMany({
      where: { entity_type: entityType, entity_id: { in: entityIds.map(String) }, status: { not: 'DELETED' } },
      select: { id: true },
    });
    for (const r of rows) await deleteFileById(r.id);
  } catch (err) {
    console.error('File clean-up failed:', err.message);
  }
}

// Deletes uploads that were never attached to anything (the person gave up half way). Run by the hourly job.
export async function sweepUnattached(now = new Date()) {
  const rows = await prisma.fileUpload.findMany({
    where: { status: { in: ['PENDING', 'READY'] }, created_at: { lt: new Date(now.getTime() - 24 * 3_600_000) } },
    select: { id: true },
    take: 500,
  });
  for (const r of rows) await deleteFileById(r.id);
  return { removed: rows.length };
}

// ---- opening a private file through the portal ------------------------------------------------------------------

// Sends a private file from the store to the browser through this server, so the browser only ever sees the portal's
// own address. Supports "Range" (part of a file), which videos need for playing and jumping ahead.
export async function streamFile(row, res, { download = false, range, cache = 'private, no-store' } = {}) {
  const encoded = encodeURIComponent(row.original_name).replace(/['()]/g, escape);
  const base = {
    'Content-Type': row.content_type,
    'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encoded}`,
    'Cache-Control': cache,
    'X-Content-Type-Options': 'nosniff',
    'Accept-Ranges': 'bytes',
  };
  if (env.STORAGE_DRIVER === 'fake') {
    const bytes = await readFileBytes(row);
    res.set({ ...base, 'Content-Length': String(bytes.length) }).send(bytes);
    return;
  }
  const wanted = typeof range === 'string' && /^bytes=\d*-\d*$/.test(range) ? range : undefined;
  let out;
  try {
    out = await s3Client.send(new GetObjectCommand({ Bucket: env.AWS_S3_BUCKET, Key: row.key, ...(wanted && { Range: wanted }) }));
  } catch (err) {
    if (err.name === 'InvalidRange' || err.$metadata?.httpStatusCode === 416) {
      res.status(416).set({ 'Content-Range': `bytes */${row.size}` }).end();
      return;
    }
    console.error('S3 read failed:', err.name);
    throw new AppError(502, 'The file could not be read. Please try again.');
  }
  res.status(out.ContentRange ? 206 : 200).set({
    ...base,
    ...(out.ContentLength !== undefined && { 'Content-Length': String(out.ContentLength) }),
    ...(out.ContentRange && { 'Content-Range': out.ContentRange }),
  });
  const body = out.Body;
  body.on('error', () => res.destroy());
  res.on('close', () => body.destroy?.());
  body.pipe(res);
}
