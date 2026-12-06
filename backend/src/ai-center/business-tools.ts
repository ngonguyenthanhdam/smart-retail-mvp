import { HttpException, Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../database/prisma.service';
import type { AuthenticatedUser } from '../auth/auth.types';
import { AuthService } from '../auth/auth.service';
import { ReportsService } from '../reports/reports.service';
import { validSaleWhere } from '../reports/valid-sale';
import { AlertsService } from '../alerts/alerts.service';
import { ReplenishmentService } from '../replenishment/replenishment.service';
import { TrainingService } from './training.service';
import { bodyObject } from '../common/validation';
import { addDays, businessDate } from '../inventory/expiry';
import { sellableLotSql } from '../inventory/lot-eligibility';
import { demandWindow, savedSeries } from '../forecasts/forecast-period';
import { aiError, checkScope } from './ai-core';

/**
 * Read-only business tools for the internal assistant. Every tool reuses the read service or the
 * exact predicate of the business screen it mirrors, so the assistant and the screen agree:
 *  - sales/expenses/top products/store ranking: ReportsService.dashboard (VN day, valid invoices, voided expenses excluded);
 *  - stock status: the Dashboard low-stock predicate plus the sellable/held quantity of the inventory screen;
 *  - replenishment: ReplenishmentService.list(view=pending), i.e. the "Đề xuất nhập hàng" pending tab;
 *  - customer orders: customer_orders (Prompt 03); purchase orders are never counted as sales orders.
 * Scope is fixed by the session and re-checked against the current account on every call.
 */
type Spec = { name: string; description: string; args: 'range' | 'none' | 'days' };
const SPECS: Spec[] = [
  { name: 'getSalesSummary', args: 'range', description: 'Doanh thu (VND), giá vốn, lợi nhuận gộp và số hóa đơn hợp lệ trong khoảng ngày; tách tiền mặt và ZaloPay đã xác minh. Một ngày: from = to.' },
  { name: 'getTopSellingProducts', args: 'range', description: 'Tối đa 5 sản phẩm bán chạy theo số lượng trong khoảng ngày; mỗi sản phẩm giữ đơn vị riêng.' },
  { name: 'getStoreRanking', args: 'range', description: 'Xếp hạng cửa hàng theo doanh thu trong khoảng ngày. Chỉ ADMIN trong hội thoại toàn hệ thống.' },
  { name: 'getRevenueComparison', args: 'range', description: 'So sánh doanh thu khoảng ngày với khoảng liền trước cùng độ dài.' },
  { name: 'getExpenseSummary', args: 'range', description: 'Tổng chi phí trong khoảng ngày (không tính khoản đã hủy).' },
  { name: 'getStockStatus', args: 'none', description: 'Tồn kho hiện tại: SKU hết hàng để bán và SKU chạm/dưới mức tối thiểu, kèm tồn thực, có thể bán, đang giữ, đơn vị.' },
  { name: 'getReplenishmentSuggestions', args: 'none', description: 'Danh sách đề xuất nhập đang chờ duyệt (giống trang Đề xuất nhập hàng): SKU, số lượng, đơn vị, căn cứ quy tắc tháng/ngưỡng hoặc dự báo.' },
  { name: 'getForecastResults', args: 'days', description: 'Dự báo đã lưu cho 7 hoặc 30 ngày từ hôm nay; không chạy dự báo mới.' },
  { name: 'getCustomerOrderStatus', args: 'none', description: 'Số đơn khách đang mở theo bước: chờ xác nhận, đang chuẩn bị, sẵn sàng nhận, đang giao, giao chưa thành công, cần xử lý.' },
  { name: 'getInventoryAlerts', args: 'none', description: 'Cảnh báo tồn kho đã lưu ở lần kiểm tra trước (snapshot), không phải tồn hiện tại.' },
  { name: 'getModelStatus', args: 'none', description: 'Model dự báo ACTIVE và bằng chứng chất lượng được phép xem.' },
];
export const BUSINESS_TOOLS = SPECS.map(({ name, description, args }) => ({
  type: 'function',
  function: {
    name,
    description,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: args === 'range'
        ? { from: { type: 'string', description: 'Ngày đầu (giờ VN) YYYY-MM-DD' }, to: { type: 'string', description: 'Ngày cuối (giờ VN) YYYY-MM-DD' } }
        : args === 'days' ? { days: { type: 'integer', enum: [7, 30] } } : {},
      required: args === 'range' ? ['from', 'to'] : args === 'days' ? ['days'] : [],
    },
  },
}));
export const TOOL_NAMES = SPECS.map((s) => s.name);

