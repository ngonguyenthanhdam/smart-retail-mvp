import { useLocale } from './provider';

const blockerCopy: Record<string, [string, string]> = {
  PARTLY_SOLD: ['Đã bán một phần: chỉ giảm được phần còn tự do, không đổi giá.', 'Partly sold: only the free part can be reduced; cost cannot change.'],
  STOCK_RESERVED: ['Đang có hàng giữ cho thanh toán.', 'Stock is reserved for a payment.'],
  LOT_QUARANTINED: ['Lô đang cách ly.', 'The lot is quarantined.'],
  LINE_WITHOUT_LOT: ['Dòng lịch sử không có lô riêng: không điều chỉnh số lượng/giá.', 'Historical line without its own lot: quantity/cost cannot change.'],
  LINE_HAS_MULTIPLE_LOTS: ['Dòng có nhiều lô: không điều chỉnh tự động.', 'Line has several lots: not adjusted automatically.'],
  DECREASE_EXCEEDS_FREE_STOCK: ['Lượng giảm vượt phần tồn tự do của dòng.', 'The decrease exceeds the line\'s free stock.'],
  COST_CHANGE_AFTER_SALE: ['Không đổi giá vì hàng của dòng đã bán hoặc đang giữ.', 'Cost cannot change: part of the line was sold or is held.'],
  LINE_NOT_FULLY_REVERSIBLE: ['Không đảo được toàn bộ dòng (đã bán hoặc đang giữ).', 'The line cannot be fully reversed (sold or held).'],
  INVALID_CONVERSION: ['Sản phẩm không có quy đổi hợp lệ.', 'The product has no valid conversion.'],
};
const copy = {
  vi: {
    adjust: 'Điều chỉnh phiếu đã nhận', cancelReceived: 'Hủy phiếu đã nhận', deleteDraft: 'Xóa phiếu nháp',
    adjustHint: 'Chỉ thay đổi phần chênh lệch trên lô của chính từng dòng. Giá vốn của hóa đơn đã bán không bị tính lại.',
    cancelHint: 'Đảo toàn bộ phiếu chỉ khi mọi dòng còn nguyên trong lô và không bị giữ. Nếu thiếu, không có gì thay đổi.',
    deleteHint: 'Phiếu nháp đã hủy, chưa ảnh hưởng tồn kho, sẽ bị xóa vĩnh viễn (có ghi nhật ký).',
    deletePurchase: 'Xóa',
    hideHint: 'Phiếu sẽ bị xóa khỏi danh sách phiếu nhập. Tồn kho, lô hàng, báo cáo và các số liệu khác không thay đổi (có ghi nhật ký).',
    reason: 'Lý do', reasonRequired: 'Nhập lý do điều chỉnh.',
    received: 'Đã nhận', onHand: 'Còn trong lô', held: 'Đang giữ', sold: 'Đã bán', maxDecrease: 'Giảm tối đa',
    remove: 'Đảo dòng', restore: 'Giữ dòng', removed: 'Sẽ đảo', addLine: 'Thêm dòng', reversed: 'Đã đảo',
    history: 'Lịch sử điều chỉnh', revision: 'Phiên bản', submit: 'Lưu điều chỉnh', confirmCancel: 'Xác nhận hủy phiếu',
    conflict: 'Phiếu đã được người khác thay đổi. Hãy tải lại và xem lại.',
    oldExpiry: 'Hạn dùng cũ (tham khảo)',
    kind: { ADJUST: 'Điều chỉnh', CANCEL: 'Hủy phiếu' } as Record<string, string>,
  },
  en: {
    adjust: 'Adjust received purchase', cancelReceived: 'Cancel received purchase', deleteDraft: 'Delete draft',
    adjustHint: 'Only the difference is applied, on each line\'s own lot. COGS of past sales is never recalculated.',
    cancelHint: 'The whole purchase is reversed only if every line is still fully in its lot and not held. Otherwise nothing changes.',
    deleteHint: 'This cancelled draft never touched stock and will be deleted permanently (logged).',
    deletePurchase: 'Delete',
    hideHint: 'The purchase will be removed from the purchase list. Stock, lots, reports and other figures do not change (logged).',
    reason: 'Reason', reasonRequired: 'Enter a reason for the change.',
    received: 'Received', onHand: 'In lot', held: 'Held', sold: 'Sold', maxDecrease: 'Max decrease',
    remove: 'Reverse line', restore: 'Keep line', removed: 'Will be reversed', addLine: 'Add line', reversed: 'Reversed',
    history: 'Adjustment history', revision: 'Revision', submit: 'Save adjustment', confirmCancel: 'Confirm cancellation',
    conflict: 'Someone else changed this purchase. Reload it and review again.',
    oldExpiry: 'Old expiry date (reference)',
    kind: { ADJUST: 'Adjustment', CANCEL: 'Cancellation' } as Record<string, string>,
  },
};
export function usePurchaseAdjustCopy() {
  const { locale } = useLocale();
  return { ...copy[locale], blocker: (code: string) => blockerCopy[code]?.[locale === 'en' ? 1 : 0] ?? code };
}
