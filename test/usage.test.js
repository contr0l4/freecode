'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createServer } = require('../server');
const { summarize, toCsv } = require('../server/usage');

const box = { encrypt: (s) => 'enc:' + Buffer.from(s).toString('base64'), decrypt: (s) => Buffer.from(s.slice(4), 'base64').toString() };

function fakes() {
  const calls = [];
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => (body += c));
    req.on('end', () => {
      const j = body ? JSON.parse(body) : {}; calls.push({ url: req.url, body: j });
      if (req.url === '/api/chat') { // fake Ollama: 20 tokens in 2 s, prompt 11
        res.writeHead(200); res.write(JSON.stringify({ message: { content: 'ok' }, done: false }) + '\n');
        return res.end(JSON.stringify({ done: true, eval_count: 20, eval_duration: 2e9, prompt_eval_count: 11, total_duration: 3e9 }) + '\n');
      }
      if (req.url === '/v1/chat/completions') { // fake OpenAI: 12 prompt tokens (4 cached), 2 output
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'hi' } }] }) + '\n\n');
        res.write('data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 4 } } }) + '\n\n');
        return res.end('data: [DONE]\n\n');
      }
      res.writeHead(404); res.end('{}');
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, calls, url: `http://127.0.0.1:${srv.address().port}` })));
}
async function boot() {
  const f = await fakes();
  const app = createServer({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'fc-use-')), secretBox: box });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  app.settings.update({ ollamaUrl: f.url });
  const base = `http://127.0.0.1:${app.address().port}`;
  return { app, f, base, close: () => { app.close(); f.srv.close(); app.closeAllConnections?.(); f.srv.closeAllConnections?.(); } };
}
const J = (url, method, body) => fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
const chat = async (t, convId, extra = {}) => J(`${t.base}/api/conversations/${convId}/chat`, 'POST', { content: 'hello', ...extra });
const newConv = async (t) => (await J(`${t.base}/api/conversations`, 'POST', {})).json();

test('local chat is recorded: tokens, speed, zero cost, daily bucket', async () => {
  const t = await boot();
  try {
    const c = await newConv(t); await (await chat(t, c.id)).text();
    const u = await (await fetch(`${t.base}/api/usage?days=30`)).json();
    assert.equal(u.totals.requests, 1);
    assert.deepEqual([u.totals.input, u.totals.output, u.totals.tokens], [11, 20, 31]);
    assert.equal(u.totals.cost, 0);
    assert.equal(u.daily.length, 30); assert.equal(u.daily.at(-1).tokens, 31);
    assert.equal(u.models[0].model, 'qwen2.5-coder:3b'); assert.equal(u.models[0].provider, 'Ollama');
    assert.equal(u.limit, null);
  } finally { t.close(); }
});

test('usage survives deleting the conversation', async () => {
  const t = await boot();
  try {
    const c = await newConv(t); await (await chat(t, c.id)).text();
    await fetch(`${t.base}/api/conversations/${c.id}`, { method: 'DELETE' });
    assert.equal((await (await fetch(`${t.base}/api/usage?days=7`)).json()).totals.requests, 1);
  } finally { t.close(); }
});

test('cloud: cache tokens split out, cost computed only from prices the user entered', async () => {
  const t = await boot();
  try {
    const add = await (await J(`${t.base}/api/providers`, 'POST', { name: 'Cloud', type: 'openai', baseUrl: `${t.f.url}/v1`, apiKey: 'sk-abcdefghijk', models: 'm1' })).json();
    const id = add.provider.id;
    const c = await newConv(t); await (await chat(t, c.id, { providerId: id, model: 'm1' })).text();
    let u = await (await fetch(`${t.base}/api/usage?days=30`)).json();
    assert.deepEqual([u.totals.input, u.totals.cacheRead, u.totals.output], [8, 4, 2]);
    assert.equal(u.totals.cost, 0); assert.equal(u.totals.unpriced, 1); // no price entered: unknown, not zero
    await J(`${t.base}/api/providers/${id}`, 'PUT', { priceIn: 2, priceOut: 10 });
    const c2 = await newConv(t); await (await chat(t, c2.id, { providerId: id, model: 'm1' })).text();
    u = await (await fetch(`${t.base}/api/usage?days=30`)).json();
    assert.ok(Math.abs(u.totals.cost - 0.000044) < 1e-12); // ((8+4)*2 + 2*10) / 1e6
    assert.equal(u.providers, 1);
  } finally { t.close(); }
});