export type Availability = {
  /** AVAILABLE: rows with data; ZERO: data exists, the asked count/total is 0; NO_RECORDS: nothing matches;
   *  NOT_ALLOWED: the role/scope may not see it; SOURCE_ERROR: the source failed now (no numbers). */
  state: 'AVAILABLE' | 'ZERO' | 'NO_RECORDS' | 'NOT_ALLOWED' | 'SOURCE_ERROR';
  records: number;
  firstDate: string | null;
  lastDate: string | null;
  message: string;
};
export type BusinessSource = {
  tool: string;
  scope: string;
  from: string | null;
  to: string | null;
  asOf: string;
  kind: 'ACTUAL' | 'RULE' | 'FORECAST' | 'MIXED' | 'MODEL';
  label: string;
  rows: Record<string, string | number | null>[];
  note?: string;
  /** Rows shown / rows matching, when the list is truncated. */
  shown?: { rows: number; total: number };
  availability?: Availability;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
function day(value: unknown, field: string) {
  if (typeof value !== 'string' || !DATE.test(value) || Number.isNaN(Date.parse(value + 'T00:00:00Z')) ||
      new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) !== value)
    aiError('INVALID_TOOL_ARGUMENTS', `${field} phải là ngày YYYY-MM-DD hợp lệ.`);
  return value;
}
/** Text from the database is data: strip control characters and cap its length before the model sees it. */
const text = (value: unknown, max = 120) =>
  value === null || value === undefined ? '' : [...String(value)].map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? ' ' : c)).join('').slice(0, max);
type Num = string | number | Prisma.Decimal;
const D = (v: Num) => new Prisma.Decimal(v);
const qty = (v: Num | null | undefined) => (v === null || v === undefined ? null : D(v).toFixed());
const BASIS: Record<string, string> = {
  MONTHLY: 'Quy tắc tháng', THRESHOLD: 'Ngưỡng tồn', MONTHLY_AND_THRESHOLD: 'Quy tắc tháng và ngưỡng tồn',
  FORECAST: 'Dự báo đã lưu', NONE: 'Không còn cần nhập',
};
const ORDER_STEPS: [string, string][] = [
  ['PLACED', 'Chờ xác nhận'], ['CONFIRMED', 'Đã xác nhận · đang chuẩn bị'], ['READY', 'Sẵn sàng nhận tại cửa hàng'],
  ['OUT_FOR_DELIVERY', 'Đang giao'], ['DELIVERY_FAILED', 'Giao chưa thành công'],
];

@Injectable()
export class BusinessTools {
  constructor(
    private readonly db: PrismaService,
    private readonly auth: AuthService,
    private readonly reports: ReportsService,
    private readonly alerts: AlertsService,
    private readonly training: TrainingService,
    private readonly replenishment: ReplenishmentService,
  ) {}

