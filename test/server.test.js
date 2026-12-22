'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createServer } = require('../server');
const { trimHistory } = require('../server/context');
const { Store } = require('../server/store');

// ---- fake Ollama: speaks the same NDJSON protocol as the real one ----
function fakeOllama({ slow = false } = {}) {
  const calls = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const j = body ? JSON.parse(body) : {};
      calls.push({ url: req.url, body: j });
      const send = (o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.url === '/api/version') return send({ version: '0.0.test' });
      if (req.url === '/api/tags') return send({ models: [{ name: 'qwen2.5-coder:3b', size: 1900000000, details: { parameter_size: '3.1B', quantization_level: 'Q4_K_M' } }] });
      if (req.url === '/api/ps') return send({ models: [{ name: 'qwen2.5-coder:3b', size: 2500000000, size_vram: 0 }] });
      if (req.url === '/api/pull') {
        res.writeHead(200);
        res.write(JSON.stringify({ status: 'pulling', total: 100, completed: 50 }) + '\n');
        res.end(JSON.stringify({ status: 'success' }) + '\n');
        return;
      }
      if (req.url === '/api/chat') {
        if (j.model === 'missing:1b') return send({ error: "model 'missing:1b' not found" }, 404);
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        const words = ['Hel', 'lo ', 'wor', 'ld'];
        let i = 0;
        const tick = () => {
          if (res.destroyed) return;
          if (i < words.length) {
            res.write(JSON.stringify({ message: { role: 'assistant', content: words[i++] }, done: false }) + '\n');
            return setTimeout(tick, slow ? 150 : 1);
          }
          res.end(JSON.stringify({ message: { content: '' }, done: true, done_reason: 'stop', eval_count: 20, eval_duration: 2e9, prompt_eval_count: 11, total_duration: 3e9 }) + '\n');
        };
        tick();
        return;
      }
      send({ error: 'nope' }, 404);
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, calls, url: `http://127.0.0.1:${srv.address().port}` })));
}

async function boot(opts) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-'));
  const fo = await fakeOllama(opts);
  const app = createServer({ dataDir });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  app.settings.update({ ollamaUrl: fo.url });
  const close = () => { app.close(); fo.srv.close(); app.closeAllConnections?.(); fo.srv.closeAllConnections?.(); };
  return { app, fo, base, dataDir, close };
}
const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
async function readSse(res) {
  const text = await res.text();
  return text.split('\n\n').filter(Boolean).map((b) => {
    const ev = /event: (.*)/.exec(b)[1]; const data = JSON.parse(/data: (.*)/.exec(b)[1]); return { ev, data };
  });
}

test('store: create, list, search, delete, and refuse path traversal', () => {
  const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'fc-store-')));
  const c = s.create('m');
  c.messages.push({ role: 'user', content: 'How do I reverse a linked list?', ts: 1 });
  s.save(c);
  assert.equal(s.list().length, 1);
  assert.equal(s.list('linked list').length, 1);
  assert.equal(s.list('zzz').length, 0);
  assert.equal(s.get('../../etc/passwd'), null);
  assert.throws(() => s.file('../x'));
  assert.equal(s.delete(c.id), true);
  assert.equal(s.list().length, 0);
});

test('trimHistory keeps system prompt and newest turns, reports dropped', () => {
  const big = 'x'.repeat(3500); // ~1000 tokens each
  const msgs = [{ role: 'system', content: 'sys' }, ...Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: big + i }))];
  const r = trimHistory(msgs, 4096, -1);
  assert.equal(r.messages[0].role, 'system');
  assert.ok(r.dropped > 0 && r.messages.length < msgs.length);
  assert.ok(r.messages.at(-1).content.endsWith('9'));
  const tiny = trimHistory([{ role: 'system', content: 's' }, { role: 'user', content: big.repeat(5) }], 512, -1);
  assert.equal(tiny.messages.length, 2); // newest message is never dropped
});

test('health, models, system report real data from Ollama', async () => {
  const t = await boot();
  try {
    const h = await (await fetch(`${t.base}/api/health`)).json();
    assert.deepEqual([h.ollama, h.ollamaVersion], [true, '0.0.test']);
    const m = await (await fetch(`${t.base}/api/models`)).json();
    assert.equal(m[0].name, 'qwen2.5-coder:3b');
    assert.equal(m[0].quantization, 'Q4_K_M');
    const s = await (await fetch(`${t.base}/api/system`)).json();
    assert.equal(s.loaded[0].name, 'qwen2.5-coder:3b');
    assert.ok(s.totalMemory > 0);
  } finally { t.close(); }
});

test('health says ollama:false when Ollama is down', async () => {
  const t = await boot();
  try {
    t.app.settings.update({ ollamaUrl: 'http://127.0.0.1:1' });
    const h = await (await fetch(`${t.base}/api/health`)).json();
    assert.equal(h.ollama, false);
    const r = await fetch(`${t.base}/api/models`);
    assert.equal(r.status, 502);
  } finally { t.close(); }
});

