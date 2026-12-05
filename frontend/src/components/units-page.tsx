'use client';
import { useFunctionalCopy } from '@/i18n/functional';
import { RecordAction } from './record-action';
import { useSessionState } from '@/lib/use-session-state';
import { Feedback } from '@/i18n/feedback';
import { catalogError as message } from '@/lib/catalog';
import { useMessages, useScreen } from '@/i18n/provider';
import { FilterPanel } from './filter-panel';
import { useEffect, useState, type FormEvent } from 'react';
import { AdminDialog } from '@/components/admin-dialog';
import { CatalogNav } from '@/components/catalog-nav';
import { apiRequest } from '@/lib/api';
import { saveRecord, type Unit, type Page } from '@/lib/catalog';
import { Plus } from 'lucide-react';

function UnitForm({
  record,
  onClose,
  onSaved,
}: {
  record?: Unit;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t, c, a } = usePageCopy();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      await saveRecord(
        '/units',
        {
          code: String(form.get('code')).trim(),
          name: String(form.get('name')).trim(),
          symbol: String(form.get('symbol')).trim() || null,
          allowFraction: form.get('allowFraction') === 'on',
        },
        record?.id,
      );
      onSaved();
    } catch (e) {
      setError(message(e));
      setBusy(false);
    }
  }
  return (
    <AdminDialog titleId="unit-title" busy={busy} onClose={onClose}>
      <h2 id="unit-title">{record ? c.editUnit : c.addUnit}</h2>
      <form className="admin-form" onSubmit={submit}>
        <fieldset className="admin-fieldset" disabled={busy}>
          <p className="catalog-form-hint">{c.requiredFieldsHint}</p>
          <div className="admin-form-grid">
            <div className="form-field">
              <label htmlFor="unit-code">{c.code}</label>
              <input
                id="unit-code"
                name="code"
                required
                maxLength={30}
                defaultValue={record?.code}
                autoFocus
              />
            </div>
            <div className="form-field">
              <label htmlFor="unit-name">{c.name}</label>
              <input
                id="unit-name"
                name="name"
                required
                maxLength={100}
                defaultValue={record?.name}
              />
            </div>
            <div className="form-field">
              <label htmlFor="unit-symbol">
                {c.symbol} {a.optional}
              </label>
              <input
                id="unit-symbol"
                name="symbol"
                maxLength={20}
                defaultValue={record?.symbol ?? ''}
              />
            </div>
            <div className="form-field admin-span-full">
              <label className="inventory-checkbox">
                <input
                  type="checkbox"
                  name="allowFraction"
                  defaultChecked={record?.allowFraction ?? false}
                />
                {t.allowFractionalQuantitiesForExample05}
              </label>
              <p className="field-hint">{t.clearForCountUnitsSuchAsPieces}</p>
            </div>
          </div>
        </fieldset>
        {error && (
          <p className="form-error" role="alert">
            {<Feedback text={error} />}
          </p>
        )}
        <div className="admin-form-actions">
          <button type="button" className="secondary-button" disabled={busy} onClick={onClose}>
            {a.cancel}
          </button>
          <button className="primary-button" disabled={busy}>
            {busy ? a.saving : a.save}
          </button>
        </div>
      </form>
    </AdminDialog>
  );
}

export function UnitsPage() {
  const f = useFunctionalCopy();
  const { c, a } = usePageCopy();
  const [query, setQuery] = useSessionState('filters', { search: '', page: 1 });
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<Page<Unit> | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState<'' | 'saved' | 'deleted'>('');
  const [dialog, setDialog] = useState<Unit | 'new' | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    apiRequest<Page<Unit>>(
      `/units?${new URLSearchParams({ search: query.search, page: String(query.page) })}`,
      { signal: abort.signal },
    )
      .then((r) => {
        if (!abort.signal.aborted) setData(r);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(message(e));
      });
    return () => abort.abort();
  }, [query, revision]);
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
          <h1>{c.units}</h1>
        </div>
        <button
          type="button"
          className="primary-button"
          onClick={() => {
            setSuccess('');
            setDialog('new');
          }}
        >
          <Plus size={17} aria-hidden="true" />
          {c.addUnit}
        </button>
      </div>
      <CatalogNav />
      {success && (
        <p className="form-success admin-notice" role="status">
          {success === 'deleted' ? f.recordDeleted : c.saved}
        </p>
      )}
      {error && (
        <div role="alert" className="form-error admin-notice">
          {<Feedback text={error} />}{' '}
          <button className="text-button" onClick={reload}>
            {a.retry}
          </button>
        </div>
      )}
      <section className="admin-card" aria-label={c.units}>
        <FilterPanel>
          <form
            className="admin-filters"
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              setData(null);
              setError('');
              setQuery({ search: String(form.get('search')), page: 1 });
            }}
          >
            <div className="form-field admin-search">
              <label htmlFor="unit-search">{a.search}</label>
              <input
                id="unit-search"
                name="search"
                type="search"
                maxLength={150}
                placeholder={c.search}
               defaultValue={query.search} />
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
          <div className="admin-table-scroll" tabIndex={0} role="region" aria-label={c.units}>
            <table className="admin-table units-table">
              <thead>
                <tr>
                  <th scope="col" className="col-code">{c.code}</th>
                  <th scope="col">{c.name}</th>
                  <th scope="col">{c.symbol}</th>
                  <th scope="col" className="col-actions">{a.actions}</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((row) => (
                  <tr key={row.id}>
                    <td className="code-cell">{row.code}</td>
                    <th scope="row"><span className="cell-title">{row.name}</span></th>
                    <td>{row.symbol ?? a.noValue}</td>
                    <td className="actions-cell">
                      <div className="admin-row-actions">
                        <button
                          type="button"
                          className="text-button table-action is-edit"
                          aria-label={a.editRecord(row.name)}
                          onClick={() => {
                            setSuccess('');
                            setDialog(row);
                          }}
                        >
                          {a.edit}
                        </button>
                        {row.deletion && <RecordAction name={row.name} path={`/units/${row.id}`} method="DELETE" deletion={row.deletion} onSaved={() => { setSuccess('deleted'); setQuery({ ...query, page: 1 }); reload(); }} />}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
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
        <UnitForm
          record={dialog === 'new' ? undefined : dialog}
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
  const { vi } = useMessages();
  const t = useScreen('units_page');
  const c = vi.catalog;
  const a = vi.admin;
  return { t, c, a };
}
