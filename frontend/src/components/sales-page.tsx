'use client';
import { useFunctionalCopy } from '@/i18n/functional';
import { useSessionState } from '@/lib/use-session-state';
import { useFormatters } from '@/i18n/formatters';
import { Feedback } from '@/i18n/feedback';
import { useMessages, useScreen } from '@/i18n/provider';
import { catalogError } from '@/lib/catalog';
import { usePaymentCopy, useWalletCopy } from '@/i18n/payments';
import { useState } from 'react';
import { History, ShoppingBasket, CheckCircle2 } from 'lucide-react';
import { OperationList } from './operation-list';
import { SaleDetail } from './sale-detail';
import { WalletHistory } from './zalopay-checkout';
import { RecordTabs } from './record-reference';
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
  const walletCopy = useWalletCopy();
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
  const [view, setView] = useSessionState<'invoices' | 'wallet'>('sales-history-view', 'invoices');
  const history = !canSell || mode === 'history';
  async function open(sale: Sale) {
    if (busy) return;
    setNewReceipt(false);
    setBusy(true);
    setError('');
    try {
      setDetail(await apiRequest<Detail>('/sales/' + sale.id));
    } catch (e) {
      setError(catalogError(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="page-content sales-workspace">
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
      {historyOnly && <p className="field-hint">{f.salesRetention}</p>}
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
      {history && (
        <RecordTabs
          label={t.historyViews}
          idPrefix="sales-history"
          value={view}
          onChange={setView}
          tabs={[
            { key: 'invoices', label: o.invoicesTab },
            { key: 'wallet', label: walletCopy.history },
          ]}
        />
      )}
      {history && view === 'wallet' && (
        <div role="tabpanel" id="sales-history-panel-wallet" aria-labelledby="sales-history-tab-wallet">
          <WalletHistory hint={t.walletLedgerHint} />
        </div>
      )}
      {history && view === 'invoices' && (
        <div role="tabpanel" id="sales-history-panel-invoices" aria-labelledby="sales-history-tab-invoices">
          <OperationList<Sale>
            embedded
            hideHeading
            rowNumbers
            path="/sales"
            paymentFilter={pay}
            title={t.salesHistory}
            description={t.lookUpRecordedStoreInvoices}
            revision={revision}
            statuses={['COMPLETED', 'VOIDED']}
            columns={[o.saleCode, o.soldAt, o.location, o.total, a.status, a.actions]}
            row={(sale) => (
              <>
                <th scope="row" className="operation-number">
                  {sale.displayCode}
                  {sale.paymentMethod && (
                    <span className="admin-cell-note">
                      {sale.paymentMethod === 'ZALOPAY' ? 'ZaloPay Sandbox' : sale.paymentMethod === 'CASH' ? pay.cash : sale.paymentMethod}
                    </span>
                  )}
                </th>
                <td>{displayDate(sale.soldAt)}</td>
                <td>{sale.location?.name ?? a.noValue}</td>
                <td className="numeric-cell">{formatMoney(sale.totalAmount)}</td>
                <td>
                  <StatusBadge tone={operationTone(sale.status)}>{o.status[sale.status]}</StatusBadge>
                </td>
                <td>
                  <button className="text-button" aria-disabled={busy} onClick={() => void open(sale)}>
                    {o.view}
                  </button>
                </td>
              </>
            )}
          />
        </div>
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
