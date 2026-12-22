'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createServer } = require('../server');
const A = require('../server/agent');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

test('parseToolCall: self-closing, with body, edit blocks, incomplete and bodyless-without-close', () => {
  const txt = 'Je regarde.\n<read_file path="a.js" start="2"/>'; const rf = A.parseToolCall(txt);
  assert.deepEqual([rf.name, rf.attrs, rf.body], ['read_file', { path: 'a.js', start: '2' }, '']);
  assert.equal(txt.slice(rf.start, rf.end), '<read_file path="a.js" start="2"/>');
  const w = A.parseToolCall('ok <write_file path="x/y.txt">\nhello\n</write_file> trailing');
  assert.equal(w.name, 'write_file'); assert.equal(w.body, '\nhello\n');
  const e = A.parseToolCall('<edit_file path="a"><search>old</search><replace>new</replace></edit_file>');
  assert.ok(e.body.includes('<search>old</search>'));
  assert.equal(A.parseToolCall('<write_file path="x">never closed').incomplete, true);
  assert.equal(A.parseToolCall('<list_files path="src">').name, 'list_files'); // read-only tool opened without close is still usable
  assert.equal(A.parseToolCall('just text, no tool'), null);
  assert.equal(A.stripToolCall('before <run_command>ls</run_command>'), 'before');
});

test('resolveInside: stays in the project, even through symlinks', () => {
  const root = tmp('fc-root-'); const outside = tmp('fc-out-');
  fs.mkdirSync(path.join(root, 'src'));
  fs.symlinkSync(outside, path.join(root, 'escape'));
  assert.equal(A.resolveInside(root, 'src/new/file.js').rel, path.join('src', 'new', 'file.js'));
  for (const bad of ['../x', '/etc/passwd', 'src/../../x', 'escape/secret.txt', 'a\0b']) assert.throws(() => A.resolveInside(root, bad), A.ToolError, bad);
});

function ctxFor(root, answers = {}) {
  const approvals = new A.Approvals(); const asked = [];
  const ac = new AbortController(); let auto = !!answers.auto;
  return { asked, ac, approvals, ctx: {
    root, realRoot: fs.realpathSync(root), convId: 'c', signal: ac.signal, approvals, maxChars: 3000, edits: new A.Edits(tmp('fc-edits-')),
    get autoEdits() { return auto; }, setAutoEdits: () => { auto = true; },
    send: (ev, d) => { if (ev === 'approval') { asked.push(d); setImmediate(() => approvals.answer(d.id, answers.allow !== false)); } },
  } };
}

test('read-only tools: list, read (paged), search; secrets and binaries are not read', async () => {
  const root = tmp('fc-proj-'); const { ctx } = ctxFor(root);
  fs.mkdirSync(path.join(root, 'src')); fs.mkdirSync(path.join(root, 'node_modules'));
  fs.writeFileSync(path.join(root, 'src', 'a.js'), Array.from({ length: 500 }, (_, i) => `line ${i + 1} needle${i === 41 ? '!' : ''}`).join('\n'));
  fs.writeFileSync(path.join(root, '.env'), 'TOKEN=abc'); fs.writeFileSync(path.join(root, 'bin.dat'), Buffer.from([1, 0, 2]));
  const L = await A.executeTool({ name: 'list_files', attrs: { path: '.', depth: '2' }, body: '' }, ctx);
  assert.ok(L.forModel.includes('src/') && L.forModel.includes('a.js') && !L.forModel.includes('node_modules'));
  const R = await A.executeTool({ name: 'read_file', attrs: { path: 'src/a.js' }, body: '' }, ctx);
  assert.ok(R.forModel.includes('tronqué') && R.forModel.includes('start="'));
  const R2 = await A.executeTool({ name: 'read_file', attrs: { path: 'src/a.js', start: '42', end: '42' }, body: '' }, ctx);
  assert.ok(R2.forModel.includes('line 42 needle!'));
  const S = await A.executeTool({ name: 'search_files', attrs: { pattern: 'needle!' }, body: '' }, ctx);
  assert.ok(S.forModel.includes('src/a.js:42'));
  assert.equal((await A.executeTool({ name: 'read_file', attrs: { path: '.env' }, body: '' }, ctx)).status, 'error');
  assert.equal((await A.executeTool({ name: 'read_file', attrs: { path: 'bin.dat' }, body: '' }, ctx)).status, 'error');
  assert.equal((await A.executeTool({ name: 'read_file', attrs: { path: '../../etc/passwd' }, body: '' }, ctx)).status, 'error');
});

