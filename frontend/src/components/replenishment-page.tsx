'use client';
import { useFunctionalCopy } from '@/i18n/functional';
import { useFormatters } from '@/i18n/formatters';
import { Feedback, type FeedbackText } from '@/i18n/feedback';
import { useMessages } from '@/i18n/provider';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  Check,
  ClipboardCheck,
  ClipboardList,
  FileCheck2,
  Pencil,
  RefreshCw,
  TriangleAlert,
  X,
} from 'lucide-react';
import { RecommendationOverview, RuleBasis } from './recommendation-overview';
import { useRefreshOnReturn } from '@/lib/use-refresh-on-return';
import { useReplenishmentRuleCopy } from '@/i18n/replenishment-rules';
import { ApiRequestError } from '@/lib/api';
import { DecisionSummary } from './decision-summary';
import { AdminDialog } from './admin-dialog';
import { DecisionList, useDecisionList } from './decision-list';
import { apiRequest } from '@/lib/api';
import { catalogError, saveRecord } from '@/lib/catalog';
import type { ForecastRun } from '@/lib/forecasts';
import { quantity, type Recommendation, type DecisionStatus } from '@/lib/decision';
import { isForecastValue } from '@/lib/forecast-format';
import { useSessionState } from '@/lib/use-session-state';
import { PriceWarning, useLossConfirmation } from './price-warning';
import { formatMoney } from '@/lib/format';