  async execute(name: string, input: unknown, sessionScope: string | null, user: AuthenticatedUser): Promise<BusinessSource> {
    // The current account (not the one that opened the session) decides access on every call.
    const actor = await this.auth.currentUser(user.id);
    checkScope(actor, sessionScope);
    const spec = SPECS.find((s) => s.name === name);
    if (!spec) aiError('ACCESS_DENIED', 'Công cụ không được cho phép.', 403);
    let args: Record<string, unknown>;
    try {
      args = bodyObject(input ?? {}, spec.args === 'range' ? ['from', 'to'] : spec.args === 'days' ? ['days'] : []);
    } catch {
      aiError('INVALID_TOOL_ARGUMENTS', 'Tham số công cụ không hợp lệ.');
    }
    const scope = sessionScope
      ? await this.db.location.findUnique({ where: { id: sessionScope }, select: { name: true, isActive: true, deletedAt: true } })
      : null;
    if (sessionScope && (!scope || scope.deletedAt || !scope.isActive)) aiError('ACCESS_DENIED', 'Cửa hàng không khả dụng.', 403);
    const result: BusinessSource = {
      tool: name, scope: text(scope?.name ?? 'Toàn hệ thống'), from: null, to: null,
      asOf: new Date().toISOString(), kind: 'ACTUAL', label: name, rows: [],
    };
    const scopeQuery = sessionScope ? { locationId: sessionScope } : {};
    if (spec.args === 'range') {
      const from = day(args.from, 'from');
      const to = day(args.to, 'to');
      if (from > to) aiError('INVALID_TOOL_ARGUMENTS', 'from phải trước hoặc bằng to.');
      if (Date.parse(to) - Date.parse(from) >= 366 * 86400000) aiError('INVALID_TOOL_ARGUMENTS', 'Khoảng ngày tối đa 366 ngày.');
      return this.period(name, { from, to }, result, scopeQuery, sessionScope, actor);
    }
    if (name === 'getStockStatus') return this.stock(result, sessionScope);
    if (name === 'getReplenishmentSuggestions') return this.suggestions(result, scopeQuery, actor);
    if (name === 'getCustomerOrderStatus') return this.orders(result, sessionScope);
    if (name === 'getForecastResults') return this.forecast(result, args.days, sessionScope);
    if (name === 'getInventoryAlerts') {
      const alerts = await this.alerts.list({ ...scopeQuery, status: 'OPEN', pageSize: '10' }, actor);
      result.label = 'Cảnh báo tồn kho đã lưu';
      result.rows = alerts.items.map((a) => ({
        'Sản phẩm': text(a.product?.name), 'Cửa hàng': text(a.location?.name), Loại: a.alertType, 'Mức độ': a.severity,
        'Nội dung': text(a.message, 200), 'Phát hiện': a.detectedAt.toISOString(),
      }));
      result.shown = { rows: result.rows.length, total: alerts.total };
      result.note = 'Cảnh báo ở lần kiểm tra đã lưu; không khẳng định tồn kho đã được đánh giá lại lúc trò chuyện. Dùng "Tình trạng tồn kho" cho số hiện tại.';
      result.availability = this.availability(result.rows.length ? 'AVAILABLE' : 'NO_RECORDS', alerts.total,
        result.rows.length ? `Có ${alerts.total} cảnh báo đang mở đã lưu.` : `Không có cảnh báo tồn kho đang mở đã lưu trong phạm vi ${result.scope}.`);
      return result;
    }
    return this.model(result, actor);
  }

  private availability(state: Availability['state'], records: number, message: string, firstDate: string | null = null, lastDate: string | null = null): Availability {
    return { state, records, firstDate, lastDate, message };
  }

