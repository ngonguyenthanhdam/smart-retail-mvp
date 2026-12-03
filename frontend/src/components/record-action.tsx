'use client';
import { useFunctionalCopy } from '@/i18n/functional';
import { Feedback } from '@/i18n/feedback';
import { useRecordActionCopy } from '@/i18n/record-actions';
import { useId, useState } from 'react';
import { ApiRequestError, apiRequest } from '@/lib/api';
import { catalogError } from '@/lib/catalog';
import { AdminDialog } from './admin-dialog';

export type DeletionCapability = { mode: 'HARD' | 'SOFT' | 'BLOCKED'; reasons: string[]; confirm?: 'STOCK_ON_HAND' };

/**
 * Delete/deactivate action. The server decides the mode (permanent, keep-history or blocked)
 * and re-checks it under a lock on submit; this control only explains it.
 */
export function RecordAction({ name, path, method, action = 'delete', deletion, onSaved }: {
  name: string; path: string; method: 'POST' | 'DELETE'; action?: 'delete' | 'voidExpense';
  deletion?: DeletionCapability; onSaved: (message?: string) => void;
}) {
  const f = useFunctionalCopy();
  const r = useRecordActionCopy();
  const noteId = useId();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState('');
  const [reasons, setReasons] = useState<string[]>([]);
  const mode = deletion?.mode;
  if (mode === 'BLOCKED')
    return <span className="record-action-blocked">
      <button className="text-button" type="button" disabled aria-describedby={noteId}>{r.blocked}</button>
      <small id={noteId} className="admin-cell-note">{deletion!.reasons.filter((c) => c !== 'HAS_HISTORY').map(r.reason).join(' ') || r.reason('HAS_HISTORY')}</small>
    </span>;
  const label = mode === 'SOFT' ? r.soft : mode === 'HARD' ? r.hard : f.remove;
  const title = mode === 'SOFT' ? r.softTitle : mode === 'HARD' ? r.hardTitle : f.remove;
  const needsConfirm = deletion?.confirm === 'STOCK_ON_HAND';
  async function save() {
    setBusy(true); setError(''); setReasons([]);
    try {
      await apiRequest(path, { method, ...(needsConfirm ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmDiscontinue: true }) } : {}) });
      setOpen(false);
      onSaved(mode ? r.done[mode] : undefined);
    } catch (e) {
      setError(catalogError(e));
      const details = e instanceof ApiRequestError ? (e.details as { reasons?: unknown } | undefined) : undefined;
      if (Array.isArray(details?.reasons)) setReasons(details.reasons.filter((x): x is string => typeof x === 'string'));
    } finally { setBusy(false); }
  }
  return <>
    <button className="text-button" type="button" onClick={() => { setError(''); setReasons([]); setConfirmed(false); setOpen(true); }}>{label}</button>
    {open && <AdminDialog titleId="record-action-title" busy={busy} onClose={() => setOpen(false)}>
      <h2 id="record-action-title">{title}: {name}</h2>
      <p>{action === 'voidExpense' ? f.voidExpenseHint : mode === 'SOFT' ? r.softHint : mode === 'HARD' ? r.hardHint : f.removeHint}</p>
      {mode === 'SOFT' && deletion!.reasons.length > 0 && <ul className="field-hint">{deletion!.reasons.map((code) => <li key={code}>{r.reason(code)}</li>)}</ul>}
      {needsConfirm && <label className="product-checkbox"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> {r.stockConfirm}</label>}
      {error && <div role="alert" className="form-error"><Feedback text={error} />
        {reasons.length > 0 && <ul>{reasons.map((code) => <li key={code}>{r.reason(code)}</li>)}</ul>}</div>}
      <div className="admin-form-actions"><button className="secondary-button" disabled={busy} onClick={() => setOpen(false)}>{f.cancel}</button>
        <button className="danger-button" disabled={busy || (needsConfirm && !confirmed)} onClick={() => void save()}>{f.confirm} {label.toLowerCase()}</button></div>
    </AdminDialog>}
  </>;
}
