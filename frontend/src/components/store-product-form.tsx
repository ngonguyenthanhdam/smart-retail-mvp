'use client';
import { useFormatters } from '@/i18n/formatters';
import { newThresholdDefaults } from '@/lib/stock-thresholds';
import { Feedback } from '@/i18n/feedback';
import { useMessages } from '@/i18n/provider';

import { useEffect, useState, type FormEvent } from 'react';
import { AdminDialog } from '@/components/admin-dialog';
import { useAuth } from '@/components/auth-provider';
import { PriceWarning, useLossConfirmation, usePriceReference } from './price-warning';
import { useFormDraft, useSessionState } from '@/lib/use-session-state';
import {
  catalogError,
  allOptions,
  saveRecord,
  remainingStock,
  type RemainingStock,
  type Product,
  type StoreProduct,
} from '@/lib/catalog';

export function StoreProductForm({
  record,
  locationId,
  onClose,
  onSaved,
}: {
  record?: StoreProduct;
  locationId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { unitLabel } = useFormatters();
  const { c, a } = usePageCopy();
  const { user } = useAuth();
  const admin = user?.role === 'ADMIN';
  const loss = useLossConfirmation();
  const close = () => { clearDraft(); clearProduct(); onClose(); };
  const [products, setProducts] = useState<Product[] | null>(record ? [record.product] : null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<object | null>(null);
  const [stock, setStock] = useState<RemainingStock[]>([]);
  const [revision, setRevision] = useState(0);
  const [selectedProduct, setSelectedProduct, clearProduct] = useSessionState(`store-price-product:${locationId}:${record?.id ?? 'new'}`, record?.productId ?? '');
  const { restoreForm, onChange: saveDraft, clear: clearDraft, values: draftValues } = useFormDraft(`store-price:${locationId}:${record?.id ?? selectedProduct}`, ['sellingPrice', 'safetyStock', 'minStockLevel']);
  const reference = usePriceReference(selectedProduct, locationId);
  const product = products?.find((item) => item.id === selectedProduct);
  const productUnit = product?.baseUnit;
  const defaults = {
    sellingPrice: product?.defaultSellingPrice ?? '',
    ...newThresholdDefaults(product?.defaultMinStockLevel, product?.defaultSafetyStock),
  };
  useEffect(() => {
    if (record) return;
    const abort = new AbortController();
    allOptions<Product>('/products?available=true&status=active', abort.signal)
      .then((rows) => {
        if (!abort.signal.aborted) setProducts(rows);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(catalogError(e));
      });
    return () => abort.abort();
  }, [record, revision]);
  async function save(values: object) {
    setBusy(true);
    setError('');
    try {
      const result = await loss.run((confirmLoss) => saveRecord('/store-products', { ...values, ...(confirmLoss ? { confirmLoss: true } : {}) }, record?.id));
      if (result === undefined) { setBusy(false); return; }
      clearDraft(); clearProduct();
      onSaved();
    } catch (e) {
      setBusy(false);
      const remaining = remainingStock(e);
      if (remaining) { setPending(values); setStock(remaining); }
      else setError(catalogError(e));
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    const v = (key: string) => String(f.get(key) ?? '');
    const values = {
      ...(!record ? { locationId, productId: v('productId') } : {}),
      sellingPrice: v('sellingPrice'),
      safetyStock: v('safetyStock'),
      minStockLevel: v('minStockLevel'),
      ...(admin ? { isActive: v('isActive') === 'true' } : {}),
    };
    void save(values);
  }
  return (
    <AdminDialog titleId="store-product-title" busy={busy} onClose={close}>
      {loss.dialog}
      <h2 id="store-product-title">
        {pending ? c.deactivateStoreProduct : record ? c.editStoreProduct : c.addStoreProduct}
      </h2>
      {error && (
        <p role="alert" className="form-error">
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
      <form key={`${!!products}:${selectedProduct}`} className="admin-form" onSubmit={submit} ref={restoreForm} onChange={saveDraft}>
        <fieldset className="admin-fieldset" disabled={busy || !products} hidden={!!pending}>
          <p className="catalog-form-hint">{c.requiredFieldsHint}</p>
          <div className="admin-form-grid">
            <div className="form-field admin-span-full">
              <label htmlFor="store-product-select">{c.product}</label>
              <select
                id="store-product-select"
                name="productId"
                required
                disabled={!!record}
                defaultValue={selectedProduct}
                onChange={(event) => setSelectedProduct(event.target.value)}
              >
                <option value="">{c.choose}</option>
                {products?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.sku} · {p.name}
                  </option>
                ))}
              </select>
            </div>
            {(
              [
                ['sellingPrice', c.sellingPrice, '0.01'],
                ['safetyStock', c.safetyStock, '1'],
                ['minStockLevel', c.minStock, '1'],
              ] as const
            ).map(([field, label, step]) => (
              <div className="form-field" key={field}>
                <label htmlFor={`store-${field}`}>
                  {label} ({field === 'sellingPrice' ? 'VND' : unitLabel(productUnit)})
                </label>
                <input
                  key={`${field}-${selectedProduct}`}
                  id={`store-${field}`}
                  name={field}
                  type="number"
                  required
                  min={field === 'sellingPrice' ? '0.01' : '0'}
                  max={step === '0.01' ? '999999999999.99' : '999999999'}
                  // Legacy fractional thresholds stay editable as stored; new values are whole units.
                  step={step === '1' && record?.[field] && !Number.isInteger(Number(record[field])) ? 'any' : step}
                  defaultValue={record?.[field] ?? defaults[field]}
                />
              </div>
            ))}
            {admin && <div className="form-field">
              <label htmlFor="store-product-status">{a.status}</label>
              <select
                id="store-product-status"
                name="isActive"
                defaultValue={String(record ? !!record.isActive : true)}
              >
                <option value="true">{a.active}</option>
                <option value="false">{a.inactive}</option>
              </select>
            </div>}
          </div>
          <PriceWarning selling={draftValues.sellingPrice ?? record?.sellingPrice ?? defaults.sellingPrice}
            cost={reference?.baseCost ?? product?.defaultCost} unit={unitLabel(productUnit)} />
        </fieldset>
        {pending && <div role="alert"><p>{c.stockWarning}</p><ul>{stock.map((s) => <li key={s.locationId}>{s.locationName}: {s.quantity}</li>)}</ul></div>}
        <div className="admin-form-actions">
          <button
            type="button"
            className="secondary-button"
            disabled={busy}
            onClick={() => (pending ? setPending(null) : close())}
          >
            {pending ? a.back : a.cancel}
          </button>
          {pending ? (
            <button
              type="button"
              className="danger-button"
              disabled={busy}
              onClick={() => void save({ ...pending, confirmDiscontinue: true })}
            >
              {busy ? a.saving : a.deactivate}
            </button>
          ) : (
            <button className="primary-button" disabled={busy || !products?.length}>
              {busy ? a.saving : a.save}
            </button>
          )}
        </div>
      </form>
    </AdminDialog>
  );
}

function usePageCopy() {
  const { vi } = useMessages();
  const c = vi.catalog;
  const a = vi.admin;
  return { c, a };
}
