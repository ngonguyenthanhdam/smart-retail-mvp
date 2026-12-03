import { useLocale } from './provider';

const copy = {
  vi: {
    method: 'Phương thức thanh toán',
    cash: 'Tiền mặt',
    all: 'Tất cả phương thức',
    unknown: 'Chưa ghi nhận',
    newSale: 'Giao dịch mới',
    paid: 'Đã thanh toán',
    transaction: 'Mã giao dịch',
    paymentStatus: 'Trạng thái thanh toán',
  },
  en: {
    method: 'Payment method',
    cash: 'Cash',
    all: 'All payment methods',
    unknown: 'Unrecorded',
    newSale: 'New transaction',
    paid: 'Paid',
    transaction: 'Transaction ID',
    paymentStatus: 'Payment status',
  },
};
export function usePaymentCopy() {
  return copy[useLocale().locale];
}

const statuses: Record<string, [string, string]> = {
  CREATING: ['Đang tạo mã', 'Creating QR code'],
  VERIFYING: ['Đang xác minh', 'Verifying'],
  PENDING: ['Chờ thanh toán', 'Awaiting payment'],
  REVIEW_REQUIRED: ['Cần đối soát', 'Requires review'],
  PAID: ['Thành công', 'Paid'],
  FAILED: ['Thất bại', 'Failed'],
  EXPIRED: ['Hết hạn', 'Expired'],
  CANCELLED: ['Đã hủy', 'Cancelled'],
};
export function walletStatus(status: string, english: boolean) {
  return statuses[status]?.[english ? 1 : 0] ?? status;
}

const walletCopy = {
  vi: {
    reconnect: 'Đang kết nối lại với quầy…',
    cancelError: 'Chưa xác nhận được yêu cầu hủy.',
    confirmTitle: 'Đóng cửa sổ thanh toán?',
    confirmBody: 'Quầy sẽ tiếp tục kiểm tra giao dịch và giữ hàng.',
    back: 'Quay lại',
    closeWindow: 'Đóng cửa sổ',
    scan: 'Quét bằng ứng dụng ZaloPay Sandbox trên Android.',
    cancelling: 'Đang xác minh yêu cầu hủy',
    finalCheck: 'Đang kiểm tra kết quả cuối cùng',
    remaining: 'Thời gian còn lại',
    cancel: 'Hủy giao dịch',
    returnCart: 'Trở về giỏ hàng',
    close: 'Đóng',
    historyError: 'Không thể tải giao dịch.',
    history: 'Giao dịch ZaloPay Sandbox',
    refresh: 'Làm mới',
    noRows: 'Chưa có giao dịch',
    latest: 'Mới nhất',
    older: 'Giao dịch cũ hơn',
    time: 'Thời gian',
    store: 'Cửa hàng',
    amount: 'Số tiền',
    status: 'Trạng thái',
    invoice: 'Hóa đơn',
    reference: 'Mã yêu cầu',
    detail: 'Chi tiết',
    hide: 'Ẩn',
    loading: 'Đang tải giao dịch…',
  },
  en: {
    reconnect: 'Reconnecting to the register…',
    cancelError: 'Cancellation could not be confirmed.',
    confirmTitle: 'Close payment window?',
    confirmBody: 'The register will keep checking this payment.',
    back: 'Go back',
    closeWindow: 'Close window',
    scan: 'Scan with the Android ZaloPay Sandbox wallet.',
    cancelling: 'Confirming cancellation',
    finalCheck: 'Checking final status',
    remaining: 'Time remaining',
    cancel: 'Cancel transaction',
    returnCart: 'Return to cart',
    close: 'Close',
    historyError: 'Could not load transactions.',
    history: 'ZaloPay Sandbox transactions',
    refresh: 'Refresh',
    noRows: 'No transactions',
    latest: 'Latest',
    older: 'Older transactions',
    time: 'Time',
    store: 'Store',
    amount: 'Amount',
    status: 'Status',
    invoice: 'Invoice',
    reference: 'Request reference',
    detail: 'Details',
    hide: 'Hide',
    loading: 'Loading transactions…',
  },
};
export function useWalletCopy() {
  return walletCopy[useLocale().locale];
}
