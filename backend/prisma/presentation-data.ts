/**
 * Presentation dataset for RetailSense (3 stores in Ho Chi Minh City, about 40 products, six months
 * of history ending now). DESTRUCTIVE: every business table is emptied first; roles, migrations
 * and ADMIN accounts are kept. Run it through Reset-Presentation-Data.bat, which backs up first.
 *
 *   node dist/prisma/presentation-data.js --confirm-reset
 *
 * Phase A (one transaction, rolled back on any error): master data, purchases and inventory lots,
 * POS sales with FIFO cost of goods sold, ZaloPay receipts, online orders, promotions, expenses and
 * confirmed sales-history coverage. Every stock movement is simulated lot by lot, so on-hand
 * quantities, COGS and revenue reconcile exactly.
 * Phase B (the application's own services): month close, threshold and monthly recommendations,
 * forecasts from the active ML model, forecast recommendations, a few manager decisions, open
 * customer orders and the final inventory-alert evaluation.
 */
import 'reflect-metadata';
import 'dotenv/config';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { join, resolve } from 'node:path';
import { hash } from 'bcrypt';
import { PrismaPg } from '@prisma/adapter-pg';
import { NestFactory } from '@nestjs/core';
import { Prisma, PrismaClient } from '../generated/prisma/client';
import { AppModule } from '../src/app.module';
import { AlertsService } from '../src/alerts/alerts.service';
import { ForecastsService } from '../src/forecasts/forecasts.service';
import { OrdersService } from '../src/orders/orders.service';
import { ReplenishmentCycleService } from '../src/replenishment/replenishment-cycle.service';
import { ReplenishmentService } from '../src/replenishment/replenishment.service';
import { PurchasesService } from '../src/purchases/purchases.service';

// ----------------------------------------------------------------------------- configuration
const PASSWORD = '12345678';
const SEED = 20261206;
const CHUNK = 2000;
const HOUR = 3600_000;
const DAY = 24 * HOUR;

type Unit = { code: string; name: string; symbol: string; fraction: boolean };
const UNITS: Unit[] = [
  { code: 'CAI', name: 'Cái', symbol: 'cái', fraction: false },
  { code: 'LON', name: 'Lon', symbol: 'lon', fraction: false },
  { code: 'CHAI', name: 'Chai', symbol: 'chai', fraction: false },
  { code: 'HOP', name: 'Hộp', symbol: 'hộp', fraction: false },
  { code: 'GOI', name: 'Gói', symbol: 'gói', fraction: false },
  { code: 'TUI', name: 'Túi', symbol: 'túi', fraction: false },
  { code: 'LY', name: 'Ly', symbol: 'ly', fraction: false },
  { code: 'VI', name: 'Vỉ', symbol: 'vỉ', fraction: false },
  { code: 'KG', name: 'Kilôgam', symbol: 'kg', fraction: true },
  { code: 'THUNG', name: 'Thùng', symbol: 'thùng', fraction: false },
];

const CATEGORIES: { code: string; name: string; children?: { code: string; name: string }[] }[] = [
  { code: 'DM01', name: 'Thịt', children: [
    { code: 'DM01-01', name: 'Gà' }, { code: 'DM01-02', name: 'Heo' }, { code: 'DM01-03', name: 'Bò' }] },
  { code: 'DM02', name: 'Đồ uống', children: [{ code: 'DM02-01', name: 'Nước' }, { code: 'DM02-02', name: 'Sữa' }] },
  { code: 'DM03', name: 'Rau củ' },
  { code: 'DM04', name: 'Trái cây' },
  { code: 'DM05', name: 'Thực phẩm khô' },
  { code: 'DM06', name: 'Đồ gia dụng' },
  { code: 'DM07', name: 'Hải sản' },
  { code: 'DM08', name: 'Trứng' },
  { code: 'DM09', name: 'Bánh mì & bánh' },
];

/** kind: F = fresh (delivered three times a week), S = semi-fresh, D = dry/packaged. */
type ProductDef = {
  name: string; unit: string; buy: string; ratio: number; price: number; costRatio: number;
  image: string; category: string; rate: number; kind: 'F' | 'S' | 'D'; avgKg?: number;
};
const P = (name: string, unit: string, buy: string, ratio: number, price: number, costRatio: number,
  image: string, category: string, rate: number, kind: 'F' | 'S' | 'D' = 'D', avgKg?: number): ProductDef =>
  ({ name, unit, buy, ratio, price, costRatio, image, category, rate, kind, avgKg });
const img = (file: string) => `/assets/products/${file}`;
/** Product photo when the file is present in frontend/public/assets/products, else the category illustration. */
const withFallback = (file: string, key: string) =>
  existsSync(resolve(__dirname, '..', '..', '..', 'frontend', 'public', 'assets', 'products', file)) ? img(file) : key;
const PRODUCTS: ProductDef[] = [
  P('Nước khoáng có ga 330 ml', 'LON', 'THUNG', 24, 8000, 0.66, img('01_nuoc_khoang_co_ga_330ml.png'), 'DM02-01', 14),
  P('Nước cam có ga 330 ml', 'LON', 'THUNG', 24, 11000, 0.67, img('02_nuoc_cam_co_ga_330ml.png'), 'DM02-01', 12),
  P('Sữa tươi 250 ml', 'HOP', 'THUNG', 48, 9000, 0.72, img('03_sua_tuoi_250ml.png'), 'DM02-02', 18),
  P('Gạo túi 1 kg', 'TUI', 'THUNG', 10, 28000, 0.76, img('04_gao_tui_1kg.png'), 'DM05', 5),
  P('Mì ăn liền', 'GOI', 'THUNG', 30, 4500, 0.72, img('05_mi_an_lien.png'), 'DM05', 25),
  P('Bánh mì sandwich', 'CAI', 'CAI', 1, 18000, 0.64, img('06_banh_mi.png'), 'DM09', 8, 'F'),
  P('Chuối', 'KG', 'KG', 1, 25000, 0.64, img('07_chuoi.png'), 'DM04', 4, 'F', 0.9),
  P('Cà chua', 'KG', 'KG', 1, 30000, 0.63, img('08_ca_chua.png'), 'DM03', 3, 'F', 0.6),
  P('Cà rốt', 'KG', 'KG', 1, 24000, 0.64, img('09_ca_rot.png'), 'DM03', 2.5, 'S', 0.5),
  P('Trứng gà hộp 10 quả', 'HOP', 'THUNG', 12, 34000, 0.75, img('10_trung_dong_hop.png'), 'DM08', 6),
  P('Đậu phộng rang hộp 200 g', 'HOP', 'THUNG', 24, 25000, 0.68, img('11_dau_phong_dong_hop.png'), 'DM05', 3),
  P('Khoai tây', 'KG', 'KG', 1, 26000, 0.65, img('12_khoai_tay.png'), 'DM03', 2.5, 'S', 0.7),
  P('Cá basa phi lê', 'KG', 'KG', 1, 110000, 0.71, img('13_ca_phi_le.png'), 'DM07', 1.5, 'D', 0.6),
  P('Thịt gà phi lê', 'KG', 'KG', 1, 95000, 0.73, img('14_thit_ga.png'), 'DM01-01', 2, 'D', 0.7),
  P('Sữa chua hộp', 'HOP', 'THUNG', 48, 7000, 0.70, img('15_sua_chua.png'), 'DM02-02', 16),
  P('Dầu ăn 1 lít', 'CHAI', 'THUNG', 12, 52000, 0.79, img('16_dau_an_1_lit.png'), 'DM05', 3),
  P('Nước rửa chén 750 ml', 'CHAI', 'THUNG', 12, 32000, 0.72, img('17_nuoc_rua_chen_750_ml.png'), 'DM06', 2.5),
  P('Táo', 'KG', 'KG', 1, 55000, 0.68, img('18_tao.png'), 'DM04', 2, 'S', 0.8),
  P('Cà phê gói 250 g', 'GOI', 'THUNG', 20, 65000, 0.71, img('19_ca_phe_goi_250_g.png'), 'DM05', 1.5),
  P('Khăn giấy hộp', 'HOP', 'THUNG', 30, 18000, 0.69, img('20_khan_giay_hop.png'), 'DM06', 4),
  P('Nước suối 500 ml', 'CHAI', 'THUNG', 24, 5000, 0.62, withFallback('21_nuoc_suoi_500ml.png', 'drinks'), 'DM02-01', 30),
  P('Trà xanh đóng chai 455 ml', 'CHAI', 'THUNG', 24, 10000, 0.68, withFallback('22_tra_xanh_dong_chai_455ml.png', 'drinks'), 'DM02-01', 15),
  P('Nước tăng lực 250 ml', 'LON', 'THUNG', 24, 12000, 0.69, withFallback('23_nuoc_tang_luc_250ml.png', 'drinks'), 'DM02-01', 10),
  P('Sữa tươi tiệt trùng 1 lít', 'HOP', 'THUNG', 12, 34000, 0.77, withFallback('24_sua_tuoi_tiet_trung_1l.png', 'milk'), 'DM02-02', 4),
  P('Sữa đậu nành 200 ml', 'HOP', 'THUNG', 36, 6500, 0.68, withFallback('25_sua_dau_nanh_200ml.png', 'milk'), 'DM02-02', 10),
  P('Mì ly hải sản', 'LY', 'THUNG', 24, 9000, 0.71, withFallback('26_mi_ly_hai_san.png', 'noodles'), 'DM05', 10),
  P('Phở bò ăn liền', 'GOI', 'THUNG', 30, 8000, 0.71, withFallback('27_pho_bo_an_lien.png', 'noodles'), 'DM05', 6),
  P('Gạo ST25 túi 5 kg', 'TUI', 'THUNG', 4, 175000, 0.80, withFallback('28_gao_st25_tui_5kg.png', 'rice'), 'DM05', 0.8),
  P('Bánh quy bơ hộp 300 g', 'HOP', 'THUNG', 12, 45000, 0.69, withFallback('29_banh_quy_bo_hop_300g.png', 'bakery'), 'DM09', 1.5),
  P('Bánh bông lan cuộn', 'CAI', 'THUNG', 24, 12000, 0.67, withFallback('30_banh_bong_lan_cuon.png', 'bakery'), 'DM09', 7),
  P('Cá ngừ đóng hộp 140 g', 'HOP', 'THUNG', 48, 28000, 0.72, withFallback('31_ca_ngu_dong_hop_140g.png', 'canned'), 'DM05', 2.5),
  P('Pate gan heo hộp 150 g', 'HOP', 'THUNG', 48, 22000, 0.70, withFallback('32_pate_gan_heo_150g.png', 'canned'), 'DM05', 2),
  P('Xúc xích heo 175 g', 'GOI', 'THUNG', 40, 21000, 0.70, withFallback('33_xuc_xich_heo_175g.png', 'meat'), 'DM01-02', 5),
  P('Bò viên đông lạnh 500 g', 'GOI', 'THUNG', 20, 69000, 0.73, withFallback('34_bo_vien_dong_lanh_500g.png', 'meat'), 'DM01-03', 1.2),
  P('Tôm thẻ đông lạnh 500 g', 'GOI', 'THUNG', 10, 135000, 0.75, withFallback('35_tom_the_dong_lanh_500g.png', 'seafood'), 'DM07', 0.8),
  P('Trứng vịt vỉ 10 quả', 'VI', 'THUNG', 10, 42000, 0.75, withFallback('36_trung_vit_vi_10_qua.png', 'eggs'), 'DM08', 2),
  P('Tỏi Lý Sơn 200 g', 'GOI', 'THUNG', 25, 28000, 0.66, withFallback('37_toi_ly_son_200g.png', 'vegetables'), 'DM03', 1.5),
  P('Hành tím túi 300 g', 'TUI', 'THUNG', 25, 18000, 0.65, withFallback('38_hanh_tim_tui_300g.png', 'vegetables'), 'DM03', 2),
  P('Cam sành', 'KG', 'KG', 1, 35000, 0.64, withFallback('39_cam_sanh.png', 'fruit'), 'DM04', 2.5, 'S', 1.2),
  P('Bột giặt 3 kg', 'TUI', 'THUNG', 4, 135000, 0.78, withFallback('40_bot_giat_3kg.png', 'household'), 'DM06', 0.8),
];

