import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Copy, Trash2 } from 'lucide-react';
import { db } from '../../db/db';
import type { TxType } from '../../db/types';
import { createTransaction, deleteTransactions, duplicateTransaction, restoreTransactions, updateTransaction } from '../../db/services/finance';
import { SUPPORTED_CURRENCIES } from '../../domain/money';
import { Dialog } from '../../ui/Dialog';
import { MoneyInput } from '../../ui/inputs';
import { useSettings, useToday } from '../../app/context';
import { useToast } from '../../ui/Toast';
import { t } from '../../i18n/de';
import { LinksPanel } from '../shared/LinksPanel';

export function TxEditor({ txId, open, onClose, defaultType = 'expense' }: { txId: string | null; open: boolean; onClose: () => void; defaultType?: TxType }) {
  const s = useSettings();
  const today = useToday();
  const toast = useToast();
  const tx = useLiveQuery(() => (txId ? db.transactions.get(txId) : undefined), [txId]);
  const categories = useLiveQuery(() => db.categories.orderBy('order').toArray(), []) ?? [];
  const [type, setType] = useState<TxType>(defaultType);
  const [amount, setAmount] = useState<number | null>(null);
  const [amountErr, setAmountErr] = useState<string | null>(null);
  const [currency, setCurrency] = useState(s.currency);
  const [title, setTitle] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [date, setDate] = useState(today);
  const [paymentMethod, setPaymentMethod] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setType(tx?.type ?? defaultType);
    setAmount(tx?.amountMinor ?? null);
    setCurrency(tx?.currency ?? s.currency);
    setTitle(tx?.title ?? '');
    setCategoryId(tx?.categoryId ?? '');
    setDate(tx?.date ?? today);
    setPaymentMethod(tx?.paymentMethod ?? '');
    setNotes(tx?.notes ?? '');
    setError(null);
    setAmountErr(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tx?.id]);

  const save = async () => {
    if (amount === null || amount <= 0) return setError(amountErr ?? 'Bitte einen Betrag größer 0 eingeben.');
    if (!date) return setError('Bitte ein Datum wählen.');
    const input = { type, amountMinor: amount, currency, title, categoryId: categoryId || null, date, paymentMethod: paymentMethod.trim() || undefined, notes: notes.trim() || undefined };
    try {
      if (tx) await updateTransaction(tx.id, input);
      else await createTransaction(input);
      toast(tx ? 'Buchung gespeichert' : 'Buchung angelegt');
      onClose();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} title={tx ? 'Buchung bearbeiten' : 'Neue Buchung'} fullOnMobile initialFocus="#tx-amount"
      footer={<>
        {tx && <>
          <button className="btn btn-danger" onClick={async () => { const snap = await deleteTransactions([tx.id]); onClose(); toast('Buchung gelöscht', { undo: () => restoreTransactions(snap) }); }}><Trash2 size={15} /> {t.common.delete}</button>
          <button className="btn" onClick={async () => { await duplicateTransaction(tx.id, today); onClose(); toast('Buchung mit heutigem Datum dupliziert'); }}><Copy size={15} /> {t.common.duplicate}</button>
        </>}
        <span className="spacer" />
        <button className="btn" onClick={onClose}>{t.common.cancel}</button>
        <button className="btn btn-primary" onClick={save}>{t.common.save}</button>
      </>}>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        {error && <div className="callout error" role="alert">{error}</div>}
        {tx?.recurringId && <div className="callout info">Aus einer wiederkehrenden Zahlung bestätigt. Änderungen betreffen nur diese Buchung.</div>}
        <div className="segmented" role="group" aria-label="Art"><button type="button" aria-pressed={type === 'expense'} onClick={() => { setType('expense'); setCategoryId(''); }}>{t.txType.expense}</button><button type="button" aria-pressed={type === 'income'} onClick={() => { setType('income'); setCategoryId(''); }}>{t.txType.income}</button></div>
        <div className="form-grid">
          <div className="field"><label htmlFor="tx-amount">Betrag</label><MoneyInput id="tx-amount" value={amount} currency={currency} locale={s.locale} required onChange={(v, err) => { setAmount(v); setAmountErr(err); }} invalidMessage={amountErr} />{amountErr && <span className="error-text">{amountErr}</span>}</div>
          <div className="field"><label htmlFor="tx-cur">Währung</label>
            <select id="tx-cur" className="select" value={currency} onChange={(e) => { setCurrency(e.target.value); setAmount(null); }}>{SUPPORTED_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}</select>
            {currency !== s.currency && <span className="hint">Summen werden je Währung getrennt angezeigt — ohne Umrechnung.</span>}
          </div>
          <div className="field full"><label htmlFor="tx-title">Beschreibung</label><input id="tx-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} /></div>
          <div className="field"><label htmlFor="tx-cat">Kategorie</label>
            <select id="tx-cat" className="select" value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
              <option value="">Ohne Kategorie</option>
              {categories.filter((c) => c.kind === type && (!c.archived || c.id === categoryId)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div className="field"><label htmlFor="tx-date">{t.common.date}</label><input id="tx-date" type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} /></div>
          <div className="field"><label htmlFor="tx-pm">Zahlungsart (optional)</label><input id="tx-pm" className="input" list="pm-list" value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)} /><datalist id="pm-list"><option value="Karte" /><option value="Bar" /><option value="Überweisung" /><option value="Lastschrift" /><option value="PayPal" /></datalist></div>
          <div className="field full"><label htmlFor="tx-notes">Notiz (optional)</label><textarea id="tx-notes" className="textarea" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
        </div>
        {tx && <LinksPanel self={{ type: 'transaction', id: tx.id }} allowTypes={['note', 'task']} />}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
