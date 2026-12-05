'use client';
import { useSessionState } from '@/lib/use-session-state';
import { Feedback } from '@/i18n/feedback';
import { useMessages } from '@/i18n/provider';
import type { vi } from '@/i18n/vi';
import { FilterPanel } from './filter-panel';
import { Children, Fragment, cloneElement, isValidElement, useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { useAuth } from '@/components/auth-provider';
import { apiRequest } from '@/lib/api';
import { catalogError, allOptions, type Page } from '@/lib/catalog';
import type { Location } from '@/lib/locations';
import { operationRowMeta, pageCount, type OperationRowMeta } from '@/lib/row-number';

export type { OperationRowMeta };

import { Plus } from 'lucide-react';

/**
 * Gives each rendered cell the column name as `data-label` (card layout under 1200px) and marks
 * the actions column. Pages keep returning plain <th>/<td> cells; nothing about the data changes.
 */
function labelCells(cells: ReactNode, columns: string[], actionsLabel: string) {
  const list =
    isValidElement<{ children?: ReactNode }>(cells) && cells.type === Fragment
      ? Children.toArray(cells.props.children)
      : Children.toArray(cells);
  return list.map((cell, index) => {
    if (!isValidElement<{ className?: string }>(cell)) return cell;
    const label = columns[index];
    const actions = label === actionsLabel;
    return cloneElement(cell as ReactElement<Record<string, unknown>>, {
      'data-label': label,
      ...(actions ? { className: [cell.props.className, 'actions-cell'].filter(Boolean).join(' ') } : {}),
    });
  });
}

export function OperationList<T extends { id: string }>({
  path,
  title,
  description,
  createLabel,
  onCreate,
  revision,
  statuses = [],
  defaultStatusLabel,
  columns,
  row,
  embedded = false,
  paymentFilter,
  rowNumbers = false,
  hideHeading = false,
}: {
  path: string;
  title: string;
  /** Optional: page headers no longer show a generic description line. */
  description?: string;
  createLabel?: string;
  onCreate?: () => void;
  revision: number;
  embedded?: boolean;
  paymentFilter?: { method: string; all: string; cash: string };
  defaultStatusLabel?: string;
  statuses?: (keyof typeof vi.operations.status)[];
  columns: string[];
  row: (record: T, meta: OperationRowMeta) => ReactNode;
  rowNumbers?: boolean;
  hideHeading?: boolean;
}) {
  const { vi, statusCopy, o, a } = usePageCopy();
  const { user } = useAuth();
  const admin = user?.role === 'ADMIN';
  const [locations, setLocations] = useState<Location[]>([]);
  const [query, setQuery] = useSessionState(`filters:${path}`, {
    search: '',
    status: 'all',
    locationId: '',
    paymentMethod: '',
    from: '',
    to: '',
    page: 1,
  });
  const [retry, setRetry] = useState(0);
  const [data, setData] = useState<Page<T> | null>(null);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  useEffect(() => {
    const abort = new AbortController();
    const params = new URLSearchParams();
    Object.entries(query).forEach(([key, value]) => {
      if (value !== '') params.set(key, String(value));
    });
    apiRequest<Page<T>>(`${path}?${params}`, { signal: abort.signal })
      .then((value) => {
        if (!abort.signal.aborted) {
          const lastPage = pageCount(value.total, value.pageSize);
          if (query.page > lastPage) {
            setQuery({ ...query, page: lastPage });
            return;
          }
          setData(value);
          setError('');
        }
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(catalogError(e));
      });
    return () => abort.abort();
  }, [path, query, retry, revision, setQuery]);
  useEffect(() => {
    if (!admin) return;
    const abort = new AbortController();
    allOptions<Location>('/locations', abort.signal)
      .then((value) => {
        if (!abort.signal.aborted) setLocations(value);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(catalogError(e));
      });
    return () => abort.abort();
  }, [admin, retry]);
  const Heading = embedded ? 'h2' : 'h1';
  const pages = data ? pageCount(data.total, data.pageSize) : 1;
  return (
    <>
      {!hideHeading && (
        <div className="page-heading">
          <div>
            <Heading>{title}</Heading>
            {description && <p className="page-description">{description}</p>}
          </div>
          {onCreate && (
            <button className="primary-button" onClick={onCreate}>
              <Plus size={17} aria-hidden="true" />
              {createLabel}
            </button>
          )}
        </div>
      )}
      {error && (
        <p className="form-error admin-notice" role="alert">
          {<Feedback text={error} />}{' '}
          <button
            className="text-button"
            onClick={() => {
              setError('');
              setData(null);
              setRetry(retry + 1);
            }}
          >
            {a.retry}
          </button>
        </p>
      )}
      <section className="admin-card" aria-label={title}>
        <FilterPanel>
          <form
            className="admin-filters"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const v = (key: string) => String(f.get(key) ?? '');
              // Same rule as the server (400 otherwise): the range must not be reversed.
              if (v('from') && v('to') && v('from') > v('to')) {
                setFormError(o.invalidRange);
                return;
              }
              setFormError('');
              setData(null);
              setQuery({
                search: v('search'),
                status: v('status') || 'all',
                locationId: v('locationId'),
                paymentMethod: v('paymentMethod'),
                from: v('from'),
                to: v('to'),
                page: 1,
              });
            }}
          >
            <div className="form-field admin-search">
              <label htmlFor="operation-search">{a.search}</label>
              <input id="operation-search" name="search" type="search" maxLength={150} defaultValue={query.search} />
            </div>
            {admin ? (
              <div className="form-field">
                <label htmlFor="operation-location">{o.location}</label>
                <select key={locations.length} id="operation-location" name="locationId" defaultValue={query.locationId}>
                  <option value="">{o.allLocations}</option>
                  {locations.map((l) => (
                    <option key={l.id} value={l.id}>
                      {l.name}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <p>{user?.location?.name}</p>
            )}
            {paymentFilter && <div className="form-field">
              <label htmlFor="operation-method">{paymentFilter.method}</label>
              <select id="operation-method" name="paymentMethod" defaultValue={query.paymentMethod ?? ''}>
                <option value="">{paymentFilter.all}</option>
                <option value="CASH">{paymentFilter.cash}</option>
                <option value="ZALOPAY">ZaloPay Sandbox</option>
              </select>
            </div>}
            {!!statuses.length && (
              <div className="form-field">
                <label htmlFor="operation-status">{a.status}</label>
                <select id="operation-status" name="status" defaultValue={query.status}>
                  <option value="all">{defaultStatusLabel ?? a.allStatuses}</option>
                  {statuses.map((s) => (
                    <option key={s} value={s}>
                      {o.status[s]}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="form-field">
              <label htmlFor="operation-from">{o.from}</label>
              <input id="operation-from" name="from" type="date" defaultValue={query.from} />
            </div>
            <div className="form-field">
              <label htmlFor="operation-to">{o.to}</label>
              <input id="operation-to" name="to" type="date" defaultValue={query.to} />
            </div>
            <button type="submit" className="primary-button">{a.applyFilters}</button>
            {formError && <p className="form-error admin-filter-error" role="alert">{formError}</p>}
          </form>
        </FilterPanel>
        {!data && !error && (
          <p className="admin-loading" role="status">
            {vi.catalog.loading}
          </p>
        )}
        {data?.items.length === 0 && (
          <div className="empty-state">
            <h2>{vi.catalog.empty}</h2>
            <p>{vi.catalog.emptyHint}</p>
          </div>
        )}
        {!!data?.items.length && <p className="table-scroll-hint">{statusCopy.tableHint}</p>}
        {!!data?.items.length && (
          <div className="admin-table-scroll" tabIndex={0} role="region" aria-label={title}>
            <table className="admin-table responsive-table operation-table">
              <thead>
                <tr>
                  {rowNumbers && (
                    <th scope="col" className="row-number-cell">
                      {o.rowNumber}
                    </th>
                  )}
                  {columns.map((column) => (
                    <th
                      key={column}
                      scope="col"
                      className={
                        column === o.total || column === o.totalCost || column === o.amount
                          ? 'numeric-cell'
                          : undefined
                      }
                    >
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.items.map((record, index) => {
                  const meta = operationRowMeta(data.page, data.pageSize, index);
                  return (
                    <tr key={record.id}>
                      {rowNumbers && <td className="row-number-cell" data-label={o.rowNumber}>{meta.rowNumber}</td>}
                      {labelCells(row(record, meta), columns, a.actions)}
                    </tr>
                  );
                })}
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
    </>
  );
}

function usePageCopy() {
  const { vi, statusCopy } = useMessages();
  const o = vi.operations;
  const a = vi.admin;
  return { vi, statusCopy, o, a };
}
