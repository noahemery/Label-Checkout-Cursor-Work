/**
 * Per-admin recovery codes — the only way into Admin without a badge.
 *
 * Each admin gets their own code, shown once when it is issued. Only a salted
 * SHA-256 hash is kept, in the station settings under `ADMIN_RECOVERY_KEY`, as
 * a map keyed by operator id. A code is spent the moment it is used.
 *
 * The alphabet leaves out 0/O, 1/I/L and U so a code read back off paper is
 * never ambiguous.
 */

export const ADMIN_RECOVERY_KEY = 'lvs-admin-recovery';

export const RECOVERY_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
const GROUPS = 3;
const GROUP_LEN = 4;
export const RECOVERY_CODE_LENGTH = GROUPS * GROUP_LEN;

/** Wrong guesses allowed before the gate pauses recovery for `RECOVERY_LOCKOUT_MS`. */
export const RECOVERY_MAX_ATTEMPTS = 5;
export const RECOVERY_LOCKOUT_MS = 60_000;

export interface RecoveryRecord {
  salt: string;
  hash: string;
  createdAt: string;
}

export type RecoveryMap = Record<string, RecoveryRecord>;

type RandomFill = (bytes: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>;

const defaultRandom: RandomFill = (bytes) => crypto.getRandomValues(bytes);

/** `7KQM-2XRD-9PMC` — 12 symbols from a 30-letter alphabet, about 59 bits. */
export function generateRecoveryCode(random: RandomFill = defaultRandom): string {
  const chars: string[] = [];
  // Rejection sampling keeps every symbol equally likely.
  const limit = 256 - (256 % RECOVERY_ALPHABET.length);
  while (chars.length < RECOVERY_CODE_LENGTH) {
    for (const b of random(new Uint8Array(RECOVERY_CODE_LENGTH * 2))) {
      if (b >= limit) continue;
      chars.push(RECOVERY_ALPHABET[b % RECOVERY_ALPHABET.length]);
      if (chars.length === RECOVERY_CODE_LENGTH) break;
    }
  }
  const groups: string[] = [];
  for (let i = 0; i < GROUPS; i++) groups.push(chars.slice(i * GROUP_LEN, (i + 1) * GROUP_LEN).join(''));
  return groups.join('-');
}

/** Lenient about case, spaces and dashes; exact about the symbols. */
export function normalizeRecoveryCode(input: string): string {
  return input.toUpperCase().replace(/[^0-9A-Z]/g, '');
}

function toHex(bytes: ArrayBuffer | Uint8Array): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function hashRecoveryCode(code: string, salt: string): Promise<string> {
  const data = new TextEncoder().encode(`${salt}:${normalizeRecoveryCode(code)}`);
  return toHex(await crypto.subtle.digest('SHA-256', data));
}

export async function newRecoveryRecord(
  code: string,
  now: () => string = () => new Date().toISOString(),
  random: RandomFill = defaultRandom,
): Promise<RecoveryRecord> {
  const salt = toHex(random(new Uint8Array(16)));
  return { salt, hash: await hashRecoveryCode(code, salt), createdAt: now() };
}

export async function verifyRecoveryCode(
  record: RecoveryRecord | undefined,
  input: string,
): Promise<boolean> {
  if (!record) return false;
  if (normalizeRecoveryCode(input).length !== RECOVERY_CODE_LENGTH) return false;
  return (await hashRecoveryCode(input, record.salt)) === record.hash;
}

/** A missing or damaged setting reads as "nobody has a code", never as a crash at the gate. */
export function parseRecoveryMap(raw: string | null): RecoveryMap {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: RecoveryMap = {};
    for (const [id, rec] of Object.entries(parsed as Record<string, unknown>)) {
      if (
        rec &&
        typeof rec === 'object' &&
        typeof (rec as RecoveryRecord).salt === 'string' &&
        typeof (rec as RecoveryRecord).hash === 'string'
      ) {
        const r = rec as RecoveryRecord;
        out[id] = { salt: r.salt, hash: r.hash, createdAt: String(r.createdAt ?? '') };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function withoutRecord(map: RecoveryMap, operatorId: string): RecoveryMap {
  const next = { ...map };
  delete next[operatorId];
  return next;
}