test('write/edit need approval, refuse bad edits, and every change is undoable (and undo never overwrites newer work)', async () => {
  const root = tmp('fc-proj-'); const { ctx, asked } = ctxFor(root);
  const w = await A.executeTool({ name: 'write_file', attrs: { path: 'a.txt' }, body: '\nline1\nline2\n' }, ctx);
  assert.equal(w.status, 'done'); assert.equal(asked[0].kind, 'edit'); assert.equal(asked[0].created, true);
  assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'line1\nline2');
  const dup = await A.executeTool({ name: 'edit_file', attrs: { path: 'a.txt' }, body: '<search>line</search><replace>x</replace>' }, ctx);
  assert.ok(dup.status === 'error' && dup.forModel.includes('2 fois'));
  const none = await A.executeTool({ name: 'edit_file', attrs: { path: 'a.txt' }, body: '<search>zzz</search><replace>x</replace>' }, ctx);
  assert.ok(none.status === 'error' && none.forModel.includes('introuvable'));
  const ed = await A.executeTool({ name: 'edit_file', attrs: { path: 'a.txt' }, body: '<search>line2</search><replace>LINE TWO</replace>' }, ctx);
  assert.equal(ed.status, 'done'); assert.ok(asked[1].diff.lines.some((l) => l[0] === '+' && l[1] === 'LINE TWO'));
  assert.throws(() => ctx.edits.undo(w.editId), /changé/); // a.txt changed after the first write: refuse
  ctx.edits.undo(ed.editId); assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'line1\nline2');
  ctx.edits.undo(w.editId); assert.ok(!fs.existsSync(path.join(root, 'a.txt'))); // the file did not exist before: removed
  assert.equal((await A.executeTool({ name: 'write_file', attrs: { path: '.git/config' }, body: 'x' }, ctx)).status, 'error');
});

test('refused edit changes nothing; "allow edits" skips later prompts for files only', async () => {
  const root = tmp('fc-proj-'); let c = ctxFor(root, { allow: false });
  const r = await A.executeTool({ name: 'write_file', attrs: { path: 'n.txt' }, body: 'x' }, c.ctx);
  assert.equal(r.status, 'denied'); assert.ok(!fs.existsSync(path.join(root, 'n.txt')));
  c = ctxFor(root, { auto: true });
  assert.equal((await A.executeTool({ name: 'write_file', attrs: { path: 'n.txt' }, body: 'x' }, c.ctx)).status, 'done');
  assert.equal(c.asked.length, 0);
  c = ctxFor(root, { auto: true, allow: false }); // commands are never auto-approved
  const cmd = await A.executeTool({ name: 'run_command', attrs: {}, body: 'touch should-not-exist' }, c.ctx);
  assert.equal(c.asked[0].kind, 'command'); assert.equal(cmd.status, 'denied'); assert.ok(!fs.existsSync(path.join(root, 'should-not-exist')));
});

test('run_command: runs in the project, hides freecode-style secrets from the environment, reports the exit code', async () => {
  const root = tmp('fc-proj-'); const { ctx } = ctxFor(root);
  process.env.SOME_API_KEY = 'super-secret-value';
  try {
    const ok = await A.executeTool({ name: 'run_command', attrs: {}, body: 'pwd; echo "[$SOME_API_KEY]"' }, ctx);
    assert.equal(ok.status, 'done'); assert.ok(ok.forModel.includes(fs.realpathSync(root)) && ok.forModel.includes('[]') && !ok.forModel.includes('super-secret'));
    const bad = await A.executeTool({ name: 'run_command', attrs: {}, body: 'exit 3' }, ctx);
    assert.equal(bad.status, 'error'); assert.ok(bad.forModel.includes('code de sortie 3'));
    ctx.commandTimeoutMs = 300;
    const slow = await A.executeTool({ name: 'run_command', attrs: {}, body: 'sleep 5' }, ctx);
    assert.ok(slow.forModel.includes('arrêtée'));
  } finally { delete process.env.SOME_API_KEY; }
});