  private async period(name: string, range: { from: string; to: string }, result: BusinessSource,
    scopeQuery: { locationId?: string }, sessionScope: string | null, actor: AuthenticatedUser): Promise<BusinessSource> {
    if (name === 'getStoreRanking' && (actor.role !== 'ADMIN' || sessionScope)) {
      result.label = 'Xếp hạng cửa hàng';
      result.from = range.from;
      result.to = range.to;
      result.availability = this.availability('NOT_ALLOWED', 0, actor.role !== 'ADMIN'
        ? 'Xếp hạng cửa hàng chỉ dành cho ADMIN. Tài khoản này chỉ xem số liệu của cửa hàng được phân quyền.'
        : 'Hội thoại này giới hạn trong một cửa hàng. Tạo hội thoại "Toàn hệ thống" để xếp hạng cửa hàng.');
      return result;
    }
    const report = await this.reports.dashboard({ ...range, ...scopeQuery }, actor);
    result.from = report.from;
    result.to = report.to;
    if (name === 'getSalesSummary') {
      result.label = 'Báo cáo bán hàng';
      const row = (method: string, m: { revenue: string; cogs: string; grossProfit: string; invoices: number }) => ({
        'Phương thức': method, 'Doanh thu (VND)': m.revenue, 'Giá vốn (VND)': m.cogs, 'Lợi nhuận gộp (VND)': m.grossProfit, 'Hóa đơn': m.invoices,
      });
      result.rows = [row('Tất cả', report.metrics)];
      if (report.metrics.invoices) {
        for (const [method, label] of [['CASH', 'Tiền mặt'], ['ZALOPAY', 'ZaloPay đã xác minh']] as const) {
          const part = await this.reports.dashboard({ ...range, ...scopeQuery, paymentMethod: method }, actor);
          if (part.metrics.invoices) result.rows.push(row(label, part.metrics));
        }
      }
    }
    if (name === 'getExpenseSummary') {
      result.label = 'Báo cáo chi phí';
      result.rows = [{ 'Chi phí (VND)': report.metrics.expenses }];
    }
    if (name === 'getTopSellingProducts') {
      result.label = 'Sản phẩm bán chạy';
      result.rows = report.topProducts.slice(0, 5).map((p, i) => ({
        Hạng: i + 1, Mã: text(p.sku, 60), 'Sản phẩm': text(p.name), 'Số lượng': qty(p.quantity), 'Đơn vị': p.unit,
      }));
      result.shown = { rows: result.rows.length, total: report.topProducts.length };
      result.note = `Xếp theo trị số lượng bán; không cộng hoặc so sánh kg với cái như cùng đơn vị.${report.topProducts.length > 5 ? ' Chỉ hiển thị 5 sản phẩm đầu.' : ''}`;
    }
    if (name === 'getStoreRanking') {
      result.label = 'Xếp hạng cửa hàng';
      const stores = report.storeComparison ?? [];
      result.rows = stores.slice(0, 10).map((s, i) => ({
        Hạng: i + 1, 'Cửa hàng': text(s.name), 'Doanh thu (VND)': s.revenue, 'Lợi nhuận gộp (VND)': s.grossProfit,
      }));
      result.shown = { rows: result.rows.length, total: stores.length };
      result.note = `Cùng số liệu bảng so sánh cửa hàng của Dashboard; xếp theo doanh thu hóa đơn hợp lệ.${stores.length > 10 ? ' Chỉ hiển thị 10 cửa hàng đầu.' : ''}`;
    }
    if (name === 'getRevenueComparison') {
      const days = Math.round((Date.parse(report.to) - Date.parse(report.from)) / 86400000) + 1;
      const previous = await this.reports.dashboard({ from: addDays(report.from, -days), to: addDays(report.from, -1), ...scopeQuery }, actor);
      const change = D(report.metrics.revenue).sub(previous.metrics.revenue);
      result.label = 'So sánh doanh thu';
      result.rows = [{
        'Kỳ này (VND)': report.metrics.revenue, 'Kỳ trước (VND)': previous.metrics.revenue, 'Chênh lệch (VND)': change.toFixed(2),
        'Thay đổi (%)': D(previous.metrics.revenue).isZero() ? null : change.div(previous.metrics.revenue).mul(100).toFixed(2),
        'Từ ngày kỳ trước': previous.from, 'Đến ngày kỳ trước': previous.to,
      }];
    }
    result.note = [result.note, 'Nguồn là bản ghi hiện có, có thể gồm dữ liệu demo/mô phỏng; không chứng minh đây là giao dịch thực ngoài đời.'].filter(Boolean).join(' ');
    const expense = name === 'getExpenseSummary';
    const records = expense
      ? await this.db.expense.count({ where: { ...scopeQuery, voidedAt: null, expenseDate: { gte: new Date(report.from), lte: new Date(report.to) } } })
      : report.metrics.invoices;
    let firstDate: string | null = null;
    let lastDate: string | null = null;
    if (!records) {
      if (expense) {
        const r = await this.db.expense.aggregate({ where: { ...scopeQuery, voidedAt: null }, _min: { expenseDate: true }, _max: { expenseDate: true } });
        firstDate = r._min.expenseDate?.toISOString().slice(0, 10) ?? null;
        lastDate = r._max.expenseDate?.toISOString().slice(0, 10) ?? null;
      } else {
        const r = await this.db.sale.aggregate({ where: { ...scopeQuery, ...validSaleWhere }, _min: { soldAt: true }, _max: { soldAt: true } });
        firstDate = r._min.soldAt ? businessDate(r._min.soldAt) : null;
        lastDate = r._max.soldAt ? businessDate(r._max.soldAt) : null;
      }
    }
    result.availability = this.availability(records ? 'AVAILABLE' : 'NO_RECORDS', records, records
      ? `Có ${records} ${expense ? 'khoản chi' : 'hóa đơn'} trong khoảng ngày được hỏi.`
      : `Không tìm thấy ${expense ? 'khoản chi' : 'hóa đơn hoàn tất'} từ ${report.from} đến ${report.to} trong phạm vi ${result.scope}. ${lastDate ? `Bản ghi gần nhất: ${lastDate}.` : 'Phạm vi này chưa có bản ghi nghiệp vụ tương ứng.'} Không đủ căn cứ kết luận số thực tế bằng 0. CSV ở Dữ liệu huấn luyện không ghi vào nguồn nghiệp vụ này.`,
      firstDate, lastDate);
    return result;
  }

