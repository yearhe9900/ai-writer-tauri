import { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

export function ConfirmDialog() {
  const { confirmDialog, closeConfirm } = useAppStore();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!confirmDialog) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        closeConfirm();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmDialog, busy, closeConfirm]);

  if (!confirmDialog) return null;

  const handleConfirm = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await confirmDialog.onConfirm();
    } finally {
      setBusy(false);
      closeConfirm();
    }
  };

  return (
    <div
      className="overlay-backdrop"
      style={{ zIndex: 110 }}
      onClick={() => !busy && closeConfirm()}
    >
      <div
        className="modal-panel"
        style={{ width: 420 }}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <div className="row" style={{ gap: 8 }}>
            {confirmDialog.danger && (
              <AlertTriangle size={16} style={{ color: 'var(--vermilion)' }} />
            )}
            <h3 id="confirm-dialog-title" className="modal-title" style={{ fontSize: 15 }}>
              {confirmDialog.title}
            </h3>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm"
            disabled={busy}
            onClick={closeConfirm}
          >
            <X size={15} />
          </button>
        </div>

        <div className="modal-body" style={{ padding: '16px 20px' }}>
          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.65, color: 'var(--text-secondary)' }}>
            {confirmDialog.message}
          </p>
        </div>

        <div className="modal-footer">
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={closeConfirm}
          >
            {confirmDialog.cancelText ?? '取消'}
          </button>
          <button
            type="button"
            className={`btn btn-sm ${confirmDialog.danger ? 'btn-danger' : 'btn-primary'}`}
            disabled={busy}
            onClick={() => void handleConfirm()}
          >
            {busy ? '处理中…' : (confirmDialog.confirmText ?? '确定')}
          </button>
        </div>
      </div>
    </div>
  );
}
