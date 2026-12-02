// Test events from the REAL website sessions: removes the made-up demo events (and their demo Glimpses photos), keeps
// only the sessions imported from the ILC website, and moves 6 of them to dates that suit testing (today, tomorrow and
// upcoming). The other website sessions stay in the past on their real dates. The test set-up (bookings, a meeting
// request, Rohan's photos waiting for approval, ET Edge requests) is placed on these events.
//
// Order: demo-reset.mjs --yes  ->  import-website-2026.mjs --yes  ->  arrange-test-events.mjs --yes
//
// SAFETY: never runs in production. Touches only events and Glimpses, and the bookings, meetings and member photos on
// them. No emails, no WhatsApp. Running it again resets these test dates to "from today".
//
// Run from the backend folder:
//   node scripts/arrange-test-events.mjs          (look only)
//   node scripts/arrange-test-events.mjs --yes    (do it)
import { isProd } from '../src/lib/env.js';
if (isProd) {
  console.error('Refusing to run: this script must never run in production.');
  process.exit(1);
}
import { prisma } from '../src/lib/db.js';
import { todayIST } from '../src/lib/dates.js';

const WEBSITE = 'https://www.indialeadershipcouncil.com/';
const mail = (n) => `nimesh.gujari+${n}@timesgroup.com`;
const base = new Date(`${todayIST()}T00:00:00.000Z`);
const day = (n) => new Date(base.getTime() + n * 86_400_000);
const clock = (hhmm) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const istMoment = (dayOffset, hhmm) => new Date(day(dayOffset).getTime() + (Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))) * 60_000 - 5.5 * 3_600_000);

// The 6 website sessions moved to test dates (found by a part of their title).
const MOVES = [
  { find: 'Leading Through Crisis', days: 0, time: '09:00', end: '21:00', note: 'TODAY (on now)' },
  { find: 'Playing The Long Game', days: 1, time: '08:30', note: 'TOMORROW' },
  { find: 'India, Served', days: 7, time: '19:30', note: 'in 7 days' },
  {
    find: 'Markets, Macro',
    days: 14,
    time: '10:00',
    end: '13:00',
    meetings: true,
    places: ['Harbour Lounge', 'Library', 'Terrace'],
    agenda: [
      { start: '10:00', end: '10:30', title: 'Welcome and context' },
      { start: '10:45', end: '11:30', title: 'In conversation: where the capital flows' },
      { start: '12:15', end: '12:45', title: 'Members Q&A' },
    ],
    note: 'in 14 days (agenda + member meetings)',
  },
  { find: 'Future of Mobility', days: 25, time: '09:30', etEdge: true, note: 'in 25 days (ET Edge event)' },
  { find: 'CEO Confluence', days: 30, time: '10:00', note: 'in 30 days' },
];
const PAST_ATTENDED = 'Building Escape Velocity'; // Rohan's photos and "After an Event"
const PAST_DELHI_STYLE = 'Behind Bars'; // a second past event with mixed answers
const PAST_BIG = 'Currency, Capital'; // many members attended (benefits counts)

const websiteEvents = await prisma.event.findMany({ where: { image_url: { startsWith: WEBSITE } }, select: { id: true, title: true, date: true } });
// Events read from other sites (ET Edge summits, source_key set) are never treated as made-up demo events.
const demoEvents = await prisma.event.findMany({ where: { source_key: null, OR: [{ image_url: null }, { NOT: { image_url: { startsWith: WEBSITE } } }] }, select: { id: true, title: true } });
const demoGlimpses = await prisma.glimpse.count({ where: { NOT: { photo_url: { startsWith: WEBSITE } } } });
const byTitle = (part) => websiteEvents.find((e) => e.title.includes(part));

console.log(`Website sessions: ${websiteEvents.length}. Demo events to remove: ${demoEvents.length} (${demoEvents.map((e) => e.title).join(', ') || 'none'}). Demo Glimpses photos to remove: ${demoGlimpses}.`);
const missing = [...MOVES.map((m) => m.find), PAST_ATTENDED, PAST_DELHI_STYLE, PAST_BIG].filter((p) => !byTitle(p));
if (missing.length) {
  console.error(`Stopped: these website sessions were not found: ${missing.join(', ')}. Run import-website-2026.mjs --yes first.`);
  process.exit(1);
}
for (const m of MOVES) console.log(`  ${byTitle(m.find).title}  ->  ${m.note}`);
if (!process.argv.includes('--yes')) {
  console.log('\nNothing was changed. Add --yes to do it.');
  await prisma.$disconnect();
  process.exit(0);
}

const users = Object.fromEntries((await prisma.user.findMany({ where: { email: { in: [4, 5, 8, 9, 10].map(mail) } }, select: { id: true, email: true } })).map((u) => [u.email, u.id]));
const [rohan, meera, arjun, priya, siddharth] = [4, 5, 8, 9, 10].map((n) => users[mail(n)]);
if (!rohan || !meera) {
  console.error('Stopped: the test members (+4, +5 …) were not found. Run demo-reset.mjs --yes first.');
  process.exit(1);
}
const kabir = await prisma.spoc.findUnique({ where: { email: mail(3) }, select: { id: true } });

const attended = byTitle(PAST_ATTENDED);
const secondPast = byTitle(PAST_DELHI_STYLE);
const bigPast = byTitle(PAST_BIG);
const ids = Object.fromEntries(MOVES.map((m) => [m.find, byTitle(m.find).id]));