  private async stock(result: BusinessSource, sessionScope: string | null): Promise<BusinessSource> {
    const today = businessDate();
    const scope = sessionScope ? Prisma.sql`AND sp.location_id = ${sessionScope}::uuid` : Prisma.empty;
    type Row = { product: string; sku: string; store: string; unit: string | null; onHand: string; sellable: string; held: string; min: string; low: boolean; out: boolean };
    // Low = Dashboard "lowStockPairs" (active pair, on-hand <= min). Out of stock = nothing sellable now:
    // sellable lots minus wallet reservations and customer-order holds is 0.
    const rows = await this.db.$queryRaw<Row[]>(Prisma.sql`
      WITH pairs AS (
        SELECT p.name AS product, p.sku, loc.name AS store, u.code AS unit, sp.location_id, sp.product_id,
          COALESCE(b.current_quantity, 0) AS on_hand, COALESCE(sp.min_stock_level, 0) AS min,
          (SELECT COALESCE(SUM(il.quantity_on_hand), 0) FROM inventory_lots il
            WHERE il.location_id = sp.location_id AND il.product_id = sp.product_id AND ${sellableLotSql('il', today)}) AS lots,
          (SELECT COALESCE(SUM(r.quantity), 0) FROM payment_reservations r JOIN inventory_lots il ON il.id = r.lot_id
            WHERE il.location_id = sp.location_id AND il.product_id = sp.product_id) +
          (SELECT COALESCE(SUM(h.quantity), 0) FROM customer_order_holds h JOIN inventory_lots il ON il.id = h.lot_id
            WHERE il.location_id = sp.location_id AND il.product_id = sp.product_id) AS held
        FROM store_products sp JOIN products p ON p.id = sp.product_id JOIN locations loc ON loc.id = sp.location_id
        LEFT JOIN units u ON u.id = p.base_unit_id
        LEFT JOIN v_inventory_balance b ON b.location_id = sp.location_id AND b.product_id = sp.product_id
        WHERE sp.is_active = true AND p.is_active = true AND p.deleted_at IS NULL AND loc.deleted_at IS NULL AND loc.is_active = true ${scope})
      SELECT product, sku, store, unit, on_hand::text AS "onHand", GREATEST(lots - held, 0)::text AS sellable, held::text AS held,
        min::text AS min, on_hand <= min AS low, lots - held <= 0 AS out
      FROM pairs WHERE on_hand <= min OR lots - held <= 0
      ORDER BY (lots - held <= 0) DESC, (on_hand - min) ASC, store, sku`);
    const counted = await this.db.$queryRaw<{ pairs: number }[]>(Prisma.sql`
      SELECT COUNT(*)::int AS pairs FROM store_products sp JOIN products p ON p.id = sp.product_id JOIN locations loc ON loc.id = sp.location_id
      WHERE sp.is_active = true AND p.is_active = true AND p.deleted_at IS NULL AND loc.deleted_at IS NULL AND loc.is_active = true ${scope}`);
    const pairs = counted[0]?.pairs ?? 0;
    const out = rows.filter((r) => r.out).length;
    const low = rows.filter((r) => r.low).length;
    result.label = 'Tình trạng tồn kho hiện tại';
    result.to = today;
    result.rows = rows.slice(0, 15).map((r) => ({
      'Sản phẩm': text(r.product), Mã: text(r.sku, 60), 'Cửa hàng': text(r.store),
      'Tồn thực tế': qty(r.onHand), 'Có thể bán': qty(r.sellable), 'Đang giữ': qty(r.held), 'Tồn tối thiểu': qty(r.min), 'Đơn vị': r.unit,
      'Tình trạng': r.out && r.low ? 'Hết hàng để bán · chạm/dưới tối thiểu' : r.out ? 'Hết hàng để bán (còn tồn nhưng đang giữ/bị khóa)' : 'Chạm/dưới tối thiểu',
    }));
    result.shown = { rows: result.rows.length, total: rows.length };
    result.note = `Hết hàng để bán = tồn lô bán được trừ hàng đang giữ (thanh toán ví, đơn khách) bằng 0. Chạm/dưới tối thiểu = tồn thực tế <= mức tối thiểu của cửa hàng (cùng chỉ số "cặp tồn thấp" trên Dashboard: ${low}). Hết hàng để bán: ${out}. ${rows.length > 15 ? `Chỉ hiển thị 15/${rows.length} SKU.` : ''}`.trim();
    result.availability = rows.length
      ? this.availability('AVAILABLE', rows.length, `${low} SKU chạm/dưới tối thiểu, ${out} SKU hết hàng để bán trong ${pairs} SKU đang kinh doanh.`)
      : this.availability(pairs ? 'ZERO' : 'NO_RECORDS', 0, pairs
        ? `Có ${pairs} SKU đang kinh doanh; hiện không SKU nào hết hàng hoặc chạm mức tối thiểu.`
        : `Phạm vi ${result.scope} chưa có SKU đang kinh doanh.`);
    return result;
  }

