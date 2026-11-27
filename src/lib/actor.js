// The id to store in a "created by" column that points at the users table.
// A relationship manager's id lives in another table, so for them nothing is stored (the audit log still records who).
export const userIdOf = (actor) => (actor.role === 'SPOC' ? null : actor.id);
