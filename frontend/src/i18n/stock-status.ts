import { useLocale } from './provider';

const copy = {
  vi: {
    blocked: 'Tồn không bán được',
    blockedHint: 'Không còn theo dõi hạn dùng. Tồn không bán được gồm lô cũ bị cách ly và lô cũ đã quá hạn ghi trước đây; vẫn được tính trong tồn vật lý.',
    oldExpiry: 'Hạn cũ (tham khảo)',
    ordering: { FIFO: 'Xuất theo thứ tự nhận hàng (FIFO).', LEGACY_FEFO: 'Lô cũ có hạn được xuất trước theo hạn, sau đó theo thứ tự nhận hàng.' } as Record<string, string>,
    status: { SELLABLE: 'Bán được', QUARANTINED: 'Cách ly', LEGACY_EXPIRED: 'Quá hạn cũ', EMPTY: 'Hết hàng' } as Record<string, string>,
    reason: { EXPIRED: 'đã quá hạn trước khi chuyển đổi', MISSING_EXPIRY: 'thiếu hạn dùng trước khi chuyển đổi' } as Record<string, string>,
    blockedLots: 'Lô không bán được', blockedLotsHint: 'Lô cách ly hoặc quá hạn cũ, còn số lượng',
  },
  en: {
    blocked: 'Unsellable stock',
    blockedHint: 'Expiry tracking was retired. Unsellable stock is legacy quarantined lots and legacy lots past a recorded expiry date; it still counts as physical stock.',
    oldExpiry: 'Old expiry (reference)',
    ordering: { FIFO: 'Sold in receipt order (FIFO).', LEGACY_FEFO: 'Legacy dated lots go first by date, then receipt order.' } as Record<string, string>,
    status: { SELLABLE: 'Sellable', QUARANTINED: 'Quarantined', LEGACY_EXPIRED: 'Past old expiry', EMPTY: 'Empty' } as Record<string, string>,
    reason: { EXPIRED: 'expired before the conversion', MISSING_EXPIRY: 'missing an expiry date before the conversion' } as Record<string, string>,
    blockedLots: 'Unsellable lots', blockedLotsHint: 'Quarantined or past old expiry, with quantity',
  },
};
export function useStockStatusCopy() {
  return copy[useLocale().locale];
}