  private async suggestions(result: BusinessSource, scopeQuery: { locationId?: string }, actor: AuthenticatedUser): Promise<BusinessSource> {
    const list = await this.replenishment.list({ view: 'pending', pageSize: '10', ...scopeQuery }, actor);
    result.label = 'Đề xuất nhập đang chờ duyệt';
    result.rows = list.items.map((r) => {
      const basis = r.basis;
      const monthly = `Tháng ${r.monthlyBasis?.periodStart.toISOString().slice(0, 7) ?? '?'}: quy tắc ${r.monthlyBasis?.rule ?? '?'}, nền ${qty(r.monthlyBasis?.revisedBaseQuantity ?? r.monthlyBasis?.baseQuantity) ?? '?'}`;
      const threshold = `tồn ${qty(r.currentStockSnapshot)} + đang về ${qty(r.incomingStockSnapshot)} so với tối thiểu ${qty(r.minStockSnapshot) ?? '?'}, an toàn ${qty(r.safetyStockSnapshot)}`;
      const detail = basis === 'MONTHLY' ? monthly
        : basis === 'MONTHLY_AND_THRESHOLD' ? `${monthly}; ${threshold}`
          : basis === 'THRESHOLD' ? threshold[0]!.toUpperCase() + threshold.slice(1)
            : `Dự báo ${qty(r.forecast.predictedQuantity) ?? '?'} cho ${new Date(r.forecast.periodStart).toISOString().slice(0, 10)}→${new Date(r.forecast.periodEnd).toISOString().slice(0, 10)}`;
      return {
        'Sản phẩm': text(r.product.name), Mã: text(r.product.sku, 60), 'Cửa hàng': text(r.location.name),
        'Đề xuất': qty(r.recommendedQuantity), 'Đơn vị': r.product.baseUnit?.code ?? null,
        'Số lượng nhập': r.expectedPurchaseQuantity, 'Đơn vị nhập': r.product.purchaseUnit?.code ?? null,
        'Căn cứ': BASIS[basis] ?? basis, 'Loại nguồn': basis === 'FORECAST' ? 'Dự báo' : 'Quy tắc', 'Chi tiết căn cứ': text(detail, 200),
      };
    });
    const forecasts = result.rows.filter((r) => r['Loại nguồn'] === 'Dự báo').length;
    result.kind = forecasts === 0 ? 'RULE' : forecasts === result.rows.length ? 'FORECAST' : 'MIXED';
    result.shown = { rows: result.rows.length, total: list.total };
    result.note = `Cùng danh sách "Chờ duyệt" của trang Đề xuất nhập hàng. Quy tắc tháng/ngưỡng là quy tắc nghiệp vụ, không phải dự báo AI. Trợ lý không tạo đề xuất hay phiếu nhập.${list.total > result.rows.length ? ` Chỉ hiển thị ${result.rows.length}/${list.total} đề xuất mới nhất.` : ''}`;
    result.availability = list.total
      ? this.availability('AVAILABLE', list.total, `Có ${list.total} đề xuất nhập đang chờ duyệt.`)
      : this.availability('ZERO', 0, `Hiện không có đề xuất nhập nào đang chờ duyệt trong phạm vi ${result.scope}.`);
    return result;
  }

