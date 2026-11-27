// The SPOC Operations rules. Pure functions: no database, no clock. Dates are YYYY-MM-DD text and
// "today" is passed in (India time), so every rule can be tested with fixed dates.
//
// A "signal" is something a relationship manager should act on. Each has a stable `code` (so that
// "resolved" can be remembered), a `tier` (0 routine, 1 amber, 2 red, 3 critical red) and plain words.

export const TIERS = ['Metro Full', 'Tier 2', 'Limited Access'];
export const MEDIA_STATUSES = ['Not Started', 'Scheduled', 'In Production', 'Published'];
export const RENEWAL_STATUSES = ['Not Started', 'In Conversation', 'Confirmed', 'Declined'];

export const JOURNEY = [
  { month: 1, title: 'Foundation', touchpoint: 'Welcome call; wishlist and aspiration conversation', task: 'RM logs wishlist; tags expertise areas' },
  { month: 2, title: 'First Contact', touchpoint: 'First Business Session; 1st curated introduction', task: 'Track attendance; scan delegation and speaking fit' },
  { month: 3, title: 'Deepening', touchpoint: 'In-person video interview filmed', task: 'Q1 activation review run internally' },
  { month: 4, title: 'Widening Circle', touchpoint: 'Introduced into peer subgroups', task: 'Video edit sent for member approval' },
  { month: 5, title: 'Visibility Begins', touchpoint: 'Video interview published; article topic call', task: 'Publish with personal note; source speaking ops' },
  { month: 6, title: 'Momentum Check', touchpoint: 'Mid-year relationship check-in', task: 'Full portfolio review; early renewal-risk flag' },
  { month: 7, title: 'Marquee Participation', touchpoint: 'Summit or offsite attendance; article published', task: 'Confirm logistics; continue delegation follow-through' },
  { month: 8, title: 'Recognition', touchpoint: 'Coffee Table Book photography and profile session', task: 'Log book entry, queue for production' },
  { month: 9, title: 'Renewal Opens', touchpoint: 'Proactive renewal conversation; value recap shared', task: 'Auto-generate recap; resolve any open entitlement first' },
  { month: 10, title: 'Reinforcement', touchpoint: 'Coffee Table Book delivered personally', task: 'Renewal follow-up if unconfirmed' },
  { month: 11, title: 'Closure and Continuity', touchpoint: 'Year-two calendar shared, or a respectful exit conversation', task: 'Close every open deliverable' },
  { month: 12, title: 'Cycle Turn', touchpoint: 'Anniversary acknowledgment', task: 'Instantiate new entitlement tracker' },
];

// The numbers the rules use. These are the standard values; an Admin can change them on the Ops Settings page
// (they are stored in the database and read through ops.settings.js). Every rule below takes `rules` so the same
// code serves the standard numbers and the Admin's own.
export const DEFAULT_RULES = {
  silence_amber_days: 21, // more than this many days without a touchpoint: Amber
  silence_red_days: 35, // more than this: Red
  noshow_count: 2, // this many sessions missed in a row raises a signal
  renewal_amber_day: 270, // days after joining: the renewal window opens (Amber)
  renewal_red_day: 300, // renewal overdue (Red)
  renewal_critical_day: 330, // renewal at risk (Critical)
  media_day: 270, // video and article should be published by this day
  checkpoint_days: { wishlist: 35, intro: 65, midyear: 210, book: 240, anniversary: 380 },
  membership_reminder_days: [30, 7], // days before the end date that the reminder email goes out
  job_times: { event_reminders: '09:00', spoc_digest: '09:15', membership_reminders: '09:30' }, // India time
};

// The five journey checkpoints: which month they belong to, which tracker tick completes them, the name of
// the setting that holds their overdue day, and the standard overdue day (day after joining).
export const CHECKPOINTS = [
  { code: 'journey_wishlist', month: 1, key: 'wishlistCaptured', rule: 'wishlist', label: 'Wishlist and aspiration conversation', overdueDay: 35 },
  { code: 'journey_intro', month: 2, key: 'firstIntroMade', rule: 'intro', label: 'First introduction', overdueDay: 65 },
  { code: 'journey_midyear', month: 6, key: 'midYearCheckinDone', rule: 'midyear', label: 'Mid-year check-in', overdueDay: 210 },
  { code: 'journey_book', month: 8, key: 'bookEntrySubmitted', rule: 'book', label: 'Coffee Table Book entry', overdueDay: 240 },
  { code: 'journey_anniversary', month: 12, key: 'anniversaryAcknowledged', rule: 'anniversary', label: 'Anniversary acknowledged', overdueDay: 380 },
];

// done | overdue | upcoming, for each checkpoint.
export function checkpointStatuses(m, today, rules = DEFAULT_RULES) {
  const sinceJoin = daysBetween(m.joinDate, today);
  return CHECKPOINTS.map((c) => ({
    code: c.code,
    month: c.month,
    label: c.label,
    status: m[c.key] ? 'done' : sinceJoin >= rules.checkpoint_days[c.rule] ? 'overdue' : 'upcoming',
  }));
}

