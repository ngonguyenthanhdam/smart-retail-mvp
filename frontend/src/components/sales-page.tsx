'use client';
import { useFunctionalCopy } from '@/i18n/functional';
import { useSessionState } from '@/lib/use-session-state';
import { useFormatters } from '@/i18n/formatters';
import { Feedback } from '@/i18n/feedback';
import { useMessages, useScreen } from '@/i18n/provider';
import { catalogError } from '@/lib/catalog';
import { usePaymentCopy } from '@/i18n/payments';
import type { Payment } from './momo-checkout';
import { useEffect, useState } from 'react';
import { History, ShoppingBasket, CheckCircle2 } from 'lucide-react';
import { OperationList } from './operation-list';
import { SaleDetail } from './sale-detail';
import { SaleForm } from './sale-form';
import { useAuth } from './auth-provider';
import Link from 'next/link';
import { apiRequest } from '@/lib/api';
import { type Sale, type SaleDetail as Detail } from '@/lib/operations';
import { formatMoney } from '@/lib/format';

import { StatusBadge } from './status-value';
import { operationTone } from '@/lib/presentation-status';

export function SalesPage({ historyOnly = false }: { historyOnly?: boolean }) {
  const { displayDate } = useFormatters();
  const f = useFunctionalCopy();
  const pay = usePaymentCopy();
  const { t, o, a } = usePageCopy();
  const { user } = useAuth();
  const canSell = user?.role === 'STAFF' && !historyOnly;
  const [mode, setMode] = useSessionState<'pos' | 'history'>('tab', historyOnly ? 'history' : 'pos');
  const [revision, setRevision] = useState(0);
  const [success, setSuccess] = useState(false);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [newReceipt, setNewReceipt] = useState(false);
  const [reviews, setReviews] = useState<Payment[]>([]);
  const history = !canSell || mode === 'history';
  useEffect(() => {
    if (!history || !user) return;
    const abort = new AbortController();
    async function refresh() {
      try {
        const rows = await apiRequest<Payment[]>('/payments/momo/review', { signal: abort.signal });
        if (!abort.signal.aborted && Array.isArray(rows)) setReviews(rows);
      } catch { /* Invoice history is independently available. */ }
    }
    void refresh();
    const timer = setInterval(() => void refresh(), 30000);
    return () => { abort.abort(); clearInterval(timer); };
  }, [history, user, revision]);
  async function open(sale: Sale) {
    setNewReceipt(false);
    setBusy(true);
    setError('');
    try {
      setDetail(await apiRequest<Detail>((sale.sandboxDemo ? '/payments/momo/receipts/' : '/sales/') + sale.id));
    } catch (e) {
      setError(catalogError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="page-content sales-workspace">
      {historyOnly && <p className="field-hint">{f.salesRetention}</p>}
      <div className="page-heading">
        <div>
          <p className="eyebrow">{t.storeTransactions}</p>
          <h1>{canSell ? t.sales : t.salesHistory}</h1>
          <p className="page-description">
            {history ? t.lookUpRecordedStoreInvoices : t.selectProductsReviewTheCartAndComplete}
          </p>
        </div>
        {canSell && <div className="segmented-control" aria-label={t.salesMode}>
          <button
            aria-pressed={mode === 'pos'}
            onClick={() => {
              setMode('pos');
              setError('');
            }}
          >
            <ShoppingBasket size={17} /> {t.pointOfSale}
          </button>
          <button
            aria-pressed={mode === 'history'}
            onClick={() => {
              setMode('history');
              setError('');
            }}
          >
            <History size={17} /> {t.salesHistory}
          </button>
        </div>}
        {historyOnly && user?.role === 'STAFF' && <Link className="primary-button" href="/sales">{t.backToSales}</Link>}
      </div>
      {error && (
        <p className="form-error" role="alert">
          {<Feedback text={error} />}
        </p>
      )}
      {success && (
        <p className="form-success sale-success" role="status">
          <CheckCircle2 size={18} />
          {o.saleSaved}
          <button className="text-button" onClick={() => setSuccess(false)}>
            {t.close}
          </button>
        </p>
      )}
      {canSell && <div hidden={mode !== 'pos'}>
        <SaleForm
          key={[user?.id, user?.locationId, revision].join('-')}
          onClose={() => setMode('history')}
          onSaved={(sale) => {
            setNewReceipt(true);
            setDetail(sale);
            setSuccess(true);
            setRevision((value) => value + 1);
          }}
        />
      </div>}
      {history && reviews.length > 0 && <section className="admin-card">
        <h2>{pay.reviewList}</h2>
        {reviews.map(row => <p key={row.id}>{row.location.name} · {row.id} · {formatMoney(row.amount)}
          {row.transId && <> · {pay.transaction} {row.transId}</>} · {row.paidAt ? pay.received : pay.statuses.REVIEW_REQUIRED}</p>)}
      </section>}
      {(!canSell || mode === 'history') && (
        <OperationList<Sale>
          embedded
          path="/sales"
          paymentFilter={pay}
          title={t.salesHistory}
          description={t.lookUpRecordedStoreInvoices}
          revision={revision}
          createLabel={o.newSale}
          onCreate={canSell ? () => setMode('pos') : undefined}
          statuses={['COMPLETED', 'VOIDED']}
          columns={[o.invoiceNumber, o.location, o.soldAt, a.status, pay.method, pay.paymentStatus, pay.transaction, o.total, a.actions]}
          row={(sale) => (
            <>
              <th scope="row" className="operation-number">
                {sale.invoiceNumber}
              </th>
              <td>{sale.location?.name ?? a.noValue}</td>
              <td>{displayDate(sale.soldAt)}</td>
              <td>
                <StatusBadge tone={operationTone(sale.status)}>{o.status[sale.status]}</StatusBadge>
              </td>
              <td>{sale.sandboxDemo ? 'MoMo QR (Sandbox)' : sale.paymentMethod === 'MOMO' ? 'MoMo QR' : sale.paymentMethod === 'CASH' ? pay.cash : pay.unknown}</td>
              <td>{sale.paymentMethod && sale.status === 'COMPLETED' ? pay.paid : pay.unknown}</td>
              <td>{sale.momoPayment?.transId ?? '—'}</td>
              <td className="numeric-cell">{formatMoney(sale.totalAmount)}</td>
              <td>
                <button className="text-button" disabled={busy} onClick={() => void open(sale)}>
                  {o.view}
                </button>
              </td>
            </>
          )}
        />
      )}
      {detail && <SaleDetail record={detail} newTransaction={newReceipt} onClose={() => { setDetail(null); if (newReceipt) { setMode('pos'); setSuccess(false); } }} />}
    </div>
  );
}

function usePageCopy() {
  const { vi } = useMessages();
  const t = useScreen('sales_page');
  const o = vi.operations;
  const a = vi.admin;
  return { t, o, a };
}
