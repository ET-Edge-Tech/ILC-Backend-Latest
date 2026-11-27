// Two capital letters for a person's avatar.
// Only words that start with a letter count, so "Bulk 10" gives "BU" (not "B1").
// One word: its first two characters. Two or more: first letter of the first and the last word.
// Works on whole characters, so an emoji or a rare letter is never cut in half.
const chars = (s) => Array.from(s);
const startsWithLetter = (w) => /^\p{L}/u.test(w);

export function computeInitials(name = '') {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  const named = words.filter(startsWithLetter);
  if (named.length >= 2) return (chars(named[0])[0] + chars(named[named.length - 1])[0]).toUpperCase();
  return chars(named[0] ?? words[0]).slice(0, 2).join('').toUpperCase();
}
