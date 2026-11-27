// Which daily jobs should run at a given minute. Job times are set by an Admin (Ops Settings), so the server checks
// every minute instead of using fixed times. Pure and tiny so it can be tested without waiting for a clock.

// times: { event_reminders: '09:00', spoc_digest: '09:15', membership_reminders: '09:30' }, hhmm: '09:15'
export function dueJobs(times, hhmm) {
  return Object.entries(times)
    .filter(([, at]) => at === hhmm)
    .map(([name]) => name);
}

// "HH:MM" in India time, and the date, for a moment in time.
export function istClock(now = new Date()) {
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000).toISOString();
  return { date: ist.slice(0, 10), hhmm: ist.slice(11, 16) };
}
