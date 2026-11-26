'use client';
import { useFunctionalCopy } from '@/i18n/functional';
import { Feedback } from '@/i18n/feedback';
import { useState } from 'react';
import { apiRequest } from '@/lib/api';
import { catalogError } from '@/lib/catalog';
import { AdminDialog } from './admin-dialog';

export function RecordAction({ name, path, method, action = 'delete', onSaved }: {
  name: string; path: string; method: 'POST' | 'DELETE'; action?: 'archive' | 'delete' | 'voidExpense'; onSaved: () => void;
}) {
  const f = useFunctionalCopy();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const label = action === 'archive' ? f.archive : f.remove;
  async function save() {
    setBusy(true); setError('');
    try { await apiRequest(path, { method }); setOpen(false); onSaved(); }
    catch (e) { setError(catalogError(e)); }
    finally { setBusy(false); }
  }
  return <>
    <button className="text-button" type="button" onClick={() => { setError(''); setOpen(true); }}>{label}</button>
    {open && <AdminDialog titleId="record-action-title" busy={busy} onClose={() => setOpen(false)}>
      <h2 id="record-action-title">{label}: {name}</h2>
      <p>{action === 'archive' ? f.archiveHint : action === 'voidExpense' ? f.voidExpenseHint : f.removeHint}</p>
      {error && <p role="alert" className="form-error"><Feedback text={error} /></p>}
      <div className="admin-form-actions"><button className="secondary-button" disabled={busy} onClick={() => setOpen(false)}>{f.cancel}</button>
        <button className="danger-button" disabled={busy} onClick={() => void save()}>{f.confirm} {label.toLowerCase()}</button></div>
    </AdminDialog>}
  </>;
}
