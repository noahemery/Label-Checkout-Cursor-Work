import { invoke } from '@tauri-apps/api/core';
import Database from '@tauri-apps/plugin-sql';
import { normalizeId } from '../domain/normalize';
import { buildReferenceQrPayload } from '../domain/referenceQr';
import { newId, nowIso } from '../domain/types';
import type { AuditEvent, Batch, ImportSession, Operator, UserRole } from '../domain/types';
import type {
  AuditInput,
  BatchInput,
  DataStore,
  DeleteImportResult,
  ImportMeta,
  ImportResult,
} from './DataStore';
import { DB_MIGRATED_KEY } from './dataLocation';
import type { RosterImportResult } from './roster';
import { SCHEMA_STATEMENTS, SCHEMA_VERSION, WAL_PRAGMA } from './sqliteSchema';

/**
 * SQLite-backed DataStore for the desktop build.
 *
 * The file lives in %ProgramData%\LabelVerification, shared by every Windows
 * account on the machine, so a different login sees the same batches, roster
 * and audit trail. Bind placeholders are `$1`-style, which is what the SQLite
 * driver behind tauri-plugin-sql expects.
 *
 * Writes are ordered so a failure part way through leaves recoverable state
 * rather than orphans: the import session row is written before the batches it
 * owns, and both import and page-wipe are safe to run again.
 */

/** Resolved by tauri-plugin-sql against this account's app config dir — the 0.4.3-and-earlier location. */
const LEGACY_DB_URL = 'sqlite:label-verification.db';

interface DataLocation {
  dir: string;
  dbPath: string;
  dbExists: boolean;
  migratingPath: string;
  legacyDbPath: string;
  legacyExists: boolean;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Copy this account's old database into the shared folder. Only runs when the
 * shared one does not exist yet, so whichever account launches 0.4.4 first
 * seeds it and later accounts join it. The old file is left untouched.
 */
async function copyLegacyDatabase(location: DataLocation): Promise<void> {
  const legacy = await Database.load(LEGACY_DB_URL);
  try {
    await legacy.execute(`VACUUM INTO $1`, [location.migratingPath]);
  } finally {
    await legacy.close().catch(() => null);
  }
  await invoke('promote_migrated_db');
}

interface BatchRow {
  id: string;
  batch_number: string;
  batch_number_norm: string;
  item_number: string | null;
  product_name: string | null;
  label_code: string | null;
  upc: string | null;
  quantity: number | null;
  split_qty: number | null;
  order_total_qty: number | null;
  dom: string | null;
  doe: string | null;
  delivery_date: string | null;
  reference_qr_payload: string | null;
  status: Batch['status'];
  verified_at: string | null;
  verified_by_id: string | null;
  verified_by_name: string | null;
  created_at: string;
  source: Batch['source'];
  sheet_page_id: string;
  import_id: string | null;
}

interface ImportSessionRow {
  id: string;
  page_id: string;
  filename: string;
  imported_at: string;
  label_count: number;
  active: number;
}

interface OperatorRow {
  id: string;
  badge_id_norm: string;
  name: string;
  role: UserRole;
  created_at: string;
}

interface AuditRow {
  id: string;
  ts: string;
  type: AuditEvent['type'];
  operator_id: string | null;
  operator_name: string | null;
  batch_number: string | null;
  detail: string;
}

function toBatch(r: BatchRow): Batch {
  return {
    id: r.id,
    batchNumber: r.batch_number,
    batchNumberNorm: r.batch_number_norm,
    itemNumber: r.item_number,
    productName: r.product_name,
    labelCode: r.label_code,
    upc: r.upc,
    quantity: r.quantity,
    splitQty: r.split_qty,
    orderTotalQty: r.order_total_qty,
    dom: r.dom,
    doe: r.doe,
    deliveryDate: r.delivery_date,
    referenceQrPayload: r.reference_qr_payload,
    status: r.status,
    verifiedAt: r.verified_at,
    verifiedById: r.verified_by_id,
    verifiedByName: r.verified_by_name,
    createdAt: r.created_at,
    source: r.source,
    sheetPageId: r.sheet_page_id,
    importId: r.import_id,
  };
}

function toImportSession(r: ImportSessionRow): ImportSession {
  return {
    id: r.id,
    pageId: r.page_id,
    filename: r.filename,
    importedAt: r.imported_at,
    labelCount: r.label_count,
    active: r.active !== 0,
  };
}

function toOperator(r: OperatorRow): Operator {
  return {
    id: r.id,
    badgeIdNorm: r.badge_id_norm,
    name: r.name,
    role: r.role ?? 'operator',
    createdAt: r.created_at,
  };
}

function toAuditEvent(r: AuditRow): AuditEvent {
  return {
    id: r.id,
    ts: r.ts,
    type: r.type,
    operatorId: r.operator_id,
    operatorName: r.operator_name,
    batchNumber: r.batch_number,
    detail: r.detail,
  };
}

const BATCH_COLUMNS = `
  id, batch_number, batch_number_norm, item_number, product_name, label_code, upc,
  quantity, split_qty, order_total_qty, dom, doe, delivery_date, reference_qr_payload,
  status, verified_at, verified_by_id, verified_by_name, created_at, source,
  sheet_page_id, import_id
`;

function batchFromInput(input: BatchInput, sheetPageId: string): Batch {
  return {
    id: newId(),
    batchNumber: input.batchNumber.trim(),
    batchNumberNorm: normalizeId(input.batchNumber),
    itemNumber: input.itemNumber ?? null,
    productName: input.productName ?? null,
    labelCode: input.labelCode ?? null,
    upc: input.upc ?? null,
    quantity: input.quantity ?? null,
    splitQty: input.splitQty ?? null,
    orderTotalQty: input.orderTotalQty ?? input.quantity ?? null,
    dom: input.dom ?? null,
    doe: input.doe ?? null,
    deliveryDate: input.deliveryDate ?? null,
    referenceQrPayload: buildReferenceQrPayload(input),
    status: 'pending',
    verifiedAt: null,
    verifiedById: null,
    verifiedByName: null,
    createdAt: nowIso(),
    source: input.source ?? 'manual',
    sheetPageId,
    importId: input.importId ?? null,
  };
}

function batchBindValues(b: Batch): unknown[] {
  return [
    b.id,
    b.batchNumber,
    b.batchNumberNorm,
    b.itemNumber,
    b.productName,
    b.labelCode,
    b.upc,
    b.quantity,
    b.splitQty,
    b.orderTotalQty,
    b.dom,
    b.doe,
    b.deliveryDate,
    b.referenceQrPayload,
    b.status,
    b.verifiedAt,
    b.verifiedById,
    b.verifiedByName,
    b.createdAt,
    b.source,
    b.sheetPageId,
    b.importId,
  ];
}

const INSERT_BATCH_PLACEHOLDERS = Array.from({ length: 22 }, (_, i) => `$${i + 1}`).join(', ');

export class SqliteStore implements DataStore {
  private readonly db: Database;
  readonly databasePath: string;