  private async orders(result: BusinessSource, sessionScope: string | null): Promise<BusinessSource> {
    const where = { status: 'OPEN', ...(sessionScope ? { locationId: sessionScope } : {}) };
    const grouped = await this.db.customerOrder.groupBy({ by: ['locationId', 'fulfillmentStatus'], where, _count: { _all: true } });
    const attention = await this.db.customerOrder.groupBy({
      by: ['locationId'], _count: { _all: true },
      where: { ...(sessionScope ? { locationId: sessionScope } : {}), OR: [
        { paymentStatus: { in: ['REVIEW_REQUIRED', 'REFUND_REQUIRED', 'REFUND_FAILED'] } }, { status: 'OPEN', cancelRequestedAt: { not: null } },
      ] },
    });
    const stores = new Map((await this.db.location.findMany({
      where: { id: { in: [...new Set([...grouped, ...attention].map((g) => g.locationId))] } }, select: { id: true, name: true },
    })).map((l) => [l.id, text(l.name)]));
    result.label = 'Đơn khách đang mở';
    result.to = businessDate();
    for (const [status, label] of ORDER_STEPS)
      for (const g of grouped.filter((x) => x.fulfillmentStatus === status))
        result.rows.push({ 'Cửa hàng': stores.get(g.locationId) ?? '', 'Trạng thái': label, 'Số đơn': g._count._all });
    for (const g of attention)
      result.rows.push({ 'Cửa hàng': stores.get(g.locationId) ?? '', 'Trạng thái': 'Cần xử lý (đối soát/hoàn tiền/yêu cầu hủy)', 'Số đơn': g._count._all });
    const open = grouped.reduce((n, g) => n + g._count._all, 0);
    const any = await this.db.customerOrder.count({ where: sessionScope ? { locationId: sessionScope } : {} });
    result.note = 'Chỉ đơn khách đặt qua web, đếm theo bước hiện tại. Phiếu nhập hàng nhà cung cấp không tính là đơn bán.';
    result.availability = open || attention.length
      ? this.availability('AVAILABLE', open, `Có ${open} đơn khách đang mở.`)
      : this.availability(any ? 'ZERO' : 'NO_RECORDS', 0, any
        ? `Có lịch sử đơn khách nhưng hiện 0 đơn đang mở trong phạm vi ${result.scope}.`
        : `Phạm vi ${result.scope} chưa có đơn khách nào.`);
    return result;
  }

