'use strict';
// The UI cannot be rendered without a browser in CI, so these checks catch the commonest wiring mistakes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createServer } = require('../server');

const pub = path.join(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
const js = fs.readFileSync(path.join(pub, 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(pub, 'style.css'), 'utf8');

test('every #id used by app.js exists in index.html', () => {
  const used = new Set([...js.matchAll(/\$\('#([\w-]+)'\)/g)].map((m) => m[1]));
  const defined = new Set([...html.matchAll(/id="([\w-]+)"/g)].map((m) => m[1]));
  const missing = [...used].filter((id) => !defined.has(id));
  assert.deepEqual(missing, []);
  assert.ok(used.size > 20);
});

test('CSS classes created by app.js have rules', () => {
  const classes = ['tab', 'menu', 'chip', 'msg', 'md', 'meta', 'err', 'caret', 'badge', 'ctl', 'hdr', 'note-line', 'status', 'mini', 'lg-a', 'stop', 'pbadge', 'card', 'ctxbar', 'prog', 'mtag', 'legend', 'seg', 'tool', 'diff', 'dl', 'act', 'tab-edit', 'think'];
  for (const c of classes) assert.ok(css.includes('.' + c), `missing .${c}`);
});

test('page ships a strict CSP and no inline script or style attributes in the markup', () => {
  assert.ok(/Content-Security-Policy/.test(html) && /script-src 'self'/.test(html));
  assert.ok(!/<script>[^<]/.test(html) && !/\sstyle="/.test(html));
});

test('server serves the app files with the right content types', async () => {
  const app = createServer({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'fc-ui-')) });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.address().port}`;
  try {
    for (const [p, type] of [['/', 'text/html'], ['/app.js', 'text/javascript'], ['/md.js', 'text/javascript'], ['/style.css', 'text/css']]) {
      const r = await fetch(base + p);
      assert.equal(r.status, 200, p);
      assert.ok(r.headers.get('content-type').startsWith(type), p);
    }
    assert.equal((await fetch(base + '/nope.txt')).status, 404);
  } finally { app.close(); app.closeAllConnections?.(); }
});
