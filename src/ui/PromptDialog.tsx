import { useEffect, useState } from 'react';
import { Dialog } from './Dialog';
import { t } from '../i18n/de';

/** Single text input dialog (rename / create). */
export function PromptDialog({ open, title, label, initial = '', confirmLabel = t.common.save, onClose, onSubmit }: { open: boolean; title: string; label: string; initial?: string; confirmLabel?: string; onClose: () => void; onSubmit: (v: string) => void | Promise<void> }) {
  const [v, setV] = useState(initial);
  useEffect(() => { if (open) setV(initial); }, [open, initial]);
  const submit = async () => {
    if (!v.trim()) return;
    await onSubmit(v.trim());
    onClose();
  };
  return (
    <Dialog open={open} onClose={onClose} title={title} initialFocus="input" footer={<><button type="button" className="btn" onClick={onClose}>{t.common.cancel}</button><button type="button" className="btn btn-primary" disabled={!v.trim()} onClick={submit}>{confirmLabel}</button></>}>
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }} className="field">
        <label htmlFor="prompt-input">{label}</label>
        <input id="prompt-input" className="input" value={v} onChange={(e) => setV(e.target.value)} maxLength={200} />
      </form>
    </Dialog>
  );
}
