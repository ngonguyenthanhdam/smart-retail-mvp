'use strict';

const http = require('node:http');
const { once } = require('node:events');

const ipnPath = '/payments/momo/ipn';
const maxBytes = 16 * 1024;

function createProxy(backendPort = 3001) {
  let windowEnds = 0;
  let count = 0;
  return http.createServer(
    { requestTimeout: 10000, headersTimeout: 8000, maxHeaderSize: 8192 },
    async (req, res) => {
      const end = (status) => {
        res.writeHead(status, { 'Cache-Control': 'no-store' });
        res.end();
      };
      if (req.url !== ipnPath) return end(404);
      if (req.method !== 'POST') return end(405);
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return end(415);
      if (Date.now() >= windowEnds) {
        count = 0;
        windowEnds = Date.now() + 60000;
      }
      if (++count > 240) return end(429);
      let size = 0;
      const chunks = [];
      try {
        for await (const chunk of req) {
          size += chunk.length;
          if (size > maxBytes) return end(413);
          chunks.push(chunk);
        }
        const upstream = await fetch('http://127.0.0.1:' + backendPort + ipnPath, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          redirect: 'error',
          body: Buffer.concat(chunks),
          signal: AbortSignal.timeout(10000),
        });
        await upstream.body?.cancel();
        end(upstream.status);
      } catch {
        end(502);
      }
    },
  );
}
if (require.main === module) {
  const port = Number(process.env.MOMO_PROXY_PORT || 3011);
  const server = createProxy(Number(process.env.PORT || 3001));
  server.listen(port, '127.0.0.1');
  once(server, 'listening')
    .then(() => console.log('MoMo IPN listener on 127.0.0.1:' + port))
    .catch(() => {
      console.error('Could not start the MoMo IPN listener.');
      process.exitCode = 1;
    });
}
module.exports = { createProxy };
