import { normalizeId } from './normalize';
import type { Operator, UserRole } from './types';

/**
 * Who may open Admin. Enrollment, roster import, role changes and settings all
 * live there, so this is the gate on who can create accounts.
 *
 * `role` is the signed-in person's effective role — null when nobody is signed
 * in, and 'operator' while an admin previews the operator view.
 *
 * The only unauthenticated route is first run: with nobody enrolled there is no
 * admin who could badge in, so Admin opens to enroll the first one.
 */
export function canOpenAdmin({
  enrolledCount,
  role,
}: {
  enrolledCount: number;
  role: UserRole | null;
}): boolean {
  if (enrolledCount === 0) return true;
  return role === 'admin';
}

function isAdmin(op: Pick<Operator, 'role'>): boolean {
  return (op.role ?? 'operator') === 'admin';
}

export function countAdmins(operators: Pick<Operator, 'role'>[]): number {
  return operators.filter(isAdmin).length;
}

/**
 * True when demoting or removing `operatorId` would leave people enrolled but
 * no admin to badge in — the station could then never enroll or fix anyone.
 */
export function wouldRemoveLastAdmin(
  operators: Pick<Operator, 'id' | 'role'>[],
  operatorId: string,
): boolean {
  const target = operators.find((op) => op.id === operatorId);
  if (!target || !isAdmin(target)) return false;
  return countAdmins(operators) === 1;
}

/**
 * Number of admins after a roster import, which matches on badge: an incoming
 * entry for a badge already here overwrites that person's role, and a new
 * badge is added. Nobody is removed by an import.
 */
export function adminCountAfterRosterImport(
  current: Pick<Operator, 'badgeIdNorm' | 'role'>[],
  incoming: Pick<Operator, 'badgeIdNorm' | 'role'>[],
): number {
  const roles = new Map<string, UserRole>();
  for (const op of current) roles.set(normalizeId(op.badgeIdNorm), op.role ?? 'operator');
  for (const op of incoming) roles.set(normalizeId(op.badgeIdNorm), op.role ?? 'operator');
  let admins = 0;
  for (const role of roles.values()) if (role === 'admin') admins++;
  return admins;
}