test('token limit: reply is capped to the remaining budget, then requests are refused before anything is saved', async () => {
  const t = await boot();
  try {
    t.app.settings.update({ tokenLimit: { period: 'day', tokens: 1000, includeLocal: true } });
    const c = await newConv(t); await (await chat(t, c.id)).text();
    const sent = t.f.calls.filter((x) => x.url === '/api/chat').at(-1).body.options.num_predict;
    assert.ok(sent > 0 && sent < 1000, `num_predict was ${sent}`);
    let u = await (await fetch(`${t.base}/api/usage?days=1`)).json();
    assert.equal(u.limit.used, 31); assert.equal(u.limit.tokens, 1000);

    t.app.settings.update({ tokenLimit: { tokens: 40 } });
    const before = (await (await fetch(`${t.base}/api/conversations/${c.id}`)).json()).messages.length;
    const r = await chat(t, c.id);
    assert.equal(r.status, 429);
    assert.equal((await r.json()).kind, 'budget');
    assert.equal((await (await fetch(`${t.base}/api/conversations/${c.id}`)).json()).messages.length, before);
    assert.equal(t.f.calls.filter((x) => x.url === '/api/chat').length, 1); // the refused request never reached the model

    t.app.settings.update({ tokenLimit: { includeLocal: false } }); // local models exempt: allowed again
    assert.equal((await chat(t, c.id)).status, 200);
  } finally { t.close(); }
});

test('context endpoint explains the window and reports omitted messages', async () => {
  const t = await boot();
  try {
    t.app.settings.update({ numCtx: 512 });
    const c = await newConv(t);
    let ctx = await (await fetch(`${t.base}/api/context?conv=${c.id}`)).json();
    assert.equal(ctx.window, 512); assert.ok(ctx.systemTokens > 0); assert.equal(ctx.droppedMessages, 0); assert.equal(ctx.local, true);
    for (let i = 0; i < 4; i++) await (await chat(t, c.id, { content: 'x'.repeat(700) })).text();
    ctx = await (await fetch(`${t.base}/api/context?conv=${c.id}`)).json();
    assert.ok(ctx.droppedMessages > 0 && ctx.keptMessages + ctx.droppedMessages === ctx.totalMessages);
    assert.equal(ctx.lastPrompt, 11);
  } finally { t.close(); }
});

test('CSV export has a header, one row per request, and neutralises formulas', () => {
  const rows = [{ ts: Date.now(), provider: '=evil()', model: 'm,1', input: 1, cacheRead: 0, cacheWrite: 0, output: 2, cost: null, estimated: false }];
  const csv = toCsv(rows).split('\n');
  assert.ok(csv[0].startsWith('date,provider,model'));
  assert.ok(csv[1].includes("'=evil()") && csv[1].includes('"m,1"'));
});

test('summarize: previous-period totals and zero-filled days', () => {
  const now = new Date(2026, 11, 20, 12).getTime(); const day = 86400000;
  const e = (ts) => ({ ts, providerId: 'ollama', provider: 'Ollama', model: 'm', input: 10, cacheRead: 0, cacheWrite: 0, output: 5, cost: 0 });
  const s = summarize([e(now), e(now - 2 * day), e(now - 8 * day)], 7, now);
  assert.equal(s.totals.requests, 2); assert.equal(s.previous.requests, 1);
  assert.equal(s.daily.length, 7); assert.equal(s.daily.filter((d) => d.tokens === 0).length, 5);
});

test('first start imports token counts already stored in earlier conversations', async () => {
  const { Store } = require('../server/store');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-backfill-'));
  const st = new Store(path.join(dataDir, 'conversations'));
  const c = st.create('qwen2.5-coder:3b', 'default');
  c.messages.push({ role: 'user', content: 'hi', ts: Date.now() }, { role: 'assistant', content: 'yo', ts: Date.now(), model: 'qwen2.5-coder:3b', stats: { promptTokens: 30, replyTokens: 12, totalSeconds: 4 } });
  st.save(c);
  const app = createServer({ dataDir });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  try {
    const u = await (await fetch(`http://127.0.0.1:${app.address().port}/api/usage?days=7`)).json();
    assert.deepEqual([u.totals.requests, u.totals.input, u.totals.output], [1, 30, 12]);
  } finally { app.close(); app.closeAllConnections?.(); }
  const app2 = createServer({ dataDir }); // second start must not import twice
  await new Promise((r) => app2.listen(0, '127.0.0.1', r));
  try { assert.equal((await (await fetch(`http://127.0.0.1:${app2.address().port}/api/usage?days=7`)).json()).totals.requests, 1); } finally { app2.close(); app2.closeAllConnections?.(); }
});
