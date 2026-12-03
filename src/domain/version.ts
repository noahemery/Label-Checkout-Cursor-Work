/**
 * Release versions for the "update available" notice. Tags look like `v0.5.0`
 * and the app reports `0.5.0`; anything that is not plain major.minor.patch
 * (a pre-release, a typo) is treated as unreadable rather than guessed at.
 */

export type Version = [major: number, minor: number, patch: number];

export function parseVersion(raw: string | null | undefined): Version | null {
  if (!raw) return null;
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(raw.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

/** True only when both read cleanly and `latest` is strictly newer. */
export function isNewerVersion(latest: string, current: string): boolean {
  const l = parseVersion(latest);
  const c = parseVersion(current);
  if (!l || !c) return false;
  return compareVersions(l, c) > 0;
}

export function formatVersion(v: Version): string {
  return v.join('.');
}
