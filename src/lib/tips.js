import { prisma } from './db.js';
import { notifySpoc } from './notify.js';
import { tagKey } from './tags.js';

// An event, announcement or knowledge item has just been tagged (for example "Golf").
// Each relationship manager is told which of THEIR members like that, so they can get in touch.
// `what` is "event", "announcement" or "knowledge item". `tags` are only the tags to alert about.
export async function notifyTipMatches({ what, title, tags, when = '' }) {
  try {
    const keys = [...new Set((tags ?? []).map(tagKey))];
    if (keys.length === 0) return 0;
    const rows = await prisma.memberInterest.findMany({
      where: {
        tag_key: { in: keys },
        user: { role: 'CEO', profile_status: { not: 'DELETED' }, spoc_id: { not: null } },
      },
      select: { tag: true, tag_key: true, user: { select: { name: true, spoc_id: true } } },
    });
    // spoc -> tag -> member names
    const bySpoc = new Map();
    for (const r of rows) {
      const tags2 = bySpoc.get(r.user.spoc_id) ?? new Map();
      const entry = tags2.get(r.tag_key) ?? { tag: r.tag, names: [] };
      entry.names.push(r.user.name);
      tags2.set(r.tag_key, entry);
      bySpoc.set(r.user.spoc_id, tags2);
    }
    let sent = 0;
    for (const [spocId, perTag] of bySpoc) {
      for (const { tag, names } of perTag.values()) {
        const who = names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
        await notifySpoc(
          spocId,
          `Tip: ${tag}`,
          `${who} ${names.length === 1 ? 'likes' : 'like'} ${tag}. New ${what}: ${title}${when ? ` (${when})` : ''}. A good moment to get in touch.`,
          'tip',
        );
        sent += 1;
      }
    }
    return sent;
  } catch (err) {
    console.error('Tip alert failed:', err.message); // never breaks saving the event or post
    return 0;
  }
}

// The tags that were not on the item before.
export const newTags = (before = [], after = []) => {
  const old = new Set(before.map(tagKey));
  return after.filter((t) => !old.has(tagKey(t)));
};
