'use strict';

const path = require('node:path');
const { existsSync } = require('node:fs');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { once } = require('node:events');
const { sandboxEnvironment } = require('./sandbox-environment.cjs');
const { createProxy } = require('./momo-ipn-proxy.cjs');

function quickTunnel(port) {
  const portable = path.resolve(__dirname, '../.local/cloudflared/cloudflared.exe');
  const child = spawn(existsSync(portable) ? portable : 'cloudflared', ['tunnel', '--url', 'http://127.0.0.1:' + port], {
    windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
  });
  process.once('exit', () => child.kill());
  const endpoint = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error('Quick Tunnel timed out')); }, 30000);
    child.once('error', () => { clearTimeout(timer); reject(new Error('Cannot launch cloudflared')); });
    child.once('exit', () => { clearTimeout(timer); reject(new Error('Quick Tunnel stopped')); });
    createInterface({ input: child.stderr }).on('line', line => {
      const url = line.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/);
      if (url) { clearTimeout(timer); resolve(url[0] + '/payments/momo/ipn'); }
    });
  });
  return { endpoint, close: () => child.kill() };
}

async function start() {
  process.chdir(path.resolve(__dirname, '../backend'));
  const regular = process.argv.includes('--regular-pos');
  if (regular && (process.env.RETAILSENSE_POS_DEMO !== 'true' || process.env.MOMO_ENABLED === 'true' ||
      (process.env.NODE_ENV && process.env.NODE_ENV !== 'development') || !existsSync('.env.momo-sandbox'))) {
    return require('../backend/dist/src/main.js');
  }
  let config;
  try {
    config = sandboxEnvironment();
  } catch (error) {
    if (!regular) throw error;
    console.warn('Cannot load the private POS Sandbox configuration. Starting regular POS.');
    return require('../backend/dist/src/main.js');
  }
  if (regular && (config.MOMO_MODE !== 'public_sandbox' || config.MOMO_ENABLED !== 'true')) {
    return require('../backend/dist/src/main.js');
  }
  const proxyPort = regular ? 3112 : 3111;
  if (regular) {
    config.PORT = process.env.PORT || '3001';
    config.FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN || 'http://localhost:3000';
    config.MOMO_REDIRECT_URL = config.FRONTEND_ORIGIN + '/sales';
  }
  const { momoConfig } = require('../backend/dist/src/payments/momo-config.js');
  const checkPort = net.createServer();
  checkPort.listen(Number(config.PORT), '127.0.0.1');
  await once(checkPort, 'listening');
  await new Promise(resolve => checkPort.close(resolve));

  let proxy;
  let tunnel;
  try {
    if (config.MOMO_ENABLED === 'true') {
      if (config.MOMO_QUICK_TUNNEL === 'true') {
        // Open only the path-limited listener. Require explicit operator opt-in for temporary hostnames.
        if (!config.MOMO_SECRET_KEY || !config.MOMO_ACCESS_KEY || !config.MOMO_PARTNER_CODE)
          throw new Error('Sandbox credentials are missing');
        proxy = createProxy(Number(config.PORT));
        proxy.listen(proxyPort, '127.0.0.1');
        await once(proxy, 'listening');
        tunnel = quickTunnel(proxyPort);
        config.MOMO_IPN_URL = await tunnel.endpoint;
      }
      momoConfig(config);
      if (!proxy) {
        proxy = createProxy(Number(config.PORT));
        proxy.listen(proxyPort, '127.0.0.1');
        await once(proxy, 'listening');
      }
    }
  } catch (error) {
    tunnel?.close();
    proxy?.close();
    console.warn('MoMo unavailable: ' + (error instanceof TypeError ? 'invalid URL' : error.message));
    config.MOMO_ENABLED = 'false';
  }
  if (regular) {
    for (const [key, value] of Object.entries(config)) {
      if (key.startsWith('MOMO_')) process.env[key] = value;
    }
    process.env.POS_DEMO_DATABASE_URL = config.DATABASE_URL;
    console.log('Regular login and cash ledger. MoMo uses the separate local Sandbox ledger.');
  } else {
    Object.assign(process.env, config);
    console.log('Sandbox backend on 127.0.0.1:3101, database retailsense_momo_sandbox.');
  }
  require('../backend/dist/src/main.js');
}
start().catch(error => { console.error('Sandbox startup: ' + (error.code || error.message)); process.exitCode = 1; });
