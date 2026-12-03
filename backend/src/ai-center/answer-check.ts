import type { BusinessSource } from './business-tools';

/**
 * Grounding check for a model answer against the source tables it was given.
 * A number in the answer is accepted only when a cell in the sources has the same value AND
 *  - its column matches what the text says the number is (VND, %, invoices, orders, a quantity unit);
 *  - its row belongs to the store/product the same sentence names (if the sentence names one).
 * Dates must be dates of the sources. Anything else makes the answer ungrounded.
 */
type Cell = { value: string; column: string; unit: string | null; entities: string[]; rows: number };

const canon = (value: string) => {
  const [whole, fraction = ''] = value.split('.');
  const w = whole!.replace(/^0+(?=\d)/, '');
  const f = fraction.replace(/0+$/, '');
  return f ? `${w}.${f}` : w;
};
/** All plausible readings of a number written in Vietnamese or English style. */
export function readings(token: string): string[] {
  const out = new Set<string>();
  if (/^\d+$/.test(token)) out.add(canon(token));
  if (/^\d+\.\d+$/.test(token)) out.add(canon(token));
  if (/^\d+,\d+$/.test(token)) out.add(canon(token.replace(',', '.')));
  if (/^\d{1,3}(\.\d{3})+$/.test(token)) out.add(canon(token.replaceAll('.', '')));
  if (/^\d{1,3}(,\d{3})+$/.test(token)) out.add(canon(token.replaceAll(',', '')));
  if (/^\d{1,3}(\.\d{3})+,\d+$/.test(token)) out.add(canon(token.replaceAll('.', '').replace(',', '.')));
  if (/^\d{1,3}(,\d{3})+\.\d+$/.test(token)) out.add(canon(token.replaceAll(',', '')));
  return [...out];
}
const lower = (s: string) => s.normalize('NFC').toLowerCase();
const NUMERIC = /^-?\d+(?:\.\d+)?$/;
const ENTITY_COLUMNS = ['Sản phẩm', 'Cửa hàng', 'Mã', 'Phương thức', 'Trạng thái'];

function index(sources: BusinessSource[]) {
  const cells: Cell[] = [];
  const entities = new Set<string>();
  const units = new Set<string>();
  const dates = new Set<string>();
  const addDate = (v: unknown) => {
    if (typeof v === 'string') for (const d of v.match(/\d{4}-\d{2}-\d{2}/g) ?? []) dates.add(d);
  };
  for (const s of sources) {
    entities.add(lower(s.scope));
    [s.from, s.to, s.asOf, s.note, s.availability?.message, s.availability?.firstDate, s.availability?.lastDate].forEach(addDate);
    for (const row of s.rows) {
      const names = ENTITY_COLUMNS.flatMap((c) => (typeof row[c] === 'string' && row[c] ? [lower(row[c] as string)] : []));
      names.forEach((n) => entities.add(n));
      const unit = typeof row['Đơn vị'] === 'string' ? lower(row['Đơn vị']) : null;
      const purchaseUnit = typeof row['Đơn vị nhập'] === 'string' ? lower(row['Đơn vị nhập']) : null;
      if (unit) units.add(unit);
      if (purchaseUnit) units.add(purchaseUnit);
      for (const [column, raw] of Object.entries(row)) {
        addDate(raw);
        const value = typeof raw === 'number' ? String(raw) : typeof raw === 'string' && NUMERIC.test(raw) ? raw : null;
        if (value === null) {
          // Numbers inside text cells (e.g. "Tháng 2026-11: nền 40") are allowed only for that row's entities.
          if (typeof raw === 'string')
            for (const n of raw.match(/\d+(?:\.\d+)?/g) ?? [])
              cells.push({ value: canon(n), column, unit: null, entities: [lower(s.scope), ...names], rows: s.rows.length });
          continue;
        }
        cells.push({
          value: canon(value.replace(/^-/, '')), column,
          unit: column === 'Số lượng nhập' ? purchaseUnit : unit,
          entities: [lower(s.scope), ...names], rows: s.rows.length,
        });
      }
    }
    // Counts stated in availability messages ("Có 3 hóa đơn") are facts of that source.
    for (const n of s.availability?.message.match(/\d+/g) ?? [])
      cells.push({ value: canon(n), column: 'availability', unit: null, entities: [lower(s.scope)], rows: s.rows.length });
    if (s.shown) for (const n of [s.shown.rows, s.shown.total]) cells.push({ value: String(n), column: 'count', unit: null, entities: [lower(s.scope)], rows: s.rows.length });
  }
  return { cells, entities: [...entities].filter(Boolean).sort((a, b) => b.length - a.length), units, dates };
}

