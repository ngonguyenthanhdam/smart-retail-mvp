const { req, login, record, save, sql } = require('./lib.cjs');
(async () => {
  const c = await login('qa.customer1@retailsense.test', process.env.QA_PASSWORD);
  const A = sql("select id from locations where code='FC-ST01'");
  const r = await req('POST', '/shop/assistant/messages', { cookie: c.cookie, body: { message: 'Tôi có những đơn nào đang giao?', storeId: A } });
  record('CAI-09', 'Customer AI', 'Order-in-delivery question routed to the customer\'s own orders', 'CUSTOMER', 'Regression (BUG-AI-01)', 'ask "Tôi có những đơn nào đang giao?"', 'intent ORDER, lists own orders (no "product not found")', `${r.status} ${r.body.intent} ${String(r.body.reply).slice(0, 160)}`, r.body.intent === 'ORDER' && /DH\d{6}|không có đơn/.test(String(r.body.reply)), 'API (isolated QA env)', 'BUG-AI-01');
  save();
})();
