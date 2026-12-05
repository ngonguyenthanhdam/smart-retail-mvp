import { addDays, businessDate } from '../inventory/expiry';

/**
 * Deterministic reading of an ADMIN/STORE_MANAGER question: which read-only business tools answer it
 * and for which period. The backend runs these tools first, so Gemini usually answers in ONE call
 * (and the assistant can still answer with the source tables when Gemini is unavailable).
 */
export type RoutedCall = { name: string; arguments: Record<string, unknown> };
export type Period = { from: string; to: string };

export const fold = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/\s+/g, ' ').trim();

const iso = (y: number, m: number, d: number) =>
  `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
const valid = (value: string) => !Number.isNaN(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
const monthEnd = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const ENGLISH_MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** A period written in the question (Vietnamese or English), or null. */
export function periodOf(question: string, today = businessDate()): Period | null {
  const t = fold(question);
  const [y, m] = today.split('-').map(Number) as [number, number];
  const isoDates = [...t.matchAll(/\b(\d{4}-\d{2}-\d{2})\b/g)].map((x) => x[1]!).filter(valid);
  const vnDates = [...t.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g)]
    .map((x) => iso(Number(x[3]), Number(x[2]), Number(x[1]))).filter(valid);
  const dates = [...isoDates, ...vnDates].sort();
  if (dates.length >= 2) return { from: dates[0]!, to: dates[dates.length - 1]! };
  if (dates.length === 1) return { from: dates[0]!, to: dates[0]! };
  const monthRange = (mm: number, yy: number) => {
    const end = iso(yy, mm, monthEnd(yy, mm));
    return { from: iso(yy, mm, 1), to: end > today ? today : end };
  };
  const month = t.match(/\bthang (\d{1,2})(?:[/ ](?:nam )?(\d{4}))?\b/);
  if (month && Number(month[1]) >= 1 && Number(month[1]) <= 12) {
    const mm = Number(month[1]);
    return monthRange(mm, month[2] ? Number(month[2]) : mm > m ? y - 1 : y);
  }
  const english = t.match(/\b(january|february|march|april|may|june|july|august|september|october|november|december)(?: (\d{4}))?\b/);
  if (english) {
    const mm = ENGLISH_MONTHS.indexOf(english[1]!) + 1;
    return monthRange(mm, english[2] ? Number(english[2]) : mm > m ? y - 1 : y);
  }
  if (/\b(hom nay|today|ngay nay)\b/.test(t)) return { from: today, to: today };
  if (/\b(hom qua|yesterday)\b/.test(t)) return { from: addDays(today, -1), to: addDays(today, -1) };
  const days = t.match(/\b(\d{1,3}) ?(ngay|days?)\b/);
  if (days && Number(days[1]) >= 1 && Number(days[1]) <= 366) return { from: addDays(today, 1 - Number(days[1])), to: today };
  const weekday = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7; // Monday = 0
  if (/\b(tuan nay|this week)\b/.test(t)) return { from: addDays(today, -weekday), to: today };
  if (/\b(tuan truoc|tuan qua|last week)\b/.test(t)) return { from: addDays(today, -weekday - 7), to: addDays(today, -weekday - 1) };
  if (/\b(thang nay|this month)\b/.test(t)) return { from: iso(y, m, 1), to: today };
  if (/\b(thang truoc|last month)\b/.test(t)) {
    const py = m === 1 ? y - 1 : y;
    const pm = m === 1 ? 12 : m - 1;
    return { from: iso(py, pm, 1), to: iso(py, pm, monthEnd(py, pm)) };
  }
  if (/\b(nam nay|this year)\b/.test(t)) return { from: iso(y, 1, 1), to: today };
  return null;
}

type Topic = { tool: string; test: RegExp; defaultDays?: number };
/** Order matters: at most three tools are prefetched. */
const TOPICS: Topic[] = [
  { tool: 'getStoreRanking', test: /(xep hang|cua hang nao|so sanh (cac |giua cac )?cua hang|giua cac cua hang|store ranking|which store|compare stores)/, defaultDays: 30 },
  { tool: 'getRevenueComparison', test: /(so voi|so sanh|tang hay giam|tang giam|ky truoc|compare|growth|versus|\bvs\b)/ },
  { tool: 'getSalesSummary', test: /(doanh thu|doanh so|ban duoc|loi nhuan|lai gop|gia von|hoa don|tien mat|zalopay|revenue|sales|profit|margin|invoice|cogs)/ },
  { tool: 'getExpenseSummary', test: /(chi phi|khoan chi|expense|cost of operation|operating cost)/ },
  { tool: 'getTopSellingProducts', test: /(ban chay|top|best ?sell|ban nhieu|popular)/, defaultDays: 30 },
  { tool: 'getStockStatus', test: /(ton kho|het hang|sap het|toi thieu|con bao nhieu hang|stock|inventory|out of stock)/ },
  { tool: 'getReplenishmentSuggestions', test: /(nhap hang|can nhap|de xuat nhap|nhap them|bo sung hang|restock|replenish|reorder)/ },
  { tool: 'getForecastResults', test: /(du bao|forecast|predict)/ },
  { tool: 'getCustomerOrderStatus', test: /(don hang|don khach|don dang|giao hang|dang giao|cho xac nhan|order|deliver)/ },
  { tool: 'getInventoryAlerts', test: /(canh bao|alert)/ },
  { tool: 'getModelStatus', test: /(mo hinh|model|wape|do chinh xac)/ },
];

/** Topics of a question (tool names), at most three. */
export function topicsOf(question: string) {
  const t = fold(question);
  const found = TOPICS.filter((topic) => topic.test.test(t)).map((topic) => topic.tool);
  // "Lợi nhuận" needs both the gross profit (sales) and the expenses of the same period.
  if (/(loi nhuan|profit)/.test(t) && found.includes('getSalesSummary') && !found.includes('getExpenseSummary')) found.push('getExpenseSummary');
  // A ranking already carries revenue per store; a comparison already carries both periods.
  const set = new Set(found);
  if (set.has('getRevenueComparison') && set.has('getStoreRanking') && /cua hang|store/.test(t)) set.delete('getRevenueComparison');
  if (set.has('getRevenueComparison')) set.delete('getSalesSummary');
  return [...set].slice(0, 3);
}

/**
 * Calls to prefetch for this question. A short follow-up without a topic ("còn hôm qua?") reuses the
 * topics of the previous user question; a follow-up without a period reuses the previous period.
 */
export function routeAdminQuestion(question: string, previous: string | null, today = businessDate()): RoutedCall[] {
  let topics = topicsOf(question);
  let period = periodOf(question, today);
  const t0 = fold(question);
  // A follow-up names a new period ("còn hôm qua?"), starts like one ("còn…", "thế còn…", "what about…") or is very short.
  // Small talk ("bạn là ai?", "cảm ơn") is never a follow-up: no data is read for it.
  const smallTalk = /^(xin chao|chao|hello|hi|hey|cam on|thanks|thank you|ok|oke|ban la ai|ban ten (la )?gi|ban lam (duoc )?gi|ban giup (duoc )?gi|who are you|what can you do|what are you)\b/.test(t0);
  const followUp = !smallTalk && (!!period || /^(con|the con|vay|con lai|what about|how about|and)\b/.test(t0) || t0.length <= 25);
  if (!topics.length && previous && followUp) {
    topics = topicsOf(previous);
    period = period ?? periodOf(previous, today);
  } else if (topics.length && !period && previous && fold(question).length <= 80 && topicsOf(previous).length) {
    period = periodOf(previous, today);
  }
  const t = fold(question);
  return topics.map((tool) => {
    const spec = TOPICS.find((x) => x.tool === tool)!;
    if (tool === 'getForecastResults') return { name: tool, arguments: { days: /\b30\b|thang|month/.test(t) ? 30 : 7 } };
    if (['getStockStatus', 'getReplenishmentSuggestions', 'getCustomerOrderStatus', 'getInventoryAlerts', 'getModelStatus'].includes(tool))
      return { name: tool, arguments: {} };
    const range = period ?? (spec.defaultDays ? { from: addDays(today, 1 - spec.defaultDays), to: today } : { from: today, to: today });
    return { name: tool, arguments: { from: range.from, to: range.to } };
  });
}
