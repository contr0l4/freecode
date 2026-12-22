'use strict';
// Runs the real public/app.js against the real server (with a fake Ollama) in a minimal DOM stand-in.
// It cannot judge looks, but it catches the typical runtime errors: undefined names, wrong wiring, broken flows.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const vm = require('vm');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createServer } = require('../server');

class El {
  constructor(tag) { this.tag = tag; this.children = []; this.dataset = {}; this.style = { setProperty() {} }; this._cls = new Set(); this.listeners = {}; this.value = ''; this.hidden = false; this._text = ''; this._html = ''; this.attrs = {}; this.scrollTop = 0; this.scrollHeight = 0; this.clientHeight = 0; this.open = false; }
  get className() { return [...this._cls].join(' '); } set className(v) { this._cls = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get classList() { const s = this._cls; return { add: (...c) => c.forEach((x) => s.add(x)), remove: (...c) => c.forEach((x) => s.delete(x)), toggle: (c, f) => { const on = f === undefined ? !s.has(c) : f; on ? s.add(c) : s.delete(c); return on; }, contains: (c) => s.has(c) }; }
  get textContent() { return this._text + this.children.map((c) => (c.textContent || '')).join(''); } set textContent(v) { this._text = String(v); this.children = []; }
  get innerHTML() { return this._html; } set innerHTML(v) { this._html = String(v); }
  append(...n) { for (const x of n) { if (x instanceof El) this.children.push(x); else this._text += String(x); } }
  prepend(...n) { this.children.unshift(...n.filter((x) => x instanceof El)); }
  replaceChildren(...n) { this.children = n.filter((x) => x instanceof El); this._text = ''; }
  insertBefore(n) { this.children.push(n); return n; } remove() {} after() {} replaceWith() {} cloneNode() { return new El(this.tag); }
  querySelector() { return new El('x'); } querySelectorAll() { return []; } closest() { return new El('x'); } contains() { return false; }
  setAttribute(k, v) { this.attrs[k] = v; } getAttribute(k) { return this.attrs[k]; }
  addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); } removeEventListener() {}
  focus() {} select() {} click() {} showModal() { this.open = true; } close() { this.open = false; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 100, bottom: 30, width: 100, height: 30 }; }
  requestSubmit() { for (const f of this.listeners.submit || []) f({ preventDefault() {} }); }
  fire(ev, extra = {}) { const e = { preventDefault() {}, stopPropagation() {}, key: '', target: this, ...extra }; const on = this['on' + ev]; return Promise.all([...(on ? [on] : []), ...(this.listeners[ev] || [])].map((f) => f(e))); }
}

function fakeOllama(script) {
  const calls = [];
  const srv = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => (body += c));
    req.on('end', () => {
      const j = body ? JSON.parse(body) : {}; calls.push({ url: req.url, body: j });
      const send = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
      if (req.url === '/api/version') return send({ version: '0.0.t' });
      if (req.url === '/api/tags') return send({ models: [{ name: 'qwen2.5-coder:3b', size: 1.9e9, details: { parameter_size: '3B', quantization_level: 'Q4' } }] });
      if (req.url === '/api/ps') return send({ models: [] });
      if (req.url === '/api/show') return send({ capabilities: ['completion'] });
      if (req.url === '/api/chat') {
        const text = script.shift() || 'ok'; res.writeHead(200);
        for (const p of text.match(/[\s\S]{1,6}/g)) res.write(JSON.stringify({ message: { content: p }, done: false }) + '\n');
        return res.end(JSON.stringify({ done: true, eval_count: 5, eval_duration: 1e9, prompt_eval_count: 30, total_duration: 2e9 }) + '\n');
      }
      send({});
    });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, calls, url: `http://127.0.0.1:${srv.address().port}` })));
}

async function loadApp(script) {
  const o = await fakeOllama(script);
  const proj = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fc-sm-')), 'p'); fs.mkdirSync(proj); fs.writeFileSync(path.join(proj, 'README.md'), '# hi');
  const app = createServer({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'fc-smd-')), defaultProjectPath: proj });
  await new Promise((r) => app.listen(0, '127.0.0.1', r)); app.settings.update({ ollamaUrl: o.url });
  const base = `http://127.0.0.1:${app.address().port}`;
  const els = new Map(); const errors = [];
  const get = (sel) => { if (!els.has(sel)) els.set(sel, new El(sel)); return els.get(sel); };
  const document = { querySelector: (s) => (s === 'dialog[open]' ? null : get(s)), querySelectorAll: () => [], createElement: (t) => new El(t), createElementNS: (n, t) => new El(t), body: new El('body'), documentElement: new El('html'), addEventListener() {}, hidden: false };
  const window = { addEventListener() {}, innerHeight: 800, innerWidth: 1200, FCMarkdown: require('../public/md.js') };
  const sandbox = { document, window, navigator: { userAgent: 'test', clipboard: { writeText: async () => {} } }, confirm: () => true, alert() {}, console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, requestAnimationFrame: (f) => setTimeout(f, 0), cancelAnimationFrame() {}, TextDecoder, URL, Notification: undefined, AbortController, Date, Math, Promise, JSON, Object, Array, Set, Map, Number, String, Error,
    fetch: (u, opts) => fetch(new URL(u, base), opts), URLSearchParams, encodeURIComponent, setImmediate };
  sandbox.window.document = document; sandbox.window.AudioContext = undefined;
  process.on('unhandledRejection', (e) => errors.push(e));
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8'), sandbox, { filename: 'app.js' });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  await wait(400);
  return { get, errors, wait, o, base, app, close: () => { app.close(); o.srv.close(); app.closeAllConnections?.(); o.srv.closeAllConnections?.(); } };
}