  private constructor(db: Database, databasePath: string) {
    this.db = db;
    this.databasePath = databasePath;
  }

  /** Open the shared database file and bring the schema up to date. */
  static async open(): Promise<SqliteStore> {
    let location: DataLocation;
    try {
      location = await invoke<DataLocation>('shared_data_dir');
    } catch (err) {
      throw new Error(errorText(err), { cause: err });
    }

    let migratedFrom: string | null = null;
    if (!location.dbExists && location.legacyExists) {
      try {
        await copyLegacyDatabase(location);
      } catch (err) {
        throw new Error(
          `Could not copy this account's existing data from ${location.legacyDbPath} into ` +
            `${location.dbPath}. Nothing was changed; the original file is still there. (${errorText(err)})`,
          { cause: err },
        );
      }
      migratedFrom = location.legacyDbPath;
    }

    const db = await Database.load(`sqlite:${location.dbPath}`);
    // journal_mode returns a row, so this has to be select, not execute.
    await db.select(WAL_PRAGMA);
    for (const statement of SCHEMA_STATEMENTS) {
      await db.execute(statement);
    }

    const versionRows = await db.select<{ value: string }[]>(
      `SELECT value FROM schema_meta WHERE key = 'schema_version' LIMIT 1`,
    );
    const fromVersion = Number(versionRows[0]?.value ?? '0');
    if (fromVersion < 2) {
      const cols = await db.select<{ name: string }[]>(`PRAGMA table_info(import_sessions)`);
      if (!cols.some((c) => c.name === 'active')) {
        await db.execute(
          `ALTER TABLE import_sessions ADD COLUMN active INTEGER NOT NULL DEFAULT 1`,
        );
      }
    }

    await db.execute(
      `INSERT INTO schema_meta (key, value) VALUES ('schema_version', $1)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      [String(SCHEMA_VERSION)],
    );
    const store = new SqliteStore(db, location.dbPath);
    if (migratedFrom) {
      await store.setSetting(DB_MIGRATED_KEY, JSON.stringify({ from: migratedFrom, at: nowIso() }));
    }
    return store;
  }

  // ---- Batches -------------------------------------------------------

  async getBatches(): Promise<Batch[]> {
    const rows = await this.db.select<BatchRow[]>(
      `SELECT ${BATCH_COLUMNS} FROM batches ORDER BY created_at ASC`,
    );
    return rows.map(toBatch);
  }

  async getBatchesForPage(pageId: string): Promise<Batch[]> {
    const rows = await this.db.select<BatchRow[]>(
      `SELECT ${BATCH_COLUMNS} FROM batches WHERE sheet_page_id = $1 ORDER BY created_at ASC`,
      [pageId],
    );
    return rows.map(toBatch);
  }

  async findBatchOnPage(pageId: string, batchNumber: string): Promise<Batch | undefined> {
    const rows = await this.db.select<BatchRow[]>(
      `SELECT ${BATCH_COLUMNS} FROM batches
         WHERE sheet_page_id = $1 AND batch_number_norm = $2 LIMIT 1`,
      [pageId, normalizeId(batchNumber)],
    );
    return rows[0] ? toBatch(rows[0]) : undefined;
  }

  private async getBatchById(batchId: string): Promise<Batch> {
    const rows = await this.db.select<BatchRow[]>(
      `SELECT ${BATCH_COLUMNS} FROM batches WHERE id = $1`,
      [batchId],
    );
    if (!rows[0]) throw new Error(`Batch ${batchId} not found`);
    return toBatch(rows[0]);
  }

  async addBatch(input: BatchInput): Promise<Batch> {
    if (!input.sheetPageId) {
      throw new Error('sheetPageId is required when adding a batch');
    }
    const batch = batchFromInput(input, input.sheetPageId);
    await this.db.execute(
      `INSERT INTO batches (${BATCH_COLUMNS}) VALUES (${INSERT_BATCH_PLACEHOLDERS})`,
      batchBindValues(batch),
    );
    return batch;
  }

  /**
   * The session row is written first so a batch can never reference a session
   * that does not exist. Duplicate batch numbers are rejected by the unique
   * index rather than by a lookup per row, and INSERT OR IGNORE makes a
   * re-run of a partial import a no-op for rows that already landed.
   */
  async importBatches(
    pageId: string,
    inputs: BatchInput[],
    meta?: ImportMeta,
  ): Promise<ImportResult> {
    const importId = newId();
    await this.db.execute(
      `INSERT INTO import_sessions (id, page_id, filename, imported_at, label_count, active)
         VALUES ($1, $2, $3, $4, 0, 1)`,
      [importId, pageId, meta?.filename ?? 'import.csv', nowIso()],
    );

    let added = 0;
    let skipped = 0;
    for (const input of inputs) {
      if (!input.batchNumber?.trim()) {
        skipped++;
        continue;
      }
      const batch = batchFromInput(
        { ...input, source: input.source ?? 'csv', importId },
        pageId,
      );
      const result = await this.db.execute(
        `INSERT OR IGNORE INTO batches (${BATCH_COLUMNS})
           VALUES (${INSERT_BATCH_PLACEHOLDERS})`,
        batchBindValues(batch),
      );
      if (result.rowsAffected > 0) added++;
      else skipped++;
    }

    await this.db.execute(`UPDATE import_sessions SET label_count = $1 WHERE id = $2`, [
      added,
      importId,
    ]);

    return { added, skipped, importId };
  }

  async getImportSessions(): Promise<ImportSession[]> {
    const rows = await this.db.select<ImportSessionRow[]>(
      `SELECT id, page_id, filename, imported_at, label_count, active
         FROM import_sessions ORDER BY imported_at DESC`,
    );
    return rows.map(toImportSession);
  }

  async getImportSessionsForPage(pageId: string): Promise<ImportSession[]> {
    const rows = await this.db.select<ImportSessionRow[]>(
      `SELECT id, page_id, filename, imported_at, label_count, active
         FROM import_sessions WHERE page_id = $1 ORDER BY imported_at DESC`,
      [pageId],
    );
    return rows.map(toImportSession);
  }

  async verifyRow(batchId: string, operator: Operator): Promise<Batch> {
    await this.db.execute(
      `UPDATE batches
         SET status = 'verified', verified_at = $1, verified_by_id = $2, verified_by_name = $3
         WHERE id = $4`,
      [nowIso(), operator.id, operator.name, batchId],
    );
    return this.getBatchById(batchId);
  }

  async reopenRow(batchId: string): Promise<Batch> {
    await this.db.execute(
      `UPDATE batches
         SET status = 'pending', verified_at = NULL, verified_by_id = NULL,
             verified_by_name = NULL
         WHERE id = $1`,
      [batchId],
    );
    return this.getBatchById(batchId);
  }

  async flagRow(batchId: string): Promise<Batch> {
    await this.db.execute(`UPDATE batches SET status = 'flagged' WHERE id = $1`, [batchId]);
    return this.getBatchById(batchId);
  }

  async setImportSessionActive(importId: string, active: boolean): Promise<void> {
    await this.db.execute(`UPDATE import_sessions SET active = $1 WHERE id = $2`, [
      active ? 1 : 0,
      importId,
    ]);
  }

  async deleteImportSession(importId: string): Promise<DeleteImportResult> {
    const sessions = await this.db.select<ImportSessionRow[]>(
      `SELECT id, page_id, filename, imported_at, label_count, active
         FROM import_sessions WHERE id = $1`,
      [importId],
    );
    if (!sessions[0]) throw new Error(`Import session ${importId} not found`);

    // Batches first so a failure cannot leave rows whose session is already gone.
    const result = await this.db.execute(`DELETE FROM batches WHERE import_id = $1`, [importId]);
    await this.db.execute(`DELETE FROM import_sessions WHERE id = $1`, [importId]);
    return { filename: sessions[0].filename, deleted: result.rowsAffected };
  }

  async deleteBatch(batchId: string): Promise<void> {
    await this.db.execute(`DELETE FROM batches WHERE id = $1`, [batchId]);
  }

  /** Batches go before sessions so a re-run after a failure finishes the job. */
  async deletePageData(pageId: string): Promise<void> {
    await this.db.execute(`DELETE FROM batches WHERE sheet_page_id = $1`, [pageId]);
    await this.db.execute(`DELETE FROM import_sessions WHERE page_id = $1`, [pageId]);
  }

  // ---- Operators -----------------------------------------------------

  async getOperators(): Promise<Operator[]> {
    const rows = await this.db.select<OperatorRow[]>(
      `SELECT id, badge_id_norm, name, role, created_at FROM operators ORDER BY name ASC`,
    );
    return rows.map(toOperator);
  }

  async getOperatorByBadge(badgeId: string): Promise<Operator | undefined> {
    const rows = await this.db.select<OperatorRow[]>(
      `SELECT id, badge_id_norm, name, role, created_at
         FROM operators WHERE badge_id_norm = $1 LIMIT 1`,
      [normalizeId(badgeId)],
    );
    return rows[0] ? toOperator(rows[0]) : undefined;
  }

  async enrollOperator(
    badgeId: string,
    name: string,
    role: UserRole = 'operator',
  ): Promise<Operator> {
    const existing = await this.getOperatorByBadge(badgeId);
    if (existing) throw new Error(`Badge already enrolled to ${existing.name}`);

    const operator: Operator = {
      id: newId(),
      badgeIdNorm: normalizeId(badgeId),
      name: name.trim(),
      role,
      createdAt: nowIso(),
    };
    try {
      await this.db.execute(
        `INSERT INTO operators (id, badge_id_norm, name, role, created_at)
           VALUES ($1, $2, $3, $4, $5)`,
        [operator.id, operator.badgeIdNorm, operator.name, operator.role, operator.createdAt],
      );
    } catch (err) {
      // The unique index is the real guard — the check above only improves the message.
      const again = await this.getOperatorByBadge(badgeId);
      if (again) throw new Error(`Badge already enrolled to ${again.name}`, { cause: err });
      throw err;
    }
    return operator;
  }

  async updateUserRole(operatorId: string, role: UserRole): Promise<Operator> {
    await this.db.execute(`UPDATE operators SET role = $1 WHERE id = $2`, [role, operatorId]);
    const rows = await this.db.select<OperatorRow[]>(
      `SELECT id, badge_id_norm, name, role, created_at FROM operators WHERE id = $1`,
      [operatorId],
    );
    if (!rows[0]) throw new Error(`User ${operatorId} not found`);
    return toOperator(rows[0]);
  }

  async updateOperatorBadge(operatorId: string, badgeId: string): Promise<Operator> {
    const badgeIdNorm = normalizeId(badgeId);
    if (!badgeIdNorm) throw new Error('Enter or tap the new badge first.');
    const existing = await this.getOperatorByBadge(badgeIdNorm);
    if (existing && existing.id !== operatorId) {
      throw new Error(`Badge already enrolled to ${existing.name}`);
    }
    try {
      await this.db.execute(`UPDATE operators SET badge_id_norm = $1 WHERE id = $2`, [
        badgeIdNorm,
        operatorId,
      ]);
    } catch (err) {
      // The unique index is the real guard — the check above only improves the message.
      const again = await this.getOperatorByBadge(badgeIdNorm);
      if (again && again.id !== operatorId) {
        throw new Error(`Badge already enrolled to ${again.name}`, { cause: err });
      }
      throw err;
    }
    const rows = await this.db.select<OperatorRow[]>(
      `SELECT id, badge_id_norm, name, role, created_at FROM operators WHERE id = $1`,
      [operatorId],
    );
    if (!rows[0]) throw new Error(`User ${operatorId} not found`);
    return toOperator(rows[0]);
  }

  async removeOperator(operatorId: string): Promise<void> {
    await this.db.execute(`DELETE FROM operators WHERE id = $1`, [operatorId]);
  }

  async upsertOperators(operators: Operator[]): Promise<RosterImportResult> {
    let added = 0;
    let updated = 0;
    let unchanged = 0;

    for (const incoming of operators) {
      const badgeIdNorm = normalizeId(incoming.badgeIdNorm);
      const existing = await this.getOperatorByBadge(badgeIdNorm);

      if (!existing) {
        await this.db.execute(
          `INSERT INTO operators (id, badge_id_norm, name, role, created_at)
             VALUES ($1, $2, $3, $4, $5)`,
          [incoming.id, badgeIdNorm, incoming.name, incoming.role, incoming.createdAt],
        );
        added++;
        continue;
      }
      // Keep the local id: audit rows already written here point at it, and
      // rewriting it would orphan them.
      if (existing.name === incoming.name && existing.role === incoming.role) {
        unchanged++;
        continue;
      }
      await this.db.execute(`UPDATE operators SET name = $1, role = $2 WHERE id = $3`, [
        incoming.name,
        incoming.role,
        existing.id,
      ]);
      updated++;
    }

    return { added, updated, unchanged };
  }

  // ---- Audit ---------------------------------------------------------

  async saveScanEvent(input: AuditInput): Promise<AuditEvent> {
    const event: AuditEvent = { ...input, id: newId(), ts: nowIso() };
    await this.db.execute(
      `INSERT INTO audit_events (id, ts, type, operator_id, operator_name, batch_number, detail)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        event.id,
        event.ts,
        event.type,
        event.operatorId,
        event.operatorName,
        event.batchNumber,
        event.detail,
      ],
    );
    return event;
  }

