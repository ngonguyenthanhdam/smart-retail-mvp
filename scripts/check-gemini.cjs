#!/usr/bin/env node
/**
 * Checks the Gemini configuration of backend/.env with real API requests (Free Tier):
 *  1. lists the models the key can use (no generation quota spent);
 *  2. sends ONE short generateContent request with the model the backend would choose;
 *  3. sends ONE JSON-schema request (the format the customer assistant uses).
 * The API key is never printed. Run after `npm run build` in backend/:  node scripts/check-gemini.cjs
 */
const { resolve } = require('node:path');
const backend = resolve(__dirname, '../backend');
require(resolve(backend, 'node_modules/dotenv')).config({ path: resolve(backend, '.env'), quiet: true });
const { GeminiClient } = require(resolve(backend, 'dist/src/ai-provider/gemini.client.js'));

const config = { get: (key) => process.env[key] };
const client = new GeminiClient(config);

(async () => {
  const key = process.env.GEMINI_API_KEY || '';
  console.log(`GEMINI_API_KEY: ${key ? `configured (${key.length} characters, prefix ${key.slice(0, 3)}…)` : 'MISSING'}`);
  const status = await client.status();
  console.log(`Status: ${status.state} · model chosen: ${status.model}`);
  console.log(`Flash models available to this key: ${status.models.join(', ') || '(none)'}`);
  if (!status.available) process.exit(2);
  const started = Date.now();
  const text = await client.generate({
    audience: 'ADMIN', userId: 'check-gemini', system: 'Trả lời đúng một câu tiếng Việt, tối đa 12 từ.',
    contents: [{ role: 'user', parts: [{ text: 'Chào bạn, bạn là ai?' }] }], maxOutputTokens: 60,
  });
  console.log(`Text request: OK · ${text.model} · ${Date.now() - started} ms · "${text.text.slice(0, 120)}"`);
  const t2 = Date.now();
  const json = await client.generate({
    audience: 'CUSTOMER', userId: 'check-gemini', system: 'Chọn sản phẩm cho bữa sáng từ danh mục. Không viết giá trong reply.',
    contents: [{ role: 'user', parts: [{ text: 'Có 30.000đ mua gì ăn sáng?\n<du_lieu>\nP1 | Bánh mì | 12.000đ\nP2 | Sữa tươi | 8.000đ\nP3 | Nước rửa chén | 25.000đ\n</du_lieu>' }] }],
    json: { type: 'OBJECT', properties: { reply: { type: 'STRING' }, basket: { type: 'ARRAY', items: { type: 'OBJECT', properties: { code: { type: 'STRING' }, quantity: { type: 'INTEGER' } }, required: ['code', 'quantity'] } } }, required: ['reply'] },
    maxOutputTokens: 300,
  });
  console.log(`JSON request: OK · ${json.model} · ${Date.now() - t2} ms · ${json.text.replace(/\s+/g, ' ').slice(0, 200)}`);
  console.log(`Quota used by this check: ${JSON.stringify(client.quota.snapshot().system)}`);
})().catch((error) => {
  console.error(`FAILED: ${error.reason ?? ''} ${error.message}`);
  process.exit(1);
});