  private async forecast(result: BusinessSource, rawDays: unknown, sessionScope: string | null): Promise<BusinessSource> {
    const days = rawDays ?? 7;
    if (days !== 7 && days !== 30) aiError('INVALID_TOOL_ARGUMENTS', 'Chỉ đọc cửa sổ dự báo 7 hoặc 30 ngày.');
    const from = businessDate();
    const to = addDays(from, days - 1);
    Object.assign(result, { kind: 'FORECAST', from, to, label: 'Dự báo đã lưu' });
    const scopeQuery = sessionScope ? { locationId: sessionScope } : {};
    const runs = await this.db.forecastRun.findMany({
      where: { status: 'COMPLETED', ...(sessionScope ? { forecasts: { some: { locationId: sessionScope } } } : {}) },
      orderBy: { startedAt: 'desc' }, take: 5,
      include: { forecasts: { where: scopeQuery, include: { product: { include: { baseUnit: true } }, location: true } } },
    });
    const seen = new Set<string>();
    let total = 0;
    let first: string | null = null;
    let last: string | null = null;
    for (const run of runs)
      for (const series of savedSeries(run.dailyPredictions)) {
        if (sessionScope && series.locationId !== sessionScope) continue;
        for (const d of series.daily) {
          if (!first || d.date < first) first = d.date;
          if (!last || d.date > last) last = d.date;
        }
        const key = `${series.locationId}/${series.productId}`;
        if (seen.has(key)) continue;
        const window = demandWindow(run.dailyPredictions, series.locationId, series.productId, from, days);
        const item = run.forecasts.find((f) => f.locationId === series.locationId && f.productId === series.productId);
        if (!window || !item) continue;
        seen.add(key);
        total++;
        if (result.rows.length >= 10) continue;
        result.rows.push({
          'Sản phẩm': text(item.product.name), 'Cửa hàng': text(item.location.name), 'Lượng dự kiến': window.quantity.toFixed(4),
          'Đơn vị': item.product.baseUnit?.code ?? '', 'Doanh thu dự kiến (VND)': window.quantity.mul(item.estimatedUnitPrice).toFixed(2),
          'Nguồn dữ liệu': series.dataSource, Model: run.modelVersion, 'Chạy lúc': run.startedAt.toISOString(),
        });
      }
    result.shown = { rows: result.rows.length, total };
    result.note = `Chỉ chuỗi đã lưu phủ đủ ${days} ngày từ ${from}. Đây là ước tính, chưa chứng minh độ chính xác tại cửa hàng; trợ lý không chạy dự báo mới.${total > 10 ? ` Chỉ hiển thị 10/${total} chuỗi.` : ''}`;
    result.availability = total
      ? this.availability('AVAILABLE', total, `Có ${total} chuỗi dự báo phủ đủ ${from} → ${to}.`, first, last)
      : this.availability('NO_RECORDS', 0, runs.length && first
        ? `Không có dự báo đã lưu phủ đủ ${from} → ${to}. Dữ liệu dự báo hiện có từ ${first} đến ${last}; cập nhật ở trang Dự báo bán hàng.`
        : `Chưa có dự báo đã lưu trong phạm vi ${result.scope}; cập nhật ở trang Dự báo bán hàng.`, first, last);
    return result;
  }

  private async model(result: BusinessSource, actor: AuthenticatedUser): Promise<BusinessSource> {
    const info = await this.training.active();
    result.kind = 'MODEL';
    result.label = 'Model ACTIVE';
    result.rows = [{ 'Phiên bản': info.model_version, 'Thuật toán': info.algorithm, 'Độ chính xác cửa hàng thực tế': 'Chưa được chứng minh' }];
    if (actor.role === 'ADMIN') {
      const validation = info.validation as
        | { test?: Record<string, { by_unit?: Record<string, { daily: { wape: number | null; mae: number; rmse: number; bias: number | null } }> }> }
        | undefined;
      for (const horizon of ['7', '30'])
        for (const [unit, metrics] of Object.entries(validation?.test?.[horizon]?.by_unit ?? {}))
          result.rows.push({
            'Phiên bản': info.model_version, 'Cửa sổ (ngày)': Number(horizon), 'Đơn vị nguồn': unit,
            'WAPE (%)': metrics.daily.wape === null ? null : Number((metrics.daily.wape * 100).toFixed(4)),
            MAE: metrics.daily.mae, RMSE: metrics.daily.rmse,
            'Bias (%)': metrics.daily.bias === null ? null : Number((metrics.daily.bias * 100).toFixed(4)),
          });
      result.note = `Đánh giá test độc lập trên ${String(info.validation_source)}; không phải bằng chứng độ chính xác tại cửa hàng RetailSense.`;
    }
    return result;
  }

  /** A source that failed now: no numbers, explicit state (never a fake zero). */
  static failed(tool: string, scope: string, error: unknown): BusinessSource {
    const status = error instanceof HttpException ? error.getStatus() : 500;
    return {
      tool, scope, from: null, to: null, asOf: new Date().toISOString(), kind: 'ACTUAL', label: tool, rows: [],
      availability: { state: 'SOURCE_ERROR', records: 0, firstDate: null, lastDate: null,
        message: `Nguồn "${tool}" tạm thời lỗi (${status}); chưa có số liệu để trả lời phần này. Hãy thử lại sau.` },
    };
  }
}
