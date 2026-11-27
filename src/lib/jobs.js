import cron from 'node-cron';
import { prisma } from './db.js';
import { dueJobs, istClock } from './job-schedule.js';
import { sendTomorrowReminders } from '../features/events/events.service.js';
import { sendMembershipReminders } from '../features/users/users.service.js';
import { sendSpocDigests } from '../features/ops/ops.service.js';
import { sendDayBeforeNotices } from '../features/ops/ops.tools.js';
import { getRules } from '../features/ops/ops.settings.js';
import { sweepUnattached } from './uploads.js';
import { syncNews } from '../features/news/news.sync.js';
import { enrichArticles } from '../features/news/news.ai.js';
import { env } from './env.js';
import { sendMeetingReminders } from '../features/meetings/meetings.service.js';
import { refreshMemberFacts } from '../features/gf/gf.progress.js';
import { importEtEdgeSummits } from '../features/events/etedge.import.js';

// What each named job does. The names are the keys of `job_times` in Ops Settings.
const JOBS = {
  event_reminders: () => sendTomorrowReminders(), // email everyone confirmed for an event tomorrow
  spoc_digest: async () => {
    await sendSpocDigests(); // one bell notice for each SPOC with open signals
    await sendDayBeforeNotices(); // and one for tomorrow's birthdays and anniversaries
  },
  membership_reminders: () => sendMembershipReminders(), // email members whose membership ends soon
};

// A job never runs twice for the same day, even if the clock ticks twice in a minute or the settings change.
const ranToday = new Set();

export async function runDueJobs(now = new Date()) {
  const { date, hhmm } = istClock(now);
  const { job_times: times } = await getRules();
  for (const name of dueJobs(times, hhmm)) {
    const key = `${name}:${date}`;
    if (ranToday.has(key)) continue;
    ranToday.add(key);
    JOBS[name]().catch((err) => console.error(`Job ${name} failed:`, err.message));
  }
  for (const key of ranToday) if (!key.endsWith(date)) ranToday.delete(key); // forget earlier days
}

// Daily jobs, in India time (Asia/Kolkata).
export function startJobs() {
  // Every minute: run whichever daily jobs are due at this minute (times come from Ops Settings).
  cron.schedule(
    '* * * * *',
    () => {
      runDueJobs().catch((err) => console.error('Job check failed:', err.message));
      sendMeetingReminders().catch((err) => console.error('Meeting reminders failed:', err.message)); // 15 minutes before each accepted meeting
    },
    { timezone: 'Asia/Kolkata' },
  );

  // Every 30 minutes (and once shortly after start-up): read new business articles from ET Insights.
  if (env.NEWS_SYNC_ENABLED) {
    // After reading, the AI summarises new articles (only when an AI key is set and the Admin switch is on).
    const read = () =>
      syncNews()
        .then(() => enrichArticles())
        .catch((err) => console.error('News sync failed:', err.message));
    cron.schedule('*/30 * * * *', read, { timezone: 'Asia/Kolkata' });
    setTimeout(read, 30_000);
  }

  // Every hour: delete uploaded files that were never attached to anything (someone gave up half way).
  cron.schedule(
    '17 * * * *',
    () => {
      sweepUnattached()
        .then((r) => r.removed && console.log(`Upload clean-up: ${r.removed} unused files removed`))
        .catch((err) => console.error('Upload clean-up failed:', err.message));
    },
    { timezone: 'Asia/Kolkata' },
  );

  // 06:00: copy date of birth, food, allergies and city from every member's onboarding form, so birthdays and the
  // catering list are up to date before the morning reminders. (A submit or an Admin correction copies them at once too.)
  cron.schedule(
    '0 6 * * *',
    () => {
      refreshMemberFacts()
        .then((r) => console.log(`Form facts copied: ${r.updated} members (${r.skipped} without a sent form)`))
        .catch((err) => console.error('Form facts copy failed:', err.message));
    },
    { timezone: 'Asia/Kolkata' },
  );

  // 06:15: add ET Edge's new large-scale meetings (summits) to Events, and follow any date or place changes.
  cron.schedule(
    '15 6 * * *',
    () => {
      importEtEdgeSummits().catch((err) => console.error('ET Edge summits read failed:', err.message));
    },
    { timezone: 'Asia/Kolkata' },
  );

  // 00:00: delete blacklisted tokens that have expired anyway (housekeeping).
  cron.schedule(
    '0 0 * * *',
    () => {
      prisma.tokenBlacklist
        .deleteMany({ where: { expires_at: { lt: new Date() } } })
        .then((r) => console.log(`Token cleanup: ${r.count} expired rows removed`))
        .catch((err) => console.error('Token cleanup failed:', err.message));
    },
    { timezone: 'Asia/Kolkata' },
  );
}
