import { useLocale } from './provider';

const reasonCopy: Record<string, [string, string]> = {
  HAS_HISTORY: ['Có lịch sử giao dịch/tham chiếu: sẽ ẩn và ngừng, không xóa vĩnh viễn.', 'Has transaction history: it will be hidden and deactivated, not permanently deleted.'],
  EXTERNAL_KEY: ['Có mã liên kết dữ liệu ngoài (ML/khôi phục): giữ lại bản ghi ẩn.', 'Has an external data key (ML/restore): the record is kept hidden.'],
  OPEN_PAYMENT: ['Đang có thanh toán ví chưa kết thúc. Hãy hoàn tất hoặc đối soát trước.', 'An open wallet payment exists. Settle or reconcile it first.'],
  OPEN_PURCHASE: ['Đang có phiếu nhập nháp. Hãy nhận, hủy hoặc xóa phiếu trước.', 'A draft purchase exists. Receive, cancel or delete it first.'],
  ACTIVE_USERS: ['Còn tài khoản đang hoạt động thuộc địa điểm này. Hãy chuyển hoặc ngừng tài khoản trước.', 'Active accounts are assigned here. Move or deactivate them first.'],
  STOCK_ON_HAND: ['Còn tồn kho tại địa điểm. Hãy ngừng hoạt động thay vì xóa.', 'Stock remains at this location. Deactivate it instead of deleting.'],
  LAST_ADMIN: ['Đây là quản trị viên hoạt động cuối cùng.', 'This is the last active administrator.'],
  SELF: ['Không thể xóa tài khoản của chính bạn.', 'You cannot delete your own account.'],
  UNIT_IN_USE: ['Đơn vị đang được sản phẩm sử dụng.', 'This unit is used by a product.'],
  SCHEMA_NOT_READY: ['Cơ sở dữ liệu chưa được nâng cấp đầy đủ; tạm khóa xóa.', 'The database is not fully migrated; deletion is locked.'],
  DISCONTINUE_INSTEAD: ['Đã có lịch sử tại cửa hàng: hãy ngừng kinh doanh, giá cửa hàng được giữ.', 'Has history at this store: discontinue it; the store price is kept.'],
  HAS_STOCK_HISTORY: ['Có lô tồn tại cửa hàng.', 'Has stock lots at this store.'],
  HAS_SALES: ['Có hóa đơn bán.', 'Has sales.'],
  HAS_PURCHASES: ['Có phiếu nhập.', 'Has purchases.'],
  HAS_PAYMENTS: ['Có thanh toán ví.', 'Has wallet payments.'],
  HAS_PLANNING_HISTORY: ['Có dự báo/đề xuất/cảnh báo.', 'Has forecasts, recommendations or alerts.'],
};

const copy = {
  vi: {
    hard: 'Xóa', soft: 'Ẩn & ngừng', blocked: 'Không thể xóa',
    hardTitle: 'Xóa vĩnh viễn', softTitle: 'Ẩn và ngừng sử dụng',
    hardHint: 'Bản ghi chưa được dùng ở đâu nên sẽ bị xóa vĩnh viễn. Không thể hoàn tác.',
    softHint: 'Bản ghi đã có lịch sử nên được giữ lại: ẩn khỏi danh sách, ngừng hoạt động. Hóa đơn, phiếu và báo cáo cũ vẫn tra cứu được.',
    stockConfirm: 'Còn tồn kho. Tôi xác nhận ngừng bán phần tồn này; lô, giá vốn và lịch sử được giữ nguyên.',
    reasons: 'Lý do', done: { HARD: 'Đã xóa vĩnh viễn.', SOFT: 'Đã ẩn và ngừng sử dụng; lịch sử được giữ.' } as Record<string, string>,
  },
  en: {
    hard: 'Delete', soft: 'Hide & deactivate', blocked: 'Cannot delete',
    hardTitle: 'Delete permanently', softTitle: 'Hide and deactivate',
    hardHint: 'Nothing uses this record, so it will be deleted permanently. This cannot be undone.',
    softHint: 'This record has history, so it is kept: hidden from lists and deactivated. Past invoices, purchases and reports stay readable.',
    stockConfirm: 'Stock remains. I confirm it stops being sold; lots, costs and history are kept.',
    reasons: 'Reasons', done: { HARD: 'Deleted permanently.', SOFT: 'Hidden and deactivated; history kept.' } as Record<string, string>,
  },
};

export function useRecordActionCopy() {
  const { locale } = useLocale();
  const english = locale === 'en';
  return {
    ...copy[locale],
    reason: (code: string) => reasonCopy[code]?.[english ? 1 : 0] ?? code,
  };
}
