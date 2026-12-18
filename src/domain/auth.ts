import type Database from 'better-sqlite3';
import { AppError } from './errors.js';
import type { CallerContext, StaffRole } from './types.js';

interface StaffLookupRow {
  id: string;
  nonprofit_id: string;
  nonprofit_name: string;
  display_name: string;
  email: string;
  role: StaffRole;
  active: number;
}

/**
 * Resolves a server-configured staff identity to its nonprofit and role.
 * Fails closed when identity is missing, unknown, or inactive.
 */
export function resolveCallerContext(
  db: Database.Database,
  rawStaffId: string | undefined | null
): CallerContext {
  const staffId = typeof rawStaffId === 'string' ? rawStaffId.trim() : '';
  if (!staffId) {
    throw new AppError(
      'MISSING_IDENTITY',
      'No staff identity configured. Provide --staff-id or set BRIDGE_STAFF_ID.'
    );
  }

  const row = db
    .prepare(
      `
      SELECT s.id, s.nonprofit_id, n.name AS nonprofit_name, s.display_name, s.email, s.role, s.active
      FROM staff_identities s
      JOIN nonprofits n ON n.id = s.nonprofit_id
      WHERE s.id = ?
      `
    )
    .get(staffId) as StaffLookupRow | undefined;

  if (!row) {
    throw new AppError('UNKNOWN_IDENTITY', 'Configured staff identity is unknown.');
  }

  if (row.active !== 1) {
    throw new AppError('INACTIVE_IDENTITY', 'Configured staff identity is inactive.');
  }

  return {
    staffId: row.id,
    nonprofitId: row.nonprofit_id,
    nonprofitName: row.nonprofit_name,
    displayName: row.display_name,
    email: row.email,
    role: row.role,
  };
}

/**
 * Enforces that the authenticated caller holds one of the allowed staff roles.
 */
export function requireRole(
  caller: CallerContext,
  allowedRoles: readonly StaffRole[],
  actionDescription: string
): void {
  if (!allowedRoles.includes(caller.role)) {
    throw new AppError(
      'FORBIDDEN',
      `Role '${caller.role}' is not authorized to ${actionDescription}. Required role: ${allowedRoles.join(' or ')}.`,
      {
        caller_role: caller.role,
        required_roles: [...allowedRoles],
      }
    );
  }
}
