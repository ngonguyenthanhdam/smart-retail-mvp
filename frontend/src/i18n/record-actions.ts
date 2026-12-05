import { useLocale } from './provider';

/**
 * Short, cause-specific copy for deletion checks. Backend reason codes stay unchanged for
 * reconciliation; the UI never prints a raw code.
 */
const reasonCopy: Record<string, [string, string]> = {
  HAS_HISTORY: ['Đã có lịch sử giao dịch.', 'Has transaction history.'],
  EXTERNAL_KEY: ['Có liên kết dữ liệu ngoài, không thể xóa.', 'Linked to external data, so it cannot be deleted.'],
  OPEN_ORDER: ['Đang có đơn hàng chưa hoàn tất.', 'An order is still open.'],
  OPEN_PAYMENT: ['Đang có giao dịch chưa hoàn tất.', 'A payment is still in progress.'],
  OPEN_PURCHASE: ['Đang có phiếu nhập nháp chưa xử lý.', 'A draft purchase is still open.'],
  ACTIVE_USERS: ['Cửa hàng còn nhân sự hoạt động.', 'Active staff are still assigned here.'],
  STOCK_ON_HAND: ['Cửa hàng vẫn còn tồn kho.', 'Stock remains at this location.'],
  LAST_ADMIN: ['Đây là quản trị viên hoạt động cuối cùng.', 'This is the last active administrator.'],
  SELF: ['Không thể xóa tài khoản của chính bạn.', 'You cannot delete your own account.'],
  UNIT_IN_USE: ['Đơn vị đang được sản phẩm sử dụng.', 'This unit is used by a product.'],
  SCHEMA_NOT_READY: ['Hệ thống chưa sẵn sàng để xóa. Vui lòng thử lại sau.', 'Deletion is not available yet. Please try again later.'],
  DISCONTINUE_INSTEAD: ['Ngừng kinh doanh để xóa mặt hàng.', 'Discontinue this item to remove it.'],
  DISCONTINUED_KEPT: ['Mặt hàng đã ngừng kinh doanh. Lịch sử tại cửa hàng được giữ nên không thể xóa.', 'This item is discontinued. Its store history is kept, so it cannot be deleted.'],
  HAS_STOCK_HISTORY: ['Có lô tồn tại cửa hàng.', 'Has stock lots at this store.'],
  HAS_SALES: ['Có hóa đơn bán.', 'Has sales.'],
  HAS_PURCHASES: ['Có phiếu nhập.', 'Has purchases.'],
  HAS_PAYMENTS: ['Có thanh toán ví.', 'Has wallet payments.'],
  HAS_PLANNING_HISTORY: ['Có dự báo/đề xuất/cảnh báo.', 'Has forecasts, recommendations or alerts.'],
  NOT_FOUND: ['Bản ghi không còn tồn tại.', 'This record no longer exists.'],
};
/** Codes that only describe why a record is kept; they never block deletion on their own. */
const informational = new Set(['HAS_HISTORY', 'EXTERNAL_KEY']);

const copy = {
  vi: {
    action: 'Xóa',
    blockedTitle: 'Không thể xóa',
    deleteTitle: 'Xóa',
    hardHint: 'Bạn có chắc muốn xóa bản ghi này? Thao tác không thể hoàn tác.',
    softHint: 'Xóa khỏi danh sách hoạt động? Lịch sử giao dịch vẫn được giữ.',
    stockConfirm: 'Còn tồn kho. Tôi xác nhận ngừng bán phần tồn này; lô, giá vốn và lịch sử được giữ nguyên.',
    close: 'Đóng',
    fallback: 'Không thể thực hiện thao tác. Vui lòng thử lại.',
    done: { HARD: 'Đã xóa.', SOFT: 'Đã xóa khỏi danh sách hoạt động; lịch sử được giữ.' } as Record<string, string>,
  },
  en: {
    action: 'Delete',
    blockedTitle: 'Cannot delete',
    deleteTitle: 'Delete',
    hardHint: 'Are you sure you want to delete this record? This cannot be undone.',
    softHint: 'Remove it from the active list? Transaction history is kept.',
    stockConfirm: 'Stock remains. I confirm it stops being sold; lots, costs and history are kept.',
    close: 'Close',
    fallback: 'The action could not be completed. Please try again.',
    done: { HARD: 'Deleted.', SOFT: 'Removed from the active list; history kept.' } as Record<string, string>,
  },
};

export function useRecordActionCopy() {
  const { locale } = useLocale();
  const english = locale === 'en';
  const text = copy[locale];
  const reason = (code: string) => reasonCopy[code]?.[english ? 1 : 0] ?? text.fallback;
  return {
    ...text,
    reason,
    /** Short blocking messages: one line per real blocker, never the informational codes. */
    blockers: (codes: string[]) => {
      if (codes.includes('DISCONTINUE_INSTEAD')) return [reason('DISCONTINUE_INSTEAD')];
      const blocking = codes.filter((code) => !informational.has(code));
      return [...new Set((blocking.length ? blocking : codes).map(reason))];
    },
  };
}