/* ---------- full loop through the server with a scripted fake Ollama ---------- */
function scriptedOllama(script) {
  const calls = [];
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => (body += c));
    req.on('end', () => {
      calls.push({ url: req.url, body: body ? JSON.parse(body) : {} });
      if (req.url === '/api/chat') {
        const text = script.shift() ?? 'fin';
        res.writeHead(200); const parts = text.match(/[\s\S]{1,7}/g) || [''];
        for (const p of parts) res.write(JSON.stringify({ message: { content: p }, done: false }) + '\n');
        return res.end(JSON.stringify({ done: true, eval_count: 9, eval_duration: 1e9, prompt_eval_count: 40, total_duration: 2e9 }) + '\n');
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}');
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, calls, url: `http://127.0.0.1:${srv.address().port}` })));
}
async function boot(script) {
  const o = await scriptedOllama(script); const proj = path.join(tmp('fc-code-'), 'projet'); // not created yet
  const app = createServer({ dataDir: tmp('fc-data-'), defaultProjectPath: proj });
  await new Promise((r) => app.listen(0, '127.0.0.1', r)); app.settings.update({ ollamaUrl: o.url });
  const base = `http://127.0.0.1:${app.address().port}`;
  return { app, o, base, proj, close: () => { app.close(); o.srv.close(); app.closeAllConnections?.(); o.srv.closeAllConnections?.(); } };
}
const J = (url, method, body) => fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
async function run(t, convId, payload, onEvent) { // read the SSE stream, answering approvals like the UI would
  const res = await J(`${t.base}/api/conversations/${convId}/chat`, 'POST', payload);
  if (!res.ok) return { status: res.status, body: await res.json(), events: [] };
  const events = []; const dec = new TextDecoder(); let buf = '';
  for await (const part of res.body) {
    buf += dec.decode(part, { stream: true }); let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const b = buf.slice(0, i); buf = buf.slice(i + 2);
      const ev = /event: (.*)/.exec(b)[1]; const data = JSON.parse(/data: (.*)/.exec(b)[1]); events.push({ ev, data });
      if (onEvent) await onEvent(ev, data);
    }
  }
  return { status: 200, events };
}

test('Code mode end to end: tool call → approval → file written → next step answers; undo restores', async () => {
  const t = await boot(['Je crée le fichier.\n<write_file path="hello.txt">\nsalut\n</write_file>', 'Fichier créé.']);
  try {
    const conv = await (await J(`${t.base}/api/conversations`, 'POST', {})).json();
    fs.mkdirSync(t.proj, { recursive: true });
    const r = await run(t, conv.id, { content: 'crée hello.txt', mode: 'code' }, async (ev, d) => { if (ev === 'approval') await J(`${t.base}/api/approvals/${d.id}`, 'POST', { allow: true }); });
    const names = r.events.map((e) => e.ev);
    assert.ok(names.includes('approval') && names.includes('step') && names.filter((n) => n === 'tool').length === 2);
    assert.equal(fs.readFileSync(path.join(t.proj, 'hello.txt'), 'utf8'), 'salut');
    assert.equal(r.events.at(-1).ev, 'done');
    const sys = t.o.calls.filter((c) => c.url === '/api/chat')[0].body.messages[0].content;
    assert.ok(sys.includes('MODE CODE') && sys.includes('write_file'));
    const second = t.o.calls.filter((c) => c.url === '/api/chat')[1].body.messages;
    assert.ok(second.at(-1).content.includes('Modification appliquée'));
    const saved = await (await fetch(`${t.base}/api/conversations/${conv.id}`)).json();
    const toolMsg = saved.messages.find((m) => m.role === 'assistant' && m.tool);
    assert.equal(toolMsg.tool.name, 'write_file'); assert.ok(toolMsg.tool.editId);
    assert.ok(!toolMsg.content.includes('trailing') && saved.messages.some((m) => m.role === 'user' && m.tool === true));
    const list = await (await fetch(`${t.base}/api/edits?conv=${conv.id}`)).json();
    assert.equal(list.length, 1);
    assert.equal((await J(`${t.base}/api/edits/${toolMsg.tool.editId}/undo`, 'POST')).status, 200);
    assert.ok(!fs.existsSync(path.join(t.proj, 'hello.txt')));
    const usage = await (await fetch(`${t.base}/api/usage?days=1`)).json();
    assert.equal(usage.totals.requests, 2); // each model call is counted
  } finally { t.close(); }
});

