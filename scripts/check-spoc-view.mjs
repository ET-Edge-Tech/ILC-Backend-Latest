// Read-only: prints what a relationship manager sees (Overview counts, My Day, Year Plans), by email.
// Never runs in production. Prints names and counts only.
//   node scripts/check-spoc-view.mjs gujarinimesh+6@gmail.com
import { isProd } from '../src/lib/env.js';
if (isProd) {
  console.error('Refusing to run in production.');
  process.exit(1);
}
const { prisma } = await import('../src/lib/db.js');
const { getSummary, getJourney } = await import('../src/features/ops/ops.service.js');
const { myDay } = await import('../src/features/ops/ops.tools.js');

const spoc = await prisma.spoc.findUnique({ where: { email: process.argv[2] ?? '' } });
if (!spoc) {
  console.log('No relationship manager with that email.');
  process.exit(1);
}
const actor = { role: 'SPOC', id: spoc.id, perms: ['spoc.members', 'photos.review'] };
const sum = await getSummary(actor);
console.log(`Overview: ${sum.total} members, green ${sum.counts.Green}, amber ${sum.counts.Amber}, red ${sum.counts.Red}, ${sum.open_signals} open alerts`);
const day = await myDay(actor);
console.log(`My Day: ${day.items.length} items`);
for (const it of day.items) console.log(`  [${it.type}] ${it.title}`);
const j = await getJourney(actor);
console.log('Year Plans:');
for (const m of j.members) console.log(`  ${m.name}: month ${m.journey_month}, ${m.checkpoints.filter((c) => c.status === 'done').length} checkpoints done, ${m.plan_items.length} own items`);
await prisma.$disconnect();
