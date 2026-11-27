// Adds ET Edge's upcoming large-scale meetings (summits) to Events now, instead of waiting for the 06:15 run.
// Safe to run again: each summit is added once and only its date, time, place and poster are kept up to date.
// Run from the backend folder:  node scripts/import-etedge-summits.mjs
import { prisma } from '../src/lib/db.js';
import { importEtEdgeSummits } from '../src/features/events/etedge.import.js';

const r = await importEtEdgeSummits();
console.log(r.skipped ? 'Skipped (ETEDGE_SOURCE_URL is empty, or a run is already going).' : `Done: ${r.added} added, ${r.updated} updated.`);
await prisma.$disconnect();
