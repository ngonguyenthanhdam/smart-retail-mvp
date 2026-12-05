'use client';
import { Feedback } from '@/i18n/feedback';
import { DEFAULT_MIN_STOCK, DEFAULT_SAFETY_STOCK } from '@/lib/stock-thresholds';
import { useMessages } from '@/i18n/provider';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AdminDialog } from '@/components/admin-dialog';
import { ProductImage, productIllustrations } from '@/components/product-image';
import type { Location } from '@/lib/locations';
import { apiRequest } from '@/lib/api';
import { PriceWarning, useLossConfirmation } from './price-warning';
import { useFormDraft } from '@/lib/use-session-state';
import { useProductSimpleCopy } from '@/i18n/product-simple';
import {
  allOptions,
  catalogError,
  saveRecord,
  remainingStock,
  type RemainingStock,
  type Category,
  type Product,
  type Unit,
} from '@/lib/catalog';

export function ProductForm({
  id,
  onClose,
  onSaved,
}: {
  id?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { c, a } = usePageCopy();
  const s = useProductSimpleCopy();
  const loss = useLossConfirmation();
  const { restoreForm, onChange: saveDraft, clear: clearDraft, values: draftValues } = useFormDraft(`product:${id ?? 'new'}`, ['name', 'baseUnitId', 'defaultCost', 'defaultSellingPrice', 'defaultMinStockLevel', 'defaultSafetyStock']);
  const close = () => { clearDraft(); onClose(); };
  const [options, setOptions] = useState<{
    units: Unit[];
    record: Product | null;
    stores: Location[];
    categories: Category[];
  } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<object | null>(null);
  const [revision, setRevision] = useState(0);
  const [allStores, setAllStores] = useState(false);
  const [storeIds, setStoreIds] = useState<string[]>([]);
  const [assignmentChanged, setAssignmentChanged] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string>();
  const [imagePath, setImagePath] = useState('');
  const [imageKey, setImageKey] = useState('');
  const [stock, setStock] = useState<RemainingStock[]>([]);
  const feedbackRef = useRef<HTMLParagraphElement>(null);
  const confirmationRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (error) feedbackRef.current?.focus(); }, [error]);
  useEffect(() => { if (pending) confirmationRef.current?.focus(); }, [pending]);
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);
  useEffect(() => {
    const abort = new AbortController();
    Promise.all([
      allOptions<Unit>('/units', abort.signal),
      id ? apiRequest<Product>(`/products/${id}`, { signal: abort.signal }) : Promise.resolve(null),
      allOptions<Location>('/locations?type=STORE&status=active', abort.signal),
      apiRequest<{ items: Category[] }>('/products/category-options', { signal: abort.signal }),
    ])
      .then(([units, record, stores, categories]) => {
        if (!abort.signal.aborted) {
          setOptions({ units, record, stores, categories: categories.items ?? [] });
          setAllStores(record?.isGlobalAllStores ?? false);
          setStoreIds(record?.storeProducts?.filter((s) => s.isActive && stores.some((l) => l.id === s.locationId)).map((s) => s.locationId) ?? []);
          setImagePath(record?.imagePath ?? '');
          setImageKey(record?.imageKey ?? '');
        }
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(catalogError(e));
      });
    return () => abort.abort();
  }, [id, revision]);
  async function save(values: object) {
    setBusy(true);
    setError('');
    try {
      const result = await loss.run(async (confirmLoss) => {
      const confirmedValues = { ...values, ...(confirmLoss ? { confirmLoss: true } : {}) };
      if (file) {
        const form = new FormData();
        form.set('data', JSON.stringify(confirmedValues));
        form.set('image', file);
        return apiRequest(`/products${id ? `/${id}` : ''}`, { method: id ? 'PATCH' : 'POST', body: form }, 30000);
      } else return saveRecord('/products', confirmedValues, id);
      });
      if (result === undefined) { setBusy(false); return; }
      clearDraft();
      onSaved();
    } catch (e) {
      const remaining = remainingStock(e);
      if (remaining) { setPending(values); setStock(remaining); }
      else setError(catalogError(e));
      setBusy(false);
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    const v = (key: string) => String(f.get(key) ?? '').trim();
    const record = options?.record;
    const active = id ? v('isActive') === 'true' : true;
    // Simplified fields only. SKU, barcode, units/ratio, expiry and initial status are server-defined.
    const fields: Record<string, string | boolean> = {
      name: v('name'),
      ...(f.has('baseUnitId') ? { baseUnitId: v('baseUnitId') } : {}),
      // Optional: a new product without a choice stays uncategorized (field not sent).
      ...(id || v('categoryId') ? { categoryId: v('categoryId') } : {}),
      defaultCost: v('defaultCost'),
      ...(v('defaultSellingPrice') ? { defaultSellingPrice: v('defaultSellingPrice') } : {}),
      defaultMinStockLevel: v('defaultMinStockLevel'),
      defaultSafetyStock: v('defaultSafetyStock'),
      ...(id ? { isActive: active } : {}),
    };
    const same = (key: string, value: string | boolean) => {
      const before = (record as Record<string, unknown> | null | undefined)?.[key];
      if (typeof value === 'boolean') return !!before === value;
      return before != null && before !== '' && value !== '' && !Number.isNaN(Number(value)) && !Number.isNaN(Number(before))
        ? Number(before) === Number(value)
        : String(before ?? '') === value;
    };
    // Edit sends only what changed, so untouched legacy values are never resent or reinterpreted.
    const changed = id ? Object.fromEntries(Object.entries(fields).filter(([key, value]) => !same(key, value))) : fields;
    const values = {
      ...changed,
      // An empty choice clears the category (the API takes null, never an empty id).
      ...('categoryId' in changed ? { categoryId: changed.categoryId || null } : {}),
      ...(imagePath !== (record?.imagePath ?? '') ? { imagePath: imagePath || null } : {}),
      ...(imageKey !== (record?.imageKey ?? '') ? { imageKey: imageKey || null } : {}),
      ...((!id || assignmentChanged) && active ? {
        isGlobalAllStores: allStores,
        ...(!allStores ? { storeIds } : {}),
        ...(id ? { applyDefaultsToExisting: f.get('applyDefaults') === 'on' } : {}),
      } : {}),
    };
    if (id && !Object.keys(values).length && !file) { setError(s.noChanges); return; }
    void save(values);
  }
  const record = options?.record;
  const ready = options && options.units.length > 0;
  return (
    <AdminDialog titleId="product-title" busy={busy} onClose={close}>
      {loss.dialog}
      <h2 id="product-title" ref={confirmationRef} tabIndex={-1}>
        {pending ? c.reviewAssignments : id ? c.editProduct : c.addProduct}
      </h2>
      {error && (
        <p className="form-error" role="alert" ref={feedbackRef} tabIndex={-1}>
          {<Feedback text={error} />}
        </p>
      )}
      {!options && (
        <p className="admin-loading">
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
      {options && !ready && <p>{c.prerequisites}</p>}
      {options && (
        <form className="admin-form" onSubmit={submit} ref={restoreForm} onChange={saveDraft}>
          <fieldset className="admin-fieldset" disabled={busy || !ready} hidden={!!pending}>
            <p className="catalog-form-hint">{c.requiredFieldsHint}</p>
            <div className="admin-form-grid">
              <h3 className="catalog-form-section admin-span-full">{c.productInformation}</h3>
              <div className="form-field admin-span-full">
                <label htmlFor="product-name">{c.name}</label>
                <input
                  id="product-name"
                  name="name"
                  required
                  maxLength={200}
                  defaultValue={record?.name}
                  autoFocus
                />
              </div>
              <div className="form-field">
                <label htmlFor="product-baseUnitId">{s.unit}</label>
                <select id="product-baseUnitId" name="baseUnitId" required defaultValue={record?.baseUnitId ?? ''}
                  aria-describedby="product-unit-hint">
                  <option value="">{c.choose}</option>
                  {options.units.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.code} · {row.name}
                    </option>
                  ))}
                </select>
                <p className="field-hint" id="product-unit-hint">{id ? s.unitLocked : s.unitHint}</p>
              </div>
              <div className="form-field">
                <label htmlFor="product-categoryId">{s.category}</label>
                <select id="product-categoryId" name="categoryId" defaultValue={record?.categoryId ?? ''} aria-describedby="product-category-hint">
                  <option value="">{s.noCategory}</option>
                  {options.categories.filter((c) => !c.parentId).map((parent) => {
                    const children = options.categories.filter((c) => c.parentId === parent.id);
                    return children.length ? (
                      <optgroup key={parent.id} label={parent.name}>
                        <option value={parent.id}>{parent.name}</option>
                        {children.map((c) => <option key={c.id} value={c.id}>{parent.name} › {c.name}</option>)}
                      </optgroup>
                    ) : <option key={parent.id} value={parent.id}>{parent.name}</option>;
                  })}
                  {record?.categoryId && !options.categories.some((c) => c.id === record.categoryId) && <option value={record.categoryId}>{s.noCategory}</option>}
                </select>
                <p className="field-hint" id="product-category-hint">{s.categoryHint}</p>
              </div>
              <div className="form-field">
                <label htmlFor="product-cost">{c.cost} (VND)</label>
                <input
                  id="product-cost"
                  name="defaultCost"
                  type="number"
                  min="0"
                  max="999999999999.99"
                  step="0.01"
                  required
                  defaultValue={record?.defaultCost ?? '0'}
                />
              </div>
              <h3 className="catalog-form-section admin-span-full">{c.sellingAndStores}</h3>
              {([
                ['defaultSellingPrice', c.defaultSellingPrice, '0.01'],
                ['defaultMinStockLevel', c.defaultMinStock, '1'],
                ['defaultSafetyStock', c.defaultSafetyStock, '1'],
              ] as const).map(([field, label, step]) => (
                <div className="form-field" key={field}>
                  <label htmlFor={`product-${field}`}>{label}{field === 'defaultSellingPrice' ? ' (VND)' : ''}</label>
                  <input id={`product-${field}`} name={field} type="number"
                    step={step === '1' && record?.[field] && !Number.isInteger(Number(record[field])) ? 'any' : step}
                    min={field === 'defaultSellingPrice' ? '0.01' : '0'}
                    max={field === 'defaultSellingPrice' ? '999999999999.99' : '999999999'}
                    required={field !== 'defaultSellingPrice' || !id || (assignmentChanged && (allStores || storeIds.length > 0))}
                    defaultValue={record?.[field] ?? (field === 'defaultSellingPrice' ? '' : field === 'defaultMinStockLevel' ? DEFAULT_MIN_STOCK : DEFAULT_SAFETY_STOCK)} />
                </div>
              ))}
              <p className="field-hint admin-span-full">{c.defaultsHint}</p>
              <PriceWarning selling={draftValues.defaultSellingPrice ?? record?.defaultSellingPrice}
                cost={draftValues.defaultCost ?? record?.defaultCost} unit={options.units.find((u) => u.id === (draftValues.baseUnitId ?? record?.baseUnitId))?.symbol ?? ''} />
              <fieldset className="product-store-picker admin-span-full">
                <legend>{c.assignedStores}</legend>
                <label className="product-checkbox">
                  <input type="checkbox" checked={allStores} onChange={(e) => { setAllStores(e.target.checked); setAssignmentChanged(true); }} />
                  <strong>{c.allStores}</strong>
                </label>
                <p className="field-hint">{allStores ? c.allStoresHint : c.selectedStoresHint}</p>
                {!options.stores.length && <p>{c.noActiveStores}</p>}
                {!allStores && <div className="product-store-options">
                  {options.stores.map((store) => <label className="product-checkbox" key={store.id}>
                    <input type="checkbox" checked={storeIds.includes(store.id)} onChange={(e) => {
                      setStoreIds((ids) => e.target.checked ? [...ids, store.id] : ids.filter((value) => value !== store.id));
                      setAssignmentChanged(true);
                    }} />
                    <span>{store.name} <small>({store.code})</small></span>
                  </label>)}
                </div>}
                {!!id && <>
                  <label className="product-checkbox"><input type="checkbox" name="applyDefaults" onChange={() => setAssignmentChanged(true)} />{c.applyDefaults}</label>
                  <p className="field-hint">{c.applyDefaultsHint}</p>
                </>}
              </fieldset>
              <h3 className="catalog-form-section admin-span-full">{c.image}</h3>
              <div className="form-field admin-span-full product-image-field">
                <label htmlFor="product-image-upload">{c.image}</label>
                <label htmlFor="product-image-upload" className="product-image-picker">
                  <ProductImage name={record?.name || c.image} imagePath={imagePath} imageKey={imageKey} previewUrl={previewUrl} />
                </label>
                <input id="product-image-upload" type="file" accept="image/png,image/jpeg,image/webp" aria-describedby="product-image-hint"
                  onChange={(e) => {
                    const selected = e.target.files?.[0];
                    if (!selected) return;
                    if (!['image/png', 'image/jpeg', 'image/webp'].includes(selected.type) || selected.size > 5 * 1024 * 1024) {
                      setError(c.imageInvalid); e.target.value = ''; return;
                    }
                    setError(''); setFile(selected); setPreviewUrl(URL.createObjectURL(selected));
                  }} />
                <p className="field-hint" id="product-image-hint">{c.imageHint}</p>
                <label htmlFor="product-bundled-image">{c.existingImage}</label>
                <select id="product-bundled-image" value={imageKey} onChange={(e) => {
                  setImageKey(e.target.value); setImagePath(''); setFile(null); setPreviewUrl(undefined);
                  const input = document.getElementById('product-image-upload') as HTMLInputElement | null;
                  if (input) input.value = '';
                }}>
                  <option value="">{c.noImage}</option>
                  {(Object.keys(productIllustrations) as (keyof typeof productIllustrations)[]).map((key) =>
                    <option key={key} value={key}>{c.illustrations[key]}</option>)}
                </select>
                <details>
                  <summary>{c.imagePath}</summary>
                  <input aria-label={c.imagePath} value={imagePath.startsWith('/products/images/') ? '' : imagePath} maxLength={500}
                    placeholder="/assets/products/…" onChange={(e) => setImagePath(e.target.value)} />
                  <p className="field-hint">{c.imagePathHint}</p>
                </details>
                {(imagePath || imageKey || file) && <button type="button" className="text-button" onClick={() => {
                  setFile(null); setPreviewUrl(undefined); setImagePath(''); setImageKey('');
                  const input = document.getElementById('product-image-upload') as HTMLInputElement | null;
                  if (input) input.value = '';
                }}>{c.removeImage}</button>}
              </div>
              {record && <>
                <h3 className="catalog-form-section admin-span-full">{c.lifecycle}</h3>
                <div className="form-field">
                  <label htmlFor="product-status">{a.status}</label>
                  <select id="product-status" name="isActive" defaultValue={String(!!record.isActive)}>
                    <option value="true">{a.active}</option>
                    <option value="false">{a.inactive}</option>
                  </select>
                </div>
                <section className="admin-span-full field-hint" aria-label={s.legacy}>
                  <strong>{s.legacy}</strong>
                  <dl className="decision-values">
                    <div><dt>{s.sku}</dt><dd>{record.sku}</dd></div>
                    <div><dt>{s.barcode}</dt><dd>{record.barcode ?? s.none}</dd></div>
                    <div><dt>{s.conversion}</dt><dd>{s.perUnit(String(Number(record.purchaseToBaseRatio ?? 1)),
                      options.units.find((u) => u.id === record.purchaseUnitId)?.code ?? '—',
                      options.units.find((u) => u.id === record.baseUnitId)?.code ?? '—')}</dd></div>
                  </dl>
                  <p>{s.legacyHint}</p>
                </section>
              </>}
            </div>
          </fieldset>
          {pending && <div role="alert"><p>{c.stockWarning}</p><ul>{stock.map((s) => <li key={s.locationId}>{s.locationName}: {s.quantity}</li>)}</ul></div>}
          <div className="admin-form-actions">
            <button
              className="secondary-button"
              type="button"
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
                {busy ? a.saving : c.confirmDiscontinue}
              </button>
            ) : (
              <button className="primary-button" disabled={busy || !ready}>
                {busy ? a.saving : a.save}
              </button>
            )}
          </div>
        </form>
      )}
      {!options && (
        <button className="secondary-button" onClick={onClose}>
          {a.cancel}
        </button>
      )}
    </AdminDialog>
  );
}

function usePageCopy() {
  const { vi } = useMessages();
  const c = vi.catalog;
  const a = vi.admin;
  return { c, a };
}