type StoreDef = {
  code: string; name: string; address: string; district: string; target: number; exclude: number[];
  orders: number; shortages: number[]; overstock: number[]; rent: number; salary: number; power: number;
  streets: string[];
};
const STORES: StoreDef[] = [
  { code: 'CH001', name: 'RetailSense Quận 1', address: '125 Nguyễn Thị Minh Khai, Phường Bến Thành', district: 'Quận 1',
    target: 8_400_000, exclude: [11, 24, 29, 30, 36, 37], orders: 4.2, shortages: [35, 18, 15], overstock: [39], rent: 22_000_000,
    salary: 26_000_000, power: 5_200_000,
    streets: ['Nguyễn Thị Minh Khai', 'Lê Thánh Tôn', 'Nguyễn Du', 'Trương Định', 'Lý Tự Trọng', 'Cách Mạng Tháng Tám', 'Nguyễn Đình Chiểu'] },
  { code: 'CH002', name: 'RetailSense Quận 7', address: '45 Nguyễn Thị Thập, Phường Tân Phú', district: 'Quận 7',
    target: 6_900_000, exclude: [3, 8, 12, 20, 25, 31, 33, 38], orders: 3.6, shortages: [14, 22, 27], overstock: [10], rent: 16_000_000,
    salary: 25_000_000, power: 4_600_000,
    streets: ['Nguyễn Thị Thập', 'Nguyễn Hữu Thọ', 'Huỳnh Tấn Phát', 'Lê Văn Lương', 'Nguyễn Lương Bằng', 'Tân Mỹ'] },
  { code: 'CH003', name: 'RetailSense Thủ Đức', address: '210 Võ Văn Ngân, Phường Bình Thọ', district: 'TP. Thủ Đức',
    target: 5_700_000, exclude: [12, 17, 18, 23, 26, 28, 33, 34, 35, 39], orders: 2.8, shortages: [19, 9, 3], overstock: [], rent: 12_000_000,
    salary: 24_000_000, power: 3_900_000,
    streets: ['Võ Văn Ngân', 'Kha Vạn Cân', 'Đặng Văn Bi', 'Lê Văn Việt', 'Hoàng Diệu 2', 'Đường số 8'] },
];

const STAFF = [
  { store: 0, role: 'STORE_MANAGER', username: 'quanly.q1', fullName: 'Trần Minh Khoa' },
  { store: 0, role: 'STAFF', username: 'nhanvien.q1a', fullName: 'Nguyễn Thị Hương' },
  { store: 0, role: 'STAFF', username: 'nhanvien.q1b', fullName: 'Võ Thanh Tùng' },
  { store: 1, role: 'STORE_MANAGER', username: 'quanly.q7', fullName: 'Lê Thị Thu Hà' },
  { store: 1, role: 'STAFF', username: 'nhanvien.q7a', fullName: 'Đặng Ngọc Ánh' },
  { store: 1, role: 'STAFF', username: 'nhanvien.q7b', fullName: 'Huỳnh Gia Huy' },
  { store: 2, role: 'STORE_MANAGER', username: 'quanly.thuduc', fullName: 'Phạm Quốc Bảo' },
  { store: 2, role: 'STAFF', username: 'nhanvien.tda', fullName: 'Bùi Thị Mai' },
  { store: 2, role: 'STAFF', username: 'nhanvien.tdb', fullName: 'Lý Hoàng Nam' },
] as const;
const CUSTOMERS = [
  ['lan.nguyen', 'Nguyễn Thị Lan', 0], ['minh.tran', 'Trần Quang Minh', 0], ['thao.le', 'Lê Phương Thảo', 0],
  ['duc.pham', 'Phạm Anh Đức', 0], ['vy.hoang', 'Hoàng Tường Vy', 0], ['khang.vo', 'Võ Minh Khang', 1],
  ['ngoc.dang', 'Đặng Bảo Ngọc', 1], ['phuc.bui', 'Bùi Hoàng Phúc', 1], ['trang.do', 'Đỗ Thu Trang', 1],
  ['long.ngo', 'Ngô Thành Long', 1], ['quynh.duong', 'Dương Như Quỳnh', 2], ['hieu.ly', 'Lý Trung Hiếu', 2],
  ['my.truong', 'Trương Diễm My', 2], ['tam.mai', 'Mai Thanh Tâm', 2], ['an.huynh', 'Huỳnh Gia An', 0],
] as const;

// ----------------------------------------------------------------------------- helpers
let rngState = SEED >>> 0;
function rand() {
  rngState = (rngState + 0x6d2b79f5) >>> 0;
  let t = rngState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const between = (a: number, b: number) => a + (b - a) * rand();
const int = (a: number, b: number) => Math.floor(between(a, b + 1));
const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)]!;
function weighted<T>(items: readonly T[], weights: readonly number[]): T {
  const total = weights.reduce((s, w) => s + w, 0);
  let r = rand() * total;
  for (let i = 0; i < items.length; i++) { r -= weights[i]!; if (r <= 0) return items[i]!; }
  return items[items.length - 1]!;
}
function poisson(lambda: number) {
  if (lambda <= 0) return 0;
  if (lambda > 40) return Math.max(0, Math.round(lambda + Math.sqrt(lambda) * gauss()));
  const l = Math.exp(-lambda);
  let k = 0; let p = 1;
  do { k++; p *= rand(); } while (p > l);
  return k - 1;
}
function gauss() {
  const u = Math.max(rand(), 1e-12); const v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00.000Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10);
};
const businessDate = (at: Date) => new Date(at.getTime() + 7 * HOUR).toISOString().slice(0, 10);
/** Instant of a Ho Chi Minh City wall-clock time. */
const vn = (date: string, hour: number, minute = 0, second = 0) =>
  new Date(new Date(`${date}T00:00:00.000Z`).getTime() + (hour - 7) * HOUR + minute * 60_000 + second * 1000);
const dow = (date: string) => new Date(`${date}T00:00:00.000Z`).getUTCDay();
/** Quantities are kept as integers in hundredths of a base unit; money in whole VND. */
const qty = (q100: number) => (q100 / 100).toFixed(2);
const cents = (value: number) => (value / 100).toFixed(2);
/** First instant of the current Ho Chi Minh City month. */
const vnStart = (at: Date) => vn(`${businessDate(at).slice(0, 8)}01`, 0);
const monthLabel = (date: string) => `${date.slice(5, 7)}/${date.slice(0, 4)}`;
async function insertMany<T>(label: string, rows: T[], write: (chunk: T[]) => Promise<unknown>) {
  for (let i = 0; i < rows.length; i += CHUNK) await write(rows.slice(i, i + CHUNK));
  if (rows.length) console.log(`  ${label}: ${rows.length.toLocaleString('vi-VN')}`);
}
function portOpen(port: number) {
  return new Promise<boolean>((done) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.setTimeout(1500);
    socket.once('connect', () => { socket.destroy(); done(true); });
    socket.once('timeout', () => { socket.destroy(); done(false); });
    socket.once('error', () => done(false));
  });
}
function zaloPayAppId() {
  if (process.env.ZALOPAY_APP_ID?.trim()) return process.env.ZALOPAY_APP_ID.trim();
  const file = resolve('.env.zalopay');
  if (existsSync(file)) {
    const line = readFileSync(file, 'utf8').split(/\r?\n/).find((l) => l.startsWith('ZALOPAY_APP_ID='));
    if (line) return line.slice('ZALOPAY_APP_ID='.length).trim();
  }
  return '2553';
}

// ----------------------------------------------------------------------------- simulation types
type Lot = { id: string; q: number; cost: number; date: string; poItemId: string; createdAt: Date };
type Line = { p: number; q: number; price: number; promo: boolean };
type SaleRow = {
  id: string; store: number; soldAt: Date; staff: string; method: 'CASH' | 'ZALOPAY'; clientRequestId: string;
  requestHash: string; lines: (Line & { cogs: number })[]; paymentId?: string; orderId?: string;
};
type PromotionDef = { store: number; p: number; price: number; starts: Date; ends: Date; createdAt: Date };

