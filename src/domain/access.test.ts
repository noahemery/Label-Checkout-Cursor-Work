import { describe, expect, it } from 'vitest';
import {
  adminCountAfterRosterImport,
  canOpenAdmin,
  countAdmins,
  wouldRemoveLastAdmin,
} from './access';
import type { UserRole } from './types';

const person = (id: string, role: UserRole, badge = id) => ({ id, role, badgeIdNorm: badge });

describe('canOpenAdmin', () => {
  it('opens for anyone while nobody is enrolled, so the first admin can be created', () => {
    expect(canOpenAdmin({ enrolledCount: 0, role: null })).toBe(true);
  });

  it('stays shut to a signed-out station once anyone is enrolled', () => {
    expect(canOpenAdmin({ enrolledCount: 1, role: null })).toBe(false);
  });

  it('stays shut to an operator — operators cannot enroll anyone', () => {
    expect(canOpenAdmin({ enrolledCount: 3, role: 'operator' })).toBe(false);
  });

  it('opens for a signed-in admin', () => {
    expect(canOpenAdmin({ enrolledCount: 3, role: 'admin' })).toBe(true);
  });
});

describe('wouldRemoveLastAdmin', () => {
  it('refuses to take away the only admin', () => {
    const ops = [person('a', 'admin'), person('b', 'operator')];
    expect(wouldRemoveLastAdmin(ops, 'a')).toBe(true);
  });

  it('allows it when another admin remains', () => {
    const ops = [person('a', 'admin'), person('b', 'admin')];
    expect(wouldRemoveLastAdmin(ops, 'a')).toBe(false);
  });

  it('never blocks changes to an operator', () => {
    const ops = [person('a', 'admin'), person('b', 'operator')];
    expect(wouldRemoveLastAdmin(ops, 'b')).toBe(false);
  });

  it('ignores an id that is not enrolled', () => {
    expect(wouldRemoveLastAdmin([person('a', 'admin')], 'zzz')).toBe(false);
  });
});

describe('adminCountAfterRosterImport', () => {
  it('counts a roster entry that demotes the only admin', () => {
    const current = [person('a', 'admin', '12345')];
    const incoming = [person('x', 'operator', '12345')];
    expect(adminCountAfterRosterImport(current, incoming)).toBe(0);
  });

  it('matches badges the same way enrollment normalizes them', () => {
    const current = [person('a', 'admin', '12345')];
    const incoming = [person('x', 'operator', ' 12-345 ')];
    expect(adminCountAfterRosterImport(current, incoming)).toBe(0);
  });

  it('adds admins arriving on new badges and keeps people the file leaves out', () => {
    const current = [person('a', 'admin', '111'), person('b', 'operator', '222')];
    const incoming = [person('x', 'admin', '333')];
    expect(adminCountAfterRosterImport(current, incoming)).toBe(2);
  });
});

describe('countAdmins', () => {
  it('treats a missing role as operator', () => {
    expect(countAdmins([{ role: 'admin' }, { role: undefined as unknown as UserRole }])).toBe(1);
  });
});
