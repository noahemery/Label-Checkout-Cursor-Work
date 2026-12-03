import { useEffect } from 'react';
import { useAppData } from '../data/AppDataContext';
import { useSession } from '../session/SessionContext';
import { Es } from './Es';

interface BadgeGateProps {
  notice: string | null;
  onOpenAdmin: () => void;
}

export function BadgeGate({ notice, onOpenAdmin }: BadgeGateProps) {
  const { unknownBadge } = useSession();
  const { operators } = useAppData();
  const firstRun = operators.length === 0;

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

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
    </div>
  );
}
