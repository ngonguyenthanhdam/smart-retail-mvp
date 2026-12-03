const assert = require('node:assert/strict');
const { test } = require('node:test');
const { checkAnswer, describeSources, readings, unitKey } = require('../dist/src/ai-center/answer-check.js');

const source = (tool, rows, extra = {}) => ({ tool, scope: 'Toàn hệ thống', from: '2026-12-02', to: '2026-12-02', asOf: '2026-12-02T10:00:00.000Z',
  kind: 'ACTUAL', label: tool, rows, availability: { state: 'AVAILABLE', records: rows.length, firstDate: null, lastDate: null, message: '' }, ...extra });
const ranking = source('getStoreRanking', [
  { Hạng: 1, 'Cửa hàng': 'Quận 1', 'Doanh thu (VND)': '1500000.00', 'Lợi nhuận gộp (VND)': '300000.00' },
  { Hạng: 2, 'Cửa hàng': 'Thủ Đức', 'Doanh thu (VND)': '400.00', 'Lợi nhuận gộp (VND)': '0.00' },
]);
const top = source('getTopSellingProducts', [
  { Hạng: 1, Mã: 'A1', 'Sản phẩm': 'Gạo ST25', 'Số lượng': '12.5', 'Đơn vị': 'KG' },
  { Hạng: 2, Mã: 'B2', 'Sản phẩm': 'Sữa hộp', 'Số lượng': '12', 'Đơn vị': 'PC' },
]);
const sales = source('getSalesSummary', [{ 'Phương thức': 'Tất cả', 'Doanh thu (VND)': '400.00', 'Giá vốn (VND)': '30.00', 'Lợi nhuận gộp (VND)': '370.00', 'Hóa đơn': 2 }]);

test('Number readings: Vietnamese/English thousands and decimals', () => {
  assert.deepEqual(readings('1.500.000'), ['1500000']);
  assert.deepEqual(readings('1,500,000.00'), ['1500000']);
  assert.deepEqual(readings('1.500.000,50'), ['1500000.5']);
  assert.deepEqual(readings('400.00'), ['400']);
  assert.deepEqual(readings('12,5'), ['12.5']);
  assert.deepEqual(readings('1.500').sort(), ['1.5', '1500']);
  assert.equal(unitKey('KG1234'), 'kg');
  assert.equal(unitKey('ký'), 'kg');
  assert.equal(unitKey('Cái'), 'pc');
  assert.equal(unitKey('HỘP'), 'hop');
});

test('Grounded answers bind value to column, unit, store and product', () => {
  for (const ok of ['Quận 1 dẫn đầu với 1.500.000 VND; Thủ Đức đạt 400.00 VND.', 'Quận 1: 1,500,000.00 VND, lợi nhuận gộp 300.000 đ.', 'Top 2 cửa hàng: Quận 1 và Thủ Đức.'])
    assert.equal(checkAnswer(ok, [ranking]).ok, true, ok);
  for (const bad of ['Thủ Đức dẫn đầu với 1.500.000 VND.', 'Quận 1 đạt 400.00 VND.', 'Doanh thu 2 VND.', 'Doanh thu 1.600.000 VND.', 'Ngày 2026-12-01 Quận 1 đạt 1.500.000 VND.'])
    assert.equal(checkAnswer(bad, [ranking]).ok, false, bad);
  assert.equal(checkAnswer('Gạo ST25 bán 12.5 kg, Sữa hộp bán 12 cái.', [top]).ok, true);
  assert.equal(checkAnswer('Gạo ST25 bán 12.5 cái.', [top]).ok, false, 'kg is not a piece');
  assert.equal(checkAnswer('Sữa hộp bán 12.5 kg.', [top]).ok, false, 'the row of another product');
  assert.equal(checkAnswer('Có 2 hóa đơn, doanh thu 400.00 VND.', [sales]).ok, true);
  assert.equal(checkAnswer('Có 400 hóa đơn.', [sales]).ok, false, 'VND used as an invoice count');
  assert.equal(checkAnswer('Doanh thu là 400.000 VND.', [sales]).ok, false, '400.000 VND is four hundred thousand');
  assert.equal(checkAnswer('Không có số liệu.', [sales]).ok, true);
});

test('Fallback text is built only from the sources and states every non-available source', () => {
  const missing = source('getForecastResults', [], { availability: { state: 'NO_RECORDS', records: 0, firstDate: null, lastDate: null, message: 'Chưa có dự báo đã lưu.' } });
  const text = describeSources([sales, ranking, top, missing]);
  assert.match(text, /doanh thu 400\.00 VND, 2 hóa đơn/);
  assert.match(text, /1\. Quận 1: 1500000\.00 VND/);
  assert.match(text, /1\. Gạo ST25: 12\.5 KG/);
  assert.match(text, /Chưa có dự báo đã lưu/);
  assert.equal(checkAnswer(text, [sales, ranking, top, missing]).ok, true, 'the fallback passes its own check');
});