/** Unit words people write in answers, folded to one key per unit (diacritics removed, aliases joined). */
const UNIT_ALIASES: Record<string, string> = {
  kg: 'kg', kgs: 'kg', kilogram: 'kg', ky: 'kg', ki: 'kg', g: 'g', gram: 'g', gam: 'g',
  pc: 'pc', pcs: 'pc', cai: 'pc', chiec: 'pc', piece: 'pc', l: 'l', lit: 'l', liter: 'l', ml: 'ml',
  hop: 'hop', box: 'hop', chai: 'chai', bottle: 'chai', lon: 'lon', can: 'lon', goi: 'goi', pack: 'goi',
  thung: 'thung', carton: 'thung', bao: 'bao', tui: 'tui', bo: 'bo', vi: 'vi', qua: 'qua', trai: 'qua', hu: 'hu', loc: 'loc',
};
const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
/** A unit code from the source (e.g. "KG", "PC", or a test code "KG1234") or a written unit word. */
export function unitKey(value: string | null | undefined) {
  if (!value) return null;
  const f = fold(value).replace(/\d+$/, '');
  const last = f.includes('-') ? f.split('-').pop()! : f;
  return UNIT_ALIASES[f] ?? UNIT_ALIASES[last] ?? f;
}

type Kind = 'money' | 'percent' | 'invoices' | 'orders' | 'unit' | 'rank' | 'any';
function kindOf(after: string, before: string, units: Set<string>): { kind: Kind; unit?: string } {
  const next = lower(after).trimStart();
  if (/^(vnd|vnđ|đồng|₫|đ\b)/.test(next)) return { kind: 'money' };
  if (next.startsWith('%')) return { kind: 'percent' };
  if (/^(hóa đơn|hoá đơn)/.test(next)) return { kind: 'invoices' };
  if (/^đơn\b/.test(next)) return { kind: 'orders' };
  const word = next.match(/^([^\s.,;:()]+)/)?.[1];
  if (word && (units.has(word) || UNIT_ALIASES[fold(word)])) return { kind: 'unit', unit: word };
  if (/(top|hạng|thứ|#)\s*$/.test(lower(before))) return { kind: 'rank' };
  return { kind: 'any' };
}
function fits(cell: Cell, kind: Kind, unit?: string) {
  if (kind === 'money') return cell.column.includes('(VND)');
  if (kind === 'percent') return cell.column.includes('%');
  if (kind === 'invoices') return cell.column === 'Hóa đơn' || cell.column === 'availability';
  if (kind === 'orders') return cell.column === 'Số đơn' || cell.column === 'availability';
  if (kind === 'unit') return unitKey(cell.unit) === unitKey(unit) && !cell.column.includes('(VND)') && !['Hóa đơn', 'Số đơn', 'Hạng'].includes(cell.column);
  if (kind === 'rank') return cell.column === 'Hạng' || cell.column === 'count';
  return true;
}

export function checkAnswer(answer: string, sources: BusinessSource[], question = '') {
  const { cells, entities, units, dates } = index(sources);
  // Numbers the user wrote ("7 ngày", "top 5", "tháng 11") may be repeated in the answer.
  const asked = new Set((question.match(/\d+(?:[.,]\d+)*/g) ?? []).flatMap(readings));
  const problems: string[] = [];
  // Dates: ISO or d/m/yyyy must be a date of the sources.
  let rest = answer.replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (m) => {
    if (!dates.has(m)) problems.push(`ngày ${m}`);
    return ' ';
  });
  rest = rest.replace(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g, (m, d: string, mo: string, y: string) => {
    const iso = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`;
    if (!dates.has(iso)) problems.push(`ngày ${m}`);
    return ' ';
  });
  rest = rest.replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, ' ');
  for (const sentence of rest.split(/(?<=[.!?;])\s+|\n+/)) {
    const said = lower(sentence);
    const mentioned = entities.filter((e) => e.length >= 3 && said.includes(e));
    for (const match of sentence.matchAll(/\d+(?:[.,]\d+)*/g)) {
      const token = match[0];
      const at = match.index ?? 0;
      const { kind, unit } = kindOf(sentence.slice(at + token.length, at + token.length + 24), sentence.slice(Math.max(0, at - 8), at), units);
      // "400.000 VND" is four hundred thousand dong in Vietnamese: never read it as 400 for money.
      const values = kind === 'money' && /^\d{1,3}(\.\d{3})+$/.test(token) ? [canon(token.replaceAll('.', ''))] : readings(token);
      let candidates = cells.filter((c) => values.includes(c.value) && fits(c, kind, unit));
      if (mentioned.length) candidates = candidates.filter((c) => c.entities.some((e) => mentioned.includes(e)));
      if (candidates.length) continue;
      if (kind !== 'money' && values.some((v) => asked.has(v))) continue;
      // Small ordinal/count words ("top 5", "3 sản phẩm") are fine when they do not exceed the rows shown.
      const n = Number(values[0]);
      if ((kind === 'any' || kind === 'rank') && Number.isInteger(n) && n > 0 && n <= Math.max(0, ...cells.map((c) => c.rows))) continue;
      problems.push(`${token}${unit ? ' ' + unit : ''}${mentioned.length ? ' (' + mentioned.join(', ') + ')' : ''}`);
    }
  }
  return { ok: problems.length === 0, problems };
}

/** A plain Vietnamese answer built only from the source tables (used when the model text is not grounded). */
export function describeSources(sources: BusinessSource[]) {
  const lines: string[] = [];
  for (const s of sources) {
    const state = s.availability?.state;
    const period = s.from ? ` (${s.from}${s.to && s.to !== s.from ? ` → ${s.to}` : ''})` : '';
    if (state && state !== 'AVAILABLE') {
      lines.push(`${s.label} · ${s.scope}${period}: ${s.availability!.message}`);
      continue;
    }
    const r = s.rows;
    if (s.tool === 'getSalesSummary') {
      const all = r[0]!;
      lines.push(`${s.label} · ${s.scope}${period}: doanh thu ${all['Doanh thu (VND)']} VND, ${all['Hóa đơn']} hóa đơn, giá vốn ${all['Giá vốn (VND)']} VND, lợi nhuận gộp ${all['Lợi nhuận gộp (VND)']} VND.`);
      for (const m of r.slice(1)) lines.push(`- ${m['Phương thức']}: ${m['Doanh thu (VND)']} VND, ${m['Hóa đơn']} hóa đơn.`);
    } else if (s.tool === 'getExpenseSummary') {
      lines.push(`${s.label} · ${s.scope}${period}: chi phí ${r[0]?.['Chi phí (VND)']} VND.`);
    } else if (s.tool === 'getRevenueComparison') {
      const c = r[0]!;
      lines.push(`${s.label} · ${s.scope}${period}: kỳ này ${c['Kỳ này (VND)']} VND, kỳ trước (${c['Từ ngày kỳ trước']} → ${c['Đến ngày kỳ trước']}) ${c['Kỳ trước (VND)']} VND, chênh lệch ${c['Chênh lệch (VND)']} VND${c['Thay đổi (%)'] === null ? '' : ` (${c['Thay đổi (%)']}%)`}.`);
    } else {
      lines.push(`${s.label} · ${s.scope}${period}:`);
      for (const row of r.slice(0, 10)) {
        const item = (k: string) => (row[k] === null || row[k] === undefined || row[k] === '' ? null : String(row[k]));
        if (s.tool === 'getTopSellingProducts') lines.push(`- ${item('Hạng')}. ${item('Sản phẩm')}: ${item('Số lượng')} ${item('Đơn vị') ?? ''}`.trimEnd());
        else if (s.tool === 'getStoreRanking') lines.push(`- ${item('Hạng')}. ${item('Cửa hàng')}: ${item('Doanh thu (VND)')} VND`);
        else if (s.tool === 'getStockStatus') lines.push(`- ${item('Sản phẩm')} @ ${item('Cửa hàng')}: tồn ${item('Tồn thực tế')}, có thể bán ${item('Có thể bán')}, tối thiểu ${item('Tồn tối thiểu')} ${item('Đơn vị') ?? ''} · ${item('Tình trạng')}`);
        else if (s.tool === 'getReplenishmentSuggestions') lines.push(`- ${item('Sản phẩm')} @ ${item('Cửa hàng')}: ${item('Đề xuất')} ${item('Đơn vị') ?? ''}${item('Số lượng nhập') ? ` (${item('Số lượng nhập')} ${item('Đơn vị nhập') ?? ''})` : ''} · ${item('Căn cứ')}`);
        else if (s.tool === 'getCustomerOrderStatus') lines.push(`- ${item('Cửa hàng')}: ${item('Trạng thái')} ${item('Số đơn')} đơn`);
        else if (s.tool === 'getForecastResults') lines.push(`- ${item('Sản phẩm')} @ ${item('Cửa hàng')}: ${item('Lượng dự kiến')} ${item('Đơn vị') ?? ''} (ước tính)`);
        else if (s.tool === 'getInventoryAlerts') lines.push(`- ${item('Sản phẩm')} @ ${item('Cửa hàng')}: ${item('Loại')} · ${item('Mức độ')}`);
        else if (s.tool === 'getModelStatus') lines.push(`- ${item('Phiên bản')} · ${item('Thuật toán') ?? `${item('Đơn vị nguồn')} ${item('Cửa sổ (ngày)')} ngày, WAPE ${item('WAPE (%)')}%`}`);
      }
      if (s.shown && s.shown.total > s.shown.rows) lines.push(`(Hiển thị ${s.shown.rows}/${s.shown.total}.)`);
    }
  }
  return lines.join('\n');
}