export function ReplenishmentPage() {
  const params = useSearchParams();
  return (
    <ReplenishmentContent
      key={params.toString()}
      location={params.get('locationId') ?? ''}
      search={params.get('search') ?? ''}
    />
  );
}
function ReplenishmentContent({ location, search }: { location: string; search: string }) {
  const { displayDate, formatTimestamp, unitLabel } = useFormatters();
  const { vi, c, p } = usePageCopy();
  const f = useFunctionalCopy();
  const k = useReplenishmentRuleCopy();
  const [view, setView] = useSessionState<'pending' | 'history'>('tab', 'pending');
  const loss = useLossConfirmation();
  const [cost, setCost] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [hide, setHide] = useState<{ ids?: string[]; all?: boolean; expectedCount?: number; count: number } | null>(null);
  const state = useDecisionList<Recommendation>('/replenishment', 'all', {
    locationId: location,
    search,
  }, view);
  // Re-read the list when the user returns to the page and lightly while it stays open.
  useRefreshOnReturn(state.reload, 60000);
  const [runs, setRuns] = useState<ForecastRun[]>([]);
  const [runId, setRunId] = useState('');
  const [detail, setDetail] = useState<Recommendation | null>(null);
  const [choice, setChoice] = useState<DecisionStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<FeedbackText>('');
  const [success, setSuccess] = useState('');
  const [purchaseConfirm, setPurchaseConfirm] = useState(false);
  const locationId = state.query.locationId;
  const adjustmentQuantity = isForecastValue(detail?.recommendedQuantity)
    ? String(Math.round(Number(detail?.recommendedQuantity)))
    : '';
  useEffect(() => {
    const abort = new AbortController();
    apiRequest<{ items: ForecastRun[] }>(
      `/forecasts/runs${locationId ? `?locationId=${locationId}` : ''}`,
      { signal: abort.signal },
    )
      .then((value) => {
        if (!abort.signal.aborted) {
          setRuns(
            value.items.filter(
              (r) => r.status === 'COMPLETED' && r.periodKind === 'CALENDAR_MONTH',
            ),
          );
          setRunId('');
        }
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(catalogError(e));
      });
    return () => abort.abort();
  }, [locationId, state.user?.locationId]);
  async function generate() {
    if (!runId || busy) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const r = await saveRecord<{ created: number; reused: number; skipped: number }>(
        '/replenishment/generate',
        { forecastRunId: runId, ...(locationId ? { locationId } : {}) },
      );
      setSuccess(c.generated(r.created, r.reused, r.skipped));
      state.refresh();
    } catch (e) {
      setError(catalogError(e));
    } finally {
      setBusy(false);
    }
  }
  async function open(id: string, decision: DecisionStatus | null = null) {
    setBusy(true);
    setError('');
    setSuccess('');
    setChoice(null);
    setPurchaseConfirm(false);
    try {
      const record = await apiRequest<Recommendation>(`/replenishment/${id}`);
      setDetail(record);
      setCost(record.suggestedUnitCost ?? '');
      setChoice(record.decisionStatus === 'PENDING' ? decision : null);
    } catch (e) {
      setError(catalogError(e));
    } finally {
      setBusy(false);
    }
  }
  async function decide(form: FormData) {
    if (!detail || !choice || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await loss.run((confirmLoss) => saveRecord<Recommendation>(`/replenishment/${detail.id}/decision`, {
          decision: choice,
          // The server re-checks stock/incoming; a stale quantity is refused instead of approved.
          ...(choice === 'ACCEPTED' ? { expectedQuantity: detail.recommendedQuantity } : {}),
          ...(choice !== 'REJECTED' ? { ...(cost !== '' ? { unitCost: cost } : {}), confirmLoss } : {}),
          reason: String(form.get('reason') ?? ''),
          ...(choice === 'ADJUSTED' ? { managerQuantity: String(form.get('quantity')) } : {}),
        }));
      if (!result) return;
      setDetail(result);
      setChoice(null);
      setSuccess(c.decided);
      state.refresh();
    } catch (e) {
      if (e instanceof ApiRequestError && (e.code === 'RECOMMENDATION_CHANGED' || e.code === 'RECOMMENDATION_SATISFIED')) {
        state.refresh();
        try {
          setDetail(await apiRequest<Recommendation>(`/replenishment/${detail.id}`));
        } catch {
          // The list refresh above still shows the current state.
        }
        setError([catalogError(e), k.changed]);
        return;
      }
      setError([catalogError(e), c.uncertainty]);
    } finally {
      setBusy(false);
    }
  }
  async function purchase(form: FormData) {
    if (!detail || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await loss.run((confirmLoss) => saveRecord(`/replenishment/${detail.id}/purchase`, {
        unitCost: String(form.get('cost')),
        confirmLoss,
      }));
      if (!result) return;
      setDetail(await apiRequest<Recommendation>(`/replenishment/${detail.id}`));
      setSuccess(c.purchaseSaved);
      setPurchaseConfirm(false);
      state.refresh();
    } catch (e) {
      setError([catalogError(e), c.uncertainty]);
    } finally {
      setBusy(false);
    }
  }
  async function hideHistory() {
    if (!hide || busy) return;
    setBusy(true); setError('');
    try {
      await saveRecord('/replenishment/history/hide', hide.all ? { all: true, expectedCount: hide.count } : { ids: hide.ids });
      setHide(null); setSelected([]); state.refresh();
      setSuccess(f.historyHidden);
    } catch (e) { setError(catalogError(e)); }
    finally { setBusy(false); }
  }
  async function previewAll() {
    setBusy(true); setError('');
    try {
      const result = await apiRequest<{ total: number }>('/replenishment?view=history&pageSize=1');
      setHide({ all: true, count: result.total });
    } catch (e) { setError(catalogError(e)); }
    finally { setBusy(false); }
  }
  return (
    <div className="page-content decision-page">
      {loss.dialog}
      <div className="page-heading">
        <div>
          <h1>{c.title}</h1>
        </div>
        <button
          type="button"
          className="secondary-button"
          disabled={busy}
          onClick={() => {
            state.refresh();
            if (detail) void open(detail.id);
          }}
        >
          <RefreshCw size={16} />
          {c.refresh}
        </button>
      </div>
      <div className="warning-banner" role="note">
        <TriangleAlert size={20} aria-hidden="true" />
        <div>
          <strong>{c.demo}</strong>
          <p>{c.demoNotice}</p>
        </div>
      </div>
      <p className="decision-flow">{f.flow}</p>
      <div className="record-tabs" role="tablist" aria-label={c.title}>
        {(['pending', 'history'] as const).map((tab) => <button key={tab} type="button" role="tab" aria-selected={view === tab}
          onClick={() => { setView(tab); setSelected([]); state.setData(null); state.setQuery({ ...state.query, status: 'all', page: 1 }); }}>
          {tab === 'pending' ? (f.pending) : (f.history)}
        </button>)}
      </div>
      {!detail && error && (
        <p className="form-error" role="alert">
          {<Feedback text={error} />}
        </p>
      )}
      {!detail && success && (
        <p className="form-success" role="status">
          {<Feedback text={success} />}
        </p>
      )}
      <DecisionSummary
        counts={state.data?.summary}
        items={[
          { key: 'pending', label: p.needReview, icon: ClipboardList, tone: 'amber' },
          { key: 'approved', label: p.approved, icon: ClipboardCheck, tone: 'green' },
          { key: 'linked', label: p.linked, icon: FileCheck2, tone: 'blue' },
          { key: 'rejected', label: p.rejected, icon: X, tone: 'neutral' },
        ]}
      />
      <section className="admin-card">
        <div className="admin-filters">
          <div className="form-field">
            <label htmlFor="recommendation-run">{c.forecast}</label>
            <select
              id="recommendation-run"
              disabled={busy}
              value={runId}
              onChange={(e) => setRunId(e.target.value)}
            >
              <option value="">{c.chooseForecast}</option>
              {runs.map((r) => (
                <option key={r.id} value={r.id}>
                  {formatTimestamp(r.startedAt)} · {r.horizonMonths} {p.month}
                </option>
              ))}
            </select>
          </div>
          <button className="primary-button" disabled={!runId || busy} onClick={generate}>
            <ClipboardList size={17} />
            {c.generate}
          </button>
        </div>
        {!runs.length && (
          <p className="decision-hint">
            {c.noForecast} <Link href="/forecasts">{vi.sections.forecasts.label}</Link>
          </p>
        )}
      </section>
      <DecisionList
        state={state}
        busy={busy}
        statuses={view === 'pending' ? ['PENDING'] : ['ACCEPTED', 'ADJUSTED', 'REJECTED']}
        card={(r) => (
          <article className="planning-card">
            {view === 'history' && <label><input type="checkbox" checked={selected.includes(r.id)} onChange={(e) => setSelected(e.target.checked ? [...selected, r.id] : selected.filter((id) => id !== r.id))} /> {f.select} {r.product.name}</label>}
            <RecommendationOverview record={r} />
            <RecommendationPrice record={r} />
            {r.decidedAt && <p className="field-hint">{f.processedAt}: {formatTimestamp(r.decidedAt)}</p>}
            <p className="planning-caption">
              {p.snapshot}. {f.incomingIncluded}
            </p>
            {r.purchaseOrder && (
              <p className="planning-linked">
                <FileCheck2 size={16} />
                {r.purchaseOrder.displayCode} ·{' '}
                {p.purchaseStatuses[r.purchaseOrder.status] ?? r.purchaseOrder.status}
              </p>
            )}
            <div className="planning-actions">
              {view === 'history' && <button className="danger-button" disabled={busy} onClick={() => setHide({ ids: [r.id], count: 1 })}>{f.hideHistory}</button>}
              {r.decisionStatus === 'PENDING' ? (
                <>
                  <button
                    className="primary-button"
                    disabled={busy}
                    onClick={() => void open(r.id, 'ACCEPTED')}
                  >
                    <Check size={16} />
                    {c.accept}
                  </button>
                  <button
                    className="secondary-button"
                    disabled={busy}
                    onClick={() => void open(r.id, 'ADJUSTED')}
                  >
                    <Pencil size={15} />
                    {c.adjust}
                  </button>
                  <button
                    className="text-button table-action is-danger planning-reject"
                    disabled={busy}
                    onClick={() => void open(r.id, 'REJECTED')}
                  >
                    <X size={15} />
                    {c.reject}
                  </button>
                </>
              ) : (
                <button
                  className="secondary-button"
                  disabled={busy}
                  onClick={() => void open(r.id)}
                >
                  {!r.purchaseOrder &&
                  ['ACCEPTED', 'ADJUSTED'].includes(r.decisionStatus) &&
                  Number(r.expectedPurchaseQuantity) > 0
                    ? c.purchase
                    : c.view}
                </button>
              )}
            </div>
          </article>
        )}
      />
      {view === 'history' && <div className="admin-form-actions">
        <label><input type="checkbox" checked={!!state.data?.items.length && state.data.items.every((r) => selected.includes(r.id))}
          onChange={(e) => setSelected(e.target.checked ? state.data?.items.map((r) => r.id) ?? [] : [])} /> {f.selectPage}</label>
        <button className="danger-button" disabled={!selected.length || busy} onClick={() => setHide({ ids: selected, count: selected.length })}>{f.hideSelected} ({selected.length})</button>
        <button className="danger-button" disabled={busy} onClick={() => void previewAll()}>{f.hideAll}</button>
      </div>}
      {hide && <AdminDialog titleId="hide-history-title" busy={busy} onClose={() => setHide(null)}>
        <h2 id="hide-history-title">{f.hideTitle}</h2>
        <p>{f.hidePrompt(hide.count)}</p>
        {error && <p role="alert" className="form-error"><Feedback text={error} /></p>}
        <div className="admin-form-actions"><button className="secondary-button" disabled={busy} onClick={() => setHide(null)}>{vi.admin.cancel}</button>
          <button className="danger-button" disabled={busy || hide.count === 0} onClick={() => void hideHistory()}>{f.confirm}</button></div>
      </AdminDialog>}
      {detail && (
        <AdminDialog titleId="recommendation-title" busy={busy} onClose={() => setDetail(null)}>
          <div className="operation-dialog decision-detail">
            <h2 id="recommendation-title">{c.detail}</h2>
            <RecommendationOverview record={detail} />
            <RuleBasis record={detail} />
            <RecommendationPrice record={detail} />
            <p className="page-description">
              {p.reviewHint} {c.snapshot}
            </p>
            <p className="planning-caption">{p.estimateHint}</p>
            <details className="planning-calculation">
              <summary>{p.details}</summary>
              <dl className="decision-values">
                {[
                  [
                    c.demand,
                    quantity(detail.demandQuantitySnapshot ?? detail.forecast.predictedQuantity),
                  ],
                  [c.current, quantity(detail.currentStockSnapshot)],
                  [c.incoming, quantity(detail.incomingStockSnapshot)],
                  [c.safety, quantity(detail.safetyStockSnapshot)],
                  [c.recommended, quantity(detail.recommendedQuantity)],
                  [c.unit, detail.product.baseUnit?.symbol ?? detail.product.baseUnit?.code],
                  [
                    c.approved,
                    quantity(
                      detail.decisionStatus === 'ADJUSTED'
                        ? detail.managerQuantity
                        : detail.decisionStatus === 'ACCEPTED'
                          ? detail.recommendedQuantity
                          : null,
                    ),
                  ],
                  [
                    c.purchaseUnit,
                    detail.product.purchaseUnit?.symbol ?? detail.product.purchaseUnit?.code,
                  ],
                  [c.ratio, quantity(detail.product.purchaseToBaseRatio)],
                  [c.expected, quantity(detail.expectedPurchaseQuantity)],
                  [c.represented, quantity(detail.expectedBaseQuantity)],
                  [c.model, detail.forecast.run.modelVersion],
                  [c.forecastDate, displayDate(detail.forecast.createdAt)],
                  [
                    c.period,
                    `${displayDate(detail.demandPeriodStart ?? detail.forecast.periodStart)} — ${displayDate(detail.demandPeriodEnd ?? detail.forecast.periodEnd)}`,
                  ],
                ].map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value ?? '—'}</dd>
                  </div>
                ))}
              </dl>
              <p className="page-description">{c.rounding}</p>
            </details>
            {error && (
              <p className="form-error" role="alert">
                {<Feedback text={error} />}
              </p>
            )}
            {success && (
              <p className="form-success" role="status">
                {<Feedback text={success} />}
              </p>
            )}
            {detail.decisionStatus === 'PENDING' && (
              <>
                <div className="admin-form-actions">
                  {(['ACCEPTED', 'ADJUSTED', 'REJECTED'] as const).map((value, i) => (
                    <button
                      key={value}
                      className={i === 2 ? 'danger-button' : 'secondary-button'}
                      disabled={busy}
                      aria-pressed={choice === value}
                      onClick={() => setChoice(value)}
                    >
                      {[c.accept, c.adjust, c.reject][i]}
                    </button>
                  ))}
                </div>
                {choice && (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void decide(new FormData(e.currentTarget));
                    }}
                  >
                    <p>{c.decisionPrompt}</p>
                    <p>
                      {c.recommended}:{' '}
                      <strong>
                        {adjustmentQuantity || '—'} {unitLabel(detail.product.baseUnit)}
                      </strong>
                    </p>
                    {choice === 'ADJUSTED' && (
                      <div className="form-field">
                        <label htmlFor="adjust-quantity">
                          {c.adjusted} ({unitLabel(detail.product.baseUnit)})
                        </label>
                        <input
                          id="adjust-quantity"
                          name="quantity"
                          type="number"
                          min="0"
                          step={detail.product.baseUnit?.allowFraction === false ? '1' : '0.0001'}
                          required
                          defaultValue={adjustmentQuantity}
                          disabled={busy}
                        />
                      </div>
                    )}
                    <div className="form-field">
                      {choice !== 'REJECTED' && <><label htmlFor="decision-cost">{f.costPerPurchaseUnit}</label>
                        <input id="decision-cost" type="number" min="0" step="0.01" value={cost} onChange={(e) => setCost(e.target.value)} disabled={busy} />
                        <p className="field-hint">{f.optionalCostHint}</p>
                        <PriceWarning selling={detail.sellingPrice} cost={cost} ratio={detail.product.purchaseToBaseRatio ?? 0} unit={unitLabel(detail.product.baseUnit)} />
                      </>}
                      <label htmlFor="decision-reason">
                        {choice === 'ADJUSTED' ? c.requiredReason : c.reason}
                      </label>
                      <textarea
                        id="decision-reason"
                        name="reason"
                        required={choice === 'ADJUSTED'}
                        maxLength={4000}
                        disabled={busy}
                      />
                    </div>
                    <button className="primary-button" disabled={busy}>
                      {c.save}
                    </button>
                  </form>
                )}
              </>
            )}
            {detail.purchaseOrder ? (
              <div className="decision-linked">
                <strong>{c.linked}</strong>
                <p className="operation-number">
                  {detail.purchaseOrder.displayCode} ·{' '}
                  {p.purchaseStatuses[detail.purchaseOrder.status] ?? detail.purchaseOrder.status}
                </p>
                <Link className="secondary-button" href={`/purchases?open=${detail.purchaseOrder.id}`}>
                  {c.openPurchases}
                </Link>
              </div>
            ) : (
              ['ACCEPTED', 'ADJUSTED'].includes(detail.decisionStatus) &&
              (Number(detail.expectedPurchaseQuantity) > 0 ? (
                <>
                  <p className="planning-purchase-preview">
                    {c.expected}:{' '}
                    <strong>
                      {quantity(detail.expectedPurchaseQuantity)}{' '}
                      {unitLabel(detail.product.purchaseUnit)}
                    </strong>{' '}
                    = {quantity(detail.expectedBaseQuantity)} {unitLabel(detail.product.baseUnit)}.{' '}
                    {c.rounding}
                  </p>
                  {!purchaseConfirm ? (
                    <button
                      className="primary-button"
                      disabled={busy}
                      onClick={() => setPurchaseConfirm(true)}
                    >
                      {c.purchase}
                    </button>
                  ) : (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void purchase(new FormData(e.currentTarget));
                      }}
                    >
                      <p>{c.purchasePrompt}</p>
                      <div className="form-field">
                        <label htmlFor="purchase-cost">{c.cost} (VND)</label>
                        <input
                          id="purchase-cost"
                          name="cost"
                          type="number"
                          min="0"
                          step="0.01"
                          required
                          value={cost}
                          onChange={(e) => setCost(e.target.value)}
                          disabled={busy}
                        />
                      </div>
                      <PriceWarning selling={detail.sellingPrice} cost={cost} ratio={detail.product.purchaseToBaseRatio ?? 0} unit={unitLabel(detail.product.baseUnit)} />
                      <p className="page-description">{c.costHint}</p>
                      <button className="primary-button" disabled={busy}>
                        {c.purchase}
                      </button>
                    </form>
                  )}
                </>
              ) : (
                <p>{c.zero}</p>
              ))
            )}
            <div className="admin-form-actions">
              <button className="secondary-button" disabled={busy} onClick={() => setDetail(null)}>
                {vi.catalog.close}
              </button>
            </div>
          </div>
        </AdminDialog>
      )}
    </div>
  );
}

