'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createServer } = require('../server');

const SECRET = 'sk-test-SECRET-1234567890';
const box = { encrypt: (s) => 'enc:' + Buffer.from(s).toString('base64'), decrypt: (s) => Buffer.from(s.slice(4), 'base64').toString() };

// One fake cloud server that answers like OpenAI (/v1/chat/completions, /v1/models) and Anthropic (/v1/messages, /v1/models).
function fakeCloud() {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => (body += c));
    req.on('end', () => {
      const j = body ? JSON.parse(body) : {};
      seen.push({ url: req.url, headers: req.headers, body: j });
      const sse = (events) => { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); for (const [ev, d] of events) res.write((ev ? `event: ${ev}\n` : '') + `data: ${typeof d === 'string' ? d : JSON.stringify(d)}\n\n`); res.end(); };
      const bad = req.headers.authorization !== `Bearer ${SECRET}` && req.headers['x-api-key'] !== SECRET;
      if (bad) { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: { message: `Incorrect API key provided: ${req.headers.authorization || req.headers['x-api-key']}` } })); }
      if (req.url === '/v1/chat/completions') {
        return sse([[null, { choices: [{ delta: { content: 'Bon' } }] }], [null, { choices: [{ delta: { content: 'jour' } }] }], [null, { choices: [], usage: { prompt_tokens: 12, completion_tokens: 2 } }], [null, '[DONE]']]);
      }
      if (req.url === '/v1/messages') {
        return sse([['message_start', { type: 'message_start', message: { usage: { input_tokens: 21 } } }],
          ['content_block_delta', { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Sal' } }],
          ['content_block_delta', { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ut' } }],
          ['message_delta', { type: 'message_delta', usage: { output_tokens: 2 } }], ['message_stop', { type: 'message_stop' }]]);
      }
      if (req.url === '/v1/models' || req.url.startsWith('/v1/models?')) {
        res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ data: [{ id: 'model-b' }, { id: 'model-a' }] }));
      }
      res.writeHead(404); res.end('{}');
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, seen, url: `http://127.0.0.1:${srv.address().port}` })));
}
async function boot({ withBox = true } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-prov-'));
  const cloud = await fakeCloud();
  const app = createServer({ dataDir, secretBox: withBox ? box : null });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  const close = () => { app.close(); cloud.srv.close(); app.closeAllConnections?.(); cloud.srv.closeAllConnections?.(); };
  return { app, cloud, base, dataDir, close };
}
const json = (url, method, body) => fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
async function events(res) { return (await res.text()).split('\n\n').filter(Boolean).map((b) => ({ ev: /event: (.*)/.exec(b)[1], data: JSON.parse(/data: (.*)/.exec(b)[1]) })); }

test('adding a provider: key is stored encrypted, never returned, models auto-loaded', async () => {
  const t = await boot();
  try {
    const r = await json(`${t.base}/api/providers`, 'POST', { name: 'Fake OpenAI', type: 'openai', baseUrl: `${t.cloud.url}/v1`, apiKey: SECRET });
    assert.equal(r.status, 201);
    const out = await r.json();
    assert.deepEqual(out.provider.models, ['model-a', 'model-b']);
    assert.equal(out.provider.hasKey, true);
    const list = await (await fetch(`${t.base}/api/providers`)).json();
    assert.equal(list.secureStorage, true);
    assert.ok(!JSON.stringify(list).includes(SECRET) && !JSON.stringify(out).includes(SECRET));
    const onDisk = fs.readFileSync(path.join(t.dataDir, 'providers.json'), 'utf8');
    assert.ok(!onDisk.includes(SECRET) && onDisk.includes('enc:'));
  } finally { t.close(); }
});

