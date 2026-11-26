import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  distDir: process.env.RETAILSENSE_SANDBOX === 'true' ? '.next-sandbox' : '.next',
  agentRules: false,
  poweredByHeader: false,
  reactStrictMode: true,
};

export default nextConfig;
