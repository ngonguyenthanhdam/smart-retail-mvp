import { useLocale } from './provider';

const vi = {
  title: 'Đơn khách hàng', hint: 'Đơn đặt qua web của cửa hàng. Mỗi đơn chỉ tạo một hóa đơn lúc bàn giao.',
  views: { open: 'Đang xử lý', attention: 'Cần xử lý', closed: 'Đã đóng', all: 'Tất cả' } as Record<string, string>,
  customer: 'Khách hàng', empty: 'Không có đơn.', select: 'Chọn một đơn để xem chi tiết.', refresh: 'Tải lại',
  actions: {
    CONFIRM: 'Xác nhận đơn', READY: 'Báo sẵn sàng nhận', DISPATCH: 'Bắt đầu giao', DELIVERY_FAILED: 'Báo giao không thành công',
    HANDOVER: 'Bàn giao', CANCEL: 'Hủy đơn', NOTE: 'Thêm ghi chú',
    CONFIRM_CANCEL: 'Xác nhận hủy đơn', RETRY_REFUND: 'Thử lại hoàn tiền',
  } as Record<string, string>,
  cashReceived: 'Số tiền mặt đã thu', cashHint: 'Nhập đúng tổng tiền đơn. Bàn giao và thu tiền ghi cùng một thao tác.',
  walletPaid: 'Đã có thanh toán ví được xác minh cho đơn này.', reason: 'Lý do / ghi chú', reasonRequired: 'Nhập ít nhất 3 ký tự.',
  submit: 'Xác nhận', cancel: 'Đóng', refundHint: 'Khách đã thanh toán ZaloPay: hủy đơn sẽ trả hàng về kho và tự động hoàn {amount} về ví ZaloPay Sandbox của khách.',
  confirmCancelRefund: 'Xác nhận hủy đơn và hoàn tiền',
  confirmCancelHint: 'Đơn sẽ bị hủy, hàng trả về kho và {amount} được hoàn tự động về ví ZaloPay Sandbox của khách.',
  confirmCancelHintCash: 'Đơn sẽ bị hủy và hàng được trả về kho.',
  cancelRequestTitle: 'KHÁCH YÊU CẦU HỦY ĐƠN', cancelRequestBody: 'Không xác nhận, giao hay bàn giao đơn này. Hãy xác nhận hủy để hoàn tiền cho khách.',
  cancelRequestReason: 'Lý do của khách', requestedAt: 'Lúc',
  refundTitle: 'Hoàn tiền ZaloPay', refundAttempts: 'Số lần gửi', refundError: 'Lỗi từ ZaloPay', refundedAt: 'Hoàn lúc',
  retryRefundHint: 'Gửi lại yêu cầu hoàn {amount} về ví ZaloPay Sandbox của khách.',
  readOnlyAdmin: 'Quản trị viên chỉ xem đơn khách hàng; cửa hàng xử lý đơn.',
  cancelRequest: 'Khách yêu cầu hủy', collectedBy: 'Thu tiền bởi', handedBy: 'Bàn giao bởi', cancelledBy: 'Hủy bởi',
  adminNote: 'Quản trị viên chỉ xem đơn; nhân viên cửa hàng xác nhận, giao và thu tiền.',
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
    CONFIRM_CANCEL: 'Confirm cancellation', RETRY_REFUND: 'Retry refund',
  },
  cashReceived: 'Cash collected', cashHint: 'Enter the exact order total. Handover and cash collection are recorded together.',
  walletPaid: 'A verified wallet payment exists for this order.', reason: 'Reason / note', reasonRequired: 'Enter at least 3 characters.',
  submit: 'Confirm', cancel: 'Close', refundHint: 'Paid by ZaloPay: cancelling returns the items to stock and automatically refunds {amount} to the customer\'s ZaloPay Sandbox wallet.',
  confirmCancelRefund: 'Confirm cancellation and refund',
  confirmCancelHint: 'The order is cancelled, the items go back to stock and {amount} is refunded automatically to the customer\'s ZaloPay Sandbox wallet.',
  confirmCancelHintCash: 'The order is cancelled and the items go back to stock.',
  cancelRequestTitle: 'CUSTOMER ASKED TO CANCEL', cancelRequestBody: 'Do not confirm, deliver or hand over this order. Confirm the cancellation to refund the customer.',
  cancelRequestReason: 'Customer reason', requestedAt: 'At',
  refundTitle: 'ZaloPay refund', refundAttempts: 'Attempts', refundError: 'ZaloPay error', refundedAt: 'Refunded at',
  retryRefundHint: 'Send the refund of {amount} to the customer\'s ZaloPay Sandbox wallet again.',
  readOnlyAdmin: 'Administrators view customer orders only; the store handles them.',
  cancelRequest: 'Customer asked to cancel', collectedBy: 'Cash collected by', handedBy: 'Handed over by', cancelledBy: 'Cancelled by',
  adminNote: 'Administrators only view orders; store staff confirm, deliver and collect cash.',
  statusLabels: { order: 'Order', fulfillment: 'Fulfilment', payment: 'Payment' },
  actionsTitle: 'Actions',
};
export function useStoreOrdersCopy() {
  const { locale } = useLocale();
  return locale === 'en' ? en : vi;
}