test('Code mode: refusing an approval is passed back to the model; the connection closing denies pending approvals', async () => {
  const t = await boot(['<run_command>touch evil</run_command>', 'D’accord, je ne le fais pas.']);
  try {
    const conv = await (await J(`${t.base}/api/conversations`, 'POST', {})).json(); fs.mkdirSync(t.proj, { recursive: true });
    const r = await run(t, conv.id, { content: 'lance touch', mode: 'code' }, async (ev, d) => { if (ev === 'approval') await J(`${t.base}/api/approvals/${d.id}`, 'POST', { allow: false }); });
    assert.ok(!fs.existsSync(path.join(t.proj, 'evil')));
    assert.ok(t.o.calls.filter((c) => c.url === '/api/chat')[1].body.messages.at(-1).content.includes('refusé'));
    assert.equal(r.events.at(-1).ev, 'done');
  } finally { t.close(); }
});

test('Code mode needs a real project folder; no write happens in other modes', async () => {
  const t = await boot(['plain answer']);
  try {
    const conv = await (await J(`${t.base}/api/conversations`, 'POST', {})).json();
    const r = await run(t, conv.id, { content: 'x', mode: 'code' });
    assert.equal(r.status, 400); assert.equal(r.body.kind, 'no_folder');
    assert.equal((await J(`${t.base}/api/projects/default/create-folder`, 'POST')).status, 200);
    assert.ok(fs.existsSync(t.proj));
    const ok = await run(t, conv.id, { content: 'x', mode: 'build' });
    assert.equal(ok.status, 200);
  } finally { t.close(); }
});

test('retry regenerates the last answer; export lists the exchange; warm-up and malformed URLs are safe', async () => {
  const t = await boot(['première', 'seconde']);
  try {
    const conv = await (await J(`${t.base}/api/conversations`, 'POST', {})).json();
    await run(t, conv.id, { content: 'question' });
    await run(t, conv.id, { retry: true });
    const saved = await (await fetch(`${t.base}/api/conversations/${conv.id}`)).json();
    assert.deepEqual(saved.messages.map((m) => m.role), ['user', 'assistant']);
    assert.equal(saved.messages[1].content, 'seconde');
    const md = await (await fetch(`${t.base}/api/conversations/${conv.id}/export`)).text();
    assert.ok(md.includes('## Toi') && md.includes('question') && md.includes('seconde'));
    assert.equal((await J(`${t.base}/api/warmup`, 'POST', { model: 'qwen2.5-coder:3b' })).status, 202);
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(t.o.calls.some((c) => c.url === '/api/generate' && c.body.keep_alive === '30m'));
    const bad = await fetch(`${t.base}/%E0%A4%A`); assert.equal(bad.status, 400);
    assert.equal((await fetch(`${t.base}/api/health`)).status, 200); // still alive
  } finally { t.close(); }
});

test('symlinks cannot reach outside, secrets or .git; a file changed while waiting for approval is not overwritten', async () => {
  const root = tmp('fc-link-'); const outside = tmp('fc-out2-'); const { ctx, approvals } = ctxFor(root);
  fs.writeFileSync(path.join(outside, 's.txt'), 'OUTSIDE_SECRET'); fs.writeFileSync(path.join(root, '.env'), 'ENV_SECRET'); fs.mkdirSync(path.join(root, '.git'));
  fs.symlinkSync(outside, path.join(root, 'out')); fs.symlinkSync(path.join(root, '.env'), path.join(root, 'notes')); fs.symlinkSync(path.join(root, '.git'), path.join(root, 'g'));
  const s = await A.executeTool({ name: 'search_files', attrs: { pattern: 'SECRET' }, body: '' }, ctx);
  assert.ok(!s.forModel.includes('OUTSIDE_SECRET') && !s.forModel.includes('ENV_SECRET'));
  assert.equal((await A.executeTool({ name: 'read_file', attrs: { path: 'notes' }, body: '' }, ctx)).status, 'error');
  assert.equal((await A.executeTool({ name: 'write_file', attrs: { path: 'g/config' }, body: 'x' }, ctx)).status, 'error');
  fs.writeFileSync(path.join(root, 'a.txt'), 'old');
  ctx.send = (ev, d) => { if (ev === 'approval') { fs.writeFileSync(path.join(root, 'a.txt'), 'edited by user'); setImmediate(() => approvals.answer(d.id, true)); } };
  const w = await A.executeTool({ name: 'write_file', attrs: { path: 'a.txt' }, body: 'model version' }, ctx);
  assert.equal(w.status, 'error'); assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'edited by user');
});
