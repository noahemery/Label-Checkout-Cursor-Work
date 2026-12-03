import { describe, expect, it } from 'vitest';
import { compareVersions, formatVersion, isNewerVersion, parseVersion } from './version';

describe('parseVersion', () => {
  it('reads release tags and app versions alike', () => {
    expect(parseVersion('v0.5.0')).toEqual([0, 5, 0]);
    expect(parseVersion('0.5.0')).toEqual([0, 5, 0]);
    expect(parseVersion(' v1.12.3 ')).toEqual([1, 12, 3]);
  });

  it('refuses anything that is not plain major.minor.patch', () => {
    expect(parseVersion('v0.5')).toBeNull();
    expect(parseVersion('v0.5.0-beta')).toBeNull();
    expect(parseVersion('latest')).toBeNull();
    expect(parseVersion(null)).toBeNull();
  });
});

describe('compareVersions', () => {
  it('compares numerically, not as text', () => {
    expect(compareVersions([0, 10, 0], [0, 9, 9])).toBe(1);
    expect(compareVersions([0, 4, 4], [0, 5, 0])).toBe(-1);
    expect(compareVersions([1, 0, 0], [1, 0, 0])).toBe(0);
  });
});

describe('isNewerVersion', () => {
  it('flags a newer release', () => {
    expect(isNewerVersion('v0.5.1', '0.5.0')).toBe(true);
  });

  it('stays quiet when the station is current or ahead', () => {
    expect(isNewerVersion('v0.5.0', '0.5.0')).toBe(false);
    expect(isNewerVersion('v0.4.4', '0.5.0')).toBe(false);
  });

  it('stays quiet when either side is unreadable', () => {
    expect(isNewerVersion('nightly', '0.5.0')).toBe(false);
    expect(isNewerVersion('v0.6.0', '')).toBe(false);
  });
});

describe('formatVersion', () => {
  it('drops the tag prefix', () => {
    expect(formatVersion([0, 5, 1])).toBe('0.5.1');
  });
});
