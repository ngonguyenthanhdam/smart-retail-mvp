'use client';
import { useFunctionalCopy } from '@/i18n/functional';
import { RecordAction } from './record-action';
import { useFormatters } from '@/i18n/formatters';
import { useMessages } from '@/i18n/provider';
import { useState } from 'react';
import { OperationList } from '@/components/operation-list';
import { ExpenseForm } from '@/components/expense-form';
import { type Expense } from '@/lib/operations';

import { formatMoney } from '@/lib/format';

export function ExpensesPage() {
  const f = useFunctionalCopy();
  const { displayDate } = useFormatters();
  const { o, a } = usePageCopy();
  const [editing, setEditing] = useState<Expense | 'new' | null>(null);
  const [revision, setRevision] = useState(0);
  const [success, setSuccess] = useState<'' | 'saved' | 'expenseVoided'>('');
  function saved(message: 'saved' | 'expenseVoided') {
    setSuccess(message);
    setRevision((value) => value + 1);
  }
  return (
    <div className="page-content">
      {success && (
        <p className="form-success" role="status">
          {success === 'saved' ? o.saved : f[success]}
        </p>
      )}
      <OperationList<Expense>
        path="/expenses"
        title={o.expenses}
        revision={revision}
        defaultStatusLabel={f.activeExpenses}
        // Archiving was retired; archived history stays out of the active list (technical lookup only).
        statuses={['VOIDED']}
        createLabel={o.newExpense}
        onCreate={() => {
          setSuccess('');
          setEditing('new');
        }}
        columns={[o.expenseDate, o.location, o.expenseType, o.amount, o.description, a.actions]}
        row={(r) => {
          const name = `${o.expenseTypes[r.expenseType]} · ${displayDate(r.expenseDate)} · ${formatMoney(r.amount)}`;
          return <>
            <th scope="row" className="nowrap-cell">{displayDate(r.expenseDate)}</th>
            <td>{r.location?.name ?? o.company}</td>
            <td>{o.expenseTypes[r.expenseType]}</td>
            <td className="numeric-cell">{formatMoney(r.amount)}</td>
            <td className="operation-description">
              {r.description ? <span className="cell-lines" title={r.description}>{r.description}</span> : a.noValue}
            </td>
            <td>
              {r.voidedAt ? <span className="record-status is-inactive">{o.status.VOIDED}</span> : <div className="admin-row-actions">
                <button type="button" className="text-button table-action is-edit"
                  onClick={() => { setSuccess(''); setEditing(r); }}>
                  {a.edit}
                </button>
                <RecordAction name={name} path={`/expenses/${r.id}`}
                  method="DELETE" action="voidExpense" onSaved={() => saved('expenseVoided')} />
              </div>}
            </td>
          </>;
        }}
      />
      {editing && (
        <ExpenseForm
          record={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            saved('saved');
          }}
        />
      )}
    </div>
  );
}

function usePageCopy() {
  const { vi } = useMessages();
  const o = vi.operations;
  const a = vi.admin;
  return { o, a };
}