async function main() {
  if (!process.argv.includes('--confirm-reset')) {
    throw new Error('Thiếu --confirm-reset. Hãy chạy qua Reset-Presentation-Data.bat (có sao lưu trước).');
  }
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL chưa được cấu hình trong backend/.env.');
  const port = Number(process.env.PORT || 3001);
  if (await portOpen(port))
    throw new Error(`Backend đang chạy ở cổng ${port}. Đóng cửa sổ Backend/Start-SmartRetail rồi chạy lại.`);
  const mlUrl = (process.env.ML_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
  const ml = await fetch(`${mlUrl}/health`, { signal: AbortSignal.timeout(5000) }).catch(() => null);
  if (!ml?.ok) throw new Error(`ML service chưa chạy tại ${mlUrl}. Cần ML service để tạo dự báo.`);

  const now = new Date();
  const today = businessDate(now);
  const [ty, tm] = today.split('-').map(Number) as [number, number];
  const start = new Date(Date.UTC(ty, tm - 1 - 6, 1)).toISOString().slice(0, 10);
  const days: string[] = [];
  for (let d = start; d <= today; d = addDays(d, 1)) days.push(d);
  const T = days.length;
  console.log(`Khoảng dữ liệu: ${start} → ${today} (${T} ngày).`);

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url, options: '-c timezone=UTC' }) });
  try {
    const admins = await prisma.user.findMany({ where: { role: { code: 'ADMIN' }, deletedAt: null, isActive: true }, orderBy: { createdAt: 'asc' } });
    if (!admins.length) throw new Error('Không tìm thấy tài khoản ADMIN đang hoạt động. Chạy Setup-SmartRetail.bat trước.');
    const admin = admins[0]!;

    // ------------------------------------------------------------------- master identifiers
    const unitId = new Map(UNITS.map((u) => [u.code, randomUUID()]));
    const categoryId = new Map<string, string>();
    for (const c of CATEGORIES) { categoryId.set(c.code, randomUUID()); for (const k of c.children ?? []) categoryId.set(k.code, randomUUID()); }
    const productId = PRODUCTS.map(() => randomUUID());
    const storeId = STORES.map(() => randomUUID());
    const assortment = STORES.map((s) => PRODUCTS.map((_, p) => p).filter((p) => !s.exclude.includes(p)));
    const has = (s: number, p: number) => assortment[s]!.includes(p);
    const productCost = PRODUCTS.map((d) => Math.round((d.price * d.costRatio) / 100) * 100);
    const masterCreated = vn(addDays(start, -20), 9);

    const staffIds = STAFF.map(() => randomUUID());
    const managerOf = (s: number) => staffIds[STAFF.findIndex((u) => u.store === s && u.role === 'STORE_MANAGER')]!;
    const staffOf = (s: number) => STAFF.map((u, i) => ({ ...u, id: staffIds[i]! })).filter((u) => u.store === s && u.role === 'STAFF');
    const usedPhones = new Set<string>();
    const phone = () => {
      for (;;) {
        const value = `${pick(['090', '091', '093', '097', '098', '070', '077', '079', '083', '086', '035', '038'])}${String(int(0, 9_999_999)).padStart(7, '0')}`;
        if (!usedPhones.has(value)) { usedPhones.add(value); return value; }
      }
    };
    const customers = CUSTOMERS.map(([username, fullName, home], i) => ({
      id: randomUUID(), username, fullName, home, phone: phone(),
      createdAt: vn(addDays(start, Math.min(T - 40, Math.floor((i / CUSTOMERS.length) * (T * 0.55)) - 5)), int(8, 21), int(0, 59)),
      weight: 0.5 + rand() * 1.5,
    }));

    // Per-pair demand: store scale calibrated to the store's average daily revenue target.
    const pairNoise = STORES.map(() => PRODUCTS.map(() => 0.75 + rand() * 0.5));
    const storeScale = STORES.map((s, si) => {
      const baseline = assortment[si]!.reduce((sum, p) => sum + PRODUCTS[p]!.rate * pairNoise[si]![p]! * PRODUCTS[p]!.price, 0);
      return s.target / (baseline * 1.04);
    });
    const rate = (s: number, p: number) => PRODUCTS[p]!.rate * pairNoise[s]![p]! * storeScale[s]!;
    const thresholds = STORES.map((_, s) => PRODUCTS.map((d, p) => {
      const r = rate(s, p);
      const safety = Math.max(4, Math.round(r * (d.kind === 'F' ? 1.5 : 3)));
      const minimum = Math.max(2, Math.min(safety - 1, Math.round(safety * 0.45)));
      return { minimum, safety };
    }));

    // ------------------------------------------------------------------- promotions
    const promotions: PromotionDef[] = [];
    const promoPrice = (p: number, off: number) => {
      const d = PRODUCTS[p]!;
      const price = Math.floor((d.price * (1 - off)) / 500) * 500;
      return Math.max(price, Math.ceil((productCost[p]! * 1.05) / 500) * 500);
    };
    const addPromo = (stores: number[], products: number[], from: string, to: string, off: number, created: string) => {
      for (const s of stores) for (const p of products) if (has(s, p) && from <= today)
        promotions.push({ store: s, p, price: promoPrice(p, off), starts: vn(from, 0), ends: vn(addDays(to, 1), 0), createdAt: vn(created, 10, int(0, 59)) });
    };
    const inRange = (date: string) => date >= start && date <= today;
    /** The most recent occurrence (not after today) of a month-day. */
    const md = (mmdd: string) => (`${ty}-${mmdd}` <= today ? `${ty}-${mmdd}` : `${ty - 1}-${mmdd}`);
    const month = (offset: number) => new Date(Date.UTC(ty, tm - 1 + offset, 1)).toISOString().slice(0, 10);
    const sep = md('09-01'); const oct = md('10-15'); const nov = md('11-20');
    if (inRange(sep)) addPromo([0, 1, 2], [0, 1, 20, 21, 22], addDays(sep, -3), addDays(sep, 2), 0.12, addDays(sep, -7));
    if (inRange(oct)) addPromo([0, 1, 2], [2, 23, 24, 17, 38], oct, addDays(oct, 7), 0.1, addDays(oct, -5));
    if (inRange(nov)) addPromo([0, 1, 2], [16, 19, 39], addDays(nov, -5), addDays(nov, 10), 0.12, addDays(nov, -9));
    if (inRange(md('07-10'))) addPromo([0, 1], [4, 25], md('07-10'), addDays(md('07-10'), 10), 0.1, addDays(md('07-10'), -4));
    const currentStart = month(0);
    const lastDay = addDays(month(1), -1);
    const currentEnd = [lastDay, addDays(today, 16)].sort()[1]!;
    const current = [[4, 26, 28, 1], [23, 15, 16, 30], [3, 9, 14, 30]];
    current.forEach((list, s) => addPromo([s], list, currentStart, currentEnd, 0.12, addDays(currentStart, -3)));
    // Two upcoming promotions per store ("sắp diễn ra").
    const upcoming = [[32, 21], [29, 7], [24, 13]];
    upcoming.forEach((list, s) => {
      for (const p of list) if (has(s, p))
        promotions.push({ store: s, p, price: promoPrice(p, 0.1), starts: vn(addDays(today, 6), 0), ends: vn(addDays(today, 21), 0), createdAt: new Date(now.getTime() - int(40, 180) * 60_000) });
    });
    const promoAt = (s: number, p: number, at: Date) =>
      promotions.find((x) => x.store === s && x.p === p && x.starts <= at && x.ends > at)?.price ?? null;

    // ------------------------------------------------------------------- simulation state
    const lots: Lot[][][] = STORES.map(() => PRODUCTS.map(() => []));
    const stockOf = (s: number, p: number) => lots[s]![p]!.reduce((n, l) => n + l.q, 0);
    const consume = (s: number, p: number, q: number) => {
      // FIFO by received date, then lot id (the application's lotConsumptionOrder).
      const list = lots[s]![p]!.filter((l) => l.q > 0).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
      let left = q; let cost = 0;
      for (const lot of list) {
        if (!left) break;
        const take = Math.min(left, lot.q);
        lot.q -= take; left -= take; cost += take * lot.cost;
      }
      bump(soldQ[s]![p]!, monthKey, q);
      return cost; // hundredths of VND
    };
    const allLots: Lot[] = [];
    type PoRow = { id: string; store: number; orderedAt: Date; receivedAt: Date; note: string; items: { id: string; p: number; units: number; cost: number }[] };
    const purchases: PoRow[] = [];
    const sales: SaleRow[] = [];
    type PaymentRow = Prisma.PaymentCreateManyInput;
    const payments: PaymentRow[] = [];
    const orders: Prisma.CustomerOrderCreateManyInput[] = [];
    const orderItems: Prisma.CustomerOrderItemCreateManyInput[] = [];
    const orderEvents: Prisma.CustomerOrderEventCreateManyInput[] = [];
    const appId = zaloPayAppId();
    let transCounter = 0;
    const transId = (at: Date) => `${businessDate(at).slice(2).replaceAll('-', '')}${String(100_000_000 + ++transCounter * 7 + int(0, 6)).padStart(9, '0')}`;

    const costAt = (p: number, day: number) => {
      const drift = 1 + 0.035 * (day / T) + (rand() - 0.5) * 0.02;
      return Math.max(100, Math.round((productCost[p]! * drift) / 10) * 10);
    };
    const receive = (s: number, date: string, day: number, plan: { p: number; units: number }[], note: string, orderedAt?: Date) => {
      if (!plan.length) return;
      const receivedAt = vn(date, 6, int(0, 40));
      const po: PoRow = { id: randomUUID(), store: s, orderedAt: orderedAt ?? vn(addDays(date, -1), 15, int(0, 59)), receivedAt, note, items: [] };
      for (const { p, units } of plan) {
        const d = PRODUCTS[p]!;
        const baseCost = costAt(p, day);
        const item = { id: randomUUID(), p, units, cost: baseCost * d.ratio };
        po.items.push(item);
        const lot: Lot = { id: randomUUID(), q: units * d.ratio * 100, cost: baseCost, date, poItemId: item.id, createdAt: receivedAt };
        lots[s]![p]!.push(lot); allLots.push({ ...lot });
        bump(received[s]![p]!, date.slice(0, 7), lot.q);
      }
      purchases.push(po);
    };
    // Fresh goods (bread, bananas, tomatoes) three times a week. Other goods (cold storage included) follow the application's own monthly rule
    // (received R and sold S of the closed month: S >= R -> S + 10, otherwise max(0, S - 10)),
    // delivered on the 2nd, with small top-ups on Monday/Thursday when a product runs low.
    const coverDays = (p: number) => (PRODUCTS[p]!.kind === 'F' ? 3 : 50);
    const reorderDays = (p: number) => (PRODUCTS[p]!.kind === 'F' ? 2 : 4);
    const received = STORES.map(() => PRODUCTS.map(() => new Map<string, number>()));
    const soldQ = STORES.map(() => PRODUCTS.map(() => new Map<string, number>()));
    let monthKey = start.slice(0, 7);
    const bump = (m: Map<string, number>, key: string, q: number) => m.set(key, (m.get(key) ?? 0) + q);
    // Supplier shortage at the end of the period: deliveries are sized to run out on a chosen day,
    // then nothing arrives. Product 1 ran out ~9 days ago, product 2 ~3 days ago, product 3 is nearly out.
    const runOutDay = (s: number, p: number) => {
      const k = STORES[s]!.shortages.indexOf(p);
      return k < 0 ? null : T - [9, 3, -4][k]!;
    };
    const unitsFor = (s: number, p: number, targetQ100: number) => {
      const d = PRODUCTS[p]!;
      const need = Math.max(0, targetQ100 - stockOf(s, p));
      return Math.ceil(need / (d.ratio * 100));
    };

    // Opening stock received on the first day, before the store opens.
    for (let s = 0; s < STORES.length; s++) {
      const plan = assortment[s]!.map((p) => ({ p, units: unitsFor(s, p, Math.round(rate(s, p) * coverDays(p) * 100 + thresholds[s]![p]!.safety * 100)) }));
      // (opening covers the first month: there is no closed month before it for the monthly rule)
      receive(s, start, 0, plan.filter((x) => x.units > 0), 'Nhập hàng khai trương kỳ dữ liệu: đủ tồn cho tháng đầu tiên.', vn(addDays(start, -3), 10, 15));
    }

    // Day-level demand modifiers.
    const dowFactor = [1.2, 0.95, 0.93, 0.97, 1.0, 1.08, 1.25];
    const special: Record<string, number> = {};
    for (const [mmdd, f] of [['09-01', 1.25], ['09-02', 1.4], ['08-31', 1.15], ['10-20', 1.12], ['11-20', 1.1], ['12-24', 1.18], ['12-25', 1.1], ['12-31', 1.15], ['01-01', 1.2]] as const)
      for (const y of [ty - 1, ty]) special[`${y}-${mmdd}`] = f;
    const hourWeights = [3, 8, 7, 5, 5, 8, 7, 4, 4, 4, 5, 9, 11, 10, 7, 3];
    const hours = hourWeights.map((_, i) => 6 + i);
    const clockAt = (date: string) => {
      const h = weighted(hours, hourWeights);
      return vn(date, h, h === 6 ? int(30, 59) : int(0, 59), int(0, 59));
    };
    const lineSplit = (p: number) => {
      const d = PRODUCTS[p]!;
      if (d.price >= 60000) return weighted([1, 2], [0.88, 0.12]);
      if (d.price <= 9000) return weighted([1, 2, 3, 4, 6], [0.38, 0.3, 0.14, 0.09, 0.09]);
      return weighted([1, 2, 3], [0.64, 0.27, 0.09]);
    };
    const kgLine = (p: number) => Math.max(10, Math.round((PRODUCTS[p]!.avgKg! * between(0.55, 1.45) * 100) / 5) * 5);
    const shift = (s: number, at: Date) => {
      const local = new Date(at.getTime() + 7 * HOUR).getUTCHours();
      const list = staffOf(s);
      return (local < 14 ? list[0]! : list[1]!).id;
    };
    const streetAddress = (s: number) => `${int(3, 289)}${rand() < 0.25 ? `/${int(2, 40)}` : ''} ${pick(STORES[s]!.streets)}, ${STORES[s]!.district}, TP. Hồ Chí Minh`;
    const notes = [null, null, null, null, 'Gọi trước khi giao giúp mình.', 'Giao giờ hành chính.', 'Cho mình xin túi giấy.', 'Lấy hàng hạn dùng xa nhất giúp mình.', null];

    // Plans a POS/online basket line, priced at the effective store price at that instant.
    const priced = (s: number, p: number, q: number, at: Date): Line => {
      const promo = promoAt(s, p, at);
      return { p, q, price: promo ?? PRODUCTS[p]!.price, promo: promo !== null };
    };

    // ------------------------------------------------------------------- day by day
    for (let day = 0; day < T; day++) {
      const date = days[day]!;
      const weekday = dow(date);
      const isToday = date === today;
      for (let s = 0; s < STORES.length; s++) {
        const store = STORES[s]!;
        // Deliveries (06:00–06:40): monthly plan on the 2nd, packaged top-ups Monday/Thursday,
        // fresh goods Monday/Wednesday/Friday.
        monthKey = date.slice(0, 7);
        if (day > 0 && (!isToday || now.getTime() > vn(date, 6, 45).getTime())) {
          const topUpDay = weekday === 1 || weekday === 4;
          const freshDay = weekday === 1 || weekday === 3 || weekday === 5;
          const monthly = date.slice(8) === '02';
          const previous = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 2, 1)).toISOString().slice(0, 7);
          const plan: { p: number; units: number }[] = [];
          let planned = false;
          for (const p of assortment[s]!) {
            const d = PRODUCTS[p]!;
            const r = rate(s, p) * 100;
            const runOut = runOutDay(s, p);
            if (runOut !== null && day >= T - 45) {
              // Shortage window: only small deliveries sized to last until the run-out day.
              if (!(topUpDay || freshDay) || day >= runOut - 2) continue;
              if (stockOf(s, p) >= r * 6) continue;
              const target = r * Math.min(12, runOut - day);
              const units = Math.floor(Math.max(0, target - stockOf(s, p)) / (d.ratio * 100));
              if (units > 0) plan.push({ p, units });
              continue;
            }
            if (d.kind === 'F') {
              if (!freshDay) continue;
              const projected = stockOf(s, p) - r * 0.5;
              if (projected > r * reorderDays(p) + thresholds[s]![p]!.minimum * 100) continue;
              const units = unitsFor(s, p, Math.round(r * coverDays(p) + thresholds[s]![p]!.safety * 100));
              if (units > 0) plan.push({ p, units });
              continue;
            }
            // The current month's plan is decided in phase B through the application's recommendations.
            if (monthly && date.slice(0, 7) !== today.slice(0, 7)) {
              const R = received[s]![p]!.get(previous) ?? 0;
              const S = soldQ[s]![p]!.get(previous) ?? 0;
              if (R > 0) {
                const base = S >= R ? S + 1000 : Math.max(0, S - 1000);
                const units = Math.ceil(base / (d.ratio * 100));
                if (units > 0) { plan.push({ p, units }); planned = true; }
                continue;
              }
            }
            if (!topUpDay) continue;
            const projected = stockOf(s, p) - r * 0.5;
            if (projected > r * reorderDays(p) + thresholds[s]![p]!.minimum * 100) continue;
            const units = unitsFor(s, p, Math.round(r * 12 + thresholds[s]![p]!.safety * 100));
            if (units > 0) plan.push({ p, units });
          }
          // One bulk deal three weeks ago: far more than the next quarter needs (overstock alert).
          if (day === T - 21) for (const p of store.overstock)
            if (has(s, p)) plan.push({ p, units: Math.ceil((rate(s, p) * 150) / PRODUCTS[p]!.ratio) });
          const merged = new Map<number, number>();
          for (const x of plan) merged.set(x.p, (merged.get(x.p) ?? 0) + x.units);
          receive(s, date, day, [...merged].map(([p, units]) => ({ p, units })),
            planned ? `Nhập hàng theo kế hoạch tháng ${monthLabel(date)} (đã bán tháng trước ± 10).`
              : topUpDay && !freshDay ? 'Nhập bổ sung hàng khô sắp hết.'
                : topUpDay ? 'Nhập hàng tươi và bổ sung hàng khô sắp hết.' : 'Nhập hàng tươi theo lịch.');
        }

        // ---- demand of the day
        const trend = 0.9 + 0.18 * (day / T);
        const payday = Number(date.slice(8)) <= 5 || Number(date.slice(8)) >= 26 ? 1.05 : 1;
        const weather = Math.exp(gauss() * 0.08);
        const factor = trend * dowFactor[weekday]! * payday * (special[date] ?? 1) * weather;
        const lines: { p: number; q: number }[] = [];
        for (const p of assortment[s]!) {
          const d = PRODUCTS[p]!;
          const promoBoost = promoAt(s, p, vn(date, 12)) !== null ? 1.55 : 1;
          const lambda = rate(s, p) * factor * promoBoost * 0.93; // ~7% of demand goes through online orders
          if (d.unit === 'KG') {
            const count = poisson(lambda / d.avgKg!);
            for (let i = 0; i < count; i++) lines.push({ p, q: kgLine(p) });
          } else {
            let units = poisson(lambda);
            while (units > 0) { const n = Math.min(units, lineSplit(p)); lines.push({ p, q: n * 100 }); units -= n; }
          }
        }
        // Pack lines into invoices (about 2.6 lines per invoice, one line per product).
        const invoiceCount = Math.max(1, Math.round(lines.length / 2.6));
        const invoices: { at: Date; lines: Map<number, number> }[] = Array.from({ length: invoiceCount }, () => ({ at: clockAt(date), lines: new Map() }));
        for (const line of lines) {
          const inv = invoices[Math.floor(rand() * invoices.length)]!;
          inv.lines.set(line.p, (inv.lines.get(line.p) ?? 0) + line.q);
        }

        // ---- online orders of the day
        type Ev = { at: Date; run: () => void };
        const events: Ev[] = [];
        for (const inv of invoices) {
          if (!inv.lines.size) continue;
          if (isToday && inv.at.getTime() > now.getTime() - 3 * 60_000) continue;
          events.push({ at: inv.at, run: () => {
            const sold: (Line & { cogs: number })[] = [];
            for (const [p, wanted] of [...inv.lines].sort((a, b) => productId[a[0]]!.localeCompare(productId[b[0]]!))) {
              const available = stockOf(s, p);
              const q = Math.min(wanted, PRODUCTS[p]!.unit === 'KG' ? available - (available % 5) : available - (available % 100));
              if (q <= 0) continue;
              const line = priced(s, p, q, inv.at);
              sold.push({ ...line, cogs: consume(s, p, q) });
            }
            if (!sold.length) return;
            const method = rand() < 0.33 ? 'ZALOPAY' : 'CASH';
            const id = randomUUID();
            const staff = shift(s, inv.at);
            const total = sold.reduce((n, l) => n + (l.price * l.q) / 100, 0);
            if (method === 'ZALOPAY') {
              const paymentId = randomUUID();
              const requestHash = sha(`pay:${paymentId}`);
              const createdAt = new Date(inv.at.getTime() - int(25, 80) * 1000);
              const snapshot = {
                lines: sold.map((l) => ({
                  productId: productId[l.p]!, quantity: qty(l.q), unitPrice: String(l.price), lineTotal: ((l.price * l.q) / 100).toFixed(2),
                  ...(l.promo ? { regularPrice: String(PRODUCTS[l.p]!.price), promotionFlag: true } : {}),
                  product: { id: productId[l.p]!, name: PRODUCTS[l.p]!.name, trackExpiry: false },
                })),
                subtotal: total.toFixed(2), discountAmount: '0', total: total.toFixed(2),
              };
              payments.push({ id: paymentId, requestId: randomUUID(), requestHash, provider: 'ZALOPAY', partnerCode: appId,
                locationId: storeId[s]!, userId: staff, amount: Math.round(total), snapshot, status: 'PAID', resultCode: 1,
                transId: transId(inv.at), paidAt: inv.at, saleId: id, createdAt, updatedAt: inv.at, nextCheck: createdAt, attempts: 1 });
              sales.push({ id, store: s, soldAt: inv.at, staff, method, clientRequestId: paymentId, requestHash, lines: sold, paymentId });
            } else {
              const clientRequestId = randomUUID();
              sales.push({ id, store: s, soldAt: inv.at, staff, method, clientRequestId, requestHash: sha(`cash:${clientRequestId}`), lines: sold });
            }
          } });
        }

        const growth = 0.45 + 0.9 * (day / T);
        const orderCount = poisson(store.orders * growth * dowFactor[weekday]!);
        for (let o = 0; o < orderCount; o++) {
          const placedAt = vn(date, int(7, 20), int(0, 59), int(0, 59));
          const eligible = customers.filter((c) => c.createdAt < placedAt);
          if (!eligible.length) continue;
          const customer = weighted(eligible, eligible.map((c) => (c.home === s ? c.weight * 4 : c.weight * 0.4)));
          const delivery = rand() < 0.55;
          const method: 'CASH' | 'ZALOPAY' = rand() < 0.5 ? 'ZALOPAY' : 'CASH';
          const lineCount = int(2, 6);
          const chosen = new Set<number>();
          while (chosen.size < lineCount) chosen.add(weighted(assortment[s]!, assortment[s]!.map((p) => Math.sqrt(rate(s, p)))));
          const wanted = [...chosen].map((p) => ({ p, q: PRODUCTS[p]!.unit === 'KG' ? int(5, 20) * 10 : (PRODUCTS[p]!.price <= 12000 ? int(2, 6) : int(1, 2)) * 100 }));
          const cancelled = rand() < 0.06;
          const failedOnce = delivery && !cancelled && rand() < 0.04;
          const confirmAt = new Date(placedAt.getTime() + int(4, 25) * 60_000);
          const stepAt = new Date(confirmAt.getTime() + int(10, 35) * 60_000);
          const handoverAt = new Date(stepAt.getTime() + (delivery ? int(25, 70) : int(20, 150)) * 60_000 + (failedOnce ? 2 * HOUR : 0));
          if (handoverAt.getTime() > now.getTime() - 5 * 60_000) continue; // open orders are created in phase B
          events.push({ at: placedAt, run: () => {
            const lines: Line[] = [];
            for (const w of wanted.sort((a, b) => productId[a.p]!.localeCompare(productId[b.p]!))) {
              if (stockOf(s, w.p) < w.q) continue;
              lines.push(priced(s, w.p, w.q, placedAt));
            }
            if (!lines.length) return;
            const id = randomUUID();
            const total = lines.reduce((n, l) => n + (l.price * l.q) / 100, 0);
            const requestHash = sha(`order:${id}`);
            const number = `DH${businessDate(placedAt).slice(2).replaceAll('-', '')}-${randomUUID().slice(0, 8).toUpperCase()}`;
            const staff = shift(s, confirmAt);
            const ev = (action: string, at: Date, from: string | null, to: string | null, actor: string | null, detail: Record<string, unknown> | null) =>
              orderEvents.push({ id: randomUUID(), orderId: id, actorId: actor, action, fromState: from, toState: to, detail: detail ? (detail as Prisma.InputJsonObject) : Prisma.JsonNull, createdAt: at });
            ev('PLACED', placedAt, null, 'OPEN/PLACED/UNPAID', customer.id, { fulfillmentMethod: delivery ? 'DELIVERY' : 'PICKUP', paymentMethod: method, total: total.toFixed(2) });
            for (const l of lines) orderItems.push({ id: randomUUID(), orderId: id, productId: productId[l.p]!, productName: PRODUCTS[l.p]!.name,
              unitName: UNITS.find((u) => u.code === PRODUCTS[l.p]!.unit)!.name, quantity: qty(l.q), unitPrice: String(l.price),
              lineTotal: ((l.price * l.q) / 100).toFixed(2), promotionFlag: l.promo });
            const base = {
              id, orderNumber: number, requestId: randomUUID(), requestHash, customerId: customer.id, locationId: storeId[s]!,
              fulfillmentMethod: delivery ? 'DELIVERY' : 'PICKUP', paymentMethod: method, subtotal: total.toFixed(2), totalAmount: total.toFixed(2),
              contactName: delivery ? customer.fullName : null, contactPhone: delivery ? customer.phone : null,
              deliveryAddress: delivery ? streetAddress(s) : null, note: pick(notes), createdAt: placedAt,
            };
            if (cancelled) {
              const at = new Date(placedAt.getTime() + int(5, 40) * 60_000);
              const byCustomer = rand() < 0.6;
              const reason = byCustomer ? pick(['CUSTOMER: Đặt nhầm số lượng', 'CUSTOMER: Đổi ý, mua tại cửa hàng', 'CUSTOMER_CANCELLED'])
                : pick(['Khách yêu cầu hủy qua điện thoại', 'Không liên hệ được khách để xác nhận đơn']);
              orders.push({ ...base, paymentMethod: 'CASH', status: 'CANCELLED', fulfillmentStatus: 'PLACED', paymentStatus: 'UNPAID',
                cancelReason: reason, cancelledById: byCustomer ? customer.id : staff, cancelledAt: at, version: 1, updatedAt: at });
              const last = orderEvents[orderEvents.length - 1]!;
              if (last.orderId === id && last.action === 'PLACED') (last.detail as Record<string, unknown>).paymentMethod = 'CASH';
              ev('CANCELLED', at, 'PLACED', 'CANCELLED', byCustomer ? customer.id : staff, { reason, releasedLots: lines.length });
              return;
            }
            // Stock is held at placement: the hold decides the lots, so COGS comes from them.
            const sold = lines.map((l) => ({ ...l, cogs: consume(s, l.p, l.q) }));
            let version = 0;
            const saleId = randomUUID();
            if (method === 'ZALOPAY') {
              const paymentId = randomUUID();
              const created = new Date(placedAt.getTime() + int(20, 60) * 1000);
              const paidAt = new Date(created.getTime() + int(30, 120) * 1000);
              payments.push({ id: paymentId, requestId: randomUUID(), requestHash: sha(`orderpay:${paymentId}`), provider: 'ZALOPAY', partnerCode: appId,
                locationId: storeId[s]!, userId: customer.id, amount: Math.round(total), snapshot: { orderId: id, orderNumber: number },
                status: 'PAID', resultCode: 1, transId: transId(paidAt), paidAt, saleId, customerOrderId: id, createdAt: created, updatedAt: handoverAt, nextCheck: created, attempts: 1 });
              ev('PAYMENT_PENDING', created, 'UNPAID', 'PENDING', customer.id, null); version++;
              ev('PAYMENT_PAID', paidAt, 'PENDING', 'PAID', null, null); version++;
            }
            ev('CONFIRM', confirmAt, 'PLACED', 'CONFIRMED', staff, null); version++;
            if (delivery) {
              ev('DISPATCH', stepAt, 'CONFIRMED', 'OUT_FOR_DELIVERY', staff, null); version++;
              if (failedOnce) {
                const failAt = new Date(stepAt.getTime() + 40 * 60_000);
                ev('DELIVERY_FAILED', failAt, 'OUT_FOR_DELIVERY', 'DELIVERY_FAILED', staff, { reason: 'Khách không nghe máy, hẹn giao lại.' }); version++;
                ev('DISPATCH', new Date(failAt.getTime() + 70 * 60_000), 'DELIVERY_FAILED', 'OUT_FOR_DELIVERY', staff, null); version++;
              }
            } else { ev('READY', stepAt, 'CONFIRMED', 'READY', staff, null); version++; }
            const handler = shift(s, handoverAt);
            version++;
            orders.push({ ...base, status: 'COMPLETED', fulfillmentStatus: 'HANDED_OVER', paymentStatus: 'PAID', saleId,
              handedOverById: handler, handedOverAt: handoverAt, ...(method === 'CASH' ? { cashCollectedById: handler, cashCollectedAt: handoverAt } : {}),
              holdExpiresAt: null, version, updatedAt: handoverAt });
            sales.push({ id: saleId, store: s, soldAt: handoverAt, staff: handler, method, clientRequestId: `order:${id}`, requestHash, lines: sold, orderId: id });
            ev('HANDOVER', handoverAt, delivery ? 'OUT_FOR_DELIVERY' : 'READY', 'HANDED_OVER', handler,
              { saleId, ...(method === 'CASH' ? { cashCollected: total.toFixed(2) } : {}) });
          } });
        }
        events.sort((a, b) => a.at.getTime() - b.at.getTime());
        for (const e of events) e.run();
      }
    }

    // A few abandoned wallet attempts at the counter (customer paid cash instead).
    for (const sale of sales.filter((x) => x.method === 'CASH' && !x.orderId && rand() < 0.012)) {
      const createdAt = new Date(sale.soldAt.getTime() - int(4, 9) * 60_000);
      const total = sale.lines.reduce((n, l) => n + (l.price * l.q) / 100, 0);
      payments.push({ id: randomUUID(), requestId: randomUUID(), requestHash: sha(`expired:${sale.id}`), provider: 'ZALOPAY', partnerCode: appId,
        locationId: storeId[sale.store]!, userId: sale.staff, amount: Math.round(total), status: rand() < 0.5 ? 'EXPIRED' : 'CANCELLED',
        snapshot: { lines: [], subtotal: total.toFixed(2), discountAmount: '0', total: total.toFixed(2) },
        createdAt, updatedAt: new Date(createdAt.getTime() + 3 * 60_000), nextCheck: createdAt, attempts: 3 });
    }

    // ------------------------------------------------------------------- expenses
    type ExpenseRow = Prisma.ExpenseCreateManyInput;
    const expenses: ExpenseRow[] = [];
    const addExpense = (s: number, type: string, amount: number, date: string, description: string) => {
      if (date < start || date > today) return;
      expenses.push({ id: randomUUID(), locationId: storeId[s]!, expenseType: type, amount: String(Math.round(amount / 1000) * 1000),
        expenseDate: new Date(`${date}T00:00:00.000Z`), description, createdBy: managerOf(s),
        createdAt: new Date(Math.min(vn(date, 9, int(0, 59)).getTime(), now.getTime())), updatedAt: new Date(Math.min(vn(date, 9, 59).getTime(), now.getTime())) });
    };
    for (let m = -6; m <= 0; m++) {
      const first = month(m);
      const last = addDays(month(m + 1), -1);
      const prev = month(m - 1);
      const season = ['06', '07', '08'].includes(prev.slice(5, 7)) ? 1.15 : ['09', '10', '05'].includes(prev.slice(5, 7)) ? 1.05 : 0.95;
      STORES.forEach((store, s) => {
        addExpense(s, 'RENT', store.rent, addDays(first, 4), `Tiền thuê mặt bằng tháng ${monthLabel(first)}`);
        addExpense(s, 'ELECTRICITY', store.power * season * between(0.94, 1.06), addDays(first, 9), `Tiền điện tháng ${monthLabel(prev)} (tủ mát, máy lạnh, chiếu sáng)`);
        addExpense(s, 'WATER', between(420_000, 640_000), addDays(first, 11), `Tiền nước tháng ${monthLabel(prev)}`);
        addExpense(s, 'OTHER', between(850_000, 1_350_000), addDays(first, 14), `Vật tư tiêu hao tháng ${monthLabel(first)} (túi, giấy in hóa đơn)`);
        addExpense(s, 'TRANSPORT', store.orders * between(450_000, 620_000), addDays(last, -2), `Phí giao hàng đơn online tháng ${monthLabel(first)}`);
        addExpense(s, 'SALARY', store.salary, last, `Lương nhân viên tháng ${monthLabel(first)} (1 quản lý, 2 nhân viên)`);
      });
    }
    const once: [number, string, number, string, string][] = [
      [0, 'MARKETING', 1_800_000, md('08-27'), 'In băng rôn, tờ rơi khuyến mãi Quốc khánh 2/9'],
      [1, 'MARKETING', 1_500_000, md('08-27'), 'In băng rôn, tờ rơi khuyến mãi Quốc khánh 2/9'],
      [2, 'MARKETING', 1_200_000, md('08-27'), 'In băng rôn, tờ rơi khuyến mãi Quốc khánh 2/9'],
      [0, 'MARKETING', 2_500_000, md('10-12'), 'Quảng cáo Facebook chương trình 20/10'],
      [0, 'MARKETING', 2_000_000, md('11-12'), 'Quảng cáo Facebook tuần lễ giảm giá tháng 11'],
      [1, 'MARKETING', 1_600_000, md('11-12'), 'Quảng cáo Facebook tuần lễ giảm giá tháng 11'],
      [1, 'OTHER', 2_400_000, md('07-18'), 'Sửa chữa, nạp gas tủ mát quầy đồ uống'],
      [2, 'OTHER', 850_000, md('10-07'), 'Thay bóng đèn LED khu kệ hàng khô'],
      [0, 'OTHER', 1_650_000, md('09-21'), 'Bảo trì máy POS và máy in hóa đơn'],
      [2, 'MARKETING', 900_000, `${month(0)}`.slice(0, 8) + '02', 'In tờ rơi chương trình khuyến mãi tháng mới'],
    ];
    for (const [s, type, amount, date, description] of once) addExpense(s, type, amount, date, description);

    console.log(`Đã mô phỏng: ${sales.length.toLocaleString('vi-VN')} hóa đơn, ${purchases.length} phiếu nhập, ${orders.length} đơn online.`);

    // ------------------------------------------------------------------- write (phase A)
    const passwordHashes = new Map<string, string>();
    for (const u of [...STAFF.map((x) => x.username), ...customers.map((c) => c.username)]) passwordHashes.set(u, await hash(PASSWORD, 12));

    await prisma.$transaction(async (tx) => {
      console.log('Xóa dữ liệu cũ (giữ tài khoản ADMIN, vai trò và lịch sử migration)...');
      const tables = await tx.$queryRaw<{ name: string }[]>`
        SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'
          AND tablename NOT IN ('_prisma_migrations', 'roles', 'users', 'locations')`;
      await tx.$executeRawUnsafe(`TRUNCATE TABLE ${tables.map((t) => `"${t.name}"`).join(', ')} RESTART IDENTITY`);
      await tx.$executeRaw`DELETE FROM users WHERE role_id NOT IN (SELECT id FROM roles WHERE code = 'ADMIN')`;
      await tx.$executeRaw`UPDATE users SET location_id = NULL, password_reset_token_hash = NULL, password_reset_expires_at = NULL`;
      await tx.$executeRaw`DELETE FROM locations`;
      await tx.$executeRaw`SELECT setval('sale_display_seq', 1, false), setval('purchase_display_seq', 1, false)`;

      console.log('Ghi dữ liệu mới...');
      await tx.unit.createMany({ data: UNITS.map((u) => ({ id: unitId.get(u.code)!, code: u.code, name: u.name, symbol: u.symbol, allowFraction: u.fraction })) });
      for (const c of CATEGORIES) {
        await tx.category.create({ data: { id: categoryId.get(c.code)!, code: c.code, name: c.name, isActive: true, createdAt: masterCreated } });
        for (const k of c.children ?? []) await tx.category.create({ data: { id: categoryId.get(k.code)!, code: k.code, name: k.name, parentId: categoryId.get(c.code)!, isActive: true, createdAt: masterCreated } });
      }
      await tx.location.createMany({ data: STORES.map((s, i) => ({ id: storeId[i]!, code: s.code, name: s.name, locationType: 'STORE', address: s.address,
        district: s.district, city: 'TP. Hồ Chí Minh', isActive: true, createdAt: masterCreated, updatedAt: masterCreated })) });
      const roles = new Map((await tx.role.findMany()).map((r) => [r.code, r.id]));
      await tx.user.createMany({ data: [
        ...STAFF.map((u, i) => ({ id: staffIds[i]!, roleId: roles.get(u.role)!, locationId: storeId[u.store]!, username: u.username,
          email: `${u.username}@retailsense.vn`, passwordHash: passwordHashes.get(u.username)!, fullName: u.fullName, phone: phone(),
          isActive: true, createdAt: vn(addDays(start, -12), 9), updatedAt: vn(addDays(start, -12), 9) })),
        ...customers.map((c) => ({ id: c.id, roleId: roles.get('CUSTOMER')!, locationId: null, username: c.username,
          email: `${c.username}@khachhang.retailsense.vn`, passwordHash: passwordHashes.get(c.username)!, fullName: c.fullName, phone: c.phone,
          isActive: true, createdAt: c.createdAt, updatedAt: c.createdAt })),
      ] });
      const ean = (n: number) => {
        const body = `893${String(4_500_000 + n * 7919).padStart(9, '0')}`;
        const sum = [...body].reduce((acc, ch, i) => acc + Number(ch) * (i % 2 ? 3 : 1), 0);
        return `${body}${(10 - (sum % 10)) % 10}`;
      };
      await tx.product.createMany({ data: PRODUCTS.map((d, p) => {
        const isFile = d.image.startsWith('/');
        const min = Math.max(2, Math.round(d.rate * 1.3)); const safety = Math.max(min + 2, Math.round(d.rate * 3));
        return {
          id: productId[p]!, sku: `SP${String(p + 1).padStart(6, '0')}`, barcode: d.unit === 'KG' ? null : ean(p + 1), name: d.name,
          imageKey: isFile ? null : d.image, imagePath: isFile ? d.image : null, defaultSellingPrice: String(d.price),
          defaultMinStockLevel: String(min), defaultSafetyStock: String(safety), isGlobalAllStores: assortment.every((a) => a.includes(p)),
          categoryId: categoryId.get(d.category)!, baseUnitId: unitId.get(d.unit)!, purchaseUnitId: unitId.get(d.buy)!,
          purchaseToBaseRatio: String(d.ratio), defaultCost: String(productCost[p]!), trackExpiry: false, isActive: true,
          createdAt: masterCreated, updatedAt: masterCreated,
        };
      }) });
      await tx.$executeRaw`SELECT setval('product_sku_seq', ${PRODUCTS.length + 1}, false)`;
      await tx.storeProduct.createMany({ data: STORES.flatMap((_, s) => assortment[s]!.map((p) => ({
        id: randomUUID(), locationId: storeId[s]!, productId: productId[p]!, sellingPrice: String(PRODUCTS[p]!.price),
        minStockLevel: String(thresholds[s]![p]!.minimum), safetyStock: String(thresholds[s]![p]!.safety), isActive: true, updatedAt: masterCreated,
      }))) });

      // Purchases in business order: PN0001 is the oldest receipt.
      purchases.sort((a, b) => a.orderedAt.getTime() - b.orderedAt.getTime() || a.receivedAt.getTime() - b.receivedAt.getTime());
      const poCode = new Map(purchases.map((po, i) => [po.id, `PN${String(i + 1).padStart(4, '0')}`]));
      await insertMany('Phiếu nhập', purchases, (chunk) => tx.purchaseOrder.createMany({ data: chunk.map((po) => ({
        id: po.id, orderNumber: `PO-${po.id}`, displayCode: poCode.get(po.id)!,
        locationId: storeId[po.store]!, status: 'RECEIVED', orderedAt: po.orderedAt, receivedAt: po.receivedAt,
        totalCost: po.items.reduce((n, i) => n + i.units * i.cost, 0).toFixed(2), note: po.note, createdBy: managerOf(po.store),
        createdAt: po.orderedAt, updatedAt: po.receivedAt, revision: 1,
      })) }));
      await insertMany('Dòng phiếu nhập', purchases.flatMap((po) => po.items.map((i) => ({ po, i }))), (chunk) => tx.purchaseOrderItem.createMany({
        data: chunk.map(({ po, i }) => ({ id: i.id, purchaseOrderId: po.id, productId: productId[i.p]!, purchaseQuantity: String(i.units),
          baseQuantity: String(i.units * PRODUCTS[i.p]!.ratio), unitCost: String(i.cost), lotNumber: `LOT-${i.id}`, lineTotal: (i.units * i.cost).toFixed(2) })) }));
      const lotById = new Map(lots.flat(2).map((l) => [l.id, l]));
      const itemOwner = new Map(purchases.flatMap((po) => po.items.map((i) => [i.id, { po, item: i }] as const)));
      await insertMany('Lô tồn kho', allLots, (chunk) => tx.inventoryLot.createMany({ data: chunk.map((l) => {
        const { po, item } = itemOwner.get(l.poItemId)!;
        return { id: l.id, locationId: storeId[po.store]!, productId: productId[item.p]!, lotNumber: `LOT-${item.id}`,
          quantityOnHand: qty(lotById.get(l.id)!.q), unitCost: String(l.cost), receivedDate: new Date(`${l.date}T00:00:00.000Z`),
          purchaseOrderItemId: item.id, createdAt: l.createdAt, updatedAt: l.createdAt };
      }) }));

      sales.sort((a, b) => a.soldAt.getTime() - b.soldAt.getTime() || a.id.localeCompare(b.id));
      const saleCode = new Map(sales.map((x, i) => [x.id, `HD${String(i + 1).padStart(4, '0')}`]));
      await insertMany('Hóa đơn', sales, (chunk) => tx.sale.createMany({ data: chunk.map((x) => {
        const total = x.lines.reduce((n, l) => n + (l.price * l.q) / 100, 0).toFixed(2);
        return { id: x.id, invoiceNumber: `INV-${x.id}`, displayCode: saleCode.get(x.id)!, clientRequestId: x.clientRequestId,
          requestHash: x.requestHash, isSandbox: x.method === 'ZALOPAY', paymentMethod: x.method, locationId: storeId[x.store]!,
          soldAt: x.soldAt, subtotal: total, discountAmount: '0', totalAmount: total, status: 'COMPLETED', createdBy: x.staff, createdAt: x.soldAt };
      }) }));
      await insertMany('Dòng hóa đơn', sales.flatMap((x) => x.lines.map((l) => ({ x, l }))), (chunk) => tx.saleItem.createMany({ data: chunk.map(({ x, l }) => ({
        id: randomUUID(), saleId: x.id, productId: productId[l.p]!, quantity: qty(l.q), unitPrice: String(l.price), discountAmount: '0',
        lineTotal: ((l.price * l.q) / 100).toFixed(2), costOfGoodsSold: cents(l.cogs), promotionFlag: l.promo })) }));
      await tx.$executeRaw`SELECT setval('sale_display_seq', ${sales.length}, true), setval('purchase_display_seq', ${purchases.length}, true)`;

      orders.sort((a, b) => (a.createdAt as Date).getTime() - (b.createdAt as Date).getTime());
      await insertMany('Đơn online', orders, (chunk) => tx.customerOrder.createMany({ data: chunk }));
      await insertMany('Dòng đơn online', orderItems, (chunk) => tx.customerOrderItem.createMany({ data: chunk }));
      for (const e of orderEvents) {
        const detail = e.detail as Record<string, unknown> | null;
        if (detail && typeof detail === 'object' && 'saleId' in detail) {
          detail.invoiceNumber = `INV-${String(detail.saleId)}`;
          detail.displayCode = saleCode.get(String(detail.saleId));
        }
      }
      await insertMany('Nhật ký đơn online', orderEvents, (chunk) => tx.customerOrderEvent.createMany({ data: chunk }));
      payments.sort((a, b) => (a.createdAt as Date).getTime() - (b.createdAt as Date).getTime());
      await insertMany('Giao dịch ZaloPay', payments, (chunk) => tx.payment.createMany({ data: chunk }));

      await insertMany('Khuyến mãi', promotions, (chunk) => tx.storePromotion.createMany({ data: chunk.map((x) => ({
        id: randomUUID(), locationId: storeId[x.store]!, productId: productId[x.p]!, promoPrice: String(x.price), startsAt: x.starts,
        endsAt: x.ends, createdById: managerOf(x.store), createdAt: x.createdAt, updatedAt: x.createdAt })) }));
      await insertMany('Chi phí', expenses, (chunk) => tx.expense.createMany({ data: chunk }));
      const yesterday = addDays(today, -1);
      await insertMany('Xác nhận lịch sử bán hàng', STORES.flatMap((_, s) => assortment[s]!.map((p) => ({ s, p }))), (chunk) => tx.salesHistoryCoverage.createMany({
        data: chunk.map(({ s, p }) => ({ id: randomUUID(), locationId: storeId[s]!, productId: productId[p]!, periodStart: new Date(`${start}T00:00:00.000Z`),
          periodEnd: new Date(`${yesterday}T00:00:00.000Z`), source: 'STORE_HISTORY', confirmedBy: admin.id,
          note: 'Đã đối soát với sổ bán hàng tại quầy; ngày không phát sinh bán hàng được tính là 0.', createdAt: vn(today, 7, 30) })) }));
    }, { timeout: 30 * 60_000, maxWait: 60_000, isolationLevel: 'Serializable' });
    // Fresh planner statistics: the application's queries run with a 5-second timeout.
    await prisma.$executeRawUnsafe('ANALYZE');
    console.log('Phase A hoàn tất.');

    // ------------------------------------------------------------------- phase B: application services
    await phaseB(prisma, { admin, storeId, productId, customers, staff: STAFF.map((u, i) => ({ ...u, id: staffIds[i]! })), now, start });

    // ------------------------------------------------------------------- accounts file
    const root = resolve('..');
    const dir = join(root, '.local');
    mkdirSync(dir, { recursive: true });
    const stamp = today;
    const accounts = {
      note: 'Tài khoản dữ liệu thuyết trình. ADMIN giữ nguyên mật khẩu cũ. Tất cả tài khoản dưới đây dùng chung mật khẩu.',
      password: PASSWORD,
      admin: admins.map((a) => ({ username: a.username, email: a.email, password: '(giữ nguyên mật khẩu hiện tại)' })),
      stores: STORES.map((s, i) => ({ store: s.name, code: s.code, accounts: STAFF.filter((u) => u.store === i).map((u) => ({ role: u.role, username: u.username, fullName: u.fullName })) })),
      customers: customers.map((c) => ({ username: c.username, fullName: c.fullName, email: `${c.username}@khachhang.retailsense.vn` })),
    };
    const file = join(dir, `presentation-accounts-${stamp}.json`);
    writeFileSync(file, JSON.stringify(accounts, null, 2), 'utf8');
    console.log(`\nDanh sách tài khoản: ${file}`);
    console.log(`Mật khẩu chung cho quản lý, nhân viên và khách hàng: ${PASSWORD}`);
    for (const s of accounts.stores) console.log(`  ${s.store}: ${s.accounts.map((a) => `${a.username} (${a.role === 'STORE_MANAGER' ? 'quản lý' : 'nhân viên'})`).join(', ')}`);
    console.log(`  Khách hàng: ${customers.slice(0, 5).map((c) => c.username).join(', ')}, ... (${customers.length} tài khoản)`);
    await summary(prisma, start, today);
  } finally {
    await prisma.$disconnect();
  }
}

