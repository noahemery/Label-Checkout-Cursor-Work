import { isTauri } from '@tauri-apps/api/core';
import { getVersion } from '@tauri-apps/api/app';
import { formatVersion, isNewerVersion, parseVersion } from '../domain/version';

/**
 * "Update available" notice. It reads the latest **published** GitHub Release
 * and compares it with the installed version. It installs nothing: the NSIS
 * installer is per-machine and needs admin, and on the kiosk IT pushes new
 * versions through Intune. Drafts are invisible to this endpoint, so a release
 * only shows up here once someone publishes it.
 */

export const RELEASES_LATEST_URL =
  'https://api.github.com/repos/noahemery/Label-Checkout-Cursor-Work/releases/latest';

export type UpdateCheck =
  | { kind: 'browser' }
  | { kind: 'current'; installed: string; latest: string }
  | { kind: 'available'; installed: string; latest: string; url: string; publishedAt: string | null }
  | { kind: 'unknown'; installed: string | null; reason: string };

interface ReleaseJson {
  tag_name?: string;
  html_url?: string;
  published_at?: string | null;
}

export async function checkForUpdate(fetchImpl: typeof fetch = fetch): Promise<UpdateCheck> {
  if (!isTauri()) return { kind: 'browser' };

  let installed: string | null = null;
  try {
    installed = await getVersion();
    const res = await fetchImpl(RELEASES_LATEST_URL, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (res.status === 404) {
      return { kind: 'unknown', installed, reason: 'No published release yet.' };
    }
    if (!res.ok) {
      return { kind: 'unknown', installed, reason: `GitHub answered ${res.status}.` };
    }
    const body = (await res.json()) as ReleaseJson;
    const latest = parseVersion(body.tag_name);
    if (!latest) {
      return { kind: 'unknown', installed, reason: `Latest release tag "${body.tag_name}" is not a version.` };
    }
    const latestText = formatVersion(latest);
    if (!isNewerVersion(latestText, installed)) {
      return { kind: 'current', installed, latest: latestText };
    }
    return {
      kind: 'available',
      installed,
      latest: latestText,
      url: body.html_url ?? 'https://github.com/noahemery/Label-Checkout-Cursor-Work/releases',
      publishedAt: body.published_at ?? null,
    };
  } catch (err) {
    return {
      kind: 'unknown',
      installed,
      reason: `Could not reach GitHub (${err instanceof Error ? err.message : String(err)}).`,
    };
  }
}
