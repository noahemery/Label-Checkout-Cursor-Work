import type { AuditEvent, Batch, ImportSession, Operator, UserRole } from '../domain/types';
import type { RosterImportResult } from './roster';

/**
 * Repository abstraction for all persistence.
 *
 * Today this is implemented by IndexedDbStore (local-only). When Azure is
 * ready (Azure SQL or Dataverse behind a small API), write a new class that
 * implements this interface and swap it in AppDataContext — nothing else in
 * the app should change.
 *
 * Equivalent SQL schema sketch (see README for details):
 *   batches(id PK, batch_number, batch_number_norm, item_number, product_name,
 *           label_code, quantity, dom, doe, status, verified_at,
 *           verified_by_id, verified_by_name, created_at, source)
 *   operators(id PK, badge_id_norm UNIQUE, name, created_at)
 *   audit_events(id PK, ts, type, operator_id, operator_name, batch_number, detail)
 */

export interface BatchInput {
  batchNumber: string;
  itemNumber?: string | null;
  productName?: string | null;
  labelCode?: string | null;
  upc?: string | null;
  quantity?: number | null;
  /** Per-run size from D365 Split; null = one run for full quantity. */
  splitQty?: number | null;
  /** Full order quantity (before per-run split). */
  orderTotalQty?: number | null;
  dom?: string | null;
  doe?: string | null;
  deliveryDate?: string | null;
  source?: Batch['source'];
  /** Required for addBatch; importBatches sets this from the page id. */
  sheetPageId?: string;
  /** Set by importBatches when rows come from a CSV import session. */
  importId?: string | null;
}

export interface ImportMeta {
  filename: string;
}

export type AuditInput = Omit<AuditEvent, 'id' | 'ts'>;

export interface ImportResult {
  added: number;
  skipped: number;
  importId: string;
}

export interface DeleteImportResult {
  filename: string;
  deleted: number;
}

export interface DataStore {
  // Batches
  getBatches(): Promise<Batch[]>;
  getBatchesForPage(pageId: string): Promise<Batch[]>;
  findBatchOnPage(pageId: string, batchNumber: string): Promise<Batch | undefined>;
  addBatch(input: BatchInput): Promise<Batch>;
  importBatches(pageId: string, inputs: BatchInput[], meta?: ImportMeta): Promise<ImportResult>;
  getImportSessions(): Promise<ImportSession[]>;
  getImportSessionsForPage(pageId: string): Promise<ImportSession[]>;
  /** Hide or show a CSV on the live log. Rows stay in the database. */
  setImportSessionActive(importId: string, active: boolean): Promise<void>;
  /**
   * Delete a CSV import and every batch it added. Audit events stay.
   * Forgetting the session is what lets the same filename be imported again.
   */
  deleteImportSession(importId: string): Promise<DeleteImportResult>;
  verifyRow(batchId: string, operator: Operator): Promise<Batch>;
  reopenRow(batchId: string): Promise<Batch>;
  flagRow(batchId: string): Promise<Batch>;
  deleteBatch(batchId: string): Promise<void>;
  /** Wipe every batch in one print run. */
  deletePageData(pageId: string): Promise<void>;

  // Operators
  getOperators(): Promise<Operator[]>;
  getOperatorByBadge(badgeId: string): Promise<Operator | undefined>;
  enrollOperator(badgeId: string, name: string, role?: UserRole): Promise<Operator>;
  updateUserRole(operatorId: string, role: UserRole): Promise<Operator>;
  /**
   * Move a person to a new badge. Keeps their `id`, so every audit row already
   * written for them stays attached. Rejects a badge enrolled to someone else.
   */
  updateOperatorBadge(operatorId: string, badgeId: string): Promise<Operator>;
  removeOperator(operatorId: string): Promise<void>;
  /**
   * Apply a roster from another station. Matches on `badgeIdNorm` — the badge
   * is the identity — and never removes anyone who is absent from the file.
   */
  upsertOperators(operators: Operator[]): Promise<RosterImportResult>;

  // Audit trail (scan events, verifications, mismatches, re-opens, sessions)
  saveScanEvent(input: AuditInput): Promise<AuditEvent>;
  getAuditEvents(limit?: number): Promise<AuditEvent[]>;

  // Station configuration (SQLite settings table on desktop, localStorage in browser)
  getSetting(key: string): Promise<string | null>;
  setSetting(key: string, value: string): Promise<void>;

  /**
   * Write a consistent snapshot of everything this station holds to an absolute
   * path. Only the SQLite store can do this — a browser has no filesystem — so
   * callers must check for the method rather than assume it.
   */
  snapshotTo?(absolutePath: string): Promise<void>;

  /** Absolute path of the database file. Only the SQLite store has one. */
  readonly databasePath?: string;
}