test('validation: bad key characters, http to a remote host, unknown type, missing key', async () => {
  const t = await boot();
  try {
    const add = (b) => json(`${t.base}/api/providers`, 'POST', b);
    assert.equal((await add({ name: 'x', type: 'openai', apiKey: 'bad key\nwith newline' })).status, 400);
    assert.equal((await add({ name: 'x', type: 'openai', baseUrl: 'http://evil.example/v1', apiKey: SECRET })).status, 400);
    assert.equal((await add({ name: 'x', type: 'weird', apiKey: SECRET })).status, 400);
    assert.equal((await add({ name: 'x', type: 'openai' })).status, 400);
    assert.equal((await add({ name: '', type: 'openai', apiKey: SECRET })).status, 400);
  } finally { t.close(); }
});

test('without secure storage a pasted key is refused; an environment variable works', async () => {
  const t = await boot({ withBox: false });
  try {
    const refused = await json(`${t.base}/api/providers`, 'POST', { name: 'x', type: 'openai', baseUrl: `${t.cloud.url}/v1`, apiKey: SECRET });
    assert.equal(refused.status, 400);
    process.env.FC_TEST_KEY = SECRET;
    const ok = await json(`${t.base}/api/providers`, 'POST', { name: 'Env', type: 'openai', baseUrl: `${t.cloud.url}/v1`, keyEnv: 'FC_TEST_KEY', models: 'model-a' });
    assert.equal(ok.status, 201);
    const prov = (await ok.json()).provider;
    const conv = await (await json(`${t.base}/api/conversations`, 'POST', {})).json();
    const ev = await events(await json(`${t.base}/api/conversations/${conv.id}/chat`, 'POST', { content: 'salut', providerId: prov.id, model: 'model-a' }));
    assert.equal(ev.filter((e) => e.ev === 'token').map((e) => e.data.t).join(''), 'Bonjour');
  } finally { delete process.env.FC_TEST_KEY; t.close(); }
});

test('OpenAI-compatible chat: Bearer header, system prompt, streamed tokens, real usage saved', async () => {
  const t = await boot();
  try {
    const prov = (await (await json(`${t.base}/api/providers`, 'POST', { name: 'Compat', type: 'openai', baseUrl: `${t.cloud.url}/v1`, apiKey: SECRET })).json()).provider;
    const conv = await (await json(`${t.base}/api/conversations`, 'POST', {})).json();
    const ev = await events(await json(`${t.base}/api/conversations/${conv.id}/chat`, 'POST', { content: 'bonjour', providerId: prov.id, model: 'model-a', mode: 'plan' }));
    assert.equal(ev.filter((e) => e.ev === 'token').map((e) => e.data.t).join(''), 'Bonjour');
    const done = ev.at(-1).data;
    assert.equal(done.stats.promptTokens, 12); assert.equal(done.stats.replyTokens, 2); assert.equal(done.stats.estimated, false);
    const call = t.cloud.seen.find((c) => c.url === '/v1/chat/completions');
    assert.equal(call.headers.authorization, `Bearer ${SECRET}`);
    assert.equal(call.body.messages[0].role, 'system'); assert.ok(call.body.messages[0].content.includes('MODE PLAN'));
    assert.equal(call.body.stream, true);
    const saved = await (await fetch(`${t.base}/api/conversations/${conv.id}`)).json();
    assert.equal(saved.providerId, prov.id); assert.equal(saved.messages[1].provider, 'Compat');
  } finally { t.close(); }
});

test('Anthropic chat: x-api-key + version headers, system is a top-level field, max_tokens present, usage parsed', async () => {
  const t = await boot();
  try {
    const prov = (await (await json(`${t.base}/api/providers`, 'POST', { name: 'Claude', type: 'anthropic', baseUrl: t.cloud.url, apiKey: SECRET })).json()).provider;
    const conv = await (await json(`${t.base}/api/conversations`, 'POST', {})).json();
    const ev = await events(await json(`${t.base}/api/conversations/${conv.id}/chat`, 'POST', { content: 'salut', providerId: prov.id, model: 'model-a' }));
    assert.equal(ev.filter((e) => e.ev === 'token').map((e) => e.data.t).join(''), 'Salut');
    assert.deepEqual([ev.at(-1).data.stats.promptTokens, ev.at(-1).data.stats.replyTokens], [21, 2]);
    const call = t.cloud.seen.find((c) => c.url === '/v1/messages');
    assert.equal(call.headers['x-api-key'], SECRET); assert.equal(call.headers['anthropic-version'], '2023-06-01');
    assert.ok(typeof call.body.system === 'string' && call.body.system.includes('freecode'));
    assert.ok(call.body.messages.every((m) => m.role !== 'system'));
    assert.ok(call.body.max_tokens > 0);
  } finally { t.close(); }
});

