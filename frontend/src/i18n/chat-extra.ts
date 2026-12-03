import { useLocale } from './provider';

/** Chat assistant copy added for Prompt 04 (states, provider errors, new suggestions). */
const vi = {
  states: {
    READY: 'Sẵn sàng (model có trong Ollama)', MODEL_MISSING: 'Chưa có model', OLLAMA_OFFLINE: 'Ollama chưa chạy',
    TIMEOUT: 'Ollama phản hồi chậm', BUSY: 'Ollama đang bận', CONFIG_INVALID: 'Cấu hình AI chưa đúng',
  } as Record<string, string>,
  geminiStates: {
    READY: 'Sẵn sàng · Gemini', QUOTA_COOLDOWN: 'Gemini tạm hết hạn mức · trả lời từ dữ liệu hệ thống',
    BUSY: 'Gemini đang quá tải · trả lời từ dữ liệu hệ thống', KEY_INVALID: 'API key Gemini không hợp lệ',
    NOT_CONFIGURED: 'Chưa cấu hình Gemini', OFFLINE: 'Chưa kết nối Gemini · trả lời từ dữ liệu hệ thống',
    TIMEOUT: 'Gemini phản hồi chậm', NO_MODEL: 'Chưa có model Gemini khả dụng',
  } as Record<string, string>,
  lastInference: (at: string, ms: number | null) => `Lần trả lời thật gần nhất: ${at}${ms === null ? '' : ` · ${(ms / 1000).toFixed(1)} giây`}`,
  noInference: 'Chưa có lần trả lời thật nào được ghi nhận.',
  availability: {
    NO_RECORDS: 'Không có bản ghi phù hợp', ZERO: 'Có dữ liệu · kết quả bằng 0', NOT_ALLOWED: 'Ngoài quyền của tài khoản',
    SOURCE_ERROR: 'Nguồn tạm thời lỗi',
  } as Record<string, string>,
  kinds: { ACTUAL: 'Số liệu thực ghi nhận', RULE: 'Quy tắc nghiệp vụ (không phải AI)', FORECAST: 'Dự báo đã lưu (ước tính)',
    MIXED: 'Quy tắc và dự báo', MODEL: 'Thông tin model' } as Record<string, string>,
  shown: (rows: number, total: number) => `Hiển thị ${rows}/${total}`,
  retry: 'Gửi lại', languageNote: '',
  suggestions: {
    today: ['Doanh thu hôm nay', 'Doanh thu hôm nay là bao nhiêu, tách tiền mặt và ZaloPay?'],
    stores: ['Xếp hạng cửa hàng', 'Cửa hàng nào có doanh thu cao nhất 7 ngày qua?'],
    top: ['Sản phẩm bán chạy', 'Top 5 sản phẩm bán chạy 30 ngày qua?'],
    stock: ['Hết hàng / chạm tối thiểu', 'SKU nào đang hết hàng hoặc chạm mức tối thiểu?'],
    replenish: ['Cần nhập gì', 'SKU nào cần nhập và nhập bao nhiêu?'],
    orders: ['Đơn khách đang mở', 'Có bao nhiêu đơn khách đang chờ xác nhận và đang giao?'],
    forecast: ['Dự báo 7 ngày', 'Cho tôi dự báo đã lưu cho 7 ngày tới.'],
  } as Record<string, [string, string]>,
};
type Copy = typeof vi;
const en: Copy = {
  states: {
    READY: 'Ready (model present in Ollama)', MODEL_MISSING: 'Model not installed', OLLAMA_OFFLINE: 'Ollama is not running',
    TIMEOUT: 'Ollama is slow to respond', BUSY: 'Ollama is busy', CONFIG_INVALID: 'AI configuration is invalid',
  },
  geminiStates: {
    READY: 'Ready · Gemini', QUOTA_COOLDOWN: 'Gemini quota reached · answering from system data',
    BUSY: 'Gemini is overloaded · answering from system data', KEY_INVALID: 'Gemini API key is invalid',
    NOT_CONFIGURED: 'Gemini is not configured', OFFLINE: 'Gemini not reachable · answering from system data',
    TIMEOUT: 'Gemini is slow to respond', NO_MODEL: 'No Gemini model available',
  },
  lastInference: (at, ms) => `Last real answer: ${at}${ms === null ? '' : ` · ${(ms / 1000).toFixed(1)} s`}`,
  noInference: 'No real answer recorded yet.',
  availability: {
    NO_RECORDS: 'No matching records', ZERO: 'Data exists · result is 0', NOT_ALLOWED: 'Outside this account\'s access',
    SOURCE_ERROR: 'Source temporarily failed',
  },
  kinds: { ACTUAL: 'Recorded figures', RULE: 'Business rule (not AI)', FORECAST: 'Saved forecast (estimate)',
    MIXED: 'Rules and forecast', MODEL: 'Model information' },
  shown: (rows, total) => `Showing ${rows}/${total}`,
  retry: 'Send again',
  languageNote: 'The assistant answers in Vietnamese; tables and labels follow the interface language.',
  suggestions: {
    today: ["Today's revenue", 'Doanh thu hôm nay là bao nhiêu, tách tiền mặt và ZaloPay?'],
    stores: ['Store ranking', 'Cửa hàng nào có doanh thu cao nhất 7 ngày qua?'],
    top: ['Best sellers', 'Top 5 sản phẩm bán chạy 30 ngày qua?'],
    stock: ['Out of stock / at minimum', 'SKU nào đang hết hàng hoặc chạm mức tối thiểu?'],
    replenish: ['What to restock', 'SKU nào cần nhập và nhập bao nhiêu?'],
    orders: ['Open customer orders', 'Có bao nhiêu đơn khách đang chờ xác nhận và đang giao?'],
    forecast: ['7-day forecast', 'Cho tôi dự báo đã lưu cho 7 ngày tới.'],
  },
};
export function useChatExtra() {
  const { locale } = useLocale();
  return locale === 'en' ? en : vi;
}
