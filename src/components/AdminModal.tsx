import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { useSettings } from '../config/SettingsContext';
import {
  CDC_STATUS_EVENT,
  listScannerPorts,
  type ScannerPort,
} from '../capture/useCdcCapture';
import { listen } from '@tauri-apps/api/event';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import {
  minutesToSessionTimeout,
  SESSION_TIMEOUT_MAX_MINUTES,
  SESSION_TIMEOUT_MIN_MINUTES,
  sessionTimeoutToMinutes,
} from '../config/settings';
import { useAppData } from '../data/AppDataContext';
import {
  BACKUP_FOLDER_KEY,
  BACKUP_LAST_STATUS_KEY,
  describeBackupOutcome,
  parseBackupStatus,
  runDailyBackup,
  type BackupStatusRecord,
} from '../data/backup';
import { DB_MIGRATED_KEY, parseDbMigration, type DbMigrationRecord } from '../data/dataLocation';
import { DROP_FOLDER_KEY, FolderSource } from '../data/dropFolder';
import { clearRecoveryCode, issueRecoveryCode, loadRecoveryMap } from '../data/adminRecovery';
import { downloadRoster, parseRosterFile, summarizeRosterImport } from '../data/roster';
import { useSheetPage } from '../data/SheetPageContext';
import { checkForUpdate, type UpdateCheck } from '../data/updateCheck';
import { useSession } from '../session/SessionContext';
import {
  adminCountAfterRosterImport,
  canOpenAdmin,
  countAdmins,
  wouldRemoveLastAdmin,
} from '../domain/access';

/**
 * Admin panel: batch add / CSV import, badge enrollment, and settings.
 * While this modal is open the global HID wedge capture is suspended, so the
 * badge reader types directly into whichever field has focus (that's how badge
 * enrollment captures the badge ID). A CDC label scanner does not type, so it
 * is paused for the same window rather than firing checkout under the modal.
 */

interface AdminModalProps {
  open: boolean;
  onClose: () => void;
  onOpenTestLabels?: () => void;
}

type Tab = 'batches' | 'operators' | 'settings';

export function AdminModal({ open, onClose, onOpenTestLabels }: AdminModalProps) {
  const [tab, setTab] = useState<Tab>('batches');
  const { unknownBadge, isAdmin, operator, signInMethod } = useSession();
  const { operators } = useAppData();
  const bodyRef = useRef<HTMLDivElement>(null);
  const firstRun = operators.length === 0;
  const allowed = canOpenAdmin({
    enrolledCount: operators.length,
    role: isAdmin ? 'admin' : operator ? 'operator' : null,
  });
  const recovering = signInMethod === 'recovery';

  // Opened to enroll an unknown badge, or by an admin who got in with their
  // recovery code and needs to replace their badge: jump to People.
  useEffect(() => {
    if (open && (unknownBadge || recovering)) setTab('operators');
  }, [open, unknownBadge, recovering]);

  useEffect(() => {
    if (open) bodyRef.current?.scrollTo(0, 0);
  }, [open, tab]);

  if (!open || !allowed) return null;

  // First run: the only job is enrolling the first admin.
  const shownTab: Tab = firstRun ? 'operators' : tab;

  return (
    <div className="modal-backdrop modal-backdrop-admin" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-admin" role="dialog" aria-labelledby="admin-modal-title">
        <div className="modal-header modal-header-admin">
          <div className="modal-header-top">
            <h2 id="admin-modal-title">Admin</h2>
            <button className="btn btn-ghost modal-close" onClick={onClose}>
              Close
            </button>
          </div>
          {!firstRun && (
            <nav className="tabs tabs-admin" aria-label="Admin sections">
              <button
                className={tab === 'batches' ? 'tab tab-active' : 'tab'}
                onClick={() => setTab('batches')}
              >
                Batches
              </button>
              <button
                className={tab === 'operators' ? 'tab tab-active' : 'tab'}
                onClick={() => setTab('operators')}
              >
                People
              </button>
              <button
                className={tab === 'settings' ? 'tab tab-active' : 'tab'}
                onClick={() => setTab('settings')}
              >
                Settings
              </button>
            </nav>
          )}
        </div>
        <div className="modal-body modal-body-admin" ref={bodyRef}>
          {shownTab === 'batches' && <BatchesTab onOpenTestLabels={onOpenTestLabels} />}
          {shownTab === 'operators' && <PeopleTab />}
          {shownTab === 'settings' && <SettingsTab />}
        </div>
      </div>
    </div>
  );
}

// ---- Batches ---------------------------------------------------------

