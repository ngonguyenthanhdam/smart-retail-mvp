'use client';
import { useFunctionalCopy } from '@/i18n/functional';
import { useEffect, useId, useRef, useState } from 'react';
import { apiRequest, ApiRequestError } from '@/lib/api';
import { formatMoney } from '@/lib/format';
import { grossDifference, type PriceReference } from '@/lib/price-risk';
import { AdminDialog } from './admin-dialog';

export function PriceWarning({ selling, cost, ratio = 1, unit = '' }: {
  selling?: string | number | null; cost?: string | number | null; ratio?: string | number; unit?: string;
}) {
  const f = useFunctionalCopy();
  const result = grossDifference(selling, cost, ratio);
  if (!result || result.difference >= 0) return null;
  return <p className="form-error admin-span-full" role="status" aria-live="polite">
    {f.lossRisk}: {f.sellingPrice} {formatMoney(result.sellingPrice)} / {unit};{' '}
    {f.baseCost} {formatMoney(result.baseCost)} / {unit};{' '}
    {f.grossDifference} {formatMoney(result.difference)} / {unit}.
  </p>;
}

export function usePriceReference(productId: string, locationId?: string) {
  const [entry, setEntry] = useState<{ key: string; value: PriceReference } | null>(null);
  const key = `${productId}/${locationId ?? ''}`;
  useEffect(() => {
    if (!productId) return;
    const abort = new AbortController();
    apiRequest<PriceReference>(`/products/${productId}/price-reference${locationId ? `?locationId=${locationId}` : ''}`, { signal: abort.signal })
      .then((value) => { if (!abort.signal.aborted) setEntry({ key, value }); })
      .catch(() => { /* No cost is invented when reference data is unavailable. Backend still checks on save. */ });
    return () => abort.abort();
  }, [productId, locationId, key]);
  return entry?.key === key ? entry.value : null;
}

export function useLossConfirmation() {
  const f = useFunctionalCopy();
  const id = useId();
  const [risk, setRisk] = useState<{ sellingPrice: string; baseCost: string } | null>(null);
  const resolver = useRef<((value: boolean) => void) | null>(null);
  useEffect(() => () => { resolver.current?.(false); }, []);
  function close(accepted: boolean) { setRisk(null); resolver.current?.(accepted); resolver.current = null; }
  async function run<T>(action: (confirmed: boolean) => Promise<T>): Promise<T | undefined> {
    try { return await action(false); }
    catch (error) {
      if (!(error instanceof ApiRequestError) || error.code !== 'LOSS_CONFIRMATION_REQUIRED') throw error;
      const details = error.details as { sellingPrice: string; baseCost: string };
      setRisk(details);
      if (await new Promise<boolean>((resolve) => { resolver.current = resolve; })) return action(true);
      return undefined;
    }
  }
  const dialog = risk && <AdminDialog titleId={id} onClose={() => close(false)}>
    <h2 id={id}>{f.confirmLoss}</h2>
    <PriceWarning selling={risk.sellingPrice} cost={risk.baseCost} />
    <p>{f.reviewHint}</p>
    <div className="admin-form-actions">
      <button type="button" className="secondary-button" onClick={() => close(false)}>{f.reviewPrices}</button>
      <button type="button" className="danger-button" onClick={() => close(true)}>{f.confirmSave}</button>
    </div>
  </AdminDialog>;
  return { run, dialog };
}
