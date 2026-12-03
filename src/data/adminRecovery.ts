import {
  ADMIN_RECOVERY_KEY,
  generateRecoveryCode,
  newRecoveryRecord,
  parseRecoveryMap,
  verifyRecoveryCode,
  withoutRecord,
  type RecoveryMap,
} from '../domain/recovery';
import type { DataStore } from './DataStore';

/**
 * Recovery codes live in the store's settings, not localStorage, so they hold
 * under whichever Windows account is running the station. They are not part of
 * the roster file: each station issues its own.
 */

export async function loadRecoveryMap(store: DataStore): Promise<RecoveryMap> {
  return parseRecoveryMap(await store.getSetting(ADMIN_RECOVERY_KEY));
}

async function saveRecoveryMap(store: DataStore, map: RecoveryMap): Promise<void> {
  await store.setSetting(ADMIN_RECOVERY_KEY, JSON.stringify(map));
}

/** Issue (or replace) this admin's code. Returns the code to show once. */
export async function issueRecoveryCode(store: DataStore, operatorId: string): Promise<string> {
  const code = generateRecoveryCode();
  const map = await loadRecoveryMap(store);
  map[operatorId] = await newRecoveryRecord(code);
  await saveRecoveryMap(store, map);
  return code;
}

export async function clearRecoveryCode(store: DataStore, operatorId: string): Promise<void> {
  const map = await loadRecoveryMap(store);
  if (!map[operatorId]) return;
  await saveRecoveryMap(store, withoutRecord(map, operatorId));
}

/**
 * Check a code and spend it if it matches. The record is removed before the
 * caller signs anyone in, so a code can never open Admin twice.
 */
export async function spendRecoveryCode(
  store: DataStore,
  operatorId: string,
  input: string,
): Promise<'ok' | 'wrong' | 'no_code'> {
  const map = await loadRecoveryMap(store);
  const record = map[operatorId];
  if (!record) return 'no_code';
  if (!(await verifyRecoveryCode(record, input))) return 'wrong';
  await saveRecoveryMap(store, withoutRecord(map, operatorId));
  return 'ok';
}
