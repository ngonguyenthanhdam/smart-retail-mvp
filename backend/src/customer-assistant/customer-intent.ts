/**
 * Deterministic reading of a customer's question. It decides which data the backend loads (never
 * the whole database) and lets basic questions be answered without Gemini.
 */
export type Intent = 'ORDER' | 'BASKET' | 'PRODUCT' | 'SALE' | 'BEST' | 'INTERNAL' | 'HELP' | 'GREETING' | 'OTHER';
/** Shopping need of a budget question (simple rules, no model). */
export type Need = 'BREAKFAST' | 'LUNCH' | 'DINNER' | 'DRINK' | 'HOUSEHOLD' | 'FOOD';
export type Reading = {
  intent: Intent;
  need: Need | null;
  budget: number | null;
  maxPrice: number | null;
  keywords: string[];
  concept: 'DRINK' | null;
  substitute: boolean;
  /** "Còn cái nào rẻ hơn không?": cheaper items like the product being discussed. */
  cheaper: boolean;
  orderNumber: string | null;
  language: 'vi' | 'en';
};

export const fold = (s: string) =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/\s+/g, ' ').trim();

const STOP = new Set(`toi minh em anh chi ban co the mua gi nao nhung cac loai cho voi duoi tren khong ko k nhe a oi cua hang
  san pham mat hang gia bao nhieu con het o dau dang nen va hay hoac la mot may it nhieu duoc can muon xem tim kiem giup nay do kia da
  dong nghin ngan vnd tien re dat hon nhat thay the vay sao roi chua nua thi khi tai ve tu den di lam gi ai khac nhau ban hang
  tam chi ngan sach dung du hien hom nay sang trua toi bua gia dinh nguoi an uong nhe
  what which where is are the a an do does you have sell sold price prices of in at store stores shop buy can i my for with under
  below any there how much available cost costs me some get need want please show find please item items product products`
  .split(/\s+/).filter(Boolean));

/** Amounts written as 50.000đ, 50k, 50 nghìn, 100 ngàn, 1 triệu, 1,5tr, 50000 VND. */
export function amounts(text: string): { value: number; index: number; explicit: boolean }[] {
  const t = fold(text);
  const out: { value: number; index: number; explicit: boolean }[] = [];
  for (const m of t.matchAll(/(\d+(?:[.,]\d+)*)\s*(k|nghin|ngan|trieu|tr|d|dong|vnd)?(?![a-z0-9])/g)) {
    const raw = m[1]!;
    const unit = m[2] ?? '';
    let value: number;
    if (/^\d{1,3}([.,]\d{3})+$/.test(raw)) value = Number(raw.replace(/[.,]/g, ''));
    else value = Number(raw.replace(',', '.'));
    if (!Number.isFinite(value)) continue;
    if (['k', 'nghin', 'ngan'].includes(unit)) value *= 1000;
    else if (['trieu', 'tr'].includes(unit)) value *= 1_000_000;
    const explicit = unit !== '';
    if (!explicit && value < 1000) continue; // "2 hộp", "top 5": not money
    if (value < 500 || value > 50_000_000) continue;
    out.push({ value: Math.round(value), index: m.index ?? 0, explicit });
  }
  return out;
}