test('wrong key: clear auth error, the key never appears in the response, nothing fake is saved', async () => {
  const t = await boot();
  try {
    const prov = (await (await json(`${t.base}/api/providers`, 'POST', { name: 'Compat', type: 'openai', baseUrl: `${t.cloud.url}/v1`, apiKey: SECRET, models: 'model-a' })).json()).provider;
    await json(`${t.base}/api/providers/${prov.id}`, 'PUT', { apiKey: 'sk-wrong-KEY-0000000000' });
    const conv = await (await json(`${t.base}/api/conversations`, 'POST', {})).json();
    const raw = await (await json(`${t.base}/api/conversations/${conv.id}/chat`, 'POST', { content: 'hi', providerId: prov.id, model: 'model-a' })).text();
    assert.ok(raw.includes('"kind":"auth"') && raw.includes('refusée'));
    assert.ok(!raw.includes('sk-wrong-KEY-0000000000') || raw.includes('***'));
    const saved = await (await fetch(`${t.base}/api/conversations/${conv.id}`)).json();
    assert.ok(saved.messages.every((m) => m.role === 'user'));
  } finally { t.close(); }
});

test('refresh and delete a provider; unknown provider in chat is rejected', async () => {
  const t = await boot();
  try {
    const prov = (await (await json(`${t.base}/api/providers`, 'POST', { name: 'P', type: 'openai', baseUrl: `${t.cloud.url}/v1`, apiKey: SECRET, models: 'only-one' })).json()).provider;
    assert.deepEqual(prov.models, ['only-one']);
    const refreshed = await (await json(`${t.base}/api/providers/${prov.id}/refresh`, 'POST')).json();
    assert.deepEqual(refreshed.models, ['model-a', 'model-b']);
    const conv = await (await json(`${t.base}/api/conversations`, 'POST', {})).json();
    assert.equal((await json(`${t.base}/api/conversations/${conv.id}/chat`, 'POST', { content: 'x', providerId: 'nope', model: 'm' })).status, 400);
    assert.equal((await fetch(`${t.base}/api/providers/${prov.id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await (await fetch(`${t.base}/api/providers`)).json()).providers.length, 0);
  } finally { t.close(); }
});

test('freeOnly keeps only ":free" models (OpenRouter style)', async () => {
  const remote = require('../server/remote'); const orig = global.fetch;
  global.fetch = async () => ({ ok: true, json: async () => ({ data: [{ id: 'a/b:free' }, { id: 'c/d' }] }) });
  try { assert.deepEqual(await remote.listModels({ type: 'openai', baseUrl: 'https://openrouter.ai/api/v1', freeOnly: true, name: 'OR' }, 'k'), ['a/b:free']); } finally { global.fetch = orig; }
});

test('a refused update leaves the provider untouched (no half-applied change)', async () => {
  const t = await boot();
  try {
    const prov = (await (await json(`${t.base}/api/providers`, 'POST', { name: 'Keep', type: 'openai', baseUrl: `${t.cloud.url}/v1`, apiKey: SECRET, models: 'm' })).json()).provider;
    assert.equal((await json(`${t.base}/api/providers/${prov.id}`, 'PUT', { name: 'Changed', priceIn: -5 })).status, 400);
    const list = (await (await fetch(`${t.base}/api/providers`)).json()).providers;
    assert.equal(list[0].name, 'Keep');
  } finally { t.close(); }
});
