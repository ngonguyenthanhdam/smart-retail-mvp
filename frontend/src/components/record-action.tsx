'use client';
import { useFunctionalCopy } from '@/i18n/functional';
import { Feedback } from '@/i18n/feedback';
import { useRecordActionCopy } from '@/i18n/record-actions';
import { useState } from 'react';
import { ApiRequestError, apiRequest } from '@/lib/api';
import { catalogError } from '@/lib/catalog';
import { AdminDialog } from './admin-dialog';

export type DeletionCapability = { mode: 'HARD' | 'SOFT' | 'BLOCKED'; reasons: string[]; confirm?: 'STOCK_ON_HAND' };

/**
 * Delete action. The server decides the mode (permanent, keep-history or blocked) and re-checks
 * it under a lock on submit; this control only explains it. The button is always "Delete" so
 * every table looks the same. A record the server already reported as blocked never sends a
 * request: pressing the button only shows the short reason.
 */
export function RecordAction({ name, path, method, action = 'delete', deletion, blockedReasons, onSaved }: {
  name: string; path: string; method: 'POST' | 'DELETE'; action?: 'delete' | 'voidExpense';
  deletion?: DeletionCapability;
  /** Optional reason codes that replace the server's when the page knows a more precise cause. */
  blockedReasons?: string[];
  onSaved: (message?: string) => void;
}) {
  const f = useFunctionalCopy();
  const r = useRecordActionCopy();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState('');
  const [reasons, setReasons] = useState<string[]>([]);
  const mode = deletion?.mode;
  const blocked = mode === 'BLOCKED';
  const needsConfirm = deletion?.confirm === 'STOCK_ON_HAND';
  const titleId = `record-action-title`;
  async function save() {
    if (blocked || busy) return;
    setBusy(true); setError(''); setReasons([]);
    try {
      await apiRequest(path, { method, ...(needsConfirm ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmDiscontinue: true }) } : {}) });
      setOpen(false);
      onSaved(mode ? r.done[mode] : undefined);
    } catch (e) {
      const details = e instanceof ApiRequestError ? (e.details as { reasons?: unknown } | undefined) : undefined;
      const codes = Array.isArray(details?.reasons) ? details.reasons.filter((x): x is string => typeof x === 'string') : [];
      // Keep codes, not text, so the message follows a later VI/EN switch.
      if (codes.length) setReasons(codes);
      else setError(catalogError(e));
    } finally { setBusy(false); }
  }
  const hint = action === 'voidExpense' ? f.voidExpenseHint : mode === 'SOFT' ? r.softHint : mode === 'HARD' ? r.hardHint : f.removeHint;
  return <>
    <button className="text-button table-action is-danger" type="button"
      onClick={() => { setError(''); setReasons([]); setConfirmed(false); setOpen(true); }}>{r.action}</button>
    {open && <AdminDialog titleId={titleId} busy={busy} onClose={() => setOpen(false)}>
      <h2 id={titleId}>{blocked ? r.blockedTitle : r.deleteTitle}: {name}</h2>
      {blocked ? (
        <ul className="record-action-reasons" role="alert">
          {r.blockers(blockedReasons ?? deletion!.reasons).map((text) => <li key={text}>{text}</li>)}
        </ul>
      ) : (
        <p className="admin-dialog-description">{hint}</p>
      )}
      {!blocked && needsConfirm && <label className="product-checkbox"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> {r.stockConfirm}</label>}
      {(error || reasons.length > 0) && <div role="alert" className="form-error">
        {reasons.length > 0
          ? (r.blockers(reasons).length === 1 ? r.blockers(reasons)[0] : <ul>{r.blockers(reasons).map((text) => <li key={text}>{text}</li>)}</ul>)
          : <Feedback text={error} />}
      </div>}
      <div className="admin-form-actions">
        {blocked ? (
          <button type="button" className="secondary-button" autoFocus onClick={() => setOpen(false)}>{r.close}</button>
        ) : <>
          <button type="button" className="secondary-button" disabled={busy} onClick={() => setOpen(false)}>{f.cancel}</button>
          <button type="button" className="danger-button" disabled={busy || reasons.length > 0 || (needsConfirm && !confirmed)}
            onClick={() => void save()}>{f.confirm} {r.action.toLowerCase()}</button>
        </>}
      </div>
    </AdminDialog>}
  </>;
}