test('start-up renders tabs, controls, status and the welcome logo without errors', async () => {
  const c = await loadApp(['ok']);
  try {
    assert.deepEqual(c.errors, []);
    assert.equal(c.get('#tabs').children.length, 1);
    assert.ok(c.get('#model-label').textContent.includes('qwen2.5-coder:3b'));
    assert.equal(c.get('#effort-label').textContent, 'Par défaut'); assert.equal(c.get('#agent-label').textContent, 'Build');
    assert.ok(c.get('#status').className.includes('on'));
    assert.ok(c.get('#logo').children.length === 1); assert.equal(c.get('#tree').hidden, true);
    assert.equal(c.get('#stage').classList.contains('empty'), true);
  } finally { c.close(); }
});

test('sending a message streams a reply into the thread and saves it', async () => {
  const c = await loadApp(['Bonjour, je suis là.']);
  try {
    c.get('#input').value = 'salut';
    await c.get('#composer').fire('submit');
    await c.wait(900);
    assert.deepEqual(c.errors, []);
    const msgs = c.get('#thread').children; assert.ok(msgs.length >= 2, `thread has ${msgs.length} messages`);
    assert.ok(msgs.some((m) => /Bonjour, je suis là/.test(m.textContent) || /Bonjour/.test(m.children.map((x) => x.innerHTML).join(''))));
    const list = await (await fetch(`${c.base}/api/conversations`)).json(); assert.equal(list.length, 1);
    assert.equal(c.get('#stage').classList.contains('empty'), false);
  } finally { c.close(); }
});

test('opening Preferences, Usage, Settings and the Code tab works (no runtime errors)', async () => {
  const c = await loadApp(['x']);
  try {
    await c.get('#btn-settings').fire('click'); await c.wait(150);
    assert.equal(c.get('#prefs').open, true); assert.ok(c.get('#pf-body').children.length >= 5, 'preference groups rendered'); assert.ok(c.get('#pf-profiles').children.length === 3);
    await c.get('#ctx').fire('click'); await c.wait(200); assert.equal(c.get('#usage').open, true); assert.ok(c.get('#u-models').children.length >= 1);
    await c.get('#pf-models').fire('click'); await c.wait(250); assert.equal(c.get('#settings').open, true); assert.ok(c.get('#s-catalog').children.length >= 10);
    await c.get('#btn-newtab').fire('click'); // opens the "new session" menu
    assert.deepEqual(c.errors, []);
  } finally { c.close(); }
});

test('a Code tab shows the project tree and a send goes through the agent path', async () => {
  const c = await loadApp(['Voici le résumé.']);
  try {
    const r = await fetch(`${c.base}/api/conversations`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'code' }) }); const conv = await r.json();
    await fetch(`${c.base}/api/ui-state`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tabs: [conv.id], active: conv.id }) });
    const d = await loadAppAgainSameServer(c);
    assert.deepEqual(d.errors, []);
    assert.equal(d.get('#stage').classList.contains('code'), true); assert.equal(d.get('#tree').hidden, false);
    assert.ok(d.get('#tree-list').children.length >= 1, 'README.md listed');
    assert.ok(d.get('#input').placeholder.includes('tâche'));
    d.get('#input').value = 'résume le projet'; await d.get('#composer').fire('submit'); await d.wait(900);
    assert.deepEqual(d.errors, []);
    const body = c.o.calls.filter((x) => x.url === '/api/chat').at(-1).body; assert.ok(body.messages[0].content.includes('MODE CODE'));
  } finally { c.close(); }
});

// Second page load against the already-running server (same data), to check that open tabs are restored.
async function loadAppAgainSameServer(c) {
  const els = new Map(); const errors = [];
  const get = (sel) => { if (!els.has(sel)) els.set(sel, new El(sel)); return els.get(sel); };
  const document = { querySelector: (s) => (s === 'dialog[open]' ? null : get(s)), querySelectorAll: () => [], createElement: (t) => new El(t), createElementNS: (n, t) => new El(t), body: new El('body'), documentElement: new El('html'), addEventListener() {}, hidden: false };
  const window = { addEventListener() {}, innerHeight: 800, innerWidth: 1200, FCMarkdown: require('../public/md.js') };
  const sandbox = { document, window, navigator: { userAgent: 'test', clipboard: { writeText: async () => {} } }, confirm: () => true, alert() {}, console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, requestAnimationFrame: (f) => setTimeout(f, 0), cancelAnimationFrame() {}, TextDecoder, URL, Notification: undefined, AbortController, Date, Math, Promise, JSON, Object, Array, Set, Map, Number, String, Error, fetch: (u, opts) => fetch(new URL(u, c.base), opts), URLSearchParams, encodeURIComponent, setImmediate };
  sandbox.window.document = document;
  process.on('unhandledRejection', (e) => errors.push(e));
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8'), sandbox, { filename: 'app.js' });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms)); await wait(500);
  return { get, errors, wait };
}
