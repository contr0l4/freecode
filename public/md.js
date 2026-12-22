/* Minimal, safe Markdown renderer + syntax colouring. Everything is HTML-escaped before tags are added. */
(function (root) {
  'use strict';
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const KEYWORDS = new Set(('def class return if elif else for while import from as with try except finally raise lambda yield async await ' +
    'function const let var new this typeof in of switch case break continue default export fn pub impl struct enum trait use mod match mut self ' +
    'int char void long short unsigned static public private protected package interface extends implements throw throws null true false None True False nil ' +
    'go func defer chan select range type fi then do done echo SELECT FROM WHERE JOIN INSERT UPDATE DELETE CREATE TABLE INTO VALUES ORDER BY GROUP LIMIT').split(' '));
  const HASH = new Set(['python', 'py', 'bash', 'sh', 'shell', 'zsh', 'yaml', 'yml', 'toml', 'ruby', 'rb', 'powershell', 'ps1', 'dockerfile', 'makefile', 'r']);
  const SQL = new Set(['sql']);

  function highlight(code, lang) {
    lang = (lang || '').toLowerCase();
    const comment = HASH.has(lang) ? '#[^\\n]*' : SQL.has(lang) ? '--[^\\n]*' : '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/';
    const re = new RegExp('(' + comment + ')|("(?:\\\\.|[^"\\\\\\n])*"|\'(?:\\\\.|[^\'\\\\\\n])*\'|`(?:\\\\.|[^`\\\\])*`)|(\\b0x[0-9a-fA-F]+\\b|\\b\\d[\\d_]*(?:\\.\\d+)?\\b)|([A-Za-z_][A-Za-z0-9_]*)', 'g');
    let out = ''; let last = 0; let m;
    while ((m = re.exec(code))) {
      out += esc(code.slice(last, m.index));
      if (m[1]) out += '<span class="tk-c">' + esc(m[1]) + '</span>';
      else if (m[2]) out += '<span class="tk-s">' + esc(m[2]) + '</span>';
      else if (m[3]) out += '<span class="tk-n">' + esc(m[3]) + '</span>';
      else out += KEYWORDS.has(m[4]) ? '<span class="tk-k">' + m[4] + '</span>' : m[4];
      last = re.lastIndex;
      if (m[0].length === 0) re.lastIndex++;
    }
    return out + esc(code.slice(last));
  }

  function inline(s) {
    return s.split(/(`[^`\n]+`)/).map((p) => {
      if (p.length > 2 && p[0] === '`' && p[p.length - 1] === '`') return '<code>' + esc(p.slice(1, -1)) + '</code>';
      let t = esc(p);
      t = t.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
      t = t.replace(/(^|[^*\w])\*(?!\s)([^*\n]*[^*\s])\*(?![*\w])/g, '$1<em>$2</em>');
      t = t.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g, (m, a, u) => '<a href="' + u + '" target="_blank" rel="noopener noreferrer">' + a + '</a>');
      return t;
    }).join('');
  }

  const codeBlock = (code, lang) =>
    '<div class="code"><div class="code-head"><span>' + esc(lang || 'text') + '</span><button class="copy" type="button">Copy</button></div><pre><code>' + highlight(code, lang) + '</code></pre></div>';

  function render(md) {
    const text = String(md);
    if (/<think>/.test(text)) { // reasoning models write their thoughts between <think> tags: show them collapsed
      const out = []; let last = 0; const re = /<think>([\s\S]*?)(?:<\/think>|$)/g; let m;
      while ((m = re.exec(text))) {
        out.push(renderBlocks(text.slice(last, m.index)));
        out.push('<details class="think"' + (api.options.thinkOpen ? ' open' : '') + '><summary>Réflexion du modèle</summary><div class="tk">' + esc(m[1].trim()) + '</div></details>');
        last = re.lastIndex; if (m[0].length === 0) re.lastIndex++;
      }
      out.push(renderBlocks(text.slice(last)));
      return out.join('');
    }
    return renderBlocks(text);
  }

  function renderBlocks(md) {
    const lines = String(md).replace(/\r\n/g, '\n').split('\n');
    const out = []; let i = 0;
    const isTableSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l || '');
    const cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
    while (i < lines.length) {
      const line = lines[i];
      const fence = /^\s*```\s*([\w+#.-]*)\s*$/.exec(line);
      if (fence) { // an unterminated fence (still streaming) renders as an open block
        const buf = []; i++;
        while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) buf.push(lines[i++]);
        i++;
        out.push(codeBlock(buf.join('\n'), fence[1]));
        continue;
      }
      let m;
      if ((m = /^(#{1,4})\s+(.*)$/.exec(line))) { out.push('<h' + (m[1].length + 1) + '>' + inline(m[2]) + '</h' + (m[1].length + 1) + '>'); i++; continue; }
      if (/^\s*([-*_])\1{2,}\s*$/.test(line)) { out.push('<hr>'); i++; continue; }
      if (line.includes('|') && isTableSep(lines[i + 1])) {
        const head = cells(line); i += 2; const rows = [];
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
        out.push('<div class="tbl"><table><thead><tr>' + head.map((c) => '<th>' + inline(c) + '</th>').join('') + '</tr></thead><tbody>' +
          rows.map((r) => '<tr>' + r.map((c) => '<td>' + inline(c) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>');
        continue;
      }
      if (/^\s*>\s?/.test(line)) { const b = []; while (i < lines.length && /^\s*>\s?/.test(lines[i])) b.push(lines[i++].replace(/^\s*>\s?/, '')); out.push('<blockquote>' + inline(b.join(' ')) + '</blockquote>'); continue; }
      if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
        const ordered = /^\s*\d+[.)]\s+/.test(line); const items = [];
        while (i < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i])) items.push(inline(lines[i++].replace(/^\s*([-*+]|\d+[.)])\s+/, '')));
        out.push((ordered ? '<ol>' : '<ul>') + items.map((x) => '<li>' + x + '</li>').join('') + (ordered ? '</ol>' : '</ul>'));
        continue;
      }
      if (!line.trim()) { i++; continue; }
      const para = [];
      while (i < lines.length && lines[i].trim() && !/^\s*(```|#{1,4}\s|>|([-*+]|\d+[.)])\s)/.test(lines[i])) para.push(lines[i++]);
      if (!para.length) para.push(lines[i++]);
      out.push('<p>' + inline(para.join('\n')).replace(/\n/g, '<br>') + '</p>');
    }
    return out.join('');
  }

  const api = { render, highlight, esc, options: { thinkOpen: false } };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.FCMarkdown = api;
})(typeof window !== 'undefined' ? window : globalThis);