export function language(text: string, hint?: string): 'vi' | 'en' {
  if (/[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/i.test(text)) return 'vi';
  const t = fold(text);
  if (/\b(what|which|where|how|my|order|price|store|buy|have|is|are|do|can|the|any)\b/.test(t)) return 'en';
  if (/\b(toi|cua|khong|hang|mua|gi|nao|bao nhieu|don)\b/.test(t)) return 'vi';
  return hint === 'en' ? 'en' : 'vi';
}

const ORDER = /(don hang|don cua toi|don toi|ma don|\bdh\d{6}|hang cua toi|giao (den|toi) dau|dang o dau|di den dau|toi dau roi|giai doan|xac nhan chua|duoc xac nhan|thanh toan (don )?chua|da thanh toan|tinh trang don|trang thai don|theo doi don|\b(nhung|cac|may) don\b|\bdon nao\b|\bdon (dang|da|chua)\b|dang giao|dang van chuyen|da giao chua|giao (hang )?chua|my order|order status|where is my|out for delivery|being delivered|been confirmed|have i paid|did i pay|track)/;
const HELP = /(lam sao|lam the nao|cach (dat|mua|thanh toan|tim|nhan|huy|dung)|huong dan|nhu the nao|the nao de|how (do|can|to)|zalopay|thanh toan khi nhan|\bcod\b|nhan tai cua hang|giao hang (nhu the nao|ra sao|mat bao lau)|dang ky|dang nhap|tai khoan|phuong thuc thanh toan|payment method)/;
const MAX_PRICE = /(duoi|khong qua|toi da|re hon|it hon|nho hon|thap hon|under|below|less than|cheaper than|<)\s*$/;
const BUY = /(mua (duoc )?(gi|nhung gi|nhung san pham nao|nhung mon nao)|nen mua|goi y|tu van|de xuat|bua sang|bua trua|bua toi|an sang|gia dinh|ngan sach|di cho|combo|what can i buy|suggest|recommend|budget|breakfast|lunch|dinner|family)/;
const DRINK = /(nuoc uong|do uong|thuc uong|giai khat|nuoc giai khat|drink|beverage)/;
/** Back-office data a customer may never see, whatever the wording (checked before anything else). */
export const INTERNAL = /(doanh thu|doanh so|loi nhuan|lai gop|lai lo|lo lai|gia von|gia nhap|chi phi|tien luong|luong nhan vien|nhan vien|nhan su|nguong ton|so luong ton|ton kho (bao nhieu|chinh xac|thuc te|noi bo)|con bao nhieu (cai|hop|chai|goi|kg|san pham|hang)|bao cao|thong ke|quan tri|admin|du lieu noi bo|khach hang khac|nguoi khac|don (hang )?cua (nguoi|khach)|revenue|profit|margin|cost price|purchase price|expense|salary|staff|employee|stock level|inventory level|how many (are )?(left|in stock)|other customer|sales report)/;
/** Questions about the assistant itself: answered as conversation, never as a product search. */
const SMALL_TALK = /^(ban (oi )?(la ai|ten (la )?gi|lam (duoc )?gi|giup (duoc )?gi|co the (lam|giup) (duoc )?gi|the nao|khoe khong|la (nguoi|robot|ai|may|chatbot))|who are you|what are you|what can you do|how are you|are you (a )?(bot|robot|human|ai))\b/;
const SALE = /(giam gia|khuyen mai|dang giam|uu dai|sale off|\bsale\b|on sale|discount|promotion|deal)/;
const BEST = /(ban chay|pho bien|mua nhieu nhat|nhieu nguoi mua|best ?sell|popular|top sell|hot nhat)/;
const NEEDS: [Need, RegExp][] = [
  ['BREAKFAST', /(bua sang|an sang|diem tam|breakfast)/],
  ['LUNCH', /(bua trua|an trua|com trua|lunch)/],
  ['DINNER', /(bua toi|an toi|com toi|bua com|nau com|nau an|dinner|family meal)/],
  ['HOUSEHOLD', /(do dung|gia dung|sinh hoat|ve sinh|giat|rua chen|lau nha|household|cleaning)/],
  ['DRINK', DRINK],
  ['FOOD', /(thuc pham|do an|mon an|an vat|food|snack)/],
];

export function read(text: string, hint?: string): Reading {
  const t = fold(text);
  const lang = language(text, hint);
  const money = amounts(text);
  let maxPrice: number | null = null;
  let budget: number | null = null;
  for (const a of money) {
    if (MAX_PRICE.test(t.slice(Math.max(0, a.index - 16), a.index))) maxPrice ??= a.value;
    else budget ??= a.value;
  }
  const orderNumber = text.toUpperCase().match(/\bDH\d{6}-[0-9A-F]{8}\b/)?.[0] ?? null;
  const concept = DRINK.test(t) ? 'DRINK' as const : null;
  const need = NEEDS.find(([, re]) => re.test(t))?.[0] ?? null;
  const substitute = /(thay the|thay vi|tuong tu|substitut|alternative|instead)/.test(t);
  // "khoảng 50k" (about) and "nước khoáng" (mineral) fold to the same word; "cái nào/gì" is not a product.
  const words = t.replace(/(?<!nuoc )\bkhoang\b/g, ' ').replace(/\bcai (nao|gi|khac|nay|kia|do)\b/g, ' $1');
  const cheaper = /(re hon|gia thap hon|cheaper|lower price)/.test(t) && maxPrice === null;
  const keywords = words.replace(/[^a-z0-9 ]/g, ' ').split(' ')
    .filter((w) => w.length >= 2 && (!STOP.has(w) || (w === 'chua' && /\b(ca|sua|canh|me|dua) chua\b/.test(t))) && !/^\d/.test(w) && !/^(dh\d+)$/.test(w));
  let intent: Intent;
  if (INTERNAL.test(t)) intent = 'INTERNAL';
  else if (orderNumber || ORDER.test(t)) intent = 'ORDER';
  else if (SALE.test(t)) intent = 'SALE';
  else if (BEST.test(t)) intent = 'BEST';
  else if (budget !== null && (BUY.test(t) || !keywords.length || /\b(co|voi|have|with)\b/.test(t))) intent = 'BASKET';
  else if (HELP.test(t)) intent = 'HELP';
  else if ((/^(xin chao|chao|hello|hi|hey|alo|cam on|thanks|thank you)\b/.test(t) && t.length <= 40) || SMALL_TALK.test(t)) intent = 'GREETING';
  else if (keywords.length || maxPrice !== null || concept || substitute || cheaper || /(cua hang|store|con hang|het hang|gia)/.test(t)) intent = 'PRODUCT';
  else intent = 'OTHER';
  return { intent, need, budget: intent === 'BASKET' ? budget : null, maxPrice, keywords, concept, substitute, cheaper, orderNumber, language: lang };
}

/** Wording of a follow-up about the product or basket discussed before (diacritics removed). */
const FOLLOW_UP = /^(con|the con|vay|thi sao|con gi|con nua)\b|\b(con (hang|khong|ko|nua|cai|loai|mon|gi)|thi sao|o dau|bao nhieu|gia|re hon|dat hon|cai khac|loai khac|mon khac|cua hang khac|cho khac|chi nhanh khac|thay the|tuong tu|mua them|lay them|so luong|what about|how about|other stores?|cheaper|how much|instead|similar)\b/;

/** A short follow-up ("còn cửa hàng khác thì sao?") keeps the topic of the previous question. */
export function followUp(current: Reading, previous: Reading | null, text: string): Reading {
  if (!previous || fold(text).length > 70) return current;
  if (['ORDER', 'HELP', 'GREETING', 'INTERNAL', 'SALE', 'BEST'].includes(current.intent)) return current;
  // "Có gì thay thế mặt hàng đã hết?" is about out-of-stock items in general, not the product discussed before.
  if (current.substitute && !current.keywords.length && /\bhet\b/.test(fold(text))) return current;
  if (current.intent === 'BASKET' && previous.intent === 'BASKET' && !current.keywords.length)
    return { ...previous, budget: current.budget, language: current.language };
  // A question without any product word continues the previous topic only when it reads like a follow-up
  // ("còn cửa hàng khác?", "giá bao nhiêu?"); "bạn là ai?" or "cảm ơn" is a new topic, never the product asked before.
  const continues = current.intent === 'PRODUCT' || FOLLOW_UP.test(fold(text));
  if (continues && (current.intent === 'OTHER' || (current.intent === 'PRODUCT' && !current.keywords.length && !current.concept && current.maxPrice === null))
      && (previous.intent === 'PRODUCT' || previous.intent === 'BASKET')) {
    // "rẻ hơn không?" after a basket keeps the basket; after a product it asks for cheaper similar products.
    return { ...previous, maxPrice: current.maxPrice ?? previous.maxPrice, substitute: current.substitute || previous.substitute, language: current.language,
      budget: current.budget ?? previous.budget, cheaper: current.cheaper && previous.intent === 'PRODUCT' };
  }
  if (current.intent === 'OTHER' && previous.intent === 'ORDER') return { ...current, intent: 'ORDER' };
  return current;
}

/** Product names matching the question's words (diacritics ignored); best matches only. */
export function matchNames<T extends { folded: string }>(items: T[], reading: Pick<Reading, 'keywords' | 'concept'>): T[] {
  if (reading.concept === 'DRINK') {
    const drink = /(nuoc khoang|nuoc cam|nuoc ngot|nuoc suoi|nuoc ep|nuoc tinh khiet|sua|tra|ca phe|bia|soda|nuoc tang luc|cola)/;
    const notDrink = /(rua|giat|lau|tay|xa vai|chua hop|dac)/;
    const found = items.filter((i) => drink.test(i.folded) && !notDrink.test(i.folded));
    if (found.length || !reading.keywords.length) return found;
  }
  if (!reading.keywords.length) return [];
  const scored = items.map((item) => {
    const words = item.folded.split(/[^a-z0-9]+/);
    const score = reading.keywords.filter((k) => words.includes(k) || (k.length >= 4 && item.folded.includes(k))).length;
    return { item, score };
  });
  const best = Math.max(0, ...scored.map((s) => s.score));
  // "nước khoáng" must not return every "nước ..." product: all words must match, or at least two of them.
  if (!best || (best < reading.keywords.length && best < 2)) return [];
  return scored.filter((s) => s.score === best).map((s) => s.item);
}

/**
 * Store named in the question ("cửa hàng Quận 1", "Q1", "chi nhánh Thủ Đức", "District 7"). The brand words
 * shared by every store name ("RetailSense") are not needed. Returns the store only when exactly one is named,
 * with the span of the original text that names it, so the product words of the question stay clean.
 */
export function mentionedStore<T extends { id: string; name: string }>(text: string, stores: T[]): { store: T; start: number; end: number } | null {
  const raw = text.normalize('NFC');
  // Same folding as fold() but without collapsing spaces, so positions match the original text.
  const t = raw.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase();
  if (t.length !== raw.length || !stores.length) return null;
  const names = stores.map((s) => fold(s.name).split(' '));
  const shared = names.length > 1 ? names[0]!.filter((w) => names.every((n) => n.includes(w))) : [];
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const hits: { store: T; start: number; end: number }[] = [];
  stores.forEach((store, i) => {
    const short = names[i]!.filter((w) => !shared.includes(w)).join(' ');
    if (!short) return;
    const forms = [esc(short).replace(/ /g, '\\s*')];
    const district = short.match(/^(?:quan|q\.?)\s*(\d+)$/);
    if (district) forms.push(`(?:quan|q\\.?|district|dist\\.?)\\s*${district[1]}`);
    const re = new RegExp(`(?:(?:cua hang|chi nhanh|store|branch)\\s+)?(?:${shared.map(esc).join('\\s+')}\\s+)?(?:${forms.join('|')})(?![a-z0-9])`, 'g');
    for (const m of t.matchAll(re)) {
      const before = t[(m.index ?? 0) - 1];
      if (before && /[a-z0-9]/.test(before)) continue;
      hits.push({ store, start: m.index ?? 0, end: (m.index ?? 0) + m[0].length });
    }
  });
  const distinct = new Set(hits.map((h) => h.store.id));
  if (distinct.size !== 1) return null;
  const first = hits[0]!;
  return { store: first.store, start: first.start, end: first.end };
}

/** The question without the words that name the store (they are not product words). */
export function withoutStore(text: string, mention: { start: number; end: number } | null) {
  if (!mention) return text;
  const raw = text.normalize('NFC');
  return raw.slice(0, mention.start) + ' '.repeat(mention.end - mention.start) + raw.slice(mention.end);
}