function RecommendationPrice({ record }: { record: Recommendation }) {
  const f = useFunctionalCopy();
  const { unitLabel } = useFormatters();
  return <div className="field-hint">
    {record.source === 'STOCK_THRESHOLD' && <p>{f.stockThreshold}</p>}
    <p>{f.sellingPrice}: {formatMoney(record.sellingPrice)} / {unitLabel(record.product.baseUnit)}</p>
    <p>{f.referenceCost}: {record.suggestedUnitCost != null ? `${formatMoney(record.suggestedUnitCost)} / ${unitLabel(record.product.purchaseUnit)}` : (f.manualCost)} · {f.estimatedTotal}: {formatMoney(record.estimatedTotalCost)}</p>
    {record.priceSource && <p>{f.priceSource}: {record.priceSource.location?.name ?? '—'} · {record.priceSource.date.slice(0, 10)} {record.priceSource.scope === 'SYSTEM' ? (f.systemReference) : ''}</p>}
    {record.grossDifference != null && <p>{f.grossDifference}: {formatMoney(record.grossDifference)} / {unitLabel(record.product.baseUnit)}</p>}
    <PriceWarning selling={record.sellingPrice} cost={record.suggestedUnitCost} ratio={record.product.purchaseToBaseRatio ?? 0} unit={unitLabel(record.product.baseUnit)} />
  </div>;
}

function usePageCopy() {
  const { vi, decisionCopy: c, planningCopy: p } = useMessages();

  return { vi, c, p };
}
