import React, { useEffect } from 'react';

/** In-app confirmation (window.confirm is unreliable in TV browsers and Android WebViews). */
export default function ConfirmDialog({ title = 'Are you sure?', message, confirmLabel = 'Confirm', danger = false, onConfirm, onCancel }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onCancel?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);
  return (
    <div className="fixed inset-0 z-[70] bg-black/70 flex items-center justify-center p-4" onClick={(e) => { e.stopPropagation(); onCancel?.(); }} role="alertdialog" aria-modal="true" aria-label={title}>
      <div className="panel rounded-2xl p-5 w-full max-w-sm pop" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-xl font-black">{title}</h3>
        {message && <p className="muted mt-2">{message}</p>}
        <div className="grid grid-cols-2 gap-2 mt-4">
          <button className="btn" onClick={onCancel} autoFocus>Cancel</button>
          <button className={`btn ${danger ? 'btn-danger' : 'btn-accent'}`} onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}
