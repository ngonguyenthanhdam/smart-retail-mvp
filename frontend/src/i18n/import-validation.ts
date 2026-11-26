import { localizeFeedback } from './feedback';
import type { Locale } from './types';

const vietnameseFields: Record<string, string> = {
  "Amount": "Số tiền",
  "Order date": "Ngày đặt",
  "Receipt date": "Ngày nhận",
  "Sale date": "Ngày bán",
  "Expense date": "Ngày phát sinh",
  "Expiry date": "Ngày hết hạn",
  "Received date": "Ngày nhận lô",
  "Opening balance time": "Mốc chốt tồn",
  "Total line COGS": "Tổng giá vốn của dòng",
  "Invoice discount": "Chiết khấu hóa đơn",
  "Invoice total": "Tổng tiền hóa đơn",
  "Opening quantity": "Số lượng tồn đầu kỳ",
  "Cost per base unit": "Giá vốn theo đơn vị cơ sở",
  "Cost per purchase unit": "Đơn giá nhập",
  "Product SKU": "SKU sản phẩm",
  "Sale reference": "Mã hóa đơn",
  "Purchase reference": "Mã phiếu nhập",
  "Expense reference": "Mã chi phí",
  "Expense type": "Loại chi phí",
  "Historical purchase status": "Trạng thái phiếu nhập lịch sử",
  "Payment method": "Phương thức thanh toán",
  "Purchase quantity": "Số lượng nhập",
  "Quantity": "Số lượng",
  "Unit price": "Đơn giá bán",
  "Selling price": "Giá bán",
  "Name": "Tên",
  "Code": "Mã",
  "Default selling price": "Giá bán mặc định",
  "Default cost": "Giá vốn tham khảo",
  "Minimum stock": "Tồn tối thiểu",
  "Safety stock": "Tồn an toàn"
};

export function localizeImportIssue(message: string, locale: Locale): string {
    const prefix = /^(Entire invoice rejected|Entire purchase rejected|Row (\d+)): ([\s\S]*)$/.exec(message);
    if (prefix && locale === 'vi') {
      const label = prefix[2] ? `Dòng ${prefix[2]}` : prefix[1].includes('invoice') ? 'Hóa đơn bị từ chối' : 'Phiếu nhập bị từ chối';
      return `${label} · ${localizeImportIssue(prefix[3], locale)}`;
    }
    if (locale === 'vi') {
      const numeric = /^(.*?) must be a non-negative decimal with at most (\d+) decimal places\.$/.exec(message);
      if (numeric) return `${vietnameseFields[numeric[1]] ?? numeric[1]} · Nhập số không âm, tối đa ${numeric[2]} chữ số thập phân.`;
      const duplicate = /^Duplicate (\w+) in this file\.$/.exec(message);
      if (duplicate) return `Trùng trường ${duplicate[1]} trong tệp.`;
      const choice = /^(.*?) must be one of: (.*)\.$/.exec(message);
      if (choice) return `${vietnameseFields[choice[1]] ?? choice[1]} · Giá trị được chấp nhận gồm ${choice[2]}.`;
      const required = /^(.*?) is required and must not exceed (\d+) characters\.$/.exec(message);
      if (required) return `${vietnameseFields[required[1]] ?? required[1]} · Bắt buộc nhập, tối đa ${required[2]} ký tự.`;
      const date = /^(.*?) must be (?:a valid (?:YYYY-MM-DD date|date from 1900 onward)|an ISO timestamp with timezone)\.$/.exec(message);
      if (date) return `${vietnameseFields[date[1]] ?? date[1]} · Kiểm tra ngày YYYY-MM-DD hoặc thời điểm ISO có múi giờ, từ năm 1900.`;
    }
    return localizeFeedback(message, locale);
}
