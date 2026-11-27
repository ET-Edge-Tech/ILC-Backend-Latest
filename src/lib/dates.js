// All "today" and "tomorrow" decisions use India time (IST, UTC+5:30), because that is where
// ILC works and events are scheduled. Dates are handled as YYYY-MM-DD text.

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export function todayIST(now = new Date()) {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function tomorrowIST(now = new Date()) {
  return new Date(now.getTime() + IST_OFFSET_MS + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

// A YYYY-MM-DD string as the Date a PostgreSQL DATE column expects.
export const toDbDate = (s) => new Date(`${s}T00:00:00.000Z`);

export const fromDbDate = (d) => (d ? d.toISOString().slice(0, 10) : null);

// "HH:MM" <-> the Date a PostgreSQL TIME column expects.
export const toDbTime = (s) => (s ? new Date(`1970-01-01T${s}:00.000Z`) : null);

export const fromDbTime = (d) => (d ? d.toISOString().slice(11, 16) : null);