function BatchesTab({ onOpenTestLabels }: { onOpenTestLabels?: () => void }) {
  const { store, refreshBatches, logAudit } = useAppData();
  const { activePage, activePageId, pageBatches } = useSheetPage();
  const { operator } = useSession();
  const emptyForm = {
    batchNumber: '',
    itemNumber: '',
    productName: '',
    labelCode: '',
    upc: '',
    quantity: '',
    dom: '',
    doe: '',
  };
  const [form, setForm] = useState(emptyForm);
  const [message, setMessage] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ id: string; batchNumber: string } | null>(
    null,
  );
  const [confirmText, setConfirmText] = useState('');

  const setField = (field: keyof typeof form, value: string) =>
    setForm((f) => ({ ...f, [field]: value }));

  const addBatch = async (e: FormEvent) => {
    e.preventDefault();
    if (!form.batchNumber.trim()) return;
    const existing = await store.findBatchOnPage(activePageId, form.batchNumber);
    if (existing) {
      setMessage(`Batch ${existing.batchNumber} already exists on ${activePage.referenceNumber}.`);
      return;
    }
    const batch = await store.addBatch({
      batchNumber: form.batchNumber,
      itemNumber: form.itemNumber || null,
      productName: form.productName || null,
      labelCode: form.labelCode || null,
      upc: form.upc || null,
      quantity: form.quantity ? Number(form.quantity) || null : null,
      dom: form.dom || null,
      doe: form.doe || null,
      source: 'manual',
      sheetPageId: activePageId,
    });
    await refreshBatches();
    await logAudit({
      type: 'batch_add',
      operatorId: operator?.id ?? null,
      operatorName: operator?.name ?? null,
      batchNumber: batch.batchNumber,
      detail: 'Batch added manually in Admin',
    });
    setForm(emptyForm);
    setMessage(`Added batch ${batch.batchNumber}.`);
  };

  const deleteBatch = async () => {
    if (!pendingDelete) return;
    const { id, batchNumber } = pendingDelete;
    await store.deleteBatch(id);
    await refreshBatches();
    await logAudit({
      type: 'batch_delete',
      operatorId: operator?.id ?? null,
      operatorName: operator?.name ?? null,
      batchNumber,
      detail: 'Batch removed in Admin (confirmed)',
    });
    setPendingDelete(null);
    setConfirmText('');
    setMessage(`Removed batch ${batchNumber}. Re-import the D365 export to restore it.`);
  };

  const startDelete = (id: string, batchNumber: string) => {
    setPendingDelete({ id, batchNumber });
    setConfirmText('');
    setMessage(null);
  };

  const cancelDelete = () => {
    setPendingDelete(null);
    setConfirmText('');
  };

  const deleteConfirmOk =
    pendingDelete !== null &&
    confirmText.trim().toUpperCase() === pendingDelete.batchNumber.trim().toUpperCase();

  return (
    <div className="admin-section">
      <h3>Add a batch</h3>
      <form className="admin-form" onSubmit={(e) => void addBatch(e)}>
        <label>
          Batch number *
          <input
            value={form.batchNumber}
            onChange={(e) => setField('batchNumber', e.target.value)}
            placeholder="B0622739-04"
            required
          />
        </label>
        <label>
          Item number
          <input
            value={form.itemNumber}
            onChange={(e) => setField('itemNumber', e.target.value)}
            placeholder="100194"
          />
        </label>
        <label>
          Product name
          <input
            value={form.productName}
            onChange={(e) => setField('productName', e.target.value)}
          />
        </label>
        <label>
          Label code
          <input
            value={form.labelCode}
            onChange={(e) => setField('labelCode', e.target.value)}
            placeholder="24.4788.067.022.US0.18.V2"
          />
        </label>
        <label>
          UPC (product barcode)
          <input
            value={form.upc}
            onChange={(e) => setField('upc', e.target.value)}
            placeholder="click here, then scan the UPC"
            inputMode="numeric"
          />
        </label>
        <label>
          Quantity
          <input
            value={form.quantity}
            onChange={(e) => setField('quantity', e.target.value)}
            inputMode="numeric"
          />
        </label>
        <label>
          Date of manufacture
          <input value={form.dom} onChange={(e) => setField('dom', e.target.value)} placeholder="10/06/26" />
        </label>
        <label>
          Date of expiration
          <input value={form.doe} onChange={(e) => setField('doe', e.target.value)} placeholder="01/03/27" />
        </label>
        <button className="btn btn-primary" type="submit">
          Add batch
        </button>
      </form>

      <p className="admin-hint">
        To load batches, use <strong>Load sample export</strong> or <strong>Choose your file</strong>{' '}
        in the D365 panel on the batch log — that walks through column mapping and preview before
        import.
        {pageBatches.length > 0 && onOpenTestLabels && (
          <>
            {' '}
            <button type="button" className="btn btn-ghost btn-sm" onClick={onOpenTestLabels}>
              Test labels
            </button>
          </>
        )}
      </p>

      {message && <div className="admin-message">{message}</div>}

      {pendingDelete && (
        <div className="admin-delete-confirm">
          <p className="admin-delete-warn">
            Remove batch <strong>{pendingDelete.batchNumber}</strong>? Check-out memory for this row
            will be lost. Type the batch number below to confirm.
          </p>
          <input
            className="admin-delete-input"
            value={confirmText}
            onChange={(e) => setConfirmText(e.target.value)}
            placeholder={pendingDelete.batchNumber}
            autoComplete="off"
          />
          <div className="admin-delete-actions">
            <button type="button" className="btn btn-ghost" onClick={cancelDelete}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={!deleteConfirmOk}
              onClick={() => void deleteBatch()}
            >
              Remove batch
            </button>
          </div>
        </div>
      )}

      <h3>
        Batches on {activePage.referenceNumber} ({pageBatches.length})
      </h3>
      <p className="admin-hint">
        Only batches from CSVs currently marked active are listed. Hide a sheet from
        the D365 panel to take it off the log without deleting it, or Remove to
        delete that file&rsquo;s labels from this station.
      </p>
      <div className="admin-list">
        {pageBatches.map((b) => (
          <div key={b.id} className="admin-list-row">
            <span className={`status-pill status-${b.status}`}>{b.status}</span>
            <span className="admin-list-main">{b.batchNumber}</span>
            <span className="admin-list-dim">{b.labelCode ?? ''}</span>
            {pendingDelete?.id === b.id ? (
              <span className="admin-list-pending">Confirming…</span>
            ) : (
              <button
                type="button"
                className="btn btn-ghost btn-sm admin-remove-btn"
                disabled={!!pendingDelete}
                onClick={() => startDelete(b.id, b.batchNumber)}
              >
                Remove…
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

// ---- People (admins + operators) -------------------------------------

function PeopleTab() {
  const { store, operators, refreshOperators, logAudit } = useAppData();
  const { operator, unknownBadge, clearUnknownBadge, signInMethod } = useSession();
  const [reveal, setReveal] = useState<{ name: string; code: string } | null>(null);
  // First run: enrolling the first admin ends the bootstrap, and refreshing the
  // roster would close Admin before their recovery code is written down.
  const refreshAfterRevealRef = useRef(false);
  const [codeHolders, setCodeHolders] = useState<Set<string>>(new Set());
  const [replacing, setReplacing] = useState<{ id: string; name: string; old: string } | null>(
    null,
  );
  const [newBadge, setNewBadge] = useState('');
  const [name, setName] = useState('');
  const [badgeId, setBadgeId] = useState(unknownBadge ?? '');
  const [enrollRole, setEnrollRole] = useState<'admin' | 'operator'>('operator');
  const [message, setMessage] = useState<string | null>(null);
  const [pendingRemove, setPendingRemove] = useState<{ id: string; name: string } | null>(null);
  const rosterFileRef = useRef<HTMLInputElement>(null);
  const [rosterBusy, setRosterBusy] = useState(false);

  const exportRoster = () => {
    if (operators.length === 0) {
      setMessage('No badges enrolled here yet — nothing to export.');
      return;
    }
    const filename = downloadRoster(operators);
    setMessage(`Exported ${operators.length} badge${operators.length === 1 ? '' : 's'} to ${filename}.`);
  };

  const importRoster = async (file: File) => {
    setRosterBusy(true);
    setMessage(null);
    try {
      const incoming = parseRosterFile(await file.text());
      if (adminCountAfterRosterImport(operators, incoming) === 0) {
        setMessage(
          'That roster would leave this station with no admin, so nothing was imported. ' +
            'Make sure at least one admin in the file (or already here) stays an admin.',
        );
        return;
      }
      const result = await store.upsertOperators(incoming);
      await refreshOperators();
      await logAudit({
        type: 'enroll',
        operatorId: operator?.id ?? null,
        operatorName: operator?.name ?? null,
        batchNumber: null,
        detail: `Roster imported from "${file.name}": ${summarizeRosterImport(result)}`,
      });
      setMessage(`Roster imported — ${summarizeRosterImport(result)}.`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Roster import failed.');
    } finally {
      setRosterBusy(false);
    }
  };

  const onRosterPick = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) void importRoster(file);
  };

  const admins = operators.filter((op) => (op.role ?? 'operator') === 'admin');
  const floorOps = operators.filter((op) => (op.role ?? 'operator') === 'operator');

  // With nobody enrolled the first person must be an admin, or nobody could
  // ever open Admin again to enroll the rest.
  const firstRun = operators.length === 0;
  const roleToEnroll = firstRun ? 'admin' : enrollRole;

  const reloadCodeHolders = useCallback(async () => {
    const map = await loadRecoveryMap(store);
    setCodeHolders(new Set(Object.keys(map)));
  }, [store]);

  useEffect(() => {
    void loadRecoveryMap(store).then((map) => setCodeHolders(new Set(Object.keys(map))));
  }, [store]);

  // Closing Admin without pressing "I wrote it down" must still end the bootstrap.
  useEffect(
    () => () => {
      if (refreshAfterRevealRef.current) void refreshOperators();
    },
    [refreshOperators],
  );

  /** Issue a fresh code for this admin and show it once. */
  const giveRecoveryCode = async (id: string, who: string, why: string) => {
    const code = await issueRecoveryCode(store, id);
    await logAudit({
      type: 'admin_recovery',
      operatorId: operator?.id ?? null,
      operatorName: operator?.name ?? null,
      batchNumber: null,
      detail: `Recovery code issued for ${who} (${why}); any earlier code for them no longer works`,
    });
    setReveal({ name: who, code });
    await reloadCodeHolders();
  };

  const acknowledgeReveal = async () => {
    setReveal(null);
    if (refreshAfterRevealRef.current) {
      refreshAfterRevealRef.current = false;
      await refreshOperators();
    }
  };

  const enroll = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !badgeId.trim()) return;
    try {
      const op = await store.enrollOperator(badgeId, name, roleToEnroll);
      await logAudit({
        type: 'enroll',
        operatorId: operator?.id ?? null,
        operatorName: operator?.name ?? null,
        batchNumber: null,
        detail: firstRun
          ? `Enrolled ${op.name} as the first admin (station had nobody enrolled)`
          : `Enrolled ${op.name} as ${roleToEnroll}`,
      });
      if (roleToEnroll === 'admin') {
        await giveRecoveryCode(op.id, op.name, 'enrolled as admin');
      }
      if (firstRun) refreshAfterRevealRef.current = true;
      else await refreshOperators();
      setName('');
      setBadgeId('');
      clearUnknownBadge();
      setMessage(`Enrolled ${op.name} as ${roleToEnroll}. They can badge in now.`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Enrollment failed.');
    }
  };

  const startReplace = (id: string, who: string, old: string) => {
    setReplacing({ id, name: who, old });
    setNewBadge('');
    setMessage(null);
  };

  const replaceBadge = async (e: FormEvent) => {
    e.preventDefault();
    if (!replacing || !newBadge.trim()) return;
    try {
      const updated = await store.updateOperatorBadge(replacing.id, newBadge);
      await refreshOperators();
      await logAudit({
        type: 'badge_replaced',
        operatorId: operator?.id ?? null,
        operatorName: operator?.name ?? null,
        batchNumber: null,
        detail: `${replacing.name} moved from badge ${replacing.old} to badge ${updated.badgeIdNorm}; the old badge no longer signs in`,
      });
      setMessage(`${replacing.name} now badges in with ${updated.badgeIdNorm}.`);
      setReplacing(null);
      setNewBadge('');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Could not replace the badge.');
    }
  };

  const remove = async () => {
    if (!pendingRemove) return;
    await store.removeOperator(pendingRemove.id);
    await clearRecoveryCode(store, pendingRemove.id);
    await reloadCodeHolders();
    await refreshOperators();
    await logAudit({
      type: 'operator_removed',
      operatorId: operator?.id ?? null,
      operatorName: operator?.name ?? null,
      batchNumber: null,
      detail: `User removed: ${pendingRemove.name}`,
    });
    setPendingRemove(null);
    setMessage(`Removed ${pendingRemove.name}.`);
  };

  const lastAdminMessage = (who: string) =>
    `${who} is the only admin. Make someone else an admin first, so this station always has ` +
    'an admin who can badge in.';

  const toggleRole = async (userId: string, name: string, current: 'admin' | 'operator') => {
    const next = current === 'admin' ? 'operator' : 'admin';
    if (next === 'operator' && wouldRemoveLastAdmin(operators, userId)) {
      setMessage(lastAdminMessage(name));
      return;
    }
    try {
      await store.updateUserRole(userId, next);
      if (next === 'admin') {
        await giveRecoveryCode(userId, name, 'made an admin');
      } else {
        await clearRecoveryCode(store, userId);
        await reloadCodeHolders();
      }
      await refreshOperators();
      setMessage(`${name} is now ${next === 'admin' ? 'an admin' : 'an operator'}.`);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Could not change role.');
    }
  };

  const renderList = (
    list: typeof operators,
    emptyLabel: string,
    roleLabel: 'admin' | 'operator',
  ) => (
    <div className="admin-list">
      {list.length === 0 ? (
        <p className="admin-hint">{emptyLabel}</p>
      ) : (
        list.map((op) => (
          <div key={op.id} className="admin-list-row">
            <span className={`role-pill role-pill-${roleLabel}`}>{roleLabel}</span>
            <span className="admin-list-main">{op.name}</span>
            <span className="admin-list-dim">badge {op.badgeIdNorm}</span>
            {roleLabel === 'admin' && (
              <span className={`admin-list-dim${codeHolders.has(op.id) ? '' : ' admin-hint-bad'}`}>
                {codeHolders.has(op.id) ? 'recovery code set' : 'no recovery code'}
              </span>
            )}
            {roleLabel === 'admin' && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={!!pendingRemove || !!reveal}
                onClick={() => void giveRecoveryCode(op.id, op.name, 'new code requested')}
              >
                New recovery code
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={!!pendingRemove}
              onClick={() => startReplace(op.id, op.name, op.badgeIdNorm)}
            >
              Replace badge…
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={!!pendingRemove}
              onClick={() => void toggleRole(op.id, op.name, roleLabel)}
            >
              Make {roleLabel === 'admin' ? 'operator' : 'admin'}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm admin-remove-btn"
              disabled={!!pendingRemove}
              onClick={() => {
                if (wouldRemoveLastAdmin(operators, op.id)) {
                  setMessage(lastAdminMessage(op.name));
                  return;
                }
                setPendingRemove({ id: op.id, name: op.name });
              }}
            >
              Remove…
            </button>
          </div>
        ))
      )}
    </div>
  );

  const revealPanel = reveal && (
    <div className="recovery-code-reveal" role="alert">
      <strong>Recovery code for {reveal.name}</strong>
      <span className="recovery-code-value">{reveal.code}</span>
      <span className="admin-hint">
        Write this down and keep it somewhere safe, away from the station. It is shown only now.
        If {reveal.name} loses their badge, they choose &ldquo;Admin lost their badge?&rdquo; on
        the sign-in screen and type this code. It works once.
      </span>
      <div className="admin-roster-actions">
        <button type="button" className="btn btn-primary" onClick={() => void acknowledgeReveal()}>
          I wrote it down
        </button>
      </div>
    </div>
  );

  if (firstRun && reveal) {
    return (
      <div className="admin-section">
        <h3>First admin enrolled</h3>
        {revealPanel}
        <p className="admin-hint">
          After this, Admin closes. Tap your badge on the sign-in screen to get back in.
        </p>
      </div>
    );
  }

  return (
    <div className="admin-section">
      {signInMethod === 'recovery' && (
        <p className="admin-hint admin-hint-bad" role="status">
          You signed in with your recovery code, and it is now used up. Use{' '}
          <strong>Replace badge…</strong> on your name to move to your new badge, then{' '}
          <strong>New recovery code</strong> to get a code for next time.
        </p>
      )}
      {revealPanel}
      {replacing && (
        <form className="admin-form" onSubmit={(e) => void replaceBadge(e)}>
          <label>
            New badge for {replacing.name} (currently {replacing.old})
            <input
              value={newBadge}
              onChange={(e) => setNewBadge(e.target.value)}
              placeholder="click here, then scan the new badge"
              autoFocus
              required
            />
          </label>
          <div className="admin-roster-actions">
            <button type="button" className="btn btn-ghost" onClick={() => setReplacing(null)}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary">
              Save new badge
            </button>
          </div>
        </form>
      )}
      <h3>{firstRun ? 'Enroll the first admin' : 'Enroll a badge'}</h3>
      {firstRun ? (
        <p className="admin-hint">
          Nobody is enrolled on this station yet. Click into the badge field, then tap your badge
          on the reader. You will be the first <strong>admin</strong>; after this, Admin only
          opens for an admin who badges in, and only an admin can enroll anyone else.
        </p>
      ) : (
        <p className="admin-hint">
          Click into the badge field, then tap the badge on the reader. Choose whether this person
          gets the <strong>admin</strong> profile (full tools) or <strong>operator</strong> profile
          (checkout only).
        </p>
      )}
      <form className="admin-form" onSubmit={(e) => void enroll(e)}>
        <label>
          Name *
          <input value={name} onChange={(e) => setName(e.target.value)} required />
        </label>
        <label>
          Badge ID *
          <input
            value={badgeId}
            onChange={(e) => setBadgeId(e.target.value)}
            placeholder="click here, then scan badge"
            required
          />
        </label>
        {!firstRun && (
          <fieldset className="admin-role-pick">
            <legend>Profile at badge-in</legend>
            <label className="admin-check">
              <input
                type="radio"
                name="enrollRole"
                checked={enrollRole === 'operator'}
                onChange={() => setEnrollRole('operator')}
              />
              Operator — minimal checkout screen
            </label>
            <label className="admin-check">
              <input
                type="radio"
                name="enrollRole"
                checked={enrollRole === 'admin'}
                onChange={() => setEnrollRole('admin')}
              />
              Admin — full tools + data
            </label>
          </fieldset>
        )}
        <button className="btn btn-primary" type="submit">
          Enroll
        </button>
      </form>

      {message && <div className="admin-message">{message}</div>}

      {pendingRemove && (
        <div className="admin-delete-confirm">
          <p className="admin-delete-warn">
            Remove <strong>{pendingRemove.name}</strong>? They will no longer be able to badge in.
          </p>
          <div className="admin-delete-actions">
            <button type="button" className="btn btn-ghost" onClick={() => setPendingRemove(null)}>
              Cancel
            </button>
            <button type="button" className="btn btn-danger btn-sm" onClick={() => void remove()}>
              Remove
            </button>
          </div>
        </div>
      )}

      <h3>Move badges to another station</h3>
      <p className="admin-hint">
        Enroll everyone once, then carry the roster to the floor station instead of re-scanning
        thirty badges. Import matches people by <strong>badge ID</strong>: anyone new is added,
        anyone already here has their name and role updated, and nobody is ever removed by an
        import.
      </p>
      <div className="admin-roster-actions">
        <button
          type="button"
          className="btn btn-ghost"
          disabled={rosterBusy}
          onClick={exportRoster}
        >
          Export roster…
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          disabled={rosterBusy}
          onClick={() => rosterFileRef.current?.click()}
        >
          {rosterBusy ? 'Importing…' : 'Import roster…'}
        </button>
        <input
          ref={rosterFileRef}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={onRosterPick}
        />
      </div>

      <h3>Admins ({admins.length})</h3>
      <p className="admin-hint">Badge in opens the admin profile with CSV upload, activity, and settings.</p>
      {countAdmins(operators) === 1 && (
        <p className="admin-hint admin-hint-bad" role="status">
          Only one admin is enrolled. If that badge is lost, nobody can open Admin. Enroll a
          second admin.
        </p>
      )}
      {renderList(admins, 'No admins enrolled yet.', 'admin')}

      <h3>Operators ({floorOps.length})</h3>
      <p className="admin-hint">Badge in opens the minimal checkout screen only.</p>
      {renderList(floorOps, 'No operators enrolled yet.', 'operator')}
    </div>
  );
}

// ---- Settings --------------------------------------------------------

function SettingsTab() {
  const { settings, updateSettings } = useSettings();
  const { store, storeKind } = useAppData();
  const timeoutMinutes = sessionTimeoutToMinutes(settings.sessionTimeoutMs);

  const [backupFolder, setBackupFolder] = useState('');
  const [backupStatus, setBackupStatus] = useState<BackupStatusRecord | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupSaved, setBackupSaved] = useState(false);

  const [dropFolder, setDropFolder] = useState('');
  const [dropStatus, setDropStatus] = useState<string | null>(null);
  const [dropSaving, setDropSaving] = useState(false);
  const [dropSaved, setDropSaved] = useState(false);
  const [scannerPorts, setScannerPorts] = useState<ScannerPort[]>([]);
  const [scannerListError, setScannerListError] = useState<string | null>(null);
  const [cdcLiveStatus, setCdcLiveStatus] = useState<string | null>(null);
  const [portsBusy, setPortsBusy] = useState(false);
  const [dbMigration, setDbMigration] = useState<DbMigrationRecord | null>(null);

  const [update, setUpdate] = useState<UpdateCheck | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);

  const runUpdateCheck = () => {
    setUpdateBusy(true);
    void checkForUpdate()
      .then(setUpdate)
      .finally(() => setUpdateBusy(false));
  };

  useEffect(() => {
    void checkForUpdate().then(setUpdate);
  }, []);

  useEffect(() => {
    void store.getSetting(DB_MIGRATED_KEY).then((v) => setDbMigration(parseDbMigration(v)));
    void store.getSetting(BACKUP_FOLDER_KEY).then((v) => setBackupFolder(v ?? ''));
    void store.getSetting(BACKUP_LAST_STATUS_KEY).then((v) => setBackupStatus(parseBackupStatus(v)));
    void store.getSetting(DROP_FOLDER_KEY).then((v) => setDropFolder(v ?? ''));
  }, [store]);

  const refreshScannerPorts = () => {
    if (storeKind !== 'sqlite') return;
    setPortsBusy(true);
    setScannerListError(null);
    void listScannerPorts()
      .then((ports) => setScannerPorts(ports))
      .catch((err: unknown) => {
        setScannerListError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => setPortsBusy(false));
  };

  useEffect(() => {
    refreshScannerPorts();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- list once when Settings opens
  }, [storeKind]);

  useEffect(() => {
    if (storeKind !== 'sqlite') return;
    let unlisten: (() => void) | undefined;
    void listen<string>(CDC_STATUS_EVENT, (event) => {
      if (typeof event.payload === 'string') setCdcLiveStatus(event.payload);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  }, [storeKind]);

  /**
   * Saving also reads the folder, because a typo in a path is invisible
   * otherwise — the station would just never find an export and nobody would
   * know whether that meant "none today" or "wrong folder".
   */
  const saveDropFolder = async (path: string = dropFolder) => {
    const trimmed = path.trim();
    setDropSaving(true);
    try {
      await store.setSetting(DROP_FOLDER_KEY, trimmed);
      setDropSaved(true);
      window.setTimeout(() => setDropSaved(false), 2000);

      if (!trimmed) {
        setDropStatus('Off — exports are imported by hand.');
        return;
      }
      const files = await new FolderSource(trimmed).list();
      setDropStatus(
        files.length === 0
          ? 'Folder reached. No CSV files in it right now.'
          : `Folder reached — ${files.length} CSV file${files.length === 1 ? '' : 's'} visible.`,
      );
    } catch (err) {
      setDropStatus(`Cannot read that folder — ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setDropSaving(false);
    }
  };

  /**
   * Native folder picker. It returns a path into the text box and nothing
   * else — reading the folder still goes through the drop_folder commands. If
   * the kiosk blocks the dialog, typing or pasting the path still works.
   */
  const browseFolder = async (current: string): Promise<string | null> => {
    try {
      const picked = await openDialog({
        directory: true,
        multiple: false,
        defaultPath: current.trim() || undefined,
      });
      return typeof picked === 'string' ? picked : null;
    } catch {
      return null;
    }
  };

  const browseDropFolder = async () => {
    const picked = await browseFolder(dropFolder);
    if (!picked) return;
    setDropFolder(picked);
    await saveDropFolder(picked);
  };

  const browseBackupFolder = async () => {
    const picked = await browseFolder(backupFolder);
    if (!picked) return;
    setBackupFolder(picked);
    await store.setSetting(BACKUP_FOLDER_KEY, picked);
    setBackupSaved(true);
    window.setTimeout(() => setBackupSaved(false), 2000);
  };

  const saveBackupFolder = async () => {
    await store.setSetting(BACKUP_FOLDER_KEY, backupFolder.trim());
    setBackupSaved(true);
    window.setTimeout(() => setBackupSaved(false), 2000);
  };

  const backupNow = async () => {
    setBackupBusy(true);
    try {
      await store.setSetting(BACKUP_FOLDER_KEY, backupFolder.trim());
      const outcome = await runDailyBackup(store, backupFolder);
      setBackupStatus({ at: new Date().toISOString(), text: describeBackupOutcome(outcome) });
    } catch (err) {
      // runDailyBackup handles its own snapshot errors, so reaching here means
      // the settings write failed. Say so rather than leave the button looking
      // like it worked.
      setBackupStatus({
        at: new Date().toISOString(),
        text: `Backup failed — ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setBackupBusy(false);
    }
  };

  return (
    <div className="admin-section">
      <h3>Version</h3>
      {update?.kind === 'available' ? (
        <p className="admin-hint admin-hint-bad" role="status">
          This station runs <strong>{update.installed}</strong>. Version{' '}
          <strong>{update.latest}</strong> is available
          {update.publishedAt ? ` (released ${new Date(update.publishedAt).toLocaleDateString()})` : ''}.
          Ask IT to install it — the app does not update itself. Release page:{' '}
          <code>{update.url}</code>
        </p>
      ) : (
        <p className="admin-hint" role="status">
          {update === null
            ? 'Checking for a newer version…'
            : update.kind === 'browser'
              ? 'Running in a browser — version checks only work in the desktop app.'
              : update.kind === 'current'
                ? `This station runs ${update.installed}, the latest published release.`
                : `This station runs ${update.installed ?? 'an unknown version'}. Could not check for updates — ${update.reason}`}
        </p>
      )}
      <div className="admin-roster-actions">
        <button
          type="button"
          className="btn btn-ghost"
          disabled={updateBusy || update?.kind === 'browser'}
          onClick={runUpdateCheck}
        >
          {updateBusy ? 'Checking…' : 'Check for updates'}
        </button>
      </div>

      <h3>This station</h3>
      <p className="admin-hint">
        {storeKind === 'sqlite' ? (
          <>
            Running on SQLite. The database file is{' '}
            <code>{store.databasePath ?? 'label-verification.db'}</code>. Every Windows
            account on this computer opens the same file, so signing in under another
            login shows the same batches, badges and audit trail. Installing a new
            version or uninstalling the app does not touch it — only losing the machine
            does.
            {dbMigration ? (
              <>
                {' '}
                Copied from <code>{dbMigration.from}</code> on{' '}
                {new Date(dbMigration.at).toLocaleString()}; that older file was left in
                place.
              </>
            ) : null}
          </>
        ) : (
          <>
            Running in a browser on IndexedDB. Floor testing needs the desktop app
            so checkout data is a file you can copy.
          </>
        )}
      </p>

      <h3>Daily backup</h3>
      <p className="admin-hint">
        This station holds the only copy of its audit trail. Point this at a synced
        OneDrive folder or a network share and it writes one complete snapshot per day
        at launch — <code>label-verification-2026-09-24.db</code>. Recovery is copying
        that file back over the database; there is no import step.
      </p>
      <div className="admin-form">
        <label>
          Backup folder
          <input
            value={backupFolder}
            onChange={(e) => setBackupFolder(e.target.value)}
            placeholder="C:\Users\you\OneDrive - Alltech, Inc\Label Verification Backups"
            spellCheck={false}
            disabled={storeKind !== 'sqlite'}
          />
          <span className="admin-hint">
            Leave empty to turn backups off. The folder must already exist. Use a full
            network path (<code>\\server\share\folder</code>) or a USB drive letter — a
            mapped drive letter like <code>S:</code> only exists for the account that
            mapped it.
          </span>
        </label>
        <div className="admin-roster-actions">
          <button
            type="button"
            className="btn btn-ghost"
            disabled={backupBusy || storeKind !== 'sqlite'}
            onClick={() => void browseBackupFolder()}
          >
            Browse…
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={backupBusy || storeKind !== 'sqlite'}
            onClick={() => void saveBackupFolder()}
          >
            {backupSaved ? 'Saved' : 'Save folder'}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={backupBusy || !backupFolder.trim() || storeKind !== 'sqlite'}
            onClick={() => void backupNow()}
          >
            {backupBusy ? 'Backing up…' : 'Back up now'}
          </button>
        </div>
        {backupStatus && (
          <p
            className={`admin-hint${backupStatus.text.startsWith('Backup failed') ? ' admin-hint-bad' : ''}`}
            role="status"
          >
            {backupStatus.text}
            <br />
            Checked {new Date(backupStatus.at).toLocaleString()}
          </p>
        )}
      </div>

      <h3>D365 export folder</h3>
      <p className="admin-hint">
        The folder D365 exports land in — usually the SharePoint library that OneDrive syncs
        onto this station. The station checks it every 30 seconds and imports a finished file on
        its own. Choosing a file in the D365 panel still asks for a preview first.
      </p>
      <div className="admin-form">
        <label>
          Watched folder
          <input
            value={dropFolder}
            onChange={(e) => setDropFolder(e.target.value)}
            placeholder="C:\Users\<station account>\Alltech, Inc\<Library>\D365 Exports"
            spellCheck={false}
            disabled={storeKind !== 'sqlite'}
          />
          <span className="admin-hint">
            Leave empty to turn this off and import by hand. Use <strong>Browse…</strong> or
            paste the full path as the station&rsquo;s Windows account sees it — not a mapped
            drive letter. For a synced SharePoint or OneDrive folder, right-click it in File
            Explorer and choose <strong>Always keep on this device</strong>; a file that has not
            downloaded cannot be read, and the station will say so.
          </span>
        </label>
        <div className="admin-roster-actions">
          <button
            type="button"
            className="btn btn-ghost"
            disabled={dropSaving || storeKind !== 'sqlite'}
            onClick={() => void browseDropFolder()}
          >
            Browse…
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            disabled={dropSaving || storeKind !== 'sqlite'}
            onClick={() => void saveDropFolder()}
          >
            {dropSaved ? 'Saved' : 'Save folder'}
          </button>
        </div>
        {dropStatus && (
          <p
            className={`admin-hint${dropStatus.startsWith('Cannot') ? ' admin-hint-bad' : ''}`}
            role="status"
          >
            {dropStatus}
          </p>
        )}
      </div>

      <h3>Session</h3>
      <div className="admin-form">
        <label className="admin-slider-label">
          Idle sign-out timeout
          <div className="admin-slider-row">
            <input
              type="range"
              className="admin-slider"
              min={SESSION_TIMEOUT_MIN_MINUTES}
              max={SESSION_TIMEOUT_MAX_MINUTES}
              step={1}
              value={timeoutMinutes}
              onChange={(e) =>
                updateSettings({
                  sessionTimeoutMs: minutesToSessionTimeout(Number(e.target.value)),
                })
              }
            />
            <span className="admin-slider-value">{timeoutMinutes} min</span>
          </div>
          <span className="admin-hint">
            Signed-in users are auto-signed out after this long with no scans or screen
            interaction. Adjust while watching floor timing — start generous (e.g. 20 min).
          </span>
        </label>
      </div>

      <h3>Label scanner</h3>
      <p className="admin-hint">
        HID keyboard mode types one character at a time and drops keys on the longer
        printed QRs. CDC reads the scanner as a COM port so the whole decode arrives
        at once. The badge reader stays a keyboard either way.
      </p>
      <div className="admin-form">
        <label>
          Scanner connection
          <select
            value={settings.scannerTransport}
            onChange={(e) =>
              updateSettings({
                scannerTransport: e.target.value === 'cdc' ? 'cdc' : 'hid',
              })
            }
            disabled={storeKind !== 'sqlite'}
          >
            <option value="hid">USB keyboard (HID)</option>
            <option value="cdc">USB serial (CDC)</option>
          </select>
        </label>
        {settings.scannerTransport === 'cdc' && (
          <>
            <label>
              COM port
              <div className="admin-slider-row">
                <select
                  value={settings.cdcPort}
                  onChange={(e) => updateSettings({ cdcPort: e.target.value })}
                  disabled={storeKind !== 'sqlite' || portsBusy}
                >
                  <option value="">Choose a port…</option>
                  {settings.cdcPort &&
                    !scannerPorts.some((p) => p.name === settings.cdcPort) && (
                      <option value={settings.cdcPort}>{settings.cdcPort} (saved)</option>
                    )}
                  {scannerPorts.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={storeKind !== 'sqlite' || portsBusy}
                  onClick={refreshScannerPorts}
                >
                  {portsBusy ? 'Listing…' : 'Refresh'}
                </button>
              </div>
            </label>
            <label>
              Baud
              <input
                type="number"
                value={settings.cdcBaud}
                onChange={(e) =>
                  updateSettings({ cdcBaud: Number(e.target.value) || 9600 })
                }
                disabled={storeKind !== 'sqlite'}
              />
              <span className="admin-hint">
                USB CDC usually ignores baud. Leave 9600 unless the scanner docs say
                otherwise. Suffix CR or LF on the scanner if you can.
              </span>
            </label>
            {scannerListError && <p className="admin-hint">{scannerListError}</p>}
            {cdcLiveStatus && <p className="admin-hint">{cdcLiveStatus}</p>}
            {storeKind !== 'sqlite' && (
              <p className="admin-hint">CDC needs the desktop app — a browser has no COM ports.</p>
            )}
          </>
        )}
      </div>

      <h3>Capture &amp; behavior</h3>
      <div className="admin-form">
        <label>
          Badge ID pattern (regex)
          <input
            value={settings.badgePattern}
            onChange={(e) => updateSettings({ badgePattern: e.target.value })}
          />
          <span className="admin-hint">
            Payloads matching this are treated as badge scans. Default: 5–14 digits (e.g. 13925).
          </span>
        </label>
        <label>
          Scanner burst gap (ms)
          <input
            type="number"
            value={settings.burstGapMs}
            onChange={(e) => updateSettings({ burstGapMs: Number(e.target.value) || 40 })}
          />
          <span className="admin-hint">
            Keystrokes closer together than this are treated as scanner input.
          </span>
        </label>
        <label>
          Auto-commit pause (ms)
          <input
            type="number"
            value={settings.commitPauseMs}
            onChange={(e) => updateSettings({ commitPauseMs: Number(e.target.value) || 250 })}
          />
          <span className="admin-hint">
            Silence after a scanner burst before it commits without Enter.
          </span>
        </label>
        <label>
          Verified screen hold (ms)
          <input
            type="number"
            value={settings.autoAdvanceMs}
            onChange={(e) => updateSettings({ autoAdvanceMs: Number(e.target.value) || 2500 })}
          />
        </label>
        <label className="admin-check">
          <input
            type="checkbox"
            checked={settings.soundEnabled}
            onChange={(e) => updateSettings({ soundEnabled: e.target.checked })}
          />
          Sounds on verify / mismatch
        </label>
        <label className="admin-check">
          <input
            type="checkbox"
            checked={settings.signOutSoundEnabled}
            onChange={(e) => updateSettings({ signOutSoundEnabled: e.target.checked })}
          />
          Sound on sign-out / idle timeout
          <span className="admin-hint">
            Off by default. Does not play when the app starts.
          </span>
        </label>
        <label className="admin-check">
          <input
            type="checkbox"
            checked={settings.reopenWholeFamily}
            onChange={(e) => updateSettings({ reopenWholeFamily: e.target.checked })}
          />
          Check the whole order back in
          <span className="admin-hint">
            On: already-checked-out labels ask for the parent QR, then Check back in
            returns every run in that order to waiting. Off: only the scanned label
            (the original behaviour).
          </span>
        </label>
      </div>

      <h3>Window</h3>
      <div className="admin-form">
        <label className="admin-check">
          <input
            type="checkbox"
            checked={settings.startFullscreen}
            disabled={storeKind !== 'sqlite'}
            onChange={(e) => updateSettings({ startFullscreen: e.target.checked })}
          />
          Start full-screen
          <span className="admin-hint">
            Opens the station full-screen with no title bar, and switches now. Press{' '}
            <strong>F11</strong> at any time to go in or out of full-screen. Off by default —
            turn it on once it has been tried on this station.
          </span>
        </label>
      </div>
    </div>
  );
}
