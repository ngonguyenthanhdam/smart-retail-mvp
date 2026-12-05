'use client';
import { useFunctionalCopy } from '@/i18n/functional';
import { RecordAction } from './record-action';
import { useSessionState } from '@/lib/use-session-state';
import { ProductImage } from './product-image';
import { useFormatters } from '@/i18n/formatters';
import { Feedback } from '@/i18n/feedback';

import { useMessages, useScreen } from '@/i18n/provider';
import { FilterPanel } from './filter-panel';
import { useEffect, useState } from 'react';
import { CatalogNav } from '@/components/catalog-nav';
import { ProductForm } from '@/components/product-form';
import { useAuth } from '@/components/auth-provider';
import { apiRequest } from '@/lib/api';
import { catalogError, type Page, type Product } from '@/lib/catalog';

import { StoreProductsPage } from '@/components/store-products-page';
import { CatalogCard, CatalogViewToggle } from './catalog-cards';
import { Plus } from 'lucide-react';
import { formatMoney } from '@/lib/format';

export function ProductsPage() {
  const f = useFunctionalCopy();
  const { unitLabel } = useFormatters();
  const { statusCopy, t, c, a } = usePageCopy();
  const { user } = useAuth();
  const [view, setView] = useSessionState<'grid' | 'table'>('view', 'table');
  const [query, setQuery] = useSessionState('filters', { search: '', status: 'all', page: 1 });
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<Page<Product> | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState<'' | 'saved' | 'deleted'>('');
  const [dialog, setDialog] = useState<string | null>(null);
  useEffect(() => {
    if (user?.role !== 'ADMIN') return;
    const abort = new AbortController();
    const params = new URLSearchParams({ search: query.search, status: query.status, page: String(query.page) });
    apiRequest<Page<Product>>(`/products?${params}`, { signal: abort.signal })
      .then((records) => {
        if (!abort.signal.aborted) setData(records);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(catalogError(e));
      });
    return () => abort.abort();
  }, [query, revision, user?.role]);
  function reload() {
    setData(null);
    setError('');
    setRevision(revision + 1);
  }
  function deleteAction(row: Product) {
    return row.deletion && <RecordAction name={row.name} path={`/products/${row.id}`} deletion={row.deletion}
      method="DELETE" onSaved={() => { setSuccess('deleted'); setQuery({ ...query, page: 1 }); reload(); }} />;
  }
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / 20));
  if (user?.role !== 'ADMIN') return <StoreProductsPage />;
  return (
    <div className="page-content catalog-page">
      <div className="page-heading">
        <div>
          <h1>{c.products}</h1>
        </div>
        <button
          className="primary-button"
          onClick={() => {
            setSuccess('');
            setDialog('new');
          }}
        >
          <Plus size={17} aria-hidden="true" />
          {c.addProduct}
        </button>
      </div>
      <CatalogNav />
      {success && (
        <p className="form-success admin-notice" role="status">
          {success === 'deleted' ? f.recordDeleted : c.saved}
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
      <section className="admin-card" aria-label={c.products}>
        <FilterPanel>
          <form
            className="admin-filters"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              setData(null);
              setError('');
              setQuery({
                search: String(f.get('search')),
                status: String(f.get('status')),
                page: 1,
              });
            }}
          >
            <div className="form-field admin-search">
              <label htmlFor="products-search">{a.search}</label>
              <input
                id="products-search"
                name="search"
                type="search"
                maxLength={150}
                placeholder={c.productSearch}
               defaultValue={query.search} />
            </div>
            <div className="form-field">
              <label htmlFor="products-status">{a.status}</label>
              <select id="products-status" name="status" defaultValue={query.status} >
                <option value="all">{a.allStatuses}</option>
                <option value="active">{a.active}</option>
                <option value="inactive">{a.inactive}</option>
              </select>
            </div>
            <button className="secondary-button">{a.applyFilters}</button>
          </form>
        </FilterPanel>
        {!data && !error && (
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
        {!!data?.items.length && (
          <>
            <div className="catalog-results-heading">
              <p>
                <strong>{data.total}</strong> {t.productsInTheCatalog}
              </p>
              <CatalogViewToggle view={view} onChange={setView} />
            </div>
            {view === 'grid' ? (
              <div className="catalog-product-grid">
                {data.items.map((row) => (
                  <CatalogCard
                    key={row.id}
                    product={row}
                    extraAction={deleteAction(row)}
                    onEdit={() => {
                      setSuccess('');
                      setDialog(row.id);
                    }}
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
                  aria-label={c.products}
                >
                  <table className="admin-table responsive-table products-table">
                    <thead>
                      <tr>
                        <th scope="col">{c.product}</th>
                        <th scope="col">{c.baseUnit}</th>
                        <th scope="col" className="numeric-cell">{c.cost}</th>
                        <th scope="col">{a.status}</th>
                        <th scope="col">{a.actions}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.items.map((row) => (
                        <tr key={row.id}>
                          <th scope="row" data-label={c.product}>
                            <div className="product-cell"><ProductImage name={row.name} imagePath={row.imagePath} imageKey={row.imageKey} /><span className="cell-title">{row.name}</span></div>
                          </th>
                          <td data-label={c.baseUnit}>{unitLabel(row.baseUnit)}</td>
                          <td className="numeric-cell" data-label={c.cost}>
                            {row.defaultCost == null ? a.noValue : formatMoney(row.defaultCost)}
                          </td>
                          <td data-label={a.status}>
                            <span
                              className={`record-status ${row.isActive ? 'is-active' : 'is-inactive'}`}
                            >
                              {row.isActive ? a.active : a.inactive}
                            </span>
                          </td>
                          <td className="actions-cell" data-label={a.actions}>
                            <div className="admin-row-actions">
                              <button
                                type="button"
                                className="text-button table-action is-edit"
                                aria-label={a.editRecord(row.name)}
                                onClick={() => {
                                  setSuccess('');
                                  setDialog(row.id);
                                }}
                              >
                                {a.edit}
                              </button>
                              {deleteAction(row)}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </>
        )}
        {data && (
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
        <ProductForm
          id={dialog === 'new' ? undefined : dialog}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            setSuccess('saved');
            reload();
          }}
        />
      )}
    </div>
  );
}

function usePageCopy() {
  const { statusCopy, vi } = useMessages();
  const t = useScreen('products_page');
  const c = vi.catalog;
  const a = vi.admin;
  return { statusCopy, t, c, a };
}
