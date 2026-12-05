import { useLocale } from './provider';

const vi = {
  title: 'Đơn khách hàng', hint: 'Đơn đặt qua web của cửa hàng. Mỗi đơn chỉ tạo một hóa đơn lúc bàn giao.',
  views: { open: 'Đang xử lý', attention: 'Cần xử lý', closed: 'Đã đóng', all: 'Tất cả' } as Record<string, string>,
  customer: 'Khách hàng', empty: 'Không có đơn.', select: 'Chọn một đơn để xem chi tiết.', refresh: 'Tải lại',
  actions: {
    CONFIRM: 'Xác nhận đơn', READY: 'Báo sẵn sàng nhận', DISPATCH: 'Bắt đầu giao', DELIVERY_FAILED: 'Báo giao không thành công',
    HANDOVER: 'Bàn giao', CANCEL: 'Hủy đơn', NOTE: 'Thêm ghi chú',
  } as Record<string, string>,
  cashReceived: 'Số tiền mặt đã thu', cashHint: 'Nhập đúng tổng tiền đơn. Bàn giao và thu tiền ghi cùng một thao tác.',
  walletPaid: 'Đã có thanh toán ví được xác minh cho đơn này.', reason: 'Lý do / ghi chú', reasonRequired: 'Nhập ít nhất 3 ký tự.',
  submit: 'Xác nhận', cancel: 'Đóng', refundHint: 'Đơn đã thanh toán ví: hủy sẽ trả hàng về kho và chuyển sang "Cần hoàn tiền". Không tự đánh dấu đã hoàn.',
  cancelRequest: 'Khách yêu cầu hủy', collectedBy: 'Thu tiền bởi', handedBy: 'Bàn giao bởi', cancelledBy: 'Hủy bởi',
  adminNote: 'Quản trị viên chỉ xem, hủy hoặc ghi chú; nhân viên cửa hàng xác nhận, giao và thu tiền.',
  statusLabels: { order: 'Đơn hàng', fulfillment: 'Giao nhận', payment: 'Thanh toán' },
  actionsTitle: 'Thao tác',
};
type Copy = typeof vi;
const en: Copy = {
  title: 'Customer orders', hint: 'Web orders for the store. Each order creates exactly one invoice at handover.',
  views: { open: 'In progress', attention: 'Needs attention', closed: 'Closed', all: 'All' },
  customer: 'Customer', empty: 'No orders.', select: 'Select an order to see its details.', refresh: 'Reload',
  actions: {
    CONFIRM: 'Confirm order', READY: 'Mark ready for pickup', DISPATCH: 'Start delivery', DELIVERY_FAILED: 'Report failed delivery',
    HANDOVER: 'Hand over', CANCEL: 'Cancel order', NOTE: 'Add note',
  },
  cashReceived: 'Cash collected', cashHint: 'Enter the exact order total. Handover and cash collection are recorded together.',
  walletPaid: 'A verified wallet payment exists for this order.', reason: 'Reason / note', reasonRequired: 'Enter at least 3 characters.',
  submit: 'Confirm', cancel: 'Close', refundHint: 'Wallet-paid order: cancelling returns the items to stock and marks it "Refund required". It is never marked refunded automatically.',
  cancelRequest: 'Customer asked to cancel', collectedBy: 'Cash collected by', handedBy: 'Handed over by', cancelledBy: 'Cancelled by',
  adminNote: 'Administrators view, cancel or annotate; store staff confirm, deliver and collect cash.',
  statusLabels: { order: 'Order', fulfillment: 'Fulfilment', payment: 'Payment' },
  actionsTitle: 'Actions',
};
export function useStoreOrdersCopy() {
  const { locale } = useLocale();
  return locale === 'en' ? en : vi;
}
