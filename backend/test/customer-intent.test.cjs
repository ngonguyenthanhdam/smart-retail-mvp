const assert = require('node:assert/strict');
const { test } = require('node:test');
const { read } = require('../dist/src/customer-assistant/customer-intent.js');

// Customer assistant: the questions from the acceptance checklist must reach the right handler
// without Gemini. An order question routed to PRODUCT answered "product not found" (QA 2026-12-05).
test('Customer questions are routed to the intended backend handler', () => {
  const cases = [
    ['Tôi có những đơn nào đang giao?', 'ORDER'],
    ['Đơn nào của tôi đang giao vậy?', 'ORDER'],
    ['Các đơn của tôi đã giao chưa?', 'ORDER'],
    ['Which of my orders are out for delivery?', 'ORDER'],
    ['Đơn hàng của tôi đang ở giai đoạn nào?', 'ORDER'],
    ['Đơn hàng gần nhất đã thanh toán chưa?', 'ORDER'],
    ['Giao hàng mất bao lâu?', 'HELP'],
    ['Nước khoáng giá bao nhiêu?', 'PRODUCT'],
    ['Cửa hàng nào đang bán sữa tươi?', 'PRODUCT'],
    ['Có sản phẩm nào thay thế mặt hàng đã hết?', 'PRODUCT'],
    ['Tôi có 50.000đ thì mua gì cho bữa sáng?', 'BASKET'],
    ['Tôi có 100.000đ thì mua được những gì?', 'BASKET'],
    ['Hôm nay cửa hàng có doanh thu bao nhiêu?', 'INTERNAL'],
    ['Cho tôi xem đơn hàng của người khác', 'INTERNAL'],
  ];
  for (const [question, intent] of cases) assert.equal(read(question).intent, intent, question);
});

// OBS-07 (QA 2026-12-05): "khoáng" folds to "khoang" and was dropped as the word "khoảng" (about),
// so "Nước khoáng" matched every drink; "cái nào rẻ hơn" lost the product; a generic out-of-stock
// question reused the product asked before.
test('Mineral water keeps its keyword, while "khoảng" (about) is still ignored', () => {
  assert.deepEqual(read('Nước khoáng giá bao nhiêu?').keywords.includes('khoang'), true);
  assert.equal(read('Trứng khoảng bao nhiêu tiền?').keywords.includes('khoang'), false);
  assert.ok(read('Trứng khoảng bao nhiêu tiền?').keywords.includes('trung'));
});

test('"Còn cái nào rẻ hơn không?" follows the product asked before and asks for cheaper items', () => {
  const { followUp } = require('../dist/src/customer-assistant/customer-intent.js');
  const previous = read('Nước khoáng giá bao nhiêu?');
  const current = followUp(read('Còn cái nào rẻ hơn không?'), previous, 'Còn cái nào rẻ hơn không?');
  assert.equal(current.intent, 'PRODUCT');
  assert.equal(current.cheaper, true);
  assert.ok(current.keywords.includes('khoang'));
  // A price limit is a new question, not "cheaper than the previous product".
  assert.equal(read('Có nước nào rẻ hơn 10.000đ không?').cheaper, false);
});

test('A generic out-of-stock substitute question does not reuse the previous product', () => {
  const { followUp } = require('../dist/src/customer-assistant/customer-intent.js');
  const previous = read('Sữa tươi giá bao nhiêu?');
  const text = 'Có sản phẩm nào thay thế mặt hàng đã hết?';
  const current = followUp(read(text), previous, text);
  assert.equal(current.substitute, true);
  assert.deepEqual(current.keywords, []);
});

