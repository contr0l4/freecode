'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createServer } = require('../server');
const { ThinkSplitter } = require('../server/thinking');
const prefs = require('../server/prefs');
const { Store } = require('../server/store');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const J = (url, method, body) => fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });

// Fake Ollama: models whose name contains "think" report the "thinking" capability and stream message.thinking.
function fake(script) {
  const calls = [];
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => (body += c));
    req.on('end', () => {
      const j = body ? JSON.parse(body) : {}; calls.push({ url: req.url, body: j });
      const send = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.url === '/api/show') return send({ capabilities: /think/.test(j.model) ? ['completion', 'thinking'] : ['completion'] });
      if (req.url === '/api/ps') return send({ models: [{ name: 'm1', size: 1 }] });
      if (req.url === '/api/chat') {
        const item = script.length ? script.shift() : 'ok';
        const obj = typeof item === 'string' ? { content: item } : item;
        res.writeHead(200);
        if (obj.thinking) for (const p of obj.thinking.match(/[\s\S]{1,5}/g)) res.write(JSON.stringify({ message: { thinking: p }, done: false }) + '\n');
        for (const p of (obj.content || '').match(/[\s\S]{1,4}/g) || []) res.write(JSON.stringify({ message: { content: p }, done: false }) + '\n');
        return res.end(JSON.stringify({ done: true, eval_count: 9, eval_duration: 1e9, prompt_eval_count: 40, total_duration: 3e9, load_duration: 2e9, prompt_eval_duration: 1.5e9 }) + '\n');
      }
      send({});
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, calls, url: `http://127.0.0.1:${srv.address().port}` })));
}
async function boot(script = [], { dataDir, defaultProjectPath } = {}) {
  const f = await fake(script);
  const dir = dataDir || tmp('fc-v5-');
  const app = createServer({ dataDir: dir, defaultProjectPath: defaultProjectPath || path.join(tmp('fc-p-'), 'proj') });
  await new Promise((r) => app.listen(0, '127.0.0.1', r)); app.settings.update({ ollamaUrl: f.url });
  const base = `http://127.0.0.1:${app.address().port}`;
  return { app, f, base, dir, close: () => { app.close(); f.srv.close(); app.closeAllConnections?.(); f.srv.closeAllConnections?.(); } };
}
async function chat(t, id, payload, onEvent) {
  const res = await J(`${t.base}/api/conversations/${id}/chat`, 'POST', payload);
  if (!res.ok) return { status: res.status, body: await res.json(), events: [] };
  const events = []; const dec = new TextDecoder(); let buf = '';
  for await (const part of res.body) {
    buf += dec.decode(part, { stream: true }); let i;
    while ((i = buf.indexOf('\n\n')) >= 0) { const b = buf.slice(0, i); buf = buf.slice(i + 2); const ev = /event: (.*)/.exec(b)[1]; const data = JSON.parse(/data: (.*)/.exec(b)[1]); events.push({ ev, data }); if (onEvent) await onEvent(ev, data); }
  }
  return { status: 200, events };
}
const newConv = async (t, extra = {}) => (await J(`${t.base}/api/conversations`, 'POST', extra)).json();
const chatCalls = (t) => t.f.calls.filter((c) => c.url === '/api/chat');
const answer = (r) => r.events.filter((e) => e.ev === 'token').map((e) => e.data.t).join('');

test('ThinkSplitter: tags cut anywhere, text before/after, unterminated thinking', () => {
  const run = (chunks) => { const s = new ThinkSplitter(); const out = { thinking: '', answer: '' }; for (const c of chunks) for (const p of s.push(c)) out[p.kind] += p.text; for (const p of s.flush()) out[p.kind] += p.text; return out; };
  assert.deepEqual(run(['<think>a b</think>\n\nRéponse']), { thinking: 'a b', answer: 'Réponse' });
  assert.deepEqual(run(['<th', 'ink>pen', 'sée</th', 'ink>fin']), { thinking: 'pensée', answer: 'fin' });
  assert.deepEqual(run(['sans réflexion, 1 < 2']), { thinking: '', answer: 'sans réflexion, 1 < 2' });
  assert.deepEqual(run(['<think>jamais fini']), { thinking: 'jamais fini', answer: '' });
});

