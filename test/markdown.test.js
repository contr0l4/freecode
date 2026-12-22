'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { render } = require('../public/md.js');

test('escapes raw HTML and scripts', () => {
  const h = render('<script>alert(1)</script> <img src=x onerror=alert(1)>');
  assert.ok(!h.includes('<script') && !h.includes('<img'));
  assert.ok(h.includes('&lt;script&gt;'));
});
test('only http(s)/mailto links become anchors; javascript: stays text', () => {
  assert.ok(render('[ok](https://example.com/a?b=1&c=2)').includes('<a href="https://example.com/a?b=1&amp;c=2"'));
  assert.ok(!render('[x](javascript:alert(1))').includes('<a '));
  assert.ok(!render('[x](https://a.com" onmouseover="alert(1))').includes('onmouseover="'));
});
test('fenced code: language label, copy button, colouring, escaping', () => {
  const h = render('```python\ndef f(x):\n    return "<b>" # hi\n```');
  assert.ok(h.includes('class="copy"') && h.includes('<span>python</span>'));
  assert.ok(h.includes('<span class="tk-k">def</span>') && h.includes('tk-s') && h.includes('tk-c'));
  assert.ok(h.includes('&lt;b&gt;') && !h.includes('<b>'));
});
test('unterminated fence (mid-stream) still renders as a code block', () => {
  assert.ok(render('Here:\n```js\nconst a = 1;').includes('<pre><code>'));
});
test('lists, headings, tables, inline code and bold', () => {
  const h = render('# Title\n\n- a\n- **b**\n\n1. one\n2. two\n\n| x | y |\n|---|---|\n| 1 | `2` |');
  assert.ok(h.includes('<h2>Title</h2>') && h.includes('<ul><li>a</li><li><strong>b</strong></li></ul>') && h.includes('<ol>'));
  assert.ok(h.includes('<table>') && h.includes('<code>2</code>'));
});
test('math-like asterisks are not turned into italics, real emphasis still works', () => {
  assert.ok(!render('2 * 3 * 4').includes('<em>'));
  assert.ok(render('this is *important* here').includes('<em>important</em>'));
});
test('<think> blocks are collapsed, escaped, and survive being unterminated mid-stream', () => {
  const h = render('<think>je réfléchis <b>fort</b></think>\n\nRéponse finale');
  assert.ok(h.includes('<details class="think">') && h.includes('&lt;b&gt;') && h.includes('Réponse finale') && !h.includes('<b>'));
  assert.ok(render('<think>pas fini').includes('<details class="think">'));
});