await prisma.$transaction(
  async (tx) => {
    // Keep Rohan's photos waiting for approval: move them to the real past session before the demo events go.
    await tx.eventPhoto.updateMany({ where: { event_id: { in: demoEvents.map((e) => e.id) } }, data: { event_id: attended.id } });
    await tx.event.deleteMany({ where: { id: { in: demoEvents.map((e) => e.id) } } });
    await tx.glimpse.deleteMany({ where: { NOT: { photo_url: { startsWith: WEBSITE } } } });

    // Clear the earlier test set-up on the website sessions (so running again starts clean).
    const all = websiteEvents.map((e) => e.id);
    await tx.meetingSlot.deleteMany({ where: { event_id: { in: all } } });
    await tx.meeting.deleteMany({ where: { event_id: { in: all } } });
    await tx.booking.deleteMany({ where: { event_id: { in: all } } });
    await tx.rsvpNo.deleteMany({ where: { event_id: { in: all } } });
    await tx.etEdgeInterest.deleteMany({ where: { event_id: { in: all } } });

    // The 6 test dates
    for (const m of MOVES) {
      await tx.event.update({
        where: { id: ids[m.find] },
        data: {
          date: day(m.days),
          time: clock(m.time),
          end_time: m.end ? clock(m.end) : null,
          kind: m.etEdge ? 'ET_EDGE' : 'ILC',
          external_url: m.etEdge ? 'https://et-edge.com/' : null,
          meetings_enabled: Boolean(m.meetings),
          meeting_places: m.places ?? [],
          agenda: m.agenda ?? [],
          tags: m.find === 'Playing The Long Game' ? ['Golf'] : [],
        },
      });
    }

    // Bookings and answers
    const book = (eventId, who) => who.filter(Boolean).map((user_id) => ({ event_id: eventId, user_id }));
    await tx.booking.createMany({
      data: [
        ...book(ids['Leading Through Crisis'], [rohan, meera]),
        ...book(ids['Playing The Long Game'], [rohan]),
        ...book(ids['India, Served'], [rohan, meera]),
        ...book(ids['Markets, Macro'], [rohan, meera, priya]),
        ...book(attended.id, [rohan, meera, priya]),
        ...book(secondPast.id, [rohan, siddharth]),
        ...book(bigPast.id, [rohan, meera, arjun, priya, siddharth]),
      ],
    });
    await tx.rsvpNo.createMany({ data: [arjun && { event_id: attended.id, user_id: arjun }, { event_id: secondPast.id, user_id: meera }].filter(Boolean) });
    await tx.etEdgeInterest.createMany({
      data: [
        { event_id: ids['Future of Mobility'], user_id: rohan, status: 'NEW' },
        priya && { event_id: ids['Future of Mobility'], user_id: priya, status: 'NEW' },
        siddharth && { event_id: ids['Future of Mobility'], user_id: siddharth, status: 'CONTACTED', handled_by: kabir?.id ?? null },
      ].filter(Boolean),
    });

    // Meera's meeting request to Rohan at 11:30 (free between the sessions)
    const slot_start = istMoment(14, '11:30');
    const meeting = await tx.meeting.create({ data: { event_id: ids['Markets, Macro'], requester_id: meera, recipient_id: rohan, slot_start, place: 'Harbour Lounge', note: 'Would love to compare notes on capital markets.' } });
    await tx.meetingSlot.createMany({ data: [meera, rohan].map((user_id) => ({ meeting_id: meeting.id, event_id: ids['Markets, Macro'], user_id, slot_start })) });
  },
  { timeout: 60_000 },
);

// Test messages that named the old demo events now name the real sessions.
const texts = [
  ['Lovely meeting you at the Mixer, Rohan.', 'Lovely meeting you at the Building Escape Velocity session, Rohan.'],
  ['Likewise, Meera. Are you coming to the Strategy Roundtable?', 'Likewise, Meera. Are you coming to Markets, Macro and where the capital flows?'],
  ['Yes! I have sent you a meeting request for 11:30.', 'Yes! I have sent you a meeting request for 11:30.'],
  ['Rohan, are you playing at the Golf Day? Let us make a four.', 'Rohan, are you going to Playing The Long Game tomorrow? Let us go together.'],
];
for (const [from, to] of texts) await prisma.memberMessage.updateMany({ where: { message: from }, data: { message: to } });
await prisma.notification.updateMany({ where: { title: 'Welcome back' }, data: { message: 'Leading Through Crisis is on today, and Meera has asked you for a meeting at Markets, Macro.' } });
await prisma.announcement.updateMany({ where: { title: 'ILC Golf Day: registrations open' }, data: { title: 'Sports and golf mornings for members', content: 'Join fellow members for Playing The Long Game and our golf mornings. Book your place in Events.' } });

const list = await prisma.event.findMany({ orderBy: { date: 'asc' }, select: { title: true, date: true, kind: true, _count: { select: { bookings: true } } } });
console.log('\nEvents now (oldest first):');
for (const e of list) console.log(`  ${e.date.toISOString().slice(0, 10)}  ${e.kind === 'ET_EDGE' ? '[ET Edge] ' : ''}${e.title}${e._count.bookings ? `  (${e._count.bookings} booked)` : ''}`);
await prisma.$disconnect();
