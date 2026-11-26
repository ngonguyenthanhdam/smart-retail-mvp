const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { createProxy } = require('../../scripts/momo-ipn-proxy.cjs');
test('loopback proxy exposes only JSON POST IPN and strips caller headers', async (t) => {
  const forwarded = [];
  const upstream = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    forwarded.push({ url: req.url, method: req.method, headers: req.headers, body });
    res.writeHead(204);
    res.end();
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const proxy = createProxy(upstream.address().port);
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  t.after(() => {
    proxy.close();
    upstream.close();
  });
  const base = 'http://127.0.0.1:' + proxy.address().port;
  const ipn = '/payments/momo/ipn';
  for (const path of ['/health', '/sales', ipn + '?debug=1', ipn + '/']) {
    assert.equal((await fetch(base + path)).status, 404);
  }
  assert.equal((await fetch(base + ipn)).status, 405);
  assert.equal((await fetch(base + ipn, { method: 'POST', body: '{}' })).status, 415);
  const post = (body) =>
    fetch(base + ipn, {
      method: 'POST',
      body,
      headers: { Cookie: 'session=test', 'Content-Type': 'application/json' },
    });
  assert.equal((await post('x'.repeat(18000))).status, 413);
  assert.equal((await post('{"test":true}')).status, 204);
  assert.equal(forwarded.length, 1);
  assert.equal(forwarded[0].headers.cookie, undefined);
  assert.equal(forwarded[0].url, ipn);
  assert.equal(forwarded[0].body, '{"test":true}');
});