test('preferences: 50+ options, valid defaults, bad values refused, unknown ignored, nullable numbers', () => {
  assert.ok(prefs.OPTIONS.length >= 50);
  const d = prefs.defaults(); assert.deepEqual(prefs.sanitize(d, {}), d); // every default passes its own validation
  assert.equal(prefs.sanitize({ topP: '', seed: '42', codeSize: '15.4', nope: 1 }, {}).seed, 42);
  assert.equal(prefs.sanitize({ topP: '' }, { topP: 0.5 }).topP, null);
  assert.equal(prefs.sanitize({ codeSize: '15.4' }, {}).codeSize, 15);
  assert.equal('nope' in prefs.sanitize({ nope: 1 }, {}), false);
  for (const bad of [{ theme: 'neon' }, { animations: 'yes' }, { codeSize: 99 }, { custom: 'x'.repeat(3000) }, { maxSteps: 0 }]) assert.throws(() => prefs.sanitize(bad, {}), Error, JSON.stringify(bad));
  assert.ok(new Set(prefs.OPTIONS.map((o) => o.id)).size === prefs.OPTIONS.length);
});

test('every preference is actually used somewhere (no decorative option)', () => {
  const read = (...fs_) => fs_.map((f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')).join('\n');
  const server = fs.readdirSync(path.join(__dirname, '..', 'server')).filter((f) => f !== 'prefs.js').map((f) => read('server/' + f)).join('\n');
  const client = read('public/app.js', 'public/style.css', 'public/md.js');
  for (const o of prefs.OPTIONS) {
    const src = o.scope === 'server' ? server : client;
    assert.ok(new RegExp(`(\\.|\\[['"]|data-|['"])${o.id}\\b|\\b${o.id}\\b`).test(src), `${o.scope} option "${o.id}" is not referenced`);
  }
});

test('the model is told what it really is: not "freecode", and not "Ollama"', async () => {
  const t = await boot(['ok']);
  try {
    const c = await newConv(t); await chat(t, c.id, { content: 'qui es-tu ?', model: 'qwen2.5-coder:3b' });
    const sys = chatCalls(t)[0].body.messages[0].content;
    assert.ok(sys.includes('"qwen2.5-coder:3b"') && sys.includes('never claim to be freecode') && sys.includes('Ollama is just the program'));
    assert.ok(!/^You are freecode/.test(sys));
  } finally { t.close(); }
});

test('effort drives thinking: prompted <think> for ordinary models, shown live and stored separately', async () => {
  const t = await boot(['<think>je compare les options</think>\n\nVoici la réponse.', 'ok']);
  try {
    const c = await newConv(t);
    const r = await chat(t, c.id, { content: 'question', effort: 'max' });
    assert.ok(chatCalls(t)[0].body.messages[0].content.includes('<think></think>')); assert.equal(chatCalls(t)[0].body.think, undefined);
    assert.equal(r.events.filter((e) => e.ev === 'thinking').map((e) => e.data.t).join(''), 'je compare les options');
    assert.equal(answer(r), 'Voici la réponse.');
    const saved = await (await fetch(`${t.base}/api/conversations/${c.id}`)).json();
    assert.equal(saved.messages[1].content, 'Voici la réponse.'); assert.equal(saved.messages[1].thinking, 'je compare les options'); assert.ok(saved.messages[1].thinkSeconds >= 0);
    await chat(t, c.id, { content: 'suite', effort: 'low' });
    assert.ok(!JSON.stringify(chatCalls(t)[1].body.messages).includes('je compare')); // the thinking is not sent back to the model
    assert.ok(!chatCalls(t)[1].body.messages[0].content.includes('<think></think>')); // low = no thinking instruction
  } finally { t.close(); }
});

test('native thinking models: think flag follows the effort, thinking streams separately', async () => {
  const t = await boot([{ thinking: 'réflexion native', content: 'Réponse A' }, { content: 'Réponse B' }]);
  try {
    const c = await newConv(t);
    const a = await chat(t, c.id, { content: 'x', model: 'qwen3:4b-think', effort: 'max' });
    assert.equal(chatCalls(t)[0].body.think, true);
    assert.equal(a.events.filter((e) => e.ev === 'thinking').map((e) => e.data.t).join(''), 'réflexion native'); assert.equal(answer(a), 'Réponse A');
    assert.ok(!chatCalls(t)[0].body.messages[0].content.includes('<think></think>')); // no duplicate prompt-level thinking
    await chat(t, c.id, { content: 'y', model: 'qwen3:4b-think', effort: 'low' });
    assert.equal(chatCalls(t)[1].body.think, false);
  } finally { t.close(); }
});

test('preferences reach the model: options, stop list, language/tone/custom instructions; warm-up uses the same load options', async () => {
  const t = await boot(['ok']);
  try {
    t.app.settings.update({ prefs: { topP: 0.5, topK: 20, repeatPenalty: 1.2, seed: 7, numThread: 2, stop: 'FIN\nSTOP', language: 'fr', tone: 'formal', custom: 'Réponds en vers.', includeDate: true } });
    const c = await newConv(t); const r = await chat(t, c.id, { content: 'x' });
    const body = chatCalls(t)[0].body; const o = body.options;
    assert.deepEqual([o.top_p, o.top_k, o.repeat_penalty, o.seed, o.num_thread, o.stop], [0.5, 20, 1.2, 7, 2, ['FIN', 'STOP']]);
    const sys = body.messages[0].content; assert.ok(sys.includes('Always answer in French') && sys.includes('formal') && sys.includes('Réponds en vers.') && /Today is \d{4}-/.test(sys));
    const done = r.events.at(-1).data.stats; assert.deepEqual([done.loadSeconds, done.promptSeconds], [2, 1.5]); // time split shown in the UI
    await J(`${t.base}/api/warmup`, 'POST', { model: 'qwen2.5-coder:3b' }); await new Promise((r2) => setTimeout(r2, 80));
    const w = t.f.calls.find((x) => x.url === '/api/generate'); assert.deepEqual([w.body.options.num_ctx, w.body.options.num_thread], [4096, 2]);
  } finally { t.close(); }
});

test('context window moves in big steps so the start of the prompt stays identical for several turns', async () => {
  const t = await boot([]);
  try {
    t.app.settings.update({ numCtx: 1024 });
    const c = await newConv(t); const firsts = [];
    for (let i = 0; i < 14; i++) { await chat(t, c.id, { content: `message ${i} ` + 'mot '.repeat(60) }); firsts.push(chatCalls(t).at(-1).body.messages[1].content.slice(0, 10)); }
    const changes = firsts.filter((v, i) => i > 0 && v !== firsts[i - 1]).length;
    assert.ok(changes >= 1, 'the window must move at some point');
    assert.ok(changes <= 6, `prompt start changed ${changes} times in 14 turns: ${firsts.join('|')}`); // one move per turn would give ~12
    const saved = await (await fetch(`${t.base}/api/conversations/${c.id}`)).json(); assert.ok(saved.ctxStart > 0);
  } finally { t.close(); }
});

test('"max messages sent" preference limits what the model receives', async () => {
  const t = await boot([]);
  try {
    t.app.settings.update({ prefs: { maxHistory: 4 } });
    const c = await newConv(t);
    for (let i = 0; i < 8; i++) await chat(t, c.id, { content: `q${i}` });
    assert.ok(chatCalls(t).at(-1).body.messages.length <= 1 + 5);
  } finally { t.close(); }
});

test('Code tabs: a code conversation always runs in code mode, with Claude-Code-style permission levels', async () => {
  const proj = path.join(tmp('fc-code-'), 'p'); fs.mkdirSync(proj);
  const t = await boot(['<write_file path="a.txt">un</write_file>', 'fini', '<write_file path="b.txt">deux</write_file>', 'fini', '<run_command>touch c</run_command>', 'fini'], { defaultProjectPath: proj });
  try {
    const c = await newConv(t, { kind: 'code' }); assert.equal(c.kind, 'code');
    const approvals = []; const ans = (allow) => async (ev, d) => { if (ev === 'approval') { approvals.push(d.kind); await J(`${t.base}/api/approvals/${d.id}`, 'POST', { allow }); } };
    await chat(t, c.id, { content: 'a', mode: 'build', permission: 'ask' }, ans(true)); // mode in the request is ignored for a code conversation
    assert.ok(chatCalls(t)[0].body.messages[0].content.includes('MODE CODE')); assert.equal(fs.readFileSync(path.join(proj, 'a.txt'), 'utf8'), 'un'); assert.deepEqual(approvals, ['edit']);
    await chat(t, c.id, { content: 'b', permission: 'edits' }, ans(true)); // accept edits: no approval card for files
    assert.equal(fs.readFileSync(path.join(proj, 'b.txt'), 'utf8'), 'deux'); assert.deepEqual(approvals, ['edit']);
    await chat(t, c.id, { content: 'c', permission: 'readonly' }, ans(true)); // read-only: neither files nor commands
    assert.ok(!fs.existsSync(path.join(proj, 'c'))); assert.deepEqual(approvals, ['edit']);
    assert.ok(chatCalls(t).at(-1).body.messages.at(-1).content.includes('désactivées'));
  } finally { t.close(); }
});

test('project tree and file viewer stay inside the project and hide secrets', async () => {
  const proj = path.join(tmp('fc-tree-'), 'p'); fs.mkdirSync(path.join(proj, 'src'), { recursive: true }); fs.mkdirSync(path.join(proj, 'node_modules'));
  fs.writeFileSync(path.join(proj, 'src', 'a.js'), 'console.log(1)'); fs.writeFileSync(path.join(proj, '.env'), 'K=1'); fs.writeFileSync(path.join(proj, 'b.bin'), Buffer.from([0, 1]));
  const t = await boot([], { defaultProjectPath: proj });
  try {
    const tree = await (await fetch(`${t.base}/api/tree?project=default&path=.`)).json();
    assert.deepEqual(tree.entries.map((e) => e.name), ['src', '.env', 'b.bin']); assert.equal(tree.entries[0].dir, true); // node_modules hidden, folders first
    assert.equal((await (await fetch(`${t.base}/api/file?project=default&path=src/a.js`)).json()).content, 'console.log(1)');
    assert.equal((await fetch(`${t.base}/api/file?project=default&path=.env`)).status, 403);
    assert.equal((await fetch(`${t.base}/api/file?project=default&path=b.bin`)).status, 415);
    assert.equal((await fetch(`${t.base}/api/file?project=default&path=${encodeURIComponent('../../etc/passwd')}`)).status, 400);
    assert.equal((await fetch(`${t.base}/api/tree?project=nope`)).status, 404);
  } finally { t.close(); }
});

test('data options: usage tracking off, date titles, auto-delete of old sessions, unload on quit', async () => {
  const dir = tmp('fc-data-');
  const st = new Store(path.join(dir, 'conversations')); const old = st.create('m', 'default'); // an old, inactive session
  const f = path.join(dir, 'conversations', old.id + '.json'); fs.writeFileSync(f, JSON.stringify({ ...old, updatedAt: Date.now() - 10 * 86400000 }));
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ prefs: { autoDeleteDays: 5, usageTracking: false, titleMode: 'date', unloadOnQuit: true } }));
  const t = await boot(['ok'], { dataDir: dir });
  try {
    assert.equal(fs.existsSync(f), false);
    const c = await newConv(t); await chat(t, c.id, { content: 'bonjour' });
    assert.equal((await (await fetch(`${t.base}/api/usage?days=7`)).json()).totals.requests, 0);
    assert.match((await (await fetch(`${t.base}/api/conversations/${c.id}`)).json()).title, /\d{2}\/\d{2}/);
    assert.equal(t.app.shouldUnload(), true); await t.app.unloadModels();
    assert.ok(t.f.calls.some((x) => x.url === '/api/generate' && x.body.keep_alive === 0 && x.body.model === 'm1'));
  } finally { t.close(); }
});

test('prefs schema and settings round-trip; invalid preference is refused', async () => {
  const t = await boot();
  try {
    const sc = await (await fetch(`${t.base}/api/prefs-schema`)).json(); assert.ok(sc.options.length >= 50 && sc.groups.length === 5);
    const ok = await (await J(`${t.base}/api/settings`, 'PUT', { prefs: { theme: 'black', maxSteps: 7 } })).json(); assert.equal(ok.prefs.theme, 'black'); assert.equal(ok.prefs.maxSteps, 7); assert.equal(ok.prefs.accent, 'grey');
    assert.equal((await J(`${t.base}/api/settings`, 'PUT', { prefs: { theme: 'neon' } })).status, 500);
    assert.equal((await (await fetch(`${t.base}/api/settings`)).json()).prefs.theme, 'black'); // refused change did not alter anything
  } finally { t.close(); }
});
