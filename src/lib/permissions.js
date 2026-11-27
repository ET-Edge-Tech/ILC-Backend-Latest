// What each kind of staff account may do. One list, used by the server (to check every request) and shown on the
// Access screen (so the Super Admin can switch things on or off for one person).
//
// How a person's permissions are worked out:
//   1. The default set for their role (below).
//   2. Then their own changes ("overrides"): true adds a permission, false removes one.
// A Super Admin always has everything. Members (CEOs) have none of these: they only use the member screens.

export const PERMISSIONS = [
  { key: 'members.manage', group: 'Members', label: 'Manage members', hint: 'Add, edit, approve, reject and remove members. Bulk upload, pending invites, assign a SPOC, membership dates.' },
  { key: 'spocs.manage', group: 'Members', label: 'Manage SPOCs', hint: 'Add and remove relationship managers, including the Excel upload.' },
  { key: 'events.manage', group: 'Content', label: 'Manage events', hint: 'Create, edit and delete events.' },
  { key: 'content.manage', group: 'Content', label: 'Manage content', hint: 'Announcements, Knowledge items and the photo gallery.' },
  { key: 'photos.review', group: 'Content', label: 'Approve member photos', hint: 'Look at photos members send from events, then approve them into the gallery or turn them down.' },
  { key: 'broadcast.send', group: 'Content', label: 'Send broadcasts', hint: 'Send a message to all members by email and bell.' },
  { key: 'ops.view', group: 'Operations', label: 'See Operations', hint: 'Member health, alerts and year plans, and the leadership dashboard.' },
  { key: 'ops.settings', group: 'Operations', label: 'Change Operations settings', hint: 'The rules that decide when a member needs attention.' },
  { key: 'forms.view', group: 'Operations', label: 'See member forms', hint: 'Form progress and each member\'s answers (and correcting an answer).' },
  { key: 'storage.manage', group: 'Operations', label: 'Manage storage', hint: 'See stored files and clean up unused uploads.' },
  { key: 'audit.view', group: 'Oversight', label: 'See the audit log', hint: 'Who did what, and when. Super Admin only.', grantable: false },
  { key: 'spoc.members', group: 'Relationship manager', label: 'Work with own members', hint: 'The SPOC workspace: own members, alerts, notes, interests, reminders and year plans.' },
  { key: 'spoc.review', group: 'Relationship manager', label: 'Review own new members', hint: 'Approve or reject own members, and set their membership dates.' },
  // Only the Super Admin has these two, and they can never be handed out.
  { key: 'access.manage', group: 'Oversight', label: 'Manage access', hint: 'Change who can sign in and what each person may do.', grantable: false },
];

export const PERMISSION_KEYS = PERMISSIONS.map((p) => p.key);
export const GRANTABLE_KEYS = PERMISSIONS.filter((p) => p.grantable !== false).map((p) => p.key);

// The starting set for each role. (Super Admin is "everything", handled in effectivePermissions.)
export const DEFAULTS = {
  ADMIN: ['members.manage', 'spocs.manage', 'events.manage', 'content.manage', 'photos.review', 'broadcast.send', 'ops.view', 'ops.settings', 'forms.view', 'storage.manage'],
  SPOC: ['spoc.members', 'spoc.review', 'photos.review'],
  CEO: [],
};

// The final list for one account: role defaults, then the person's own changes. Always a sorted list of keys.
export function effectivePermissions(role, overrides) {
  if (role === 'SUPER_ADMIN') return [...PERMISSION_KEYS].sort();
  const set = new Set(DEFAULTS[role] ?? []);
  if (role !== 'CEO' && overrides && typeof overrides === 'object' && !Array.isArray(overrides)) {
    for (const [key, on] of Object.entries(overrides)) {
      if (!GRANTABLE_KEYS.includes(key) || typeof on !== 'boolean') continue; // unknown or never-grantable: ignored
      if (on) set.add(key);
      else set.delete(key);
    }
  }
  return [...set].sort();
}

// Only changes that differ from the default are worth keeping.
export function cleanOverrides(role, overrides) {
  const base = new Set(DEFAULTS[role] ?? []);
  const out = {};
  for (const [key, on] of Object.entries(overrides ?? {})) {
    if (!GRANTABLE_KEYS.includes(key)) continue;
    if (on !== base.has(key)) out[key] = on;
  }
  return out;
}
