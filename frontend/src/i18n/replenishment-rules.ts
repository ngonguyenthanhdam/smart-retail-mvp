import { useLocale } from './provider';

const copy = {
  vi: {
    title: 'Căn cứ đề xuất',
    basis: {
      MONTHLY: 'Theo tổng hợp tháng',
      THRESHOLD: 'Theo ngưỡng tồn',
      MONTHLY_AND_THRESHOLD: 'Theo tháng và ngưỡng (lấy số lớn hơn)',
      FORECAST: 'Theo dự báo (tham khảo)',
      NONE: 'Không cần nhập thêm',
    } as Record<string, string>,
    ruleNote: 'Quy tắc nghiệp vụ, không phải dự báo AI. Số cuối = max(phần tháng còn cần, số theo ngưỡng); không cộng hai số.',
    period: 'Kỳ tháng đã đóng',
    received: 'Đã nhận trong kỳ (R)',
    sold: 'Đã bán trong kỳ (S)',
    monthlyBase: 'Nhu cầu tháng (B)',
    monthlyRemaining: 'Phần tháng còn cần',
    stock: 'Tồn dùng được (C, trước phần đang giữ)',
    min: 'Mức tối thiểu',
    safety: 'Tồn an toàn',
    incoming: 'Đang về đã cam kết (I)',
    threshold: 'Theo ngưỡng (T)',
    final: 'Số đề xuất cuối',
    revised: (sold: string, base: string) => `Dữ liệu kỳ đã thay đổi sau khi duyệt: S mới ${sold}, B mới ${base}. Quyết định cũ được giữ nguyên.`,
    incomingPolicy: 'Chỉ tính phiếu nhập nháp tạo từ đề xuất đã duyệt; phiếu nháp tự gõ không được coi là hàng đang về.',
    changed: 'Số đề xuất đã cập nhật theo tồn mới. Đã tải lại; hãy xem lại trước khi duyệt.',
  },
  en: {
    title: 'Recommendation basis',
    basis: {
      MONTHLY: 'Closed-month summary',
      THRESHOLD: 'Stock threshold',
      MONTHLY_AND_THRESHOLD: 'Month and threshold (larger value)',
      FORECAST: 'Forecast (reference)',
      NONE: 'No additional order needed',
    } as Record<string, string>,
    ruleNote: 'Business rules, not an AI forecast. Final = max(remaining monthly need, threshold quantity); the two are never added.',
    period: 'Closed month',
    received: 'Received in month (R)',
    sold: 'Sold in month (S)',
    monthlyBase: 'Monthly need (B)',
    monthlyRemaining: 'Remaining monthly need',
    stock: 'Usable stock (C, before holds)',
    min: 'Minimum stock',
    safety: 'Safety stock',
    incoming: 'Committed incoming (I)',
    threshold: 'Threshold quantity (T)',
    final: 'Final recommendation',
    revised: (sold: string, base: string) => `Month data changed after the decision: new S ${sold}, new B ${base}. The decision is kept.`,
    incomingPolicy: 'Only purchase drafts created from an approved recommendation count; manually typed drafts are not incoming.',
    changed: 'The recommendation changed with new stock. It was reloaded; review it before approving.',
  },
};
export function useReplenishmentRuleCopy() {
  return copy[useLocale().locale];
}
