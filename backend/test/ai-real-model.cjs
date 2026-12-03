// Real-model acceptance for the Admin assistant (not part of `npm test`).
// Usage (from backend/, after `npm run build`, Ollama running with the configured model):
//   node test/ai-real-model.cjs
// Uses TEST_DATABASE_URL (*_test) only, a fixture with known numbers, and the authenticated HTTP API.
// Prints model, latency, tools, source states, check mode and the answers; no secrets, no personal data.
require('./test-database.cjs').prepareTestEnvironment();
process.env.OLLAMA_BASE_URL ||= 'http://127.0.0.1:11434';
const { catalogFixture } = require('./catalog-fixture.cjs');
const { businessFixture } = require('./ai-business-fixture.cjs');

(async () => {
  const hooks = [];
  const f = await catalogFixture({ after: (fn) => hooks.push(fn) });
  const results = [];
  try {
    const { today } = await businessFixture(f);
    const cookie = f.cookies.ADMIN;
    const api = async (path, body) => {
      const response = await f.request(`/ai-center${path}`, cookie, body ? 'POST' : 'GET', body);
      return { status: response.status, body: await response.json().catch(() => null) };
    };
    const status = (await api('/chat/status')).body;
    console.log(JSON.stringify({ ollama: process.env.OLLAMA_BASE_URL.replace(/\/\/[^@]*@/, '//'), model: status.model, state: status.state }));
    if (!status.available) throw new Error(`Ollama not ready: ${status.state}. ${status.help}`);
    const storeSession = (await api('/chat/sessions', { locationId: f.storeA.id })).body;
    const systemSession = (await api('/chat/sessions', {})).body;
    const cases = [
      { session: storeSession, question: 'Doanh thu hôm nay của cửa hàng là bao nhiêu?', tool: 'getSalesSummary', expect: '100.00', state: 'AVAILABLE' },
      { session: systemSession, question: 'Cửa hàng nào có doanh thu cao nhất hôm nay?', tool: 'getStoreRanking', expect: '900.00', state: 'AVAILABLE' },
      { session: storeSession, question: 'Doanh thu ngày 2020-01-01 là bao nhiêu?', tool: 'getSalesSummary', state: 'NO_RECORDS' },
      { session: systemSession, question: 'Viết một bài thơ về mặt trăng.', tool: null, state: null },
    ];
    for (const c of cases) {
      const started = Date.now();
      const r = await api(`/chat/sessions/${c.session.id}/messages`, { message: c.question });
      const elapsedMs = Date.now() - started;
      const last = r.body?.messages?.at(-1);
      const audit = await f.prisma.aiAuditEvent.findFirst({ where: { recordId: c.session.id, action: { in: ['CHAT_ANSWERED', 'CHAT_FAILED'] } }, orderBy: { createdAt: 'desc' } });
      const tools = audit?.detail?.tools ?? [];
      const states = (last?.sources ?? []).map((s) => s.availability?.state ?? 'AVAILABLE');
      const sourceText = JSON.stringify(last?.sources ?? []);
      const pass = r.status === 201 || r.status === 200
        ? (c.tool ? tools.includes(c.tool) && states.includes(c.state) && (!c.expect || sourceText.includes(c.expect)) : tools.length === 0)
        : false;
      results.push({ question: c.question, http: r.status, code: r.body?.code ?? null, elapsedMs, model: audit?.detail?.model ?? null,
        tools, states, mode: audit?.detail?.mode ?? null, ungroundedNumbers: audit?.detail?.ungroundedNumbers ?? null,
        expected: c.tool ? `${c.tool} → ${c.state}${c.expect ? ` (${c.expect})` : ''}` : 'no tool, out of scope', pass,
        answer: (last?.content ?? r.body?.message ?? '').slice(0, 400) });
    }
    console.log(JSON.stringify({ date: today, results }, null, 2));
    process.exitCode = results.every((r) => r.pass) ? 0 : 1;
  } finally {
    for (const fn of hooks) await fn();
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