// ----------------------------------------------------------------------------- phase B
type PhaseB = {
  admin: { id: string; username: string; email: string; fullName: string; phone: string | null };
  storeId: string[]; productId: string[];
  customers: { id: string; username: string; fullName: string; phone: string; home: number }[];
  staff: { id: string; username: string; fullName: string; role: string; store: number }[];
  now: Date; start: string;
};
async function phaseB(prisma: PrismaClient, ctx: PhaseB) {
  console.log('Phase B: chạy nghiệp vụ của hệ thống (chốt tháng, dự báo, đề xuất, đơn đang xử lý, cảnh báo)...');
  // The script drives the month close itself, in a fixed order (forecasts first): no background tick.
  ReplenishmentCycleService.prototype.onApplicationBootstrap = () => undefined;
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const locations = await prisma.location.findMany({ where: { id: { in: ctx.storeId } }, select: { id: true, code: true, name: true } });
    const userOf = (u: { id: string; username: string; fullName: string; role: string }, locationId: string | null, phone: string | null = null) => ({
      id: u.id, username: u.username, email: '', fullName: u.fullName, phone, role: u.role as 'ADMIN',
      locationId, location: locationId ? locations.find((l) => l.id === locationId)! : null,
    });
    const admin = userOf({ ...ctx.admin, role: 'ADMIN' }, null);
    const manager = (s: number) => userOf(ctx.staff.find((u) => u.store === s && u.role === 'STORE_MANAGER')!, ctx.storeId[s]!);
    const staff = (s: number, n = 0) => userOf(ctx.staff.filter((u) => u.store === s && u.role === 'STAFF')[n]!, ctx.storeId[s]!);

    // Monthly planning runs as they happened: on the morning of the 1st of each of the last three
    // months, with history confirmed up to the last day of the previous month. The run on the 1st of
    // this month produced this month's purchase recommendations.
    const forecasts = app.get(ForecastsService);
    const replenishment = app.get(ReplenishmentService);
    const monthStart = vnStart(ctx.now);
    const latest = ctx.now.getTime() - 60 * 60_000;
    const capped = (at: number) => new Date(Math.floor(Math.min(at, latest - 2 * HOUR) / 1000) * 1000);
    const today = businessDate(ctx.now);
    const runForecasts = async (label: string, at: Date | null, generate: boolean) => {
      for (let s = 0; s < ctx.storeId.length; s++) {
        const run = await forecasts.create({ locationId: ctx.storeId[s]!, horizonMonths: 3 }, admin);
        if (run.status !== 'COMPLETED') throw new Error(`Dự báo thất bại (${run.errorCode ?? 'PREDICTION_FAILED'}). Kiểm tra ML service.`);
        let created = 0;
        if (generate) created = (await replenishment.generate({ forecastRunId: run.id, locationId: ctx.storeId[s]! }, admin))?.created ?? 0;
        if (at) {
          const started = capped(at.getTime() + s * 3 * 60_000);
          const completed = new Date(started.getTime() + 14_000 + s * 1000);
          await prisma.$executeRaw`UPDATE forecast_runs SET started_at = ${started}, completed_at = ${completed} WHERE id = ${run.id}::uuid`;
          await prisma.$executeRaw`UPDATE demand_forecasts SET created_at = ${completed} WHERE forecast_run_id = ${run.id}::uuid`;
          await prisma.$executeRaw`UPDATE replenishment_recommendations SET created_at = ${new Date(completed.getTime() + 60_000)},
              demand_period_start = ${new Date(`${businessDate(started)}T00:00:00.000Z`)},
              demand_period_end = ${new Date(`${addDays(businessDate(started), 29)}T00:00:00.000Z`)}
            WHERE demand_forecast_id IN (SELECT id FROM demand_forecasts WHERE forecast_run_id = ${run.id}::uuid)`;
        }
        console.log(`  Dự báo ${label} – ${locations.find((l) => l.id === ctx.storeId[s])!.name}: ${run.forecasts.length} kết quả (mô hình ${run.modelVersion})${generate ? `, ${created} đề xuất nhập hàng` : ''}.`);
      }
    };
    const [cy, cm] = today.split('-').map(Number) as [number, number];
    for (const back of [2, 1, 0]) {
      const firstDate = new Date(Date.UTC(cy, cm - 1 - back, 1)).toISOString().slice(0, 10);
      if (firstDate <= ctx.start) continue; // the earliest month has no closed history yet
      await prisma.$executeRaw`UPDATE sales_history_coverage SET period_end = ${new Date(`${addDays(firstDate, -1)}T00:00:00.000Z`)}`;
      await runForecasts(`đầu tháng ${monthLabel(firstDate)}`, vn(firstDate, 7, 10), back === 0);
    }
    const cycle = app.get(ReplenishmentCycleService);
    const month = await cycle.run();
    await prisma.$executeRaw`UPDATE replenishment_monthly_bases SET evaluated_at = ${capped(monthStart.getTime() + 7 * HOUR + 30 * 60_000)}`;
    console.log(`  Chốt tháng ${month.month.period}: ${month.month.pairs} cặp cửa hàng – sản phẩm.`);

    // The managers worked through this month's list at the start of the month: packaged and cold-
    // storage goods approved and received on the 2nd; fresh goods are ordered daily outside the plan;
    // a bulk-bought product is rejected. Supplier shortages and a few items stay pending.
    const purchasesService = app.get(PurchasesService);
    const decided: { id: string; received: boolean }[] = [];
    for (let s = 0; s < ctx.storeId.length; s++) {
      const pending = await prisma.replenishmentRecommendation.findMany({
        where: { locationId: ctx.storeId[s]!, decisionStatus: 'PENDING', hiddenAt: null, recommendedQuantity: { gt: 0 }, pendingKey: { not: null } },
        include: { product: { include: { baseUnit: true } } },
        orderBy: [{ product: { sku: 'asc' } }],
      });
      const index = (productId: string) => ctx.productId.indexOf(productId);
      const regular = pending.filter((r) => PRODUCTS[index(r.productId)]!.kind !== 'F' && !STORES[s]!.shortages.includes(index(r.productId))
        && !STORES[s]!.overstock.includes(index(r.productId)));
      const keep = new Set(regular.filter((_, i) => i % 9 === 4).slice(0, 3).map((r) => r.id));
      const draftOnly = regular.find((r) => !keep.has(r.id) && regular.indexOf(r) % 9 === 7)?.id;
      let accepted = 0; let adjusted = 0; let rejected = 0; let received = 0;
      for (const [i, row] of pending.entries()) {
        const p = index(row.productId);
        if (STORES[s]!.shortages.includes(p) || keep.has(row.id)) continue;
        const fresh = PRODUCTS[p]!.kind === 'F';
        const bulk = STORES[s]!.overstock.includes(p);
        const kind = fresh || bulk ? 'REJECTED' : i % 5 === 3 ? 'ADJUSTED' : 'ACCEPTED';
        const whole = row.product.baseUnit?.allowFraction === false;
        const body = kind === 'ADJUSTED'
          ? { decision: kind, managerQuantity: (whole ? row.recommendedQuantity.mul(1.15).ceil() : row.recommendedQuantity.mul(1.15).toDecimalPlaces(1)).toFixed(),
              reason: 'Tăng thêm khoảng 15% để chuẩn bị cho mùa mua sắm cuối năm.', confirmLoss: true }
          : kind === 'REJECTED'
            ? { decision: kind, reason: fresh ? 'Hàng tươi đặt theo ngày với nhà cung cấp, không nhập theo kế hoạch tháng.'
              : 'Tồn kho còn nhiều từ đợt nhập giá tốt tháng trước.' }
            : { decision: kind, confirmLoss: true };
        try {
          await replenishment.decide(row.id, body, manager(s));
          if (kind === 'REJECTED') { rejected++; decided.push({ id: row.id, received: false }); continue; }
          if (kind === 'ACCEPTED') accepted++; else adjusted++;
          const draft = await prisma.purchaseOrder.findUnique({ where: { replenishmentRecommendationId: row.id }, select: { id: true } });
          const receiveNow = !!draft && row.id !== draftOnly;
          if (draft && receiveNow) { await purchasesService.receive(draft.id, { confirmLoss: true }, manager(s)); received++; }
          decided.push({ id: row.id, received: receiveNow });
        } catch (error) {
          console.warn(`    Bỏ qua một đề xuất (${error instanceof Error ? error.message : String(error)}).`);
        }
      }
      console.log(`  ${locations.find((l) => l.id === ctx.storeId[s])!.name}: duyệt ${accepted}, tăng số lượng ${adjusted}, từ chối ${rejected}; đã nhận ${received} phiếu; còn chờ duyệt ${pending.length - accepted - adjusted - rejected}.`);
    }

    // Those decisions belong to the start of the month (approved on the 1st, received on the 2nd).
    for (const [i, d] of decided.entries()) {
      const at = capped(monthStart.getTime() + 9 * HOUR + Math.floor((i / Math.max(1, decided.length)) * 9 * HOUR / 60_000) * 60_000);
      const receivedAt = new Date(Math.floor(Math.min(Math.max(monthStart.getTime() + DAY + 6 * HOUR + (i % 60) * 60_000, at.getTime() + 30 * 60_000), latest) / 1000) * 1000);
      await prisma.$executeRaw`UPDATE replenishment_recommendations SET decided_at = ${at} WHERE id = ${d.id}::uuid`;
      await prisma.$executeRaw`UPDATE purchase_orders SET ordered_at = ${at}, created_at = ${at},
        received_at = CASE WHEN status = 'RECEIVED' THEN ${receivedAt}::timestamptz ELSE NULL END,
        updated_at = CASE WHEN status = 'RECEIVED' THEN ${receivedAt}::timestamptz ELSE ${at}::timestamptz END,
        note = CASE WHEN status = 'RECEIVED' THEN note ELSE 'Đã duyệt theo đề xuất, chờ nhà cung cấp giao hàng.' END
        WHERE replenishment_recommendation_id = ${d.id}::uuid`;
      if (d.received) await prisma.$executeRaw`UPDATE inventory_lots l SET received_date = (${receivedAt}::timestamptz AT TIME ZONE 'Asia/Ho_Chi_Minh')::date,
          created_at = ${receivedAt}, updated_at = ${receivedAt}
        FROM purchase_order_items i JOIN purchase_orders o ON o.id = i.purchase_order_id
        WHERE l.purchase_order_item_id = i.id AND o.replenishment_recommendation_id = ${d.id}::uuid`;
    }
    // History confirmed up to yesterday again, and today's forecast (the latest one on screen).
    await prisma.$executeRaw`UPDATE sales_history_coverage SET period_end = ${new Date(`${addDays(today, -1)}T00:00:00.000Z`)}`;
    await runForecasts('hôm nay', null, false);

    // Purchase display codes follow the business order (PN0001 = oldest order).
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`WITH n AS (SELECT id, row_number() OVER (ORDER BY ordered_at, created_at, id) AS k FROM purchase_orders)
        UPDATE purchase_orders p SET display_code = rs_display_code('PN', 900000000 + n.k) FROM n WHERE n.id = p.id`;
      await tx.$executeRaw`WITH n AS (SELECT id, row_number() OVER (ORDER BY ordered_at, created_at, id) AS k FROM purchase_orders)
        UPDATE purchase_orders p SET display_code = rs_display_code('PN', n.k) FROM n WHERE n.id = p.id`;
      await tx.$executeRaw`SELECT setval('purchase_display_seq', (SELECT count(*) FROM purchase_orders), true)`;
    });

    // Open online orders right now, in every fulfilment state.
    const orders = app.get(OrdersService);
    const storeProducts = await prisma.storeProduct.findMany({ where: { locationId: { in: ctx.storeId }, isActive: true },
      include: { product: { include: { baseUnit: true } } } });
    const stock = await prisma.$queryRaw<{ location_id: string; product_id: string; q: string }[]>`
      SELECT location_id, product_id, SUM(quantity_on_hand)::text AS q FROM inventory_lots WHERE quantity_on_hand > 0 GROUP BY 1, 2`;
    const available = (s: number, p: string) => Number(stock.find((r) => r.location_id === ctx.storeId[s] && r.product_id === p)?.q ?? 0);
    const plans: { s: number; steps: string[]; delivery: boolean; minutes: number }[] = [];
    for (let s = 0; s < ctx.storeId.length; s++) plans.push(
      { s, steps: [], delivery: false, minutes: 12 }, { s, steps: [], delivery: true, minutes: 25 },
      { s, steps: ['CONFIRM'], delivery: true, minutes: 48 }, { s, steps: ['CONFIRM', 'READY'], delivery: false, minutes: 70 },
      { s, steps: ['CONFIRM', 'DISPATCH'], delivery: true, minutes: 95 },
      ...(s === 0 ? [{ s, steps: ['CONFIRM', 'DISPATCH', 'DELIVERY_FAILED'], delivery: true, minutes: 150 }] : []),
    );
    let created = 0;
    for (const [i, plan] of plans.entries()) {
      const candidates = storeProducts.filter((sp) => sp.locationId === ctx.storeId[plan.s] && available(plan.s, sp.productId!) >= 8);
      const chosen = [...candidates].sort((a, b) => ((a.productId!.charCodeAt(i % 30) * 31 + i) % 17) - ((b.productId!.charCodeAt(i % 30) * 31 + i) % 17)).slice(0, 2 + (i % 4));
      if (!chosen.length) continue;
      const customer = ctx.customers.filter((c) => c.home === plan.s)[i % 4] ?? ctx.customers[i % ctx.customers.length]!;
      const shopper = userOf({ ...customer, role: 'CUSTOMER' }, null, customer.phone);
      const store = STORES[plan.s]!;
      const placed = await orders.place({
        requestId: randomUUID(), storeId: ctx.storeId[plan.s]!, fulfillmentMethod: plan.delivery ? 'DELIVERY' : 'PICKUP', paymentMethod: 'CASH',
        items: chosen.map((sp, k) => ({ productId: sp.productId!, quantity: sp.product!.baseUnit?.allowFraction ? '0.5' : String(1 + ((i + k) % 3)) })),
        ...(plan.delivery ? { contactName: customer.fullName, contactPhone: customer.phone,
          deliveryAddress: `${20 + i * 7} ${store.streets[i % store.streets.length]}, ${store.district}, TP. Hồ Chí Minh` } : {}),
        ...(i % 3 === 0 ? { note: 'Gọi trước khi giao giúp mình.' } : {}),
      }, shopper) as { id: string };
      for (const action of plan.steps) {
        const current = await prisma.customerOrder.findUniqueOrThrow({ where: { id: placed.id }, select: { version: true } });
        await orders.staffAction(placed.id, { action, expectedVersion: current.version,
          ...(action === 'DELIVERY_FAILED' ? { reason: 'Khách không nghe máy, đã nhắn tin hẹn giao lại.' } : {}) }, staff(plan.s, 0));
      }
      // Spread the open orders over the last hours (the store sees them as they arrived).
      const shiftMs = plan.minutes * 60_000;
      await prisma.$executeRaw`UPDATE customer_orders SET created_at = created_at - make_interval(secs => ${shiftMs / 1000}),
        hold_expires_at = CASE WHEN hold_expires_at IS NULL THEN NULL ELSE hold_expires_at - make_interval(secs => ${shiftMs / 1000}) END
        WHERE id = ${placed.id}::uuid`;
      const events = await prisma.customerOrderEvent.findMany({ where: { orderId: placed.id }, orderBy: { createdAt: 'asc' } });
      for (const [k, e] of events.entries())
        await prisma.customerOrderEvent.update({ where: { id: e.id }, data: { createdAt: new Date(ctx.now.getTime() - shiftMs + k * Math.floor(shiftMs / (events.length + 1))) } });
      created++;
    }
    console.log(`  Đơn online đang xử lý: ${created}.`);

    const alerts = app.get(AlertsService);
    const result = await prisma.$transaction((tx) => alerts.evaluateTx(tx), { isolationLevel: 'Serializable', timeout: 120_000 });
    console.log(`  Cảnh báo tồn kho đang mở: ${result.open}.`);
  } finally {
    await app.close();
  }
}

