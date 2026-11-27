import { prisma } from './db.js';

// Writes one audit row. Never throws and never blocks the request.
// Log ids and action names only, never personal data (names, emails, passwords).
export function audit(req, userId, action, details = {}) {
  // A relationship manager's id is not in the users table: keep it in the details instead of the user column.
  const bySpoc = req?.user?.role === 'SPOC' && userId === req.user.id;
  prisma.auditLog
    .create({
      data: {
        user_id: bySpoc ? null : (userId ?? null),
        action,
        details: bySpoc ? { ...details, spoc_id: userId } : details,
        ip_address: req?.ip ?? null,
        user_agent: req?.headers?.['user-agent'] ?? null,
      },
    })
    .catch((err) => console.error('Audit write failed:', action, err.message));
}