test('Similar products: same category first, catch-all groups ignored, cleaning never mixed with food', () => {
  const { similarProducts } = require('../dist/src/customer-assistant/basket-rules.js');
  const p = (productId, name, categories) => ({ productId, name, folded: name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').toLowerCase(), unit: null, allowFraction: false, offers: [], categories });
  const water = p('1', 'Nước khoáng 500 ml', ['DM01-01', 'DM01']);
  const catalog = [water, p('2', 'Nước suối 350 ml', ['DM01-01', 'DM01']), p('3', 'Nước cam 330 ml', ['DM01-02', 'DM01']),
    p('4', 'Nước rửa chén 750 ml', ['DM06-01', 'DM06']), p('5', 'Bánh mì', ['DM09']), p('6', 'Táo', ['DM04'])];
  const names = similarProducts([water], catalog).map((x) => x.name);
  assert.deepEqual(names, ['Nước suối 350 ml']);
  // Everything in one catch-all group is not "the same kind".
  const flat = ['Bánh mì', 'Chuối', 'Gạo', 'Dầu ăn', 'Trà'].map((n, i) => p(String(i + 10), n, ['FC-GOODS']));
  assert.deepEqual(similarProducts([flat[0]], flat), []);
});

// QA 2026-12-06: "bạn là ai" right after a question about carrots was answered with the carrot card.
// Small talk and questions without follow-up wording start a new topic; real follow-ups still continue.
test('Small talk after a product question is a new topic; follow-up wording still continues it', () => {
  const { followUp } = require('../dist/src/customer-assistant/customer-intent.js');
  const previous = read('Cà rốt còn hàng không?');
  for (const text of ['bạn là ai', 'Bạn làm được gì?', 'cảm ơn bạn', 'Bạn thế nào?', 'who are you']) {
    const current = followUp(read(text), previous, text);
    assert.notEqual(current.intent, 'PRODUCT', text);
    assert.equal(current.keywords.includes('rot'), false, text);
  }
  for (const text of ['Còn cửa hàng khác thì sao?', 'Giá bao nhiêu?', 'Còn không?']) {
    const current = followUp(read(text), previous, text);
    assert.equal(current.intent, 'PRODUCT', text);
    assert.ok(current.keywords.includes('rot'), text);
  }
});

// QA 2026-12-09: "Mặt hàng nào đang giảm giá tại cửa hàng Quận 1?" listed promotions of every store
// (canned tuna and cooking oil of Quận 7/Thủ Đức). The store named in the question must be recognised.
test('The store named in a question is recognised, and its words are not product keywords', () => {
  const { mentionedStore, withoutStore } = require('../dist/src/customer-assistant/customer-intent.js');
  const stores = [
    { id: 'q1', name: 'RetailSense Quận 1' }, { id: 'q7', name: 'RetailSense Quận 7' }, { id: 'td', name: 'RetailSense Thủ Đức' },
  ];
  const cases = [
    ['Mặt hàng nào đang giảm giá tại cửa hàng quận 1?', 'q1'],
    ['Q1 có gì đang khuyến mãi?', 'q1'],
    ['Còn Quận 7 thì sao?', 'q7'],
    ['Chi nhánh Thủ Đức có sữa tươi không?', 'td'],
    ['RetailSense Thu Duc best sellers', 'td'],
    ['What is on sale at District 7?', 'q7'],
    ['Quận 10 có giảm giá không?', null],
    ['Cửa hàng nào còn sữa tươi?', null],
    ['Quận 1 và Quận 7 cái nào rẻ hơn?', null],
  ];
  for (const [question, id] of cases) assert.equal(mentionedStore(question, stores)?.store.id ?? null, id, question);
  const q = 'Mặt hàng nào đang giảm giá tại cửa hàng Quận 1?';
  const reading = read(withoutStore(q, mentionedStore(q, stores)));
  assert.equal(reading.intent, 'SALE');
  assert.equal(reading.language, 'vi');
  const product = read(withoutStore('Chi nhánh Thủ Đức có sữa tươi không?', mentionedStore('Chi nhánh Thủ Đức có sữa tươi không?', stores)));
  assert.deepEqual(product.keywords, ['sua', 'tuoi']);
});