const DAY_MS = 86_400_000;

// Whole days from a to b (both YYYY-MM-DD). Negative when b is before a.
export const daysBetween = (a, b) =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

// Month 1 to 12 of the member's journey. Before the join date it is month 1, after a year it stays 12.
export const journeyMonth = (daysSinceJoin) =>
  Math.max(1, Math.min(12, Math.floor(daysSinceJoin / 30.4) + 1));

// m: { joinDate, lastTouchpointDate, consecutiveMissed, videoStatus, articleStatus, renewalStatus,
//      wishlistCaptured, firstIntroMade, midYearCheckinDone, bookEntrySubmitted, anniversaryAcknowledged }
export function computeSignals(m, today, rules = DEFAULT_RULES) {
  const out = [];
  const add = (code, type, tier, message, meta) => out.push({ code, type, tier, message, meta });
  const sinceJoin = daysBetween(m.joinDate, today);
  const sinceTouch = daysBetween(m.lastTouchpointDate, today);
  const days = rules.checkpoint_days;

  // Renewal: only while no renewal conversation has started.
  if (m.renewalStatus === 'Not Started') {
    if (sinceJoin >= rules.renewal_critical_day)
      add('renewal_3', 'renewal', 3, 'Renewal at risk: under 1 month to expiry, no conversation logged', `Day ${rules.renewal_critical_day}+ trigger`);
    else if (sinceJoin >= rules.renewal_red_day)
      add('renewal_2', 'renewal', 2, 'Renewal conversation overdue', `Day ${rules.renewal_red_day}+ trigger`);
    else if (sinceJoin >= rules.renewal_amber_day)
      add('renewal_1', 'renewal', 1, 'Renewal window opened: start the conversation', `Day ${rules.renewal_amber_day}+ trigger`);
  }

  // Silence: too long since the last touchpoint.
  if (sinceTouch > rules.silence_red_days)
    add('silence_2', 'silence', 2, `No touchpoint in ${sinceTouch} days`, `Over ${rules.silence_red_days} day silence rule`);
  else if (sinceTouch > rules.silence_amber_days)
    add('silence_1', 'silence', 1, `No touchpoint in ${sinceTouch} days: send a value touch`, `Over ${rules.silence_amber_days} day silence rule`);

  if (m.consecutiveMissed >= rules.noshow_count)
    add('noshow', 'noshow', 1, `${m.consecutiveMissed} consecutive sessions missed`, 'SOP-05 no-show recovery');

  // Media promised in the first year but still not published by the set day.
  if (sinceJoin >= rules.media_day) {
    const month = journeyMonth(rules.media_day);
    if (m.videoStatus !== 'Published')
      add('media_video', 'media', 1, `Video interview not completed by month ${month}`, 'Entitlement debt');
    if (m.articleStatus !== 'Published')
      add('media_article', 'media', 1, `Authored article not completed by month ${month}`, 'Entitlement debt');
  }

  // Journey checkpoints.
  if (sinceJoin >= days.wishlist && !m.wishlistCaptured)
    add('journey_wishlist', 'journey', 1, 'Wishlist and aspiration conversation not logged', 'Month 1 checkpoint missed');
  if (sinceJoin >= days.intro && !m.firstIntroMade)
    add('journey_intro', 'journey', 1, 'No introduction made yet', 'Month 2 checkpoint missed');
  if (sinceJoin >= days.midyear && !m.midYearCheckinDone)
    add('journey_midyear', 'journey', 1, 'Mid-year relationship check-in not done', 'Month 6 checkpoint missed');
  if (sinceJoin >= days.book && !m.bookEntrySubmitted)
    add('journey_book', 'journey', 1, 'Coffee Table Book entry not submitted', 'Month 8 checkpoint missed');
  // Benefits of this membership year still owed once the renewal window opens (the video and article have their own alert above).
  if ((m.benefitsOwed ?? 0) > 0 && (m.yearDay ?? 0) >= rules.renewal_amber_day)
    add('benefits_owed', 'benefits', 1, `${m.benefitsOwed} membership benefit${m.benefitsOwed === 1 ? '' : 's'} still owed this year`, 'Entitlement debt');
  if (sinceJoin >= days.anniversary && !m.anniversaryAcknowledged)
    add('journey_anniversary', 'journey', 0, 'Anniversary not yet acknowledged', 'Month 12 closure item');

  return out;
}

// Red if any open signal is tier 2 or more, Amber if tier 1, otherwise Green.
export function riskOf(signals) {
  if (signals.some((s) => s.tier >= 2)) return 'Red';
  if (signals.some((s) => s.tier >= 1)) return 'Amber';
  return 'Green';
}
