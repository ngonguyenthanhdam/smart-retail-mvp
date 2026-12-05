'use client';
import { useSessionState } from '@/lib/use-session-state';
import { ProductImage } from './product-image';
import { useFormatters } from '@/i18n/formatters';
import { Feedback } from '@/i18n/feedback';
import { useMessages, useScreen } from '@/i18n/provider';
import { catalogError } from '@/lib/catalog';

import { FilterPanel } from './filter-panel';
import { useEffect, useState } from 'react';
import { CatalogNav } from '@/components/catalog-nav';
import { StoreProductForm } from '@/components/store-product-form';
import { useAuth } from '@/components/auth-provider';
import { apiRequest } from '@/lib/api';
import { fetchStoreOptions } from '@/lib/users';
import type { Location } from '@/lib/locations';
import type { Page, StoreProduct } from '@/lib/catalog';

import { CatalogCard, CatalogViewToggle } from './catalog-cards';
import { RecordAction } from './record-action';
import { formatMoney } from '@/lib/format';
import { Plus } from 'lucide-react';

export function StoreProductsPage() {
  const { formatQuantityWithUnit } = useFormatters();
  const { statusCopy, t, c, a } = usePageCopy();
  const { user } = useAuth();
  const admin = user?.role === 'ADMIN';
  const canEdit = user?.role !== 'STAFF';
  const [view, setView] = useSessionState<'grid' | 'table'>('view', 'table');
  const [stores, setStores] = useState<Location[] | null>(null);
  const [store, setStore] = useSessionState('store', '');
  const locationId = admin ? store : (user?.locationId ?? '');
  const [query, setQuery] = useSessionState(`filters:${store}`, { search: '', status: 'all', page: 1 });
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<Page<StoreProduct> | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState(false);
  const [dialog, setDialog] = useState<StoreProduct | 'new' | null>(null);
  useEffect(() => {
    if (!admin) return;
    const abort = new AbortController();
    fetchStoreOptions(abort.signal)
      .then((rows) => {
        if (!abort.signal.aborted) {
          setStores(rows);
          setStore((current) => current || rows[0]?.id || '');
        }
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(catalogError(e));
      });
    return () => abort.abort();
  }, [admin, revision, setStore]);
  useEffect(() => {
    if (!locationId) return;
    const abort = new AbortController();
    apiRequest<Page<StoreProduct>>(
      `/store-products?${new URLSearchParams({ ...query, locationId, page: String(query.page) })}`,
      { signal: abort.signal },
    )
      .then((r) => {
        if (!abort.signal.aborted) setData(r);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(catalogError(e));
      });
    return () => abort.abort();
  }, [query, locationId, revision]);
  function reload() {
    setData(null);
    setError('');
    setRevision(revision + 1);
  }
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / 20));
  return (
    <div className="page-content">
      <div className="page-heading">
        <div>
          <h1>{admin ? c.storeProducts : c.products}</h1>
        </div>
        {admin && (
          <button
            type="button"
            className="primary-button"
            disabled={!locationId}
            onClick={() => {
              setSuccess(false);
              setDialog('new');
            }}
          >
            <Plus size={17} aria-hidden="true" />
            {c.addStoreProduct}
          </button>
        )}
      </div>
      <CatalogNav />
      {success && (
        <p className="form-success admin-notice" role="status">
          {c.saved}
        </p>
      )}
      {error && (
        <div className="form-error admin-notice" role="alert">
          {<Feedback text={error} />}{' '}
          <button className="text-button" onClick={reload}>
            {a.retry}
          </button>
        </div>
      )}
      <section className="admin-card" aria-label={c.storeProducts}>
        <FilterPanel>
          <form
            key={store}
            className="admin-filters"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              setData(null);
              setError('');
              setQuery({
                search: String(f.get('search')),
                status: String(f.get('status') ?? 'active'),
                page: 1,
              });
            }}
          >
            {admin ? (
              <div className="form-field">
                <label htmlFor="configuration-store">{c.store}</label>
                <select
                  id="configuration-store"
                  value={store}
                  onChange={(e) => {
                    setStore(e.target.value);
                    setData(null);
                    setError('');
                    setSuccess(false);
                  }}
                >
                  <option value="">{c.selectStore}</option>
                  {stores?.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.name}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <p>{user?.location?.name}</p>
            )}
            <div className="form-field admin-search">
              <label htmlFor="store-product-search">{a.search}</label>
              <input
                id="store-product-search"
                name="search"
                type="search"
                maxLength={150}
                placeholder={c.productSearch}
               defaultValue={query.search} />
            </div>
            {canEdit && (
              <div className="form-field">
                <label htmlFor="store-product-filter">{a.status}</label>
                <select id="store-product-filter" name="status" defaultValue={query.status} >
                  <option value="all">{a.allStatuses}</option>
                  <option value="active">{a.active}</option>
                  <option value="inactive">{a.inactive}</option>
                </select>
              </div>
            )}
            <button className="secondary-button">{a.applyFilters}</button>
          </form>
        </FilterPanel>
        {admin && stores?.length === 0 && (
          <div className="empty-state">
            <p>{c.noStores}</p>
          </div>
        )}
        {!data && !error && (locationId || (admin && !stores)) && (
          <p className="admin-loading" role="status">
            {c.loading}
          </p>
        )}
        {data?.items.length === 0 && (
          <div className="empty-state">
            <h2>{c.empty}</h2>
            <p>{c.emptyHint}</p>
          </div>
        )}
        {locationId && !!data?.items.length && (
          <>
            <div className="catalog-results-heading">
              <p>
                <strong>{data.total}</strong> {t.productsAtThisStore}
              </p>
              <CatalogViewToggle view={view} onChange={setView} />
            </div>
            {view === 'grid' ? (
              <div className="catalog-product-grid">
                {data.items.map((row) => (
                  <CatalogCard
                    key={row.id}
                    product={row.product}
                    sellingPrice={row.sellingPrice}
                    isActive={row.isActive && row.product.isActive}
                    onEdit={
                      canEdit
                        ? () => {
                            setSuccess(false);
                            setDialog(row);
                          }
                        : undefined
                    }
                  />
                ))}
              </div>
            ) : (
              <>
                <p className="table-scroll-hint">{statusCopy.tableHint}</p>
                <div
                  className="admin-table-scroll"
                  tabIndex={0}
                  role="region"
                  aria-label={c.storeProducts}
                >
                  <table className="admin-table responsive-table store-products-table">
                    <thead>
                      <tr>
                        <th scope="col">{c.product}</th>
                        <th scope="col" className="numeric-cell">{c.sellingPrice}</th>
                        <th scope="col" className="numeric-cell">{c.safetyStock}</th>
                        <th scope="col" className="numeric-cell">{c.minStock}</th>
                        {canEdit && <th scope="col" className="numeric-cell">{c.cost}</th>}
                        <th scope="col">{a.status}</th>
                        {canEdit && <th scope="col">{a.actions}</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {data.items.map((row) => (
                        <tr key={row.id}>
                          <th scope="row" data-label={c.product}>
                            <div className="product-cell"><ProductImage name={row.product.name} imagePath={row.product.imagePath} imageKey={row.product.imageKey} /><span className="cell-title">{row.product.name}</span></div>
                          </th>
                          <td className="numeric-cell" data-label={c.sellingPrice}>{formatMoney(row.sellingPrice)}</td>
                          <td className="numeric-cell" data-label={c.safetyStock}>
                            {formatQuantityWithUnit(row.safetyStock, row.product.baseUnit)}
                          </td>
                          <td className="numeric-cell" data-label={c.minStock}>
                            {formatQuantityWithUnit(row.minStockLevel, row.product.baseUnit)}
                          </td>
                          {canEdit && (
                            <td className="numeric-cell" data-label={c.cost}>
                              {row.product.defaultCost == null
                                ? a.noValue
                                : formatMoney(row.product.defaultCost)}
                            </td>
                          )}
                          <td data-label={a.status}>
                            <span
                              className={`record-status ${row.isActive && row.product.isActive ? 'is-active' : 'is-inactive'}`}
                            >
                              {!row.product.isActive
                                ? c.productInactive
                                : row.isActive
                                  ? a.active
                                  : a.inactive}
                            </span>
                          </td>
                          {canEdit && (
                            <td className="actions-cell" data-label={a.actions}>
                              <div className="admin-row-actions">
                                <button
                                  type="button"
                                  className="text-button table-action is-edit"
                                  aria-label={a.editRecord(row.product.name)}
                                  onClick={() => {
                                    setSuccess(false);
                                    setDialog(row);
                                  }}
                                >
                                  {a.edit}
                                </button>
                                {row.deletion && <RecordAction name={`${row.product.name} · ${row.location.name}`}
                                  path={`/store-products/${row.id}`} method="DELETE" deletion={row.deletion}
                                  // Already discontinued: discontinuing again cannot help, so say why it is kept.
                                  blockedReasons={row.deletion.mode === 'BLOCKED' && row.deletion.reasons.includes('DISCONTINUE_INSTEAD') && !row.isActive ? ['DISCONTINUED_KEPT'] : undefined}
                                  onSaved={() => { setSuccess(true); reload(); }} />}
                              </div>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </>
        )}
        {locationId && data && (
          <div className="admin-pagination">
            <p>{a.pagination(data.page, pages, data.total)}</p>
            <div>
              <button
                className="secondary-button"
                disabled={query.page <= 1}
                onClick={() => {
                  setData(null);
                  setQuery({ ...query, page: query.page - 1 });
                }}
              >
                {a.previous}
              </button>
              <button
                className="secondary-button"
                disabled={query.page >= pages}
                onClick={() => {
                  setData(null);
                  setQuery({ ...query, page: query.page + 1 });
                }}
              >
                {a.next}
              </button>
            </div>
          </div>
        )}
      </section>
      {dialog && (
        <StoreProductForm
          locationId={locationId}
          record={dialog === 'new' ? undefined : dialog}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            setSuccess(true);
            reload();
          }}
        />
      )}
    </div>
  );
}

function usePageCopy() {
  const { statusCopy, vi } = useMessages();
  const t = useScreen('store_products_page');
  const c = vi.catalog;
  const a = vi.admin;
  return { statusCopy, t, c, a };
}
