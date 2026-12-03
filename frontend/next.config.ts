import type { NextConfig } from 'next';
import {
  API_PROXY_MAX_BODY,
  API_PROXY_TIMEOUT_MS,
  apiProxyRewrites,
  apiProxySettings,
} from './src/lib/api-proxy-config';

// Public-demo builds (opt-in) proxy /api to the loopback backend and use their own build folder,
// so the localhost dev servers (.next, .next-sandbox) are never overwritten.
const apiProxy = apiProxySettings(process.env);

const nextConfig: NextConfig = {
  distDir: apiProxy ? '.next-demo' : process.env.RETAILSENSE_SANDBOX === 'true' ? '.next-sandbox' : '.next',
  agentRules: false,
  poweredByHeader: false,
  reactStrictMode: true,
  ...(apiProxy && {
    async rewrites() {
      return { beforeFiles: apiProxyRewrites(apiProxy), afterFiles: [], fallback: [] };
    },
    experimental: { proxyTimeout: API_PROXY_TIMEOUT_MS, proxyClientMaxBodySize: API_PROXY_MAX_BODY },
  }),
};

export default nextConfig;