async function summary(prisma: PrismaClient, start: string, today: string) {
  const rows = await prisma.$queryRaw<{ name: string; revenue: string; invoices: number; cogs: string }[]>`
    SELECT l.name, SUM(s.total_amount)::text AS revenue, COUNT(*)::int AS invoices,
      (SELECT COALESCE(SUM(i.cost_of_goods_sold), 0) FROM sale_items i JOIN sales x ON x.id = i.sale_id WHERE x.location_id = l.id)::text AS cogs
    FROM sales s JOIN locations l ON l.id = s.location_id WHERE s.status = 'COMPLETED' GROUP BY l.id, l.name ORDER BY l.name`;
  const daysCount = Math.round((new Date(today).getTime() - new Date(start).getTime()) / DAY) + 1;
  console.log('\nTóm tắt:');
  for (const r of rows) {
    const revenue = Number(r.revenue);
    console.log(`  ${r.name}: doanh thu ${Math.round(revenue).toLocaleString('vi-VN')} đ (${Math.round(revenue / daysCount).toLocaleString('vi-VN')} đ/ngày), ${r.invoices.toLocaleString('vi-VN')} hóa đơn, lãi gộp ${(((revenue - Number(r.cogs)) / revenue) * 100).toFixed(1)}%`);
  }
  const counts = await prisma.$queryRaw<{ k: string; n: number }[]>`
    SELECT 'pending' AS k, COUNT(*)::int AS n FROM replenishment_recommendations WHERE decision_status = 'PENDING' AND recommended_quantity > 0 AND pending_key IS NOT NULL AND hidden_at IS NULL
    UNION ALL SELECT 'alerts', COUNT(*)::int FROM inventory_alerts WHERE status = 'OPEN'
    UNION ALL SELECT 'openOrders', COUNT(*)::int FROM customer_orders WHERE status = 'OPEN'
    UNION ALL SELECT 'promotionsNow', COUNT(*)::int FROM store_promotions WHERE starts_at <= now() AND ends_at > now()
    UNION ALL SELECT 'outOfStock', COUNT(*)::int FROM store_products sp WHERE NOT EXISTS (SELECT 1 FROM inventory_lots l WHERE l.location_id = sp.location_id AND l.product_id = sp.product_id AND l.quantity_on_hand > 0)`;
  const get = (k: string) => counts.find((c) => c.k === k)?.n ?? 0;
  console.log(`  Đề xuất chờ duyệt: ${get('pending')} | Cảnh báo đang mở: ${get('alerts')} | Đơn online đang xử lý: ${get('openOrders')} | Khuyến mãi đang chạy: ${get('promotionsNow')} | Hết hàng: ${get('outOfStock')}`);
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    console.error(`\nKHÔNG HOÀN TẤT: ${error instanceof Error ? error.message : String(error)}`);
    if (error instanceof Error && error.stack && process.env.DEBUG_SEED) console.error(error.stack);
    process.exitCode = 1;
  });
}

