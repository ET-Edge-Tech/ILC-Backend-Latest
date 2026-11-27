import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';

// Stamps every page of a PDF with a faint line naming who downloaded it, so a copy that is passed around shows whose
// it was. It discourages sharing; it cannot stop someone determined. Returns the new PDF bytes.
//   text: e.g. "Rahul Kapoor · ILC member copy · 26 Nov 2026"
export async function stampPdf(bytes, text) {
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  // The standard font only knows basic Latin letters: anything else becomes "?" instead of breaking the stamp.
  const safe = String(text).replace(/[^\x20-\x7E·]/g, '?').replace(/·/g, '-').slice(0, 120);
  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    const size = Math.max(10, Math.min(width, height) / 32);
    const textWidth = font.widthOfTextAtSize(safe, size);
    // One diagonal line across the middle, and one small line along the bottom edge.
    page.drawText(safe, {
      x: width / 2 - (textWidth / 2) * Math.cos(Math.PI / 6),
      y: height / 2 - (textWidth / 2) * Math.sin(Math.PI / 6),
      size,
      font,
      color: rgb(0.21, 0.05, 0.29),
      opacity: 0.12,
      rotate: degrees(30),
    });
    page.drawText(safe, { x: 18, y: 12, size: Math.max(7, size / 2), font, color: rgb(0.3, 0.3, 0.3), opacity: 0.6 });
  }
  return Buffer.from(await doc.save());
}

// "Rahul Kapoor · ILC member copy · 26 Nov 2026" (the date in India time).
export function stampText(name, now = new Date()) {
  const date = new Date(now.getTime() + 5.5 * 3_600_000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  return `${name || 'ILC member'} · ILC member copy · ${date}`;
}
