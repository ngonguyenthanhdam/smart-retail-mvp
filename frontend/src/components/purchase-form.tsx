'use client';
import { useFunctionalCopy } from '@/i18n/functional';
import { useFormatters } from '@/i18n/formatters';
import { Feedback } from '@/i18n/feedback';
import { useMessages } from '@/i18n/provider';
import { formatMoney, formatQuantity } from '@/lib/format';
import { useEffect, useState, type FormEvent } from 'react';
import { AdminDialog } from '@/components/admin-dialog';
import { useAuth } from '@/components/auth-provider';
import { catalogError, allOptions, saveRecord, type Product } from '@/lib/catalog';
import type { Location } from '@/lib/locations';
import { localDate, type PurchaseDetail } from '@/lib/operations';
import { PriceWarning, useLossConfirmation, usePriceReference } from './price-warning';
import { useFormDraft, useSessionState } from '@/lib/use-session-state';

type Line = {
  key: string;
  productId: string;
  purchaseQuantity: string;
  unitCost: string;
  lotNumber: string;
  expiryDate: string;
};
const newLine = (): Line => ({
  key: crypto.randomUUID(),
  productId: '',
  purchaseQuantity: '',
  unitCost: '',
  lotNumber: '',
  expiryDate: '',
});
export function PurchaseForm({
  record,
  onClose,
  onSaved,
}: {
  record?: PurchaseDetail;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { unitLabel } = useFormatters();
  const { vi, o, c, a } = usePageCopy();
  const { user } = useAuth();
  const admin = user?.role === 'ADMIN';
  const loss = useLossConfirmation();
  const { restoreForm, onChange: saveDraft, clear: clearDraft } = useFormDraft(`purchase:${record?.id ?? 'new'}`, ['orderedAt', 'note']);
  const [locationId, setLocationId, clearLocation] = useSessionState(`purchase-location:${record?.id ?? 'new'}`, record?.locationId ?? user?.locationId ?? '');
  const close = () => { clearDraft(); clearLines(); clearLocation(); onClose(); };
  const [products, setProducts] = useState<Product[] | null>(null);
  const [locations, setLocations] = useState<Location[]>([]);
  const [lines, setLines, clearLines] = useSessionState<Line[]>(`purchase-lines:${record?.id ?? 'new'}`, () =>
    record
      ? record.items.map((i) => ({
          key: i.id,
          productId: i.productId,
          purchaseQuantity: i.purchaseQuantity,
          unitCost: i.costPending ? '' : i.unitCost,
          lotNumber: i.lotNumber ?? '',
          expiryDate: i.expiryDate?.slice(0, 10) ?? '',
        }))
      : [newLine()],
  );
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    Promise.all([
      allOptions<Product>('/products?available=true', abort.signal),
      admin ? allOptions<Location>('/locations?status=active', abort.signal) : Promise.resolve([]),
    ])
      .then(([p, l]) => {
        if (!abort.signal.aborted) {
          setProducts(p);
          setLocations(l);
        }
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(catalogError(e));
      });
    return () => abort.abort();
  }, [admin, revision]);
  function update(key: string, field: keyof Line, value: string) {
    setLines((current) => current.map((line) => (line.key === key ? { ...line, [field]: value } : line)));
  }
  function selectProduct(key: string, productId: string) {
    const product = products?.find((p) => p.id === productId);
    setLines((current) => current.map((line) => line.key === key
      ? { ...line, productId, unitCost: product?.suggestedUnitCost ?? '' }
      : line));
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    const date = String(f.get('orderedAt'));
    try {
      const result = await loss.run((confirmLoss) => saveRecord(
        '/purchases',
        {
          locationId,
          confirmLoss,
          orderedAt:
            record && date === localDate(record.orderedAt)
              ? record.orderedAt
              : `${date}T00:00:00+07:00`,
          note: String(f.get('note') ?? ''),
          items: lines.map(({ productId, purchaseQuantity, unitCost, lotNumber, expiryDate }) => ({
            productId,
            purchaseQuantity,
            unitCost,
            lotNumber: lotNumber || null,
            expiryDate: expiryDate || null,
          })),
        },
        record?.id,
      ));
      if (result === undefined) { setBusy(false); return; }
      clearDraft(); clearLines(); clearLocation();
      onSaved();
    } catch (e) {
      setError(catalogError(e));
      setBusy(false);
    }
  }
  return (
    <AdminDialog titleId="purchase-form-title" busy={busy} onClose={close}>
      {loss.dialog}
      <div className="operation-dialog">
        <h2 id="purchase-form-title">{record ? o.editPurchase : o.newPurchase}</h2>
        {error && (
          <p className="form-error" role="alert">
            {<Feedback text={error} />}
          </p>
        )}
        {!products && (
          <p>
            {error ? (
              <button
                className="text-button"
                onClick={() => {
                  setError('');
                  setRevision(revision + 1);
                }}
              >
                {a.retry}
              </button>
            ) : (
              c.loading
            )}
          </p>
        )}
        {products?.length === 0 && <p>{o.noProducts}</p>}
        <form className="admin-form" onSubmit={submit} ref={restoreForm} onChange={saveDraft}>
          <fieldset className="admin-fieldset" disabled={busy || !products}>
            <div className="admin-form-grid">
              {admin ? (
                <div className="form-field">
                  <label htmlFor="purchase-location">{o.location}</label>
                  <select
                    id="purchase-location"
                    name="locationId"
                    required
                    disabled={!!record?.replenishmentRecommendationId}
                    value={locationId}
                    onChange={(e) => setLocationId(e.target.value)}
                  >
                    <option value="">{o.chooseLocation}</option>
                    {locations.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.code} · {l.name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <p>{user?.location?.name}</p>
              )}
              <div className="form-field">
                <label htmlFor="purchase-date">{o.orderedAt}</label>
                <input
                  id="purchase-date"
                  name="orderedAt"
                  required
                  type="date"
                  defaultValue={localDate(record?.orderedAt)}
                />
              </div>
              <div className="form-field admin-span-full">
                <label htmlFor="purchase-note">{o.note}</label>
                <textarea
                  id="purchase-note"
                  name="note"
                  maxLength={4000}
                  defaultValue={record?.note ?? ''}
                />
              </div>
            </div>
            <h3>{o.items}</h3>
            <div className="operation-lines">
              {lines.map((line, index) => {
                const product = products?.find((p) => p.id === line.productId);
                return (
                  <fieldset className="operation-line" key={line.key}>
                    <legend>
                      {o.items} {index + 1}
                    </legend>
                    <div className="admin-form-grid">
                      <div className="form-field admin-span-full">
                        <label htmlFor={`purchase-product-${index}`}>{c.product}</label>
                        <select
                          id={`purchase-product-${index}`}
                          required
                          disabled={!!record?.replenishmentRecommendationId}
                          value={line.productId}
                          onChange={(e) => selectProduct(line.key, e.target.value)}
                        >
                          <option value="">{c.choose}</option>
                          {products?.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.sku} · {p.name}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="form-field">
                        <label htmlFor={`purchase-quantity-${index}`}>
                          {o.purchaseQuantity} ({unitLabel(product?.purchaseUnit)})
                        </label>
                        <input
                          id={`purchase-quantity-${index}`}
                          type="number"
                          min="0.0001"
                          max="9999999999.9999"
                          step="0.0001"
                          required
                          value={line.purchaseQuantity}
                          onChange={(e) => update(line.key, 'purchaseQuantity', e.target.value)}
                        />
                      </div>
                      <div className="form-field">
                        <label htmlFor={`purchase-cost-${index}`}>{o.purchaseCost} (VND)</label>
                        <input
                          id={`purchase-cost-${index}`}
                          type="number"
                          min="0"
                          max="999999999999.99"
                          step="0.01"
                          required
                          value={line.unitCost}
                          onChange={(e) => update(line.key, 'unitCost', e.target.value)}
                        />
                      </div>
                      <div className="form-field">
                        <label htmlFor={`purchase-lot-${index}`}>{vi.inventory.lotNumber}</label>
                        <input
                          id={`purchase-lot-${index}`}
                          maxLength={100}
                          value={line.lotNumber}
                          onChange={(e) => update(line.key, 'lotNumber', e.target.value)}
                        />
                      </div>
                      <div className="form-field">
                        <label htmlFor={`purchase-expiry-${index}`}>
                          {vi.inventory.expiryDate}
                          {product?.trackExpiry ? ' *' : ''}
                        </label>
                        <input
                          id={`purchase-expiry-${index}`}
                          type="date"
                          value={line.expiryDate}
                          onChange={(e) => update(line.key, 'expiryDate', e.target.value)}
                        />
                      </div>
                    </div>
                    <PurchaseLinePrice product={product} locationId={locationId} cost={line.unitCost}
                      onUseReference={(value) => update(line.key, 'unitCost', value)} />
                    <p>
                      {o.baseQuantity}:{' '}
                      {formatQuantity(
                        (
                          Number(line.purchaseQuantity) * Number(product?.purchaseToBaseRatio ?? 0)
                        ).toFixed(4),
                      )}{' '}
                      {unitLabel(product?.baseUnit)} · {o.lineTotal}:{' '}
                      {formatMoney(
                        (Number(line.purchaseQuantity) * Number(line.unitCost)).toFixed(2),
                      )}
                    </p>
                    <button
                      type="button"
                      className="text-button"
                      disabled={!!record?.replenishmentRecommendationId || lines.length <= 1}
                      onClick={() => setLines(lines.filter((l) => l.key !== line.key))}
                    >
                      {o.remove}
                    </button>
                  </fieldset>
                );
              })}
            </div>
            <button
              type="button"
              className="secondary-button"
              disabled={!!record?.replenishmentRecommendationId || lines.length >= 100}
              onClick={() => setLines([...lines, newLine()])}
            >
              {o.addItem}
            </button>
            <p className="field-hint">{o.estimated}</p>
          </fieldset>
          <div className="admin-form-actions">
            <button type="button" className="secondary-button" disabled={busy} onClick={close}>
              {a.cancel}
            </button>
            <button className="primary-button" disabled={busy || !products?.length}>
              {busy ? a.saving : a.save}
            </button>
          </div>
        </form>
      </div>
    </AdminDialog>
  );
}

function PurchaseLinePrice({ product, locationId, cost, onUseReference }: {
  product?: Product; locationId: string; cost: string; onUseReference: (value: string) => void;
}) {
  const f = useFunctionalCopy();
  const reference = usePriceReference(product?.id ?? '', locationId);
  const { unitLabel } = useFormatters();
  return <>
    {reference?.suggestedUnitCost != null && <p className="field-hint">
      {f.referenceCost}: {formatMoney(reference.suggestedUnitCost)} / {unitLabel(product?.purchaseUnit)} · {reference.priceSource?.location?.name}.
      <button type="button" className="text-button" onClick={() => onUseReference(reference.suggestedUnitCost!)}>{f.useReference}</button>
    </p>}
    <PriceWarning selling={reference?.sellingPrice} cost={cost} ratio={product?.purchaseToBaseRatio ?? 0} unit={unitLabel(product?.baseUnit)} />
  </>;
}

function usePageCopy() {
  const { vi } = useMessages();
  const o = vi.operations;
  const c = vi.catalog;
  const a = vi.admin;
  return { vi, o, c, a };
}
