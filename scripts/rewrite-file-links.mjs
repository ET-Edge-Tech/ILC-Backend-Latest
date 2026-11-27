// One-time: rewrites picture links already saved in the database from the storage address
// (https://<bucket>.s3.<region>.amazonaws.com/<folder>/...) to your own address (PUBLIC_FILES_URL/...).
// New pictures get the new address by themselves; this only fixes the ones saved before.
//
// Run from the backend folder, AFTER PUBLIC_FILES_URL is set in .env and CloudFront works:
//   node scripts/rewrite-file-links.mjs          (look only: counts what would change)
//   node scripts/rewrite-file-links.mjs --yes    (change them)
// Safe to run again: links already on your own address are left alone. Only these picture columns are touched.
import { env } from '../src/lib/env.js';
import { prisma } from '../src/lib/db.js';
import { keyFromPublicUrl, publicUrlForKey } from '../src/lib/s3.js';

if (!env.PUBLIC_FILES_URL) {
  console.error('Set PUBLIC_FILES_URL in backend/.env first (for example https://files.indialeadershipcouncil.com).');
  process.exit(1);
}

const COLUMNS = [
  ['user', 'photo_url'],
  ['spoc', 'photo_url'],
  ['event', 'image_url'],
  ['glimpse', 'photo_url'],
  ['magazine', 'cover_url'],
  ['resource', 'image_url'],
];
const apply = process.argv.includes('--yes');
const storageMarker = '.amazonaws.com/';
let total = 0;

for (const [model, column] of COLUMNS) {
  const rows = await prisma[model].findMany({ where: { [column]: { contains: storageMarker } }, select: { id: true, [column]: true } });
  let changed = 0;
  for (const r of rows) {
    const key = keyFromPublicUrl(r[column]);
    if (!key) continue; // a link to some other storage: not ours, left alone
    const next = publicUrlForKey(key);
    if (next === r[column]) continue;
    changed += 1;
    if (apply) await prisma[model].update({ where: { id: r.id }, data: { [column]: next } });
  }
  total += changed;
  console.log(`${model}.${column}: ${changed} link${changed === 1 ? '' : 's'} ${apply ? 'rewritten' : 'would be rewritten'}`);
}
console.log(apply ? `\nDone: ${total} links now use ${env.PUBLIC_FILES_URL}.` : `\nNothing was changed. Add --yes to rewrite ${total} links.`);
await prisma.$disconnect();
