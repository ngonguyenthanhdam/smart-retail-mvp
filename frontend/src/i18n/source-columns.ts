import type { Locale } from './types';
export type SourceColumn = {
  label: string;
  kind?: 'money' | 'quantity' | 'unit';
  unitKey?: string;
};
const labels: Record<string, string> = {
  'Phương thức': 'Payment method',
  'Doanh thu (VND)': 'Revenue (VND)',
  'Giá vốn (VND)': 'Cost of goods sold (VND)',
  'Lợi nhuận gộp (VND)': 'Gross profit (VND)',
  'Hóa đơn': 'Invoices',
  'Chi phí (VND)': 'Expenses (VND)',
  'Kỳ này (VND)': 'Current period (VND)',
  'Kỳ trước (VND)': 'Previous period (VND)',
  'Chênh lệch (VND)': 'Difference (VND)',
  'Thay đổi (%)': 'Change (%)',
  'Từ ngày kỳ trước': 'Previous period start',
  'Đến ngày kỳ trước': 'Previous period end',
  Hạng: 'Rank',
  Mã: 'SKU',
  'Sản phẩm': 'Product',
  'Số lượng': 'Quantity',
  'Đơn vị': 'Unit',
  'Cửa hàng': 'Store',
  Loại: 'Type',
  'Mức độ': 'Severity',
  'Nội dung': 'Message',
  'Phát hiện': 'Detected',
  'Đề xuất': 'Recommended quantity',
  'Số lượng nhập': 'Purchase quantity',
  'Đơn vị nhập': 'Purchase unit',
  'Căn cứ': 'Basis',
  'Loại nguồn': 'Source type',
  'Chi tiết căn cứ': 'Basis details',
  'Tạo lúc': 'Created at',
  'Lượng dự kiến': 'Expected quantity',
  'Doanh thu dự kiến (VND)': 'Expected revenue (VND)',
  'Tồn thực tế': 'On hand',
  'Có thể bán': 'Sellable',
  'Đang giữ': 'Held',
  'Tồn tối thiểu': 'Minimum',
  'Tình trạng': 'Status',
  'Trạng thái': 'Order step',
  'Số đơn': 'Orders',
};
const schemas: Record<string, string[]> = {
  getSalesSummary: ['Phương thức', 'Doanh thu (VND)', 'Giá vốn (VND)', 'Lợi nhuận gộp (VND)', 'Hóa đơn'],
  getExpenseSummary: ['Chi phí (VND)'],
  getTopSellingProducts: ['Hạng', 'Mã', 'Sản phẩm', 'Số lượng', 'Đơn vị'],
  getStoreRanking: ['Hạng', 'Cửa hàng', 'Doanh thu (VND)', 'Lợi nhuận gộp (VND)'],
  getRevenueComparison: ['Kỳ này (VND)', 'Kỳ trước (VND)', 'Chênh lệch (VND)', 'Thay đổi (%)', 'Từ ngày kỳ trước', 'Đến ngày kỳ trước'],
  getStockStatus: ['Sản phẩm', 'Mã', 'Cửa hàng', 'Tồn thực tế', 'Có thể bán', 'Đang giữ', 'Tồn tối thiểu', 'Đơn vị', 'Tình trạng'],
  getInventoryAlerts: ['Sản phẩm', 'Cửa hàng', 'Loại', 'Mức độ', 'Nội dung', 'Phát hiện'],
  getReplenishmentSuggestions: ['Sản phẩm', 'Mã', 'Cửa hàng', 'Đề xuất', 'Đơn vị', 'Số lượng nhập', 'Đơn vị nhập', 'Căn cứ', 'Chi tiết căn cứ'],
  getForecastResults: ['Sản phẩm', 'Cửa hàng', 'Lượng dự kiến', 'Đơn vị', 'Doanh thu dự kiến (VND)'],
  getCustomerOrderStatus: ['Cửa hàng', 'Trạng thái', 'Số đơn'],
};
const QUANTITIES = ['Số lượng', 'Đề xuất', 'Lượng dự kiến', 'Tồn thực tế', 'Có thể bán', 'Đang giữ', 'Tồn tối thiểu'];
export function sourceColumns(tool: string, locale: Locale): Record<string, SourceColumn> {
  return Object.fromEntries(
    (schemas[tool] ?? []).map((key) => [
      key,
      {
        label: locale === 'en' ? (labels[key] ?? key) : key,
        kind: key.endsWith('(VND)') ? 'money' : key === 'Đơn vị' ? 'unit' : QUANTITIES.includes(key) ? 'quantity' : undefined,
        unitKey: 'Đơn vị',
      },
    ]),
  );
}
export const sourceTitles: Record<string, { vi: string; en: string }> = {
  getSalesSummary: { vi: 'Báo cáo bán hàng', en: 'Sales report' },
  getExpenseSummary: { vi: 'Báo cáo chi phí', en: 'Expense report' },
  getTopSellingProducts: { vi: 'Sản phẩm bán chạy', en: 'Best-selling products' },
  getStoreRanking: { vi: 'Xếp hạng cửa hàng', en: 'Store ranking' },
  getRevenueComparison: { vi: 'So sánh doanh thu', en: 'Revenue comparison' },
  getStockStatus: { vi: 'Tình trạng tồn kho hiện tại', en: 'Current stock status' },
  getInventoryAlerts: { vi: 'Cảnh báo tồn kho đã lưu', en: 'Saved inventory alerts' },
  getReplenishmentSuggestions: { vi: 'Đề xuất nhập đang chờ duyệt', en: 'Pending purchase recommendations' },
  getForecastResults: { vi: 'Dự báo đã lưu', en: 'Saved forecasts' },
  getCustomerOrderStatus: { vi: 'Đơn khách đang mở', en: 'Open customer orders' },
  getModelStatus: { vi: 'Model ACTIVE', en: 'Active model' },
};
