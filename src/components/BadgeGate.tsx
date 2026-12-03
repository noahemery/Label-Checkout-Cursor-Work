import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useAppData } from '../data/AppDataContext';
import { useSession } from '../session/SessionContext';
import type { RecoveryResult } from '../session/SessionContext';
import { Es } from './Es';

interface BadgeGateProps {
  notice: string | null;
  onOpenAdmin: () => void;
  /** An admin got in with their recovery code — open Admin for them. */
  onRecovered: (operatorId: string) => void;
}

const RECOVERY_MESSAGES: Record<Exclude<RecoveryResult, 'ok'>, string> = {
  wrong: 'That recovery code does not match. Check it against the paper and try again.',
  no_code:
    'This admin has no recovery code on this station (it was already used, or never issued). ' +
    'Another admin has to badge in and replace the badge.',
  not_admin: 'Only admins have recovery codes.',
  locked: 'Too many wrong codes. Wait a minute, then try again.',
};

export function BadgeGate({ notice, onOpenAdmin, onRecovered }: BadgeGateProps) {
  const { unknownBadge, signInWithRecovery } = useSession();
  const { operators } = useAppData();
  const firstRun = operators.length === 0;
  const admins = operators
    .filter((op) => (op.role ?? 'operator') === 'admin')
    .sort((a, b) => a.name.localeCompare(b.name));

  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [recoveryAdminId, setRecoveryAdminId] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  const closeRecovery = () => {
    setRecoveryOpen(false);
    setRecoveryAdminId(null);
    setCode('');
    setRecoveryError(null);
  };

  const submitRecovery = async (e: FormEvent) => {
    e.preventDefault();
    if (!recoveryAdminId || !code.trim()) return;
    setBusy(true);
    try {
      const result = await signInWithRecovery(recoveryAdminId, code);
      if (result === 'ok') {
        const id = recoveryAdminId;
        closeRecovery();
        onRecovered(id);
        return;
      }
      setRecoveryError(RECOVERY_MESSAGES[result]);
      setCode('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="badge-gate">
      <div className="badge-gate-icon">🪪</div>
      <div className="badge-gate-title">SCAN YOUR BADGE TO START</div>
      <div className="badge-gate-sub">
        Tap your door badge on the reader <Es>Pase su tarjeta por el lector</Es>
      </div>
      {notice && <div className="badge-gate-notice">{notice}</div>}
      {unknownBadge && !firstRun && (
        <div className="badge-gate-unknown">
          Badge <code>{unknownBadge}</code> is not enrolled. Ask an admin to badge in and enroll
          you.
          <Es>Esta tarjeta no está registrada. Pida a un administrador que la registre.</Es>
        </div>
      )}

      {firstRun && (
        <div className="badge-gate-manual">
          <p className="manual-signin-hint">
            Nobody is enrolled on this station yet. Enroll the first admin to get started.
          </p>
          <button className="btn btn-primary" onClick={onOpenAdmin}>
            Open Admin to enroll the first admin
          </button>
        </div>
      )}

      {!firstRun && admins.length > 0 && (
        <div className="badge-gate-manual">
          {recoveryOpen ? (
            <form className="manual-signin" onSubmit={(e) => void submitRecovery(e)}>
              <div className="manual-signin-hint">
                Admins only: pick your name and type the recovery code you were given when you
                became an admin. It works once, and it is recorded in the audit trail.
              </div>
              <div className="profile-list">
                {admins.map((op) => (
                  <button
                    key={op.id}
                    type="button"
                    className={`profile-row${recoveryAdminId === op.id ? ' profile-row-selected' : ''}`}
                    aria-pressed={recoveryAdminId === op.id}
                    onClick={() => {
                      setRecoveryAdminId(op.id);
                      setRecoveryError(null);
                    }}
                  >
                    <span className="profile-row-name">{op.name}</span>
                    {recoveryAdminId === op.id && <span className="profile-row-tag">selected</span>}
                  </button>
                ))}
              </div>
              {recoveryAdminId && (
                <label className="recovery-code-label">
                  Recovery code
                  <input
                    className="recovery-code-input"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    placeholder="XXXX-XXXX-XXXX"
                    autoComplete="off"
                    spellCheck={false}
                    autoFocus
                  />
                </label>
              )}
              {recoveryError && (
                <div className="badge-gate-unknown" role="alert">
                  {recoveryError}
                </div>
              )}
              <div className="manual-signin-actions">
                <button type="button" className="btn btn-ghost btn-sm" onClick={closeRecovery}>
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={busy || !recoveryAdminId || !code.trim()}
                >
                  {busy ? 'Checking…' : 'Sign in with code'}
                </button>
              </div>
            </form>
          ) : (
            <button className="manual-signin-toggle" onClick={() => setRecoveryOpen(true)}>
              Admin lost their badge? Use a recovery code
            </button>
          )}
        </div>
      )}
    </div>
  );
}