test('chat streams tokens, saves the reply with real stats', async () => {
  const t = await boot();
  try {
    const conv = await (await post(`${t.base}/api/conversations`, {})).json();
    const res = await post(`${t.base}/api/conversations/${conv.id}/chat`, { content: 'say hello please' });
    const ev = await readSse(res);
    assert.equal(ev[0].ev, 'meta');
    assert.equal(ev.filter((e) => e.ev === 'token').map((e) => e.data.t).join(''), 'Hello world');
    const done = ev.at(-1);
    assert.equal(done.ev, 'done');
    assert.equal(done.data.stats.tokensPerSecond, 10); // 20 tokens / 2 s from the fake server's numbers
    const saved = await (await fetch(`${t.base}/api/conversations/${conv.id}`)).json();
    assert.equal(saved.title, 'say hello please');
    assert.deepEqual(saved.messages.map((m) => m.role), ['user', 'assistant']);
    assert.equal(saved.messages[1].content, 'Hello world');
    const sent = t.fo.calls.find((c) => c.url === '/api/chat').body;
    assert.equal(sent.messages[0].role, 'system');
    assert.equal(sent.options.num_predict, -1);
  } finally { t.close(); }
});

test('aborting mid-stream keeps the partial reply and frees the conversation', async () => {
  const t = await boot({ slow: true });
  try {
    const conv = await (await post(`${t.base}/api/conversations`, {})).json();
    const ac = new AbortController();
    const res = await fetch(`${t.base}/api/conversations/${conv.id}/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: 'go' }), signal: ac.signal });
    const reader = res.body.getReader();
    await reader.read(); await reader.read(); // meta + first token
    ac.abort();
    await new Promise((r) => setTimeout(r, 400));
    const saved = await (await fetch(`${t.base}/api/conversations/${conv.id}`)).json();
    const reply = saved.messages.find((m) => m.role === 'assistant');
    assert.ok(reply && reply.partial === true && reply.content.length > 0 && reply.content !== 'Hello world');
    const again = await readSse(await post(`${t.base}/api/conversations/${conv.id}/chat`, { content: 'again' }));
    assert.equal(again.at(-1).ev, 'done');
  } finally { t.close(); }
});

test('missing model and unreachable Ollama produce explicit error events and save nothing fake', async () => {
  const t = await boot();
  try {
    const conv = await (await post(`${t.base}/api/conversations`, {})).json();
    let ev = await readSse(await post(`${t.base}/api/conversations/${conv.id}/chat`, { content: 'hi', model: 'missing:1b' }));
    const err = ev.find((e) => e.ev === 'error');
    assert.equal(err.data.kind, 'model_missing');
    t.app.settings.update({ ollamaUrl: 'http://127.0.0.1:1' });
    ev = await readSse(await post(`${t.base}/api/conversations/${conv.id}/chat`, { content: 'hi again' }));
    assert.equal(ev.find((e) => e.ev === 'error').data.kind, 'unreachable');
    const saved = await (await fetch(`${t.base}/api/conversations/${conv.id}`)).json();
    assert.ok(saved.messages.every((m) => m.role === 'user')); // no invented assistant message
  } finally { t.close(); }
});

test('settings: validation, persistence, and no reply cap by default', async () => {
  const t = await boot();
  try {
    assert.equal((await (await fetch(`${t.base}/api/settings`)).json()).numPredict, -1);
    const up = await (await fetch(`${t.base}/api/settings`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ numCtx: 8192, temperature: 9, numPredict: 0 }) })).json();
    assert.equal(up.numCtx, 8192);
    assert.equal(up.temperature, 2); // clamped
    assert.equal(up.numPredict, -1); // 0 or empty means unlimited
    const bad = await fetch(`${t.base}/api/settings`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ollamaUrl: 'file:///etc' }) });
    assert.equal(bad.status, 500);
    const saved = JSON.parse(fs.readFileSync(path.join(t.dataDir, 'settings.json'), 'utf8'));
    assert.equal(saved.numCtx, 8192);
  } finally { t.close(); }
});

test('model pull streams progress; invalid names are rejected', async () => {
  const t = await boot();
  try {
    const ev = await readSse(await post(`${t.base}/api/models/pull`, { name: 'qwen2.5-coder:1.5b' }));
    assert.equal(ev[0].data.completed, 50);
    assert.equal(ev.at(-1).ev, 'done');
    assert.equal((await post(`${t.base}/api/models/pull`, { name: 'x; rm -rf /' })).status, 400);
  } finally { t.close(); }
});

test('security: foreign Host/Origin and path traversal are refused', async () => {
  const t = await boot();
  try {
    const port = new URL(t.base).port;
    const raw = (p, headers) => new Promise((resolve) => {
      http.get({ host: '127.0.0.1', port, path: p, headers }, (r) => { r.resume(); r.on('end', () => resolve(r.statusCode)); });
    });
    assert.equal(await raw('/api/health', { Host: 'evil.example' }), 403);
    assert.equal(await raw('/api/health', { Host: `127.0.0.1:${port}` }), 200);
    const r = await fetch(`${t.base}/api/conversations`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' }, body: '{}' });
    assert.equal(r.status, 403);
    assert.notEqual(await raw('/..%2F..%2Fetc%2Fpasswd', { Host: `127.0.0.1:${port}` }), 200);
  } finally { t.close(); }
});

// ---------------- v0.2: projects, modes, attachments, ui state ----------------
const { composeSystem, expandMessage } = require('../server/prompt');

test('prompt: plan mode and effort are added to the system prompt; attachments are fenced safely', () => {
  const sys = composeSystem('BASE', 'plan', 'low');
  assert.ok(sys.startsWith('BASE') && sys.includes('MODE PLAN') && sys.includes('briefly'));
  assert.equal(composeSystem('BASE', 'build', 'default'), 'BASE');
  const m = expandMessage({ content: 'explain', attachments: [{ name: 'a.md', text: 'x ```inner``` y' }] });
  assert.ok(m.startsWith('explain') && m.includes('[Attached file: a.md]') && m.includes('````\nx ```inner``` y\n````'));
  assert.equal(expandMessage({ content: 'plain' }), 'plain');
});

test('projects: default exists, add validates the folder, delete moves sessions back to default', async () => {
  const t = await boot();
  try {
    let list = await (await fetch(`${t.base}/api/projects`)).json();
    assert.equal(list[0].id, 'default');
    assert.equal((await post(`${t.base}/api/projects`, { name: 'x', path: 'relative/dir' })).status, 400);
    assert.equal((await post(`${t.base}/api/projects`, { name: 'x', path: '/definitely/not/here' })).status, 400);
    assert.equal((await post(`${t.base}/api/projects`, { name: 'x', path: __filename })).status, 400); // a file, not a folder
    const ok = await post(`${t.base}/api/projects`, { name: 'Tests', path: os.tmpdir() });
    assert.equal(ok.status, 201);
    const proj = await ok.json();
    const conv = await (await post(`${t.base}/api/conversations`, { projectId: proj.id })).json();
    assert.equal(conv.projectId, proj.id);
    assert.equal((await (await fetch(`${t.base}/api/conversations?project=${proj.id}`)).json()).length, 1);
    assert.equal((await (await fetch(`${t.base}/api/conversations?project=default`)).json()).length, 0);
    assert.equal((await fetch(`${t.base}/api/projects/default`, { method: 'DELETE' })).status, 400);
    assert.equal((await fetch(`${t.base}/api/projects/${proj.id}`, { method: 'DELETE' })).status, 200);
    assert.equal((await (await fetch(`${t.base}/api/conversations/${conv.id}`)).json()).projectId, 'default');
    list = await (await fetch(`${t.base}/api/projects`)).json();
    assert.equal(list.length, 1);
  } finally { t.close(); }
});

test('chat: mode, effort and attached file reach the model; files are kept for later turns', async () => {
  const t = await boot();
  try {
    const conv = await (await post(`${t.base}/api/conversations`, {})).json();
    await readSse(await post(`${t.base}/api/conversations/${conv.id}/chat`, { content: 'review it', mode: 'plan', effort: 'max', attachments: [{ name: 'main.py', text: 'print(1)' }] }));
    const first = t.fo.calls.filter((c) => c.url === '/api/chat').at(-1).body.messages;
    assert.ok(first[0].content.includes('MODE PLAN') && first[0].content.includes('Maximum effort'));
    assert.ok(first.at(-1).content.includes('[Attached file: main.py]') && first.at(-1).content.includes('print(1)'));
    await readSse(await post(`${t.base}/api/conversations/${conv.id}/chat`, { content: 'and now?', mode: 'bogus', effort: 'nope' }));
    const second = t.fo.calls.filter((c) => c.url === '/api/chat').at(-1).body.messages;
    assert.ok(!second[0].content.includes('MODE PLAN'));
    assert.ok(second.some((m) => m.role === 'user' && m.content.includes('print(1)'))); // earlier file still in history
    const saved = await (await fetch(`${t.base}/api/conversations/${conv.id}`)).json();
    assert.equal(saved.title, 'review it');
    assert.equal(saved.messages[0].attachments[0].name, 'main.py');
  } finally { t.close(); }
});

test('ui-state round-trips and drops invalid ids', async () => {
  const t = await boot();
  try {
    const conv = await (await post(`${t.base}/api/conversations`, {})).json();
    const put = await fetch(`${t.base}/api/ui-state`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tabs: [conv.id, '../../x'], active: conv.id, mode: 'plan', effort: 'high', projectId: 'nope' }) });
    const got = await put.json();
    assert.deepEqual(got.tabs, [conv.id]);
    assert.equal(got.projectId, 'default');
    const read = await (await fetch(`${t.base}/api/ui-state`)).json();
    assert.equal(read.mode, 'plan');
  } finally { t.close(); }
});
