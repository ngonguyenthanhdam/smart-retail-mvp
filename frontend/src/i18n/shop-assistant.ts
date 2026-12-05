import { useLocale } from './provider';

const vi = {
  open: 'Trợ lý mua sắm', title: 'Trợ lý mua sắm', close: 'Đóng trợ lý', reset: 'Cuộc trò chuyện mới',
  ready: 'Sẵn sàng', limited: 'Tra cứu từ dữ liệu cửa hàng', fromStore: 'Từ dữ liệu cửa hàng', fromAi: 'Trợ lý AI · Gemini', placeholder: 'Hỏi về sản phẩm, giá, đơn hàng…',
  send: 'Gửi', thinking: 'Đang tìm câu trả lời…', welcome: 'Xin chào! Mình có thể gợi ý món theo ngân sách, tìm sản phẩm và cửa hàng còn hàng, xem trạng thái đơn hàng của bạn hoặc hướng dẫn đặt hàng.',
  basketAt: (store: string) => `Giỏ hàng gợi ý tại ${store}`, product: 'Sản phẩm', qty: 'SL', unitPrice: 'Đơn giá', lineTotal: 'Thành tiền',
  total: 'Tổng giỏ đề xuất', budget: 'Ngân sách', remaining: 'Còn lại', trimmed: 'Đã bớt số lượng để không vượt ngân sách.',
  basketNote: 'Giá theo cửa hàng ở thời điểm hiện tại. Bạn tự thêm sản phẩm vào giỏ nếu muốn mua.',
  inStock: 'Còn hàng', outOfStock: 'Tạm hết hàng', viewOrder: 'Xem đơn', items: (n: number) => `${n} sản phẩm`,
  error: 'Chưa gửi được câu hỏi. Vui lòng thử lại.', tooLong: 'Câu hỏi tối đa 500 ký tự.', suggestions: 'Gợi ý câu hỏi',
  defaults: ['Với 50.000đ tôi có thể mua gì cho bữa sáng?', 'Có những loại nước uống nào dưới 10.000đ?', 'Cửa hàng nào còn sữa tươi?', 'Đơn hàng của tôi đang ở giai đoạn nào?', 'Làm sao thanh toán bằng ZaloPay?'],
};
type Copy = typeof vi;
const en: Copy = {
  open: 'Shopping assistant', title: 'Shopping assistant', close: 'Close assistant', reset: 'New conversation',
  ready: 'Ready', limited: 'Answering from store data', fromStore: 'From store data', fromAi: 'AI assistant · Gemini', placeholder: 'Ask about products, prices, orders…',
  send: 'Send', thinking: 'Looking that up…', welcome: 'Hi! I can suggest items for your budget, find products and stores that have them, check your order status or explain how to order.',
  basketAt: (store) => `Suggested basket at ${store}`, product: 'Product', qty: 'Qty', unitPrice: 'Unit price', lineTotal: 'Amount',
  total: 'Basket total', budget: 'Budget', remaining: 'Remaining', trimmed: 'Quantities were reduced to stay within your budget.',
  basketNote: 'Current store prices. Add the items to your cart yourself if you want to buy them.',
  inStock: 'In stock', outOfStock: 'Out of stock', viewOrder: 'View order', items: (n) => `${n} item${n === 1 ? '' : 's'}`,
  error: 'Could not send your question. Please try again.', tooLong: 'Questions are limited to 500 characters.', suggestions: 'Suggested questions',
  defaults: ['What can I buy for breakfast with 50,000 VND?', 'Which drinks cost under 10,000 VND?', 'Which store has fresh milk?', 'Where is my order now?', 'How do I pay with ZaloPay?'],
};
export function useAssistantCopy() {
  const { locale } = useLocale();
  return { t: locale === 'en' ? en : vi, locale };
}
