require('./load-ts.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const { apiProxySettings, apiProxyRewrites, resolveApiBase, API_PROXY_MAX_BODY, API_PROXY_TIMEOUT_MS } = require('../src/lib/api-proxy-config.ts');

test('the proxy is off unless explicitly configured (localhost profiles unchanged)', () => {
  assert.equal(apiProxySettings({}), null);
  assert.equal(apiProxySettings({ NEXT_PUBLIC_API_URL: 'http://localhost:3001' }), null);
  assert.equal(resolveApiBase(undefined), 'http://localhost:3001');
  assert.equal(resolveApiBase('http://127.0.0.1:3101/'), 'http://127.0.0.1:3101');
  assert.equal(resolveApiBase('/api'), '/api');
});

test('the public-demo build forwards only /api to a loopback backend', () => {
  const settings = apiProxySettings({ RETAILSENSE_API_PROXY_TARGET: 'http://127.0.0.1:3101', NEXT_PUBLIC_API_URL: '/api' });
  assert.deepEqual(settings, { target: 'http://127.0.0.1:3101', prefix: '/api' });
  assert.deepEqual(apiProxyRewrites(settings), [{ source: '/api/:path*', destination: 'http://127.0.0.1:3101/:path*' }]);
  // Slow local chat and the 100 MB AI batch must not be cut by the proxy itself.
  assert.ok(API_PROXY_TIMEOUT_MS > 120_000);
  assert.equal(API_PROXY_MAX_BODY, '110mb');
});

test('unsafe proxy targets or a mixed browser API URL fail the build', () => {
  for (const target of ['https://127.0.0.1:3101', 'http://192.168.1.10:3101', 'http://example.com:3101', 'http://127.0.0.1',
    'http://127.0.0.1:3101/api', 'http://user:pw@127.0.0.1:3101', 'not a url'])
    assert.throws(() => apiProxySettings({ RETAILSENSE_API_PROXY_TARGET: target, NEXT_PUBLIC_API_URL: '/api' }), /RETAILSENSE_API_PROXY_TARGET/);
  assert.throws(() => apiProxySettings({ RETAILSENSE_API_PROXY_TARGET: 'http://127.0.0.1:3101', NEXT_PUBLIC_API_URL: 'http://localhost:3101' }), /NEXT_PUBLIC_API_URL=\/api/);
});