  /** LIMIT in SQL — the whole table is never read just to show the last few hundred. */
  async getAuditEvents(limit = 300): Promise<AuditEvent[]> {
    const rows = await this.db.select<AuditRow[]>(
      `SELECT id, ts, type, operator_id, operator_name, batch_number, detail
         FROM audit_events ORDER BY ts DESC LIMIT $1`,
      [limit],
    );
    return rows.map(toAuditEvent);
  }

  // ---- Settings ------------------------------------------------------

  async getSetting(key: string): Promise<string | null> {
    const rows = await this.db.select<{ value: string }[]>(
      `SELECT value FROM settings WHERE key = $1 LIMIT 1`,
      [key],
    );
    return rows[0]?.value ?? null;
  }

  async setSetting(key: string, value: string): Promise<void> {
    await this.db.execute(
      `INSERT INTO settings (key, value, updated_at) VALUES ($1, $2, $3)
         ON CONFLICT (key) DO UPDATE SET
           value = excluded.value,
           updated_at = excluded.updated_at`,
      [key, value, nowIso()],
    );
  }

  // ---- Backup --------------------------------------------------------

  /**
   * `VACUUM INTO` is the only correct way to copy a live SQLite database.
   *
   * Copying the file by hand while the app is running gives you whatever was
   * flushed at that instant and leaves the WAL behind, so the copy can be torn
   * or stale. `VACUUM INTO` writes a complete, already-checkpointed database
   * that opens cleanly on its own — and it does it without locking the station
   * out of scanning.
   *
   * SQLite refuses to overwrite an existing target. That is a feature here: it
   * makes one backup per filename idempotent, so a daily snapshot can be
   * attempted on every launch and quietly do nothing the second time.
   */
  async snapshotTo(absolutePath: string): Promise<void> {
    await this.db.execute(`VACUUM INTO $1`, [absolutePath]);
  }
}
