import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'dotenv';

const KEYS = ['ZALOPAY_SANDBOX_DATABASE', 'ZALOPAY_APP_ID', 'ZALOPAY_KEY1'] as const;

/**
 * Loads the committed ZaloPay Sandbox settings (backend/.env.zalopay) before the configuration module
 * starts. Only these three keys are read, and only where the environment and backend/.env have no
 * non-empty value, so a local override always wins.
 */
export function loadZaloPaySandboxEnv(file = resolve(__dirname, '../../../.env.zalopay')) {
  if (!existsSync(file)) return;
  const values = parse(readFileSync(file));
  const localFile = resolve(file, '../.env');
  const local = existsSync(localFile) ? parse(readFileSync(localFile)) : {};
  for (const key of KEYS) {
    const value = values[key]?.trim();
    if (value && !process.env[key]?.trim() && !local[key]?.trim()) process.env[key] = value;
  }
}
