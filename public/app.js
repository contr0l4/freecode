(() => {
  'use strict';
  const md = window.FCMarkdown;
  const $ = (s) => document.querySelector(s);
  const mk = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  if (/Electron/.test(navigator.userAgent) && /Macintosh/.test(navigator.userAgent)) document.documentElement.classList.add('electron-mac');

  const isMac = /Macintosh/.test(navigator.userAgent);
  const kb = (t) => (isMac ? t : t.replace(/⌘/g, 'Ctrl').replace(/⇧/g, 'Shift'));

  /* ---------- icons & logo ---------- */
  const ICONS = {
    search: '<circle cx="7" cy="7" r="4.6"/><path d="M10.5 10.5L14 14"/>',
    clock: '<circle cx="8" cy="8" r="6"/><path d="M8 4.6V8l2.4 1.5"/>',
    gear: '<path d="M8 1.6l5.3 3v6.8L8 14.4l-5.3-3V4.6z"/><circle cx="8" cy="8" r="1.9"/>',
    pencil: '<path d="M2.6 13.4l.7-3L10.9 2.8a1.4 1.4 0 012 2l-7.6 7.6z"/>',
    code: '<path d="M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5"/>', refresh: '<path d="M13 8a5 5 0 11-1.6-3.7M13 3v3h-3"/>',
    download: '<path d="M8 2.5v8M4.6 7.4L8 10.8l3.4-3.4M3 13h10"/>', plus: '<path d="M8 3v10M3 8h10"/>', chev: '<path d="M4 6.2l4 3.8 4-3.8"/>', up: '<path d="M8 13V3.2M3.6 7.4L8 3l4.4 4.4"/>',
    check: '<path d="M3 8.5l3.2 3.2L13 5"/>', x: '<path d="M4 4l8 8M12 4l-8 8"/>', stop: '<rect x="4.2" y="4.2" width="7.6" height="7.6" rx="1.4" fill="currentColor"/>',
  };
  const NS = 'http://www.w3.org/2000/svg';
  function icon(name, size = 16, cls) {
    const s = document.createElementNS(NS, 'svg');
    for (const [k, v] of Object.entries({ viewBox: '0 0 16 16', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) s.setAttribute(k, v);
    if (cls) s.setAttribute('class', cls);
    s.innerHTML = ICONS[name];
    return s;
  }
  // freecode wordmark in a 4x5 pixel face (ascenders add a row)
  const GLYPHS = {
    f: ['.###', '#...', '####', '#...', '#...', '#...'], r: ['....', '####', '#...', '#...', '#...', '#...'],
    e: ['....', '####', '#..#', '####', '#...', '####'], c: ['....', '####', '#...', '#...', '#...', '####'],
    o: ['....', '####', '#..#', '#..#', '#..#', '####'], d: ['...#', '####', '#..#', '#..#', '#..#', '####'],
  };
  let logoSvg = null;
  function buildLogo() {
    const word = 'freecode'; const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${word.length * 5 - 1} 6`);
    [...word].forEach((ch, i) => GLYPHS[ch].forEach((row, y) => [...row].forEach((c, x) => {
      if (c !== '#') return;
      const r = document.createElementNS(NS, 'rect');
      r.setAttribute('x', i * 5 + x); r.setAttribute('y', y); r.setAttribute('width', 1); r.setAttribute('height', 1);
      r.setAttribute('class', i < 4 ? 'lg-a' : 'lg-b'); svg.append(r);
    })));
    logoSvg = svg;
  }

  /* ---------- state ---------- */
  const state = { tabs: [], active: null, models: [], settings: null, health: { ollama: true }, projects: [{ id: 'default', name: 'Projet par défaut', path: '' }], projectId: 'default', providers: [], secureStorage: false, edits: new Map(), editList: [], prefs: {}, permission: 'ask', folderIssue: null, warnedCode: false, mode: 'build', effort: 'default', attachments: [], streaming: null };
  const EFFORT_LABEL = { default: 'Par défaut', low: 'Low', high: 'High', max: 'Max' };
  const EFFORT_HINT = { default: 'équilibré', low: 'réponses courtes, sans réflexion', high: 'réfléchit un peu avant de répondre', max: 'réfléchit longuement (plus lent)' };
  const PERM_LABEL = { ask: 'Demander', edits: 'Modifs auto', readonly: 'Lecture seule' };
  const currentKind = () => { const t = state.tabs.find((x) => x.key === state.active); return (t && t.kind) || 'chat'; };
  let keySeq = 0;
  const gb = (b) => (b / 1073741824).toFixed(1) + ' Go';
  const activeTab = () => state.tabs.find((t) => t.key === state.active);
  const activeConv = () => { const t = activeTab(); return t && t.conv; };
  const providerOf = (id) => state.providers.find((p) => p.id === id);
  const currentRef = () => { const t = activeTab(); const c = t && t.conv; return { providerId: (c && c.providerId) || (t && t.providerId) || 'ollama', model: '' }; };
  const isLocal = () => currentRef().providerId === 'ollama';
  const projectIdOfTab = () => { const c = state.tabs.find((x) => x.key === state.active); return (c && c.conv && c.conv.projectId) || state.projectId; };
  const project = (id) => state.projects.find((p) => p.id === id) || state.projects[0];
  const currentModel = () => { const t = activeTab(); return (t && ((t.conv && t.conv.model) || t.model)) || (state.settings && state.settings.defaultModel) || ''; };

  async function api(path, opts = {}) {
    const { body, ...rest } = opts;
    const res = await fetch('/api' + path, { ...rest, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!res.ok) { let msg = res.statusText; try { msg = (await res.json()).error || msg; } catch { /* keep */ } const e = new Error(msg); e.status = res.status; throw e; }
    return res.json();
  }
  async function readSSE(res, onEvent) {
    const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const ev = /^event: (.*)$/m.exec(block); const d = /^data: (.*)$/m.exec(block);
        if (ev && d) onEvent(ev[1], JSON.parse(d[1]));
      }
    }
  }
  let toastTimer = 0;
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3800); }
  const busyToast = () => toast('Une réponse est en cours. Attends la fin ou appuie sur Échap pour l\'arrêter.');

  let saveTimer = 0;
  function saveUi() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const t = activeTab();
      api('/ui-state', { method: 'PUT', body: { tabs: state.tabs.filter((x) => x.conv).map((x) => x.conv.id), active: t && t.conv ? t.conv.id : null, mode: state.mode, effort: state.effort, projectId: state.projectId } }).catch(() => {});
    }, 300);
  }

  /* ---------- menus ---------- */
  let menuEl = null; let menuBtn = null;
  function closeMenu() { if (menuEl) { menuEl.remove(); if (menuBtn) menuBtn.classList.remove('open'); menuEl = null; menuBtn = null; } }
  function openMenu(btn, items) {
    if (menuBtn === btn) { closeMenu(); return; }
    closeMenu(); hideSlash();
    const m = mk('div', 'menu'); m.setAttribute('role', 'menu');
    for (const it of items) {
      if (it.sep) { m.append(mk('div', 'sep')); continue; }
      if (it.header) { m.append(mk('div', 'hdr', it.header)); continue; }
      const b = mk('button', 'it' + (it.disabled ? ' off' : '')); b.type = 'button';
      b.append(mk('span', 'grow', it.label));
      if (it.hint) b.append(mk('span', 'hint', it.hint));
      for (const k of it.keys || []) b.append(mk('span', 'key', kb(k)));
      if (it.checked) b.append(icon('check', 14));
      if (!it.disabled) b.onclick = () => { closeMenu(); it.onPick(); };
      m.append(b);
    }
    document.body.append(m);
    const r = btn.getBoundingClientRect(); const mr = m.getBoundingClientRect();
    let top = r.top - mr.height - 6;
    if (top < 8) top = r.bottom + 6;
    if (top + mr.height > window.innerHeight - 8) top = Math.max(8, r.top - mr.height - 6);
    m.style.left = Math.max(8, Math.min(r.left, window.innerWidth - mr.width - 8)) + 'px'; m.style.top = top + 'px';
    menuEl = m; menuBtn = btn; btn.classList.add('open');
  }
  document.addEventListener('mousedown', (e) => { if (menuEl && !menuEl.contains(e.target) && !(menuBtn && menuBtn.contains(e.target))) closeMenu(); });

  /* ---------- tabs ---------- */
  function addTab(conv, kind) { const t = { key: 't' + (++keySeq), kind: (conv && conv.kind) || kind || 'chat', conv: conv || null, model: null, providerId: null, draft: '' }; state.tabs.push(t); state.active = t.key; return t; }
  function activate(key) {
    const old = activeTab(); if (old) old.draft = $('#input').value;
    state.active = key; const t = activeTab();
    $('#input').value = (t && t.draft) || ''; autosize();
    const c = t && t.conv; if (c && c.projectId) state.projectId = c.projectId;
  }
  function newSession(kind = 'chat') {
    if (state.streaming) return busyToast();
    const empty = state.tabs.find((t) => !t.conv && t.kind === kind);
    if (empty) activate(empty.key); else { const old = activeTab(); if (old) old.draft = $('#input').value; addTab(null, kind); $('#input').value = ''; autosize(); }
    renderAll(); $('#input').focus(); saveUi();
  }
  async function openConv(id) {
    if (state.streaming) return busyToast();
    const ex = state.tabs.find((t) => t.conv && t.conv.id === id);
    if (ex) activate(ex.key);
    else { const conv = await api('/conversations/' + id); await loadEdits(id); const old = activeTab(); if (old) old.draft = $('#input').value; addTab(conv); $('#input').value = ''; autosize(); if (conv.projectId) state.projectId = conv.projectId; }
    renderAll(); saveUi();
  }
  function closeTab(key) {
    if (state.streaming) return busyToast();
    const i = state.tabs.findIndex((t) => t.key === key); if (i < 0) return;
    state.tabs.splice(i, 1);
    if (!state.tabs.length) { addTab(null); $('#input').value = ''; autosize(); }
    else if (state.active === key) activate(state.tabs[Math.min(i, state.tabs.length - 1)].key);
    renderAll(); saveUi();
  }
  function startRename(t, el) {
    if (!t.conv || state.streaming) return;
    const span = el.querySelector('.t'); const inp = mk('input', 'tab-edit'); inp.value = t.conv.title; inp.spellcheck = false;
    span.replaceWith(inp); inp.focus(); inp.select(); let done = false;
    const finish = async (save) => {
      if (done) return; done = true; const v = inp.value.trim();
      if (save && v && v !== t.conv.title) { try { t.conv = await api('/conversations/' + t.conv.id, { method: 'PATCH', body: { title: v } }); } catch (e) { toast(e.message); } }
      renderTabs();
    };
    inp.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); finish(false); } };
    inp.onblur = () => finish(true); inp.onclick = (e) => e.stopPropagation();
  }
  function renderTabs() {
    const box = $('#tabs'); box.replaceChildren(); box.classList.toggle('locked', !!state.streaming);
    for (const t of state.tabs) {
      const b = mk('div', 'tab' + (t.key === state.active ? ' active' : '')); b.setAttribute('role', 'tab');
      b.append(icon(t.kind === 'code' ? 'code' : 'pencil', 14), mk('span', 't', (t.conv && t.conv.title) || (t.kind === 'code' ? 'Code' : 'Nouvelle session')));
      const x = mk('span', 'x'); x.append(icon('x', 12)); x.title = 'Fermer'; x.onclick = (e) => { e.stopPropagation(); closeTab(t.key); };
      b.append(x);
      b.ondblclick = () => startRename(t, b);
      b.onclick = () => { if (t.key === state.active) return; if (state.streaming) return busyToast(); activate(t.key); renderAll(); saveUi(); };
      box.append(b);
    }
  }

  /* ---------- thread ---------- */
  const isNearBottom = () => { const t = $('#thread'); return t.scrollHeight - t.scrollTop - t.clientHeight < 80; };
  const toBottom = () => { const t = $('#thread'); t.scrollTop = t.scrollHeight; };
  function statsLine(m) {
    const s = m.stats; const parts = [m.provider, m.model];
    if (s && s.tokensPerSecond) parts.push(s.tokensPerSecond.toFixed(1) + ' tok/s');
    if (s && s.replyTokens) parts.push((s.estimated ? '~' : '') + s.replyTokens + ' tokens');
    if (s && s.totalSeconds) parts.push(s.totalSeconds + ' s');
    if (s && s.loadSeconds >= 1) parts.push('chargement du modèle ' + s.loadSeconds + ' s');
    if (s && s.promptSeconds >= 1) parts.push('lecture du prompt ' + s.promptSeconds + ' s');
    if (m.partial) parts.push('interrompue');
    return parts.filter(Boolean).join(' · ');
  }
  const TOOL_START = /<(list_files|read_file|search_files|write_file|edit_file|run_command)\b/;
  const visibleText = (t) => { const m = TOOL_START.exec(t); return m ? t.slice(0, m.index).trimEnd() : t; };
  const TOOL_LABEL = { list_files: 'Liste des fichiers', read_file: 'Lecture', search_files: 'Recherche', write_file: 'Écriture', edit_file: 'Modification', run_command: 'Commande' };
  const STATUS_LABEL = { done: 'terminé', denied: 'refusé', error: 'erreur', running: 'en cours' };
  const toolTarget = (i) => (i.args && (i.args.command || i.args.path || i.args.pattern)) || '';

  function renderDiff(diff) {
    const box = mk('div', 'diff');
    if (diff.summary && !diff.lines.length) box.append(mk('div', 'dl gap', diff.summary));
    for (const [t, line] of diff.lines) box.append(mk('div', 'dl ' + (t === '+' ? 'add' : t === '-' ? 'del' : t === '…' ? 'gap' : 'ctx'), t === '…' ? '…' : t + ' ' + line));
    return box;
  }
  function toolCard(info) {
    const card = mk('div', 'tool ' + info.status);
    const head = mk('div', 'tool-head');
    head.append(mk('span', 'tool-name', TOOL_LABEL[info.name] || info.name), mk('span', 'tool-target', toolTarget(info)), mk('span', 'tool-state', (STATUS_LABEL[info.status] || '') + (info.summary && info.status === 'done' ? ' · ' + info.summary : '')));
    card.append(head);
    if (info.diff && (info.diff.lines.length || info.diff.summary)) { const d = mk('details'); d.open = !!state.prefs.toolDetailsOpen; d.append(mk('summary', '', 'Voir les changements'), renderDiff(info.diff)); card.append(d); }
    else if (info.result && info.status !== 'running') { const d = mk('details'); d.open = !!state.prefs.toolDetailsOpen; d.append(mk('summary', '', 'Voir le résultat'), mk('pre', 'res', info.result)); card.append(d); }
    if (info.editId && info.status === 'done') {
      const undone = state.edits.get(info.editId) === true;
      const b = mk('button', 'mini', undone ? 'Annulé' : 'Annuler la modification'); b.type = 'button'; b.disabled = undone;
      b.onclick = async () => { try { await api('/edits/' + info.editId + '/undo', { method: 'POST' }); state.edits.set(info.editId, true); b.textContent = 'Annulé'; b.disabled = true; toast('Modification annulée.'); } catch (e) { toast(e.message); } };
      card.append(b);
    }
    return card;
  }
  function approvalCard(d) {
    const card = mk('div', 'tool pending'); const head = mk('div', 'tool-head');
    if (d.kind === 'command') { head.append(mk('span', 'tool-name', 'Exécuter cette commande ?'), mk('span', 'tool-state', 'dans le dossier du projet')); card.append(head, mk('pre', 'cmd', '$ ' + d.command)); }
    else { head.append(mk('span', 'tool-name', d.created ? 'Créer ce fichier ?' : 'Modifier ce fichier ?'), mk('span', 'tool-target', d.path), mk('span', 'tool-state', d.diff.summary)); card.append(head, renderDiff(d.diff)); }
    const row = mk('div', 'tool-actions');
    const answer = async (allow, autoEdits) => { card.classList.add('busy'); for (const b of row.querySelectorAll('button')) b.disabled = true; try { await api('/approvals/' + d.id, { method: 'POST', body: { allow, autoEdits } }); } catch (e) { toast(e.message); } };
    const ok = mk('button', 'solid', 'Autoriser'); ok.type = 'button'; ok.onclick = () => answer(true, false);
    const no = mk('button', 'mini', 'Refuser'); no.type = 'button'; no.onclick = () => answer(false, false);
    row.append(ok, no);
    if (d.kind === 'edit') { const all = mk('button', 'mini', 'Autoriser les modifications pour cette réponse'); all.type = 'button'; all.onclick = () => answer(true, true); row.append(all); }
    card.append(row); return card;
  }
  const copyText = async (txt) => { try { await navigator.clipboard.writeText(txt); } catch { const ta = mk('textarea'); ta.value = txt; document.body.append(ta); ta.select(); document.execCommand('copy'); ta.remove(); } };
  function messageNode(m, opts = {}) {
    if (m.role === 'user' && m.tool) return null; // tool results are shown on the assistant message that asked for them
    const wrap = mk('div', 'msg ' + (m.role === 'user' ? 'user' : 'ai'));
    if (m.role === 'user') {
      wrap.append(mk('div', 'body', m.content));
      if (m.attachments && m.attachments.length) { const f = mk('div', 'files'); for (const a of m.attachments) f.append(mk('span', '', a.name)); wrap.append(f); }
      return wrap;
    }
    const shown = m.tool ? visibleText(m.content) : m.content;
    if (m.thinking) { const d = mk('details', 'think'); d.open = !!state.prefs.thinkOpen; d.append(mk('summary', '', 'Réflexion' + (m.thinkSeconds ? ' · ' + m.thinkSeconds + ' s' : '')), mk('div', 'tk', m.thinking)); wrap.append(d); }
    if (shown.trim()) { const body = mk('div', 'md'); body.innerHTML = md.render(shown); wrap.append(body); }
    if (m.tool) wrap.append(toolCard(m.tool));
    const meta = mk('div', 'meta'); meta.append(mk('span', 'stat', statsLine(m)), mk('span', 'mtime', new Date(m.ts).toLocaleTimeString('fr', { hour: '2-digit', minute: '2-digit' })));
    if (shown.trim()) { const c = mk('button', 'act act-copy', 'Copier'); c.type = 'button'; c.dataset.text = shown; meta.append(c); }
    if (opts.last) { const r = mk('button', 'act act-retry', 'Régénérer'); r.type = 'button'; meta.append(r); }
    wrap.append(meta);
    return wrap;
  }
  function renderStage() {
    const conv = activeConv(); const msgs = conv ? conv.messages : [];
    const empty = msgs.length === 0 && !state.streaming;
    $('#stage').classList.toggle('empty', empty);
    const t = $('#thread'); t.replaceChildren();
    msgs.forEach((m, i) => { const n = messageNode(m, { last: i === msgs.length - 1 && m.role === 'assistant' }); if (n) t.append(n); });
    if (!empty) toBottom();
  }
  async function loadEdits(convId) {
    try { const list = await api('/edits?conv=' + convId); for (const e of list) state.edits.set(e.id, e.undone); const c = activeConv(); if (c && c.id === convId) state.editList = list; } catch { /* optional */ }
  }

  /* ---------- controls ---------- */
  function renderControls() {
    $('#agent-label').textContent = currentKind() === 'code' ? PERM_LABEL[state.permission] : (state.mode === 'plan' ? 'Plan' : 'Build');
    const ref = currentRef(); const pv = providerOf(ref.providerId);
    $('#model-label').textContent = currentModel() || 'Aucun modèle';
    $('#btn-model').title = ref.providerId === 'ollama' ? 'Modèle local (Ollama)' : (pv ? pv.name : 'Fournisseur retiré');
    $('#badge').textContent = ref.providerId === 'ollama' ? 'Local' : 'Cloud';
    $('#effort-label').textContent = EFFORT_LABEL[state.effort];
    const p = project(projectIdOfTab());
    $('#pname').textContent = p.name; $('#pbadge').textContent = p.name.trim().charAt(0).toUpperCase() || 'P'; $('#ppath').textContent = p.path; $('#ppath').title = p.path;
    const stat = $('#status'); stat.className = 'status ' + (state.health.ollama ? 'on' : 'off');
    stat.title = state.health.ollama ? 'Ollama ' + state.health.ollamaVersion + ' est en marche' : 'Ollama n\'est pas lancé';
    const conv = activeConv(); const last = conv && [...conv.messages].reverse().find((m) => m.role === 'assistant' && m.stats);
    const ctxMax = state.settings && state.settings.numCtx;
    const ctxBtn = $('#ctx');
    if (last && ctxMax && isLocal()) { const used = last.stats.promptTokens + last.stats.replyTokens; const pct = Math.min(100, Math.round((used / ctxMax) * 100)); ctxBtn.textContent = pct + ' % · Tokens'; ctxBtn.title = `Contexte : ${used} / ${ctxMax} tokens à la dernière réponse. Clique pour voir le détail.`; ctxBtn.classList.toggle('warn', pct >= 85); }
    else { ctxBtn.textContent = 'Tokens'; ctxBtn.title = 'Voir comment les tokens sont utilisés'; ctxBtn.classList.remove('warn'); }
  }
  function renderChips() {
    const c = $('#chips'); c.replaceChildren();
    state.attachments.forEach((a, i) => {
      const chip = mk('div', 'chip'); chip.append(mk('span', '', a.name), mk('em', '', Math.max(1, Math.round(a.size / 1024)) + ' Ko'));
      const x = mk('button'); x.type = 'button'; x.setAttribute('aria-label', 'Retirer ' + a.name); x.append(icon('x', 12)); x.onclick = () => { state.attachments.splice(i, 1); renderChips(); };
      chip.append(x); c.append(chip);
    });
  }
  function setSending(on) {
    const b = $('#send'); b.replaceChildren(icon(on ? 'stop' : 'up', 14)); b.classList.toggle('stop', on); b.setAttribute('aria-label', on ? 'Arrêter' : 'Envoyer');
  }
  const SUGGESTIONS = ['Explique l\'architecture du projet', 'Cherche les bugs probables', 'Ajoute des tests', 'Résume le README'];
  function renderLayout() {
    const kind = currentKind(); $('#stage').classList.toggle('code', kind === 'code'); $('#tree').hidden = kind !== 'code';
    $('#input').placeholder = kind === 'code' ? 'Décris la tâche à réaliser dans le projet…' : 'Demandez n\'importe quoi, / pour les commandes, @ pour le contexte...';
    const logo = $('#logo'); logo.classList.toggle('is-code', kind === 'code'); logo.replaceChildren();
    if (kind === 'code') {
      const p = project(projectIdOfTab()); const h = mk('div', 'codehead'); const sg = mk('div', 'suggest');
      for (const t of SUGGESTIONS) { const b = mk('button', '', t); b.type = 'button'; b.onclick = () => { const i = $('#input'); i.value = t; autosize(); i.focus(); }; sg.append(b); }
      const mark = mk('div', 'mini-mark'); if (logoSvg) mark.append(logoSvg.cloneNode(true));
      h.append(mark, mk('h2', '', 'Code · ' + p.name), mk('div', 'path', p.path || ''), sg); logo.append(h);
      loadTree(); const c = activeConv(); if (c) loadEdits(c.id).then(renderEditList); else { state.editList = []; renderEditList(); }
    } else if (logoSvg) logo.append(logoSvg.cloneNode(true));
  }
  async function renderDir(container, rel, pid) {
    let r; try { r = await api('/tree?project=' + encodeURIComponent(pid) + '&path=' + encodeURIComponent(rel)); } catch (e) { container.append(mk('div', 'tmuted', e.message)); return; }
    if (!r.entries.length) container.append(mk('div', 'tmuted', '(vide)'));
    for (const en of r.entries) {
      const full = rel === '.' ? en.name : rel + '/' + en.name;
      const row = mk('div', 'tnode'); const ico = mk('span', 'ico', en.dir ? '▸' : '·'); row.append(ico, mk('span', 'nm', en.name)); row.title = full; container.append(row);
      if (en.dir) { let kids = null; row.onclick = async () => { if (kids) { kids.remove(); kids = null; ico.textContent = '▸'; return; } kids = mk('div', 'tchildren'); row.after(kids); ico.textContent = '▾'; await renderDir(kids, full, pid); }; }
      else row.onclick = () => openFileView(pid, full);
    }
  }
  async function loadTree() { const pid = projectIdOfTab(); $('#tree-title').textContent = project(pid).name; const box = mk('div'); $('#tree-list').replaceChildren(box); await renderDir(box, '.', pid); } // fresh box: a slower earlier load cannot add duplicates
  function renderEditList() {
    const box = $('#edit-list'); box.replaceChildren();
    if (!state.editList.length) { box.append(mk('div', 'tmuted', 'Aucune modification dans cette session.')); return; }
    for (const e of state.editList) {
      const row = mk('div', 'eitem' + (e.undone ? ' undone' : '')); row.append(mk('span', '', (e.created ? '+ ' : '~ ') + e.path));
      if (!e.undone) { const b = mk('button', '', 'Annuler'); b.type = 'button'; b.onclick = async () => { try { await api('/edits/' + e.id + '/undo', { method: 'POST' }); state.edits.set(e.id, true); const c = activeConv(); if (c) await loadEdits(c.id); renderEditList(); renderStage(); loadTree(); } catch (er) { toast(er.message); } }; row.append(b); }
      box.append(row);
    }
  }
  async function openFileView(pid, rel) {
    try {
      const f = await api('/file?project=' + encodeURIComponent(pid) + '&path=' + encodeURIComponent(rel));
      $('#fv-title').textContent = f.path; $('#fv-sub').textContent = `${fmtNum(f.size)} octets${f.truncated ? ' · début du fichier seulement' : ''}`; $('#fv-body').textContent = f.content;
      $('#fv-insert').onclick = () => { const i = $('#input'); i.value += (i.value && !i.value.endsWith(' ') ? ' ' : '') + '@' + f.path + ' '; $('#fileview').close(); autosize(); i.focus(); };
      $('#fileview').showModal();
    } catch (e) { toast(e.message); }
  }
  function renderAll() { renderTabs(); renderLayout(); renderStage(); renderControls(); renderChips(); showBanner(); }
  function autosize() { const i = $('#input'); i.style.height = 'auto'; i.style.height = Math.min(i.scrollHeight, window.innerHeight * 0.38) + 'px'; }

  function setMode(m) { state.mode = m; state.folderIssue = null; renderControls(); showBanner(); saveUi(); }
  function setEffort(e) { state.effort = e; renderControls(); saveUi(); }
  const isHeavy = (m) => !!(state.system && m.size > 0.45 * state.system.totalMemory); // a model this big leaves too little RAM: it swaps and crawls
  const acknowledged = new Set();
  async function setModelRef(providerId, name) {
    if (providerId === 'ollama') { const mm = state.models.find((x) => x.name === name); if (mm && isHeavy(mm)) toast('Ce modèle est gros pour la RAM de ce Mac : il risque de ramer. Un modèle de 3B ou moins répond bien plus vite.'); }
    if (providerId !== 'ollama' && state.prefs.confirmCloud && !acknowledged.has(providerId)) {
      const pv = providerOf(providerId);
      if (!confirm(`Avec ce modèle, tes messages et fichiers joints sont envoyés aux serveurs de ${pv ? pv.name : 'ce fournisseur'}. Continuer ?`)) return;
      acknowledged.add(providerId);
    }
    const t = activeTab(); t.model = name; t.providerId = providerId;
    if (t.conv) t.conv = await api('/conversations/' + t.conv.id, { method: 'PATCH', body: { model: name, providerId } });
    renderControls(); showBanner(); if (providerId === 'ollama') warmup();
  }
  function warmup() { // loads the local model into memory in the background, so the first question does not wait for it
    if (!state.prefs.preload || !state.health.ollama || currentRef().providerId !== 'ollama') return;
    const m = currentModel(); if (!m || !state.models.some((x) => x.name === m)) return;
    api('/warmup', { method: 'POST', body: { model: m } }).catch(() => {});
  }
  async function setProject(id) {
    state.projectId = id; const c = activeConv();
    if (c) activeTab().conv = await api('/conversations/' + c.id, { method: 'PATCH', body: { projectId: id } });
    renderControls(); saveUi();
  }

  /* ---------- slash commands ---------- */
  async function undoLast() {
    const list = state.editList.filter((e) => !e.undone); const last = list[list.length - 1];
    if (!last) return toast('Aucune modification à annuler dans cette session.');
    try { await api('/edits/' + last.id + '/undo', { method: 'POST' }); state.edits.set(last.id, true); const c = activeConv(); if (c) await loadEdits(c.id); renderEditList(); renderStage(); loadTree(); toast('Annulé : ' + last.path); } catch (e) { toast(e.message); }
  }
  const COMMANDS = [
    { name: 'new', label: 'Nouvelle session', run: () => newSession('chat') },
    { name: 'code', label: 'Nouvelle session Code (agit sur un projet)', run: () => newSession('code') },
    { name: 'clear', label: 'Vider : nouvelle session du même type', run: () => newSession(currentKind()) },
    { name: 'undo', label: 'Annuler la dernière modification de fichier', run: () => undoLast() },
    { name: 'options', label: 'Ouvrir les préférences (60+ options)', run: () => openPrefs() },
    { name: 'historique', label: 'Historique du projet', run: () => openHistory('project') },
    { name: 'recherche', label: 'Rechercher dans toutes les sessions', run: () => openHistory('all') },
    { name: 'reglages', label: 'Ouvrir les réglages', run: () => openSettings() },
    { name: 'tokens', label: 'Voir l\'utilisation des tokens', run: () => openUsage() },
    { name: 'plan', label: 'Mode Plan (analyse, sans coder)', run: () => setMode('plan') },
    { name: 'build', label: 'Mode Build', run: () => setMode('build') },
    { name: 'export', label: 'Exporter cette session en Markdown', run: () => exportConv() },
  ];
  let slashItems = []; let slashSel = 0;
  function hideSlash() { $('#slash').hidden = true; slashItems = []; }
  function updateSlash() {
    const v = $('#input').value;
    if (!/^\/[a-z]*$/i.test(v)) return hideSlash();
    slashItems = COMMANDS.filter((c) => c.name.startsWith(v.slice(1).toLowerCase()));
    if (!slashItems.length) return hideSlash();
    slashSel = Math.min(slashSel, slashItems.length - 1);
    const s = $('#slash'); s.replaceChildren();
    slashItems.forEach((c, i) => {
      const b = mk('button', 'it' + (i === slashSel ? ' sel' : '')); b.type = 'button';
      b.append(mk('span', 'grow', '/' + c.name), mk('span', 'hint', c.label));
      b.onmousedown = (e) => { e.preventDefault(); runSlash(i); };
      s.append(b);
    });
    const r = $('#composer').getBoundingClientRect();
    s.style.left = r.left + 'px'; s.style.width = Math.min(420, r.width) + 'px'; s.style.bottom = (window.innerHeight - r.top + 6) + 'px'; s.hidden = false;
  }
  function runSlash(i) { const c = slashItems[i]; $('#input').value = ''; autosize(); hideSlash(); if (c) c.run(); }

  /* ---------- banner ---------- */
  function showBanner() {
    const b = $('#banner'); b.replaceChildren();
    if (state.folderIssue) {
      b.hidden = false; b.append(mk('span', '', state.folderIssue.message));
      if (state.folderIssue.projectId === 'default') { const c = mk('button', '', 'Créer le dossier'); c.type = 'button'; c.onclick = async () => { try { await api('/projects/default/create-folder', { method: 'POST' }); state.folderIssue = null; showBanner(); toast('Dossier créé. Renvoie ton message.'); } catch (e) { toast(e.message); } }; b.append(c); }
      const x = mk('button', '', 'Fermer'); x.type = 'button'; x.onclick = () => { state.folderIssue = null; showBanner(); }; b.append(x); return;
    }
    const ref = currentRef();
    if (ref.providerId !== 'ollama') {
      const pv = providerOf(ref.providerId);
      if (!pv) { b.hidden = false; b.append(mk('span', '', 'Le fournisseur de cette session a été retiré. Choisis un autre modèle.')); return; }
      if (!pv.hasKey) { b.hidden = false; b.append(mk('span', '', `Aucune clé API utilisable pour ${pv.name}.`)); const g = mk('button', '', 'Réglages'); g.type = 'button'; g.onclick = openSettings; b.append(g); return; }
      b.hidden = true; return;
    }
    if (!state.health.ollama) {
      b.hidden = false; b.append(mk('span', '', 'Ollama n\'est pas lancé : aucun modèle ne peut répondre.'));
      if (state.system && state.system.platform === 'darwin') { const s = mk('button', '', 'Démarrer Ollama'); s.type = 'button'; s.onclick = async () => { s.disabled = true; try { await api('/ollama/start', { method: 'POST' }); } catch (e) { toast(e.message); } setTimeout(refreshHealth, 3000); }; b.append(s); }
      const r = mk('button', '', 'Réessayer'); r.type = 'button'; r.onclick = refreshHealth; b.append(r); return;
    }
    const cur = currentModel();
    if (cur && state.models.length && !state.models.some((m) => m.name === cur)) {
      b.hidden = false; const label = mk('span', '', `${cur} n'est pas installé.`); b.append(label);
      const p = mk('button', '', 'Installer'); p.type = 'button';
      p.onclick = async () => { p.disabled = true; try { await pullModel(cur, (t) => { label.textContent = t; }); await refreshModels(); } catch (e) { label.textContent = e.message; } showBanner(); };
      b.append(p); return;
    }
    b.hidden = true;
  }
  async function pullModel(name, onText) {
    const res = await fetch('/api/models/pull', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
    if (!res.ok) throw new Error((await res.json()).error || res.statusText);
    let err = null;
    await readSSE(res, (ev, d) => {
      if (ev === 'progress') onText(`${name} : ${d.status}${d.total ? ' ' + Math.round((d.completed / d.total) * 100) + ' %' : ''}`);
      if (ev === 'error') err = d.message;
    });
    if (err) throw new Error(err);
    onText(`${name} : installé`);
  }

  /* ---------- sending ---------- */
  const follow = () => { if (state.prefs.autoScroll) toBottom(); };
  function beep() { try { const c = new (window.AudioContext || window.webkitAudioContext)(); const o = c.createOscillator(); const g = c.createGain(); o.connect(g); g.connect(c.destination); o.frequency.value = 880; g.gain.value = 0.04; o.start(); o.stop(c.currentTime + 0.12); setTimeout(() => c.close(), 400); } catch { /* no audio */ } }
  async function send(text, opts = {}) {
    if (state.streaming) return;
    const retry = !!opts.retry;
    if (!retry) { text = text.trim(); if (!text) return; }
    const ref = currentRef(); const tab = activeTab(); const kind = tab.kind;
    if (ref.providerId === 'ollama' && !state.health.ollama) { showBanner(); toast('Ollama n\'est pas lancé.'); return; }
    try { if (!tab.conv) tab.conv = await api('/conversations', { method: 'POST', body: { model: currentModel(), providerId: ref.providerId, projectId: state.projectId, kind } }); }
    catch (e) { toast(e.message); return; }
    if (kind === 'code' && ref.providerId === 'ollama' && !state.warnedCode) { state.warnedCode = true; toast('Onglet Code : les petits modèles locaux suivent mal les outils. Un modèle cloud (ou d\'au moins 7B) est plus fiable.'); }
    const conv = tab.conv; const model = currentModel();
    let attachments = [];
    if (retry) {
      while (conv.messages.length && !(conv.messages[conv.messages.length - 1].role === 'user' && !conv.messages[conv.messages.length - 1].tool)) conv.messages.pop();
      const lastUser = conv.messages[conv.messages.length - 1]; if (!lastUser) return;
      text = lastUser.content; attachments = lastUser.attachments || [];
    } else {
      attachments = state.attachments.splice(0).map(({ name, text: t }) => ({ name, text: t }));
      conv.messages.push({ role: 'user', content: text, attachments, ts: Date.now() });
    }
    renderStage(); renderChips();
    const pvName = ref.providerId === 'ollama' ? null : (providerOf(ref.providerId) || {}).name;
    const label = (pvName ? pvName + ' · ' : '') + model;
    const newBlock = () => {
      const wrap = mk('div', 'msg ai'); const body = mk('div', 'md caret'); const meta = mk('div', 'meta', label + ' · en attente du premier token…');
      wrap.append(body, meta); $('#thread').append(wrap); $('#stage').classList.remove('empty'); follow();
      return { wrap, body, meta, reply: '', toolEl: null, approvalEl: null, thinkEl: null, thinkText: '', thinkDone: false };
    };
    let block = newBlock();
    // "Réflexion" shown live (like Claude or ChatGPT): opens when the model starts thinking, folds away when the answer begins.
    const ensureThink = () => {
      if (block.thinkEl) return;
      const d = mk('details', 'think-live'); d.open = true;
      const sum = mk('summary'); const dots = mk('span', 'dots'); const sec = mk('span', 'sec'); sum.append(mk('span', '', 'Réflexion'), dots, sec);
      const tk = mk('div', 'tk'); d.append(sum, tk); block.wrap.insertBefore(d, block.body);
      Object.assign(block, { thinkEl: d, thinkBody: tk, thinkDots: dots, thinkSec: sec, thinkStart: Date.now() });
      block.thinkTimer = setInterval(() => { block.thinkSec.textContent = ' · ' + Math.round((Date.now() - block.thinkStart) / 1000) + ' s'; }, 500);
    };
    const endThink = (b) => {
      if (!b.thinkEl || b.thinkDone) return; b.thinkDone = true; clearInterval(b.thinkTimer);
      if (!b.thinkText) { b.thinkEl.remove(); return; } // the model did not think: no empty block
      b.thinkDots.remove(); b.thinkSec.textContent = ' · ' + Math.round((Date.now() - b.thinkStart) / 100) / 10 + ' s';
      b.thinkEl.className = 'think'; if (!state.prefs.thinkOpen) b.thinkEl.open = false;
    };
    const ac = new AbortController(); let failed = ''; let timer = 0; let rejectMsg = ''; let rejectKind = ''; let rejectProject = null; let sawTool = false;
    state.streaming = ac; setSending(true); renderTabs();
    const paint = () => {
      timer = 0; const stick = isNearBottom(); const vis = visibleText(block.reply);
      block.body.innerHTML = md.render(vis); block.body.hidden = !vis.trim();
      if (TOOL_START.test(block.reply) && !block.toolEl) block.meta.textContent = label + ' · prépare une action…';
      if (stick) follow();
    };
    const schedule = () => { if (!timer) timer = setTimeout(paint, 90); }; // re-rendering 60 times a second made long answers laggy
    const flush = () => { if (timer) clearTimeout(timer); paint(); };
    const finish = (b) => { b.body.classList.remove('caret'); const vis = visibleText(b.reply); b.body.innerHTML = md.render(vis); b.body.hidden = !vis.trim(); endThink(b); };
    try {
      const res = await fetch(`/api/conversations/${conv.id}/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: text, retry, model, providerId: ref.providerId, mode: state.mode === 'plan' ? 'plan' : 'build', permission: state.permission, effort: state.effort, attachments }), signal: ac.signal });
      if (!res.ok) { const j = await res.json().catch(() => ({})); const err = new Error(j.error || res.statusText); err.rejected = true; err.kind = j.kind; err.projectId = j.projectId; throw err; }
      await readSSE(res, (ev, d) => {
        if (ev === 'meta') {
          conv.title = d.title; conv.model = d.model; renderTabs();
          if (d.thinking) ensureThink(); // show right away that it is thinking, even before the first thought arrives
          if (state.prefs.contextNotes) {
            if (d.budget && d.budget.used / d.budget.limit >= 0.8) block.wrap.prepend(mk('p', 'note-line', `Budget de tokens : ${Math.round((d.budget.used / d.budget.limit) * 100)} % utilisé (${fmtNum(d.budget.used)} sur ${fmtNum(d.budget.limit)}).`));
            if (d.dropped > 0) block.wrap.prepend(mk('p', 'note-line', `${d.dropped} message${d.dropped > 1 ? 's' : ''} plus ancien${d.dropped > 1 ? 's' : ''} ${d.dropped > 1 ? 'ont' : 'a'} été laissé${d.dropped > 1 ? 's' : ''} de côté : la session ne tient plus dans le contexte. Augmente-le dans les réglages si ta RAM le permet.`));
          }
        } else if (ev === 'thinking') {
          ensureThink(); block.thinkText += d.t; block.thinkBody.textContent = block.thinkText; block.thinkBody.scrollTop = block.thinkBody.scrollHeight;
          block.meta.textContent = label + ' · réfléchit…'; if (state.prefs.autoScroll && isNearBottom()) follow();
        } else if (ev === 'step') { flush(); finish(block); block = newBlock(); }
        else if (ev === 'token') { if (!block.reply) endThink(block); block.reply += d.t; if (!TOOL_START.test(block.reply)) block.meta.textContent = label + ' · écrit…'; schedule(); }
        else if (ev === 'approval') { sawTool = true; flush(); block.approvalEl = approvalCard(d); block.wrap.insertBefore(block.approvalEl, block.meta); follow(); }
        else if (ev === 'tool' && d.phase === 'start') { sawTool = true; flush(); block.toolEl = toolCard({ name: d.name, args: d.args, status: 'running', summary: '' }); block.wrap.insertBefore(block.toolEl, block.meta); follow(); }
        else if (ev === 'tool' && d.phase === 'end') { if (block.approvalEl) { block.approvalEl.remove(); block.approvalEl = null; } const card = toolCard(d); if (block.toolEl) block.toolEl.replaceWith(card); else block.wrap.insertBefore(card, block.meta); block.toolEl = card; follow(); }
        else if (ev === 'note') block.wrap.append(mk('p', 'note-line', d.message));
        else if (ev === 'error') { failed = d.message; block.wrap.append(mk('div', 'err', d.message + (d.kind === 'model_missing' ? (ref.providerId === 'ollama' ? ` Installe-le dans les réglages, ou lance : ollama pull ${model}` : ' Vérifie le nom du modèle dans les réglages.') : ''))); if (d.kind === 'unreachable') refreshHealth(); }
      });
    } catch (e) {
      if (e.rejected) { rejectMsg = e.message; rejectKind = e.kind; rejectProject = e.projectId; }
      else if (e.name !== 'AbortError') { failed = e.message; block.wrap.append(mk('div', 'err', e.message)); }
    }
    if (timer) clearTimeout(timer);
    state.streaming = null; setSending(false);
    if (rejectMsg) { // refused before anything was sent or saved (token limit, missing folder…): give the message back
      endThink(block);
      const fresh = await api('/conversations/' + conv.id).catch(() => null); if (fresh) tab.conv = fresh; else if (!retry) conv.messages.pop();
      if (!retry) state.attachments.push(...attachments.map((a) => ({ ...a, size: a.text.length })));
      renderStage(); renderChips(); renderTabs(); const inp = $('#input'); if (!retry) { inp.value = text; autosize(); }
      if (rejectKind === 'no_folder') { state.folderIssue = { projectId: rejectProject, message: rejectMsg }; showBanner(); } else toast(rejectMsg);
      return;
    }
    finish(block);
    const saved = await api('/conversations/' + conv.id).catch(() => null);
    if (saved) tab.conv = saved;
    if (sawTool || kind === 'code') await loadEdits(conv.id);
    if (!failed && saved) renderStage(); // a clean re-render from the saved data: copy / regenerate buttons, tool cards
    else if (failed) block.meta.textContent = 'Aucune réponse complète.';
    renderTabs(); renderControls(); renderEditList(); saveUi(); refreshSystem();
    if (state.prefs.sound) beep();
    if (state.prefs.notify && document.hidden) { try { new Notification('freecode', { body: failed ? 'La réponse a échoué.' : 'Réponse terminée.' }); } catch { /* notifications unavailable */ } }
    if (state.prefs.focusInput) $('#input').focus();
  }
  const stop = () => { if (state.streaming) state.streaming.abort(); };

  /* ---------- history / search ---------- */
  let histScope = 'project';
  async function loadHistory() {
    const q = $('#h-search').value;
    const list = await api('/conversations?q=' + encodeURIComponent(q) + (histScope === 'project' ? '&project=' + encodeURIComponent(state.projectId) : ''));
    const ul = $('#h-list'); ul.replaceChildren();
    if (!list.length) ul.append(mk('li', 'empty', q ? 'Aucun résultat.' : 'Aucune session pour le moment.'));
    for (const c of list) {
      const li = mk('li'); li.append(icon(c.kind === 'code' ? 'code' : 'pencil', 13), mk('span', 't', c.title));
      if (histScope === 'all') li.append(mk('span', 'd', project(c.projectId).name));
      li.append(mk('span', 'd', new Date(c.updatedAt).toLocaleDateString('fr', { day: 'numeric', month: 'short' })));
      const x = mk('button', 'x'); x.type = 'button'; x.title = 'Supprimer'; x.append(icon('x', 12));
      x.onclick = async (e) => {
        e.stopPropagation();
        if (state.streaming) return busyToast();
        if (state.prefs.confirmDelete && !confirm(`Supprimer « ${c.title} » ? Cette action est définitive.`)) return;
        await api('/conversations/' + c.id, { method: 'DELETE' });
        const tab = state.tabs.find((t) => t.conv && t.conv.id === c.id); if (tab) closeTab(tab.key);
        loadHistory();
      };
      li.append(x); li.onclick = () => { $('#history').close(); openConv(c.id); }; ul.append(li);
    }
  }
  async function openHistory(scope) {
    histScope = scope; $('#h-title').textContent = scope === 'all' ? 'Rechercher' : 'Historique · ' + project(state.projectId).name; $('#h-search').value = '';
    await loadHistory(); $('#history').showModal(); $('#h-search').focus();
  }

  /* ---------- settings ---------- */
  async function openSettings() {
    state.settings = await api('/settings'); syncPrefs(); await refreshModels(); await refreshProviders(); renderProviders(); renderCatalog();
    const s = state.settings;
    $('#s-url').value = s.ollamaUrl; $('#s-ctx').value = s.numCtx; $('#s-pred').value = s.numPredict > 0 ? s.numPredict : ''; $('#s-temp').value = s.temperature; $('#s-keep').value = s.keepAlive; $('#s-sys').value = s.systemPrompt;
    const sel = $('#s-model'); sel.replaceChildren();
    for (const n of new Set([s.defaultModel, ...state.models.map((m) => m.name)])) { const o = mk('option', '', n); o.value = n; sel.append(o); }
    sel.value = s.defaultModel; $('#s-note').textContent = ''; $('#s-pull-status').textContent = '';
    renderSettingsModels(); $('#settings').showModal();
  }
  function renderSettingsModels() {
    const ul = $('#s-models'); ul.replaceChildren();
    if (!state.models.length) ul.append(mk('li', '', state.health.ollama ? 'Aucun modèle installé.' : 'Ollama n\'est pas lancé.'));
    for (const m of state.models) {
      const li = mk('li'); li.append(mk('span', 'n', m.name), mk('span', 'z', [m.parameters, m.quantization, gb(m.size)].filter(Boolean).join(' · ')));
      const d = mk('button', '', 'Retirer'); d.type = 'button';
      d.onclick = async () => { if (!confirm(`Retirer ${m.name} de ce Mac ? Tu pourras le réinstaller plus tard.`)) return; try { await api('/models/' + encodeURIComponent(m.name), { method: 'DELETE' }); await refreshModels(); renderSettingsModels(); } catch (e) { $('#s-pull-status').textContent = e.message; } };
      li.append(d); ul.append(li);
    }
  }
  async function saveSettings() {
    try {
      state.settings = await api('/settings', { method: 'PUT', body: { ollamaUrl: $('#s-url').value, defaultModel: $('#s-model').value, numCtx: $('#s-ctx').value, numPredict: $('#s-pred').value, temperature: $('#s-temp').value, keepAlive: $('#s-keep').value, systemPrompt: $('#s-sys').value } });
      $('#s-note').textContent = 'Enregistré.'; await refreshHealth();
    } catch (e) { $('#s-note').textContent = e.message; }
  }

  /* ---------- preferences (one registry on the server, rendered here) ---------- */
  let schema = null;
  const PROFILES = [
    { label: 'Rapide', hint: 'petit contexte, réponses courtes, sans réflexion', settings: { numCtx: 2048, numPredict: 512, temperature: 0.2 }, prefs: { maxHistory: 6 }, effort: 'low' },
    { label: 'Équilibré', hint: 'réglages par défaut', settings: { numCtx: 4096, numPredict: '', temperature: 0.2 }, prefs: { maxHistory: 0 }, effort: 'default' },
    { label: 'Qualité', hint: 'plus de contexte et de réflexion (plus lent, plus de RAM)', settings: { numCtx: 8192, numPredict: '', temperature: 0.3 }, prefs: { maxHistory: 0 }, effort: 'high' },
  ];
  let healthTimer = 0;
  function restartHealthTimer() {
    clearInterval(healthTimer); const sec = Number(state.prefs.healthEvery);
    if (sec > 0) healthTimer = setInterval(() => { if (!state.streaming && !document.querySelector('dialog[open]')) refreshHealth(); }, sec * 1000);
  }
  function applyPrefs() {
    const p = state.prefs; if (!p || !p.theme) return; const r = document.documentElement; const d = r.dataset;
    d.theme = p.theme; d.accent = p.accent; d.radius = p.radius; d.density = p.density; d.font = p.fontFamily; d.codefont = p.codeFont;
    d.width = p.contentWidth; d.logo = p.logoSize; d.tabw = p.tabWidth; d.bubble = p.userBubble;
    r.style.setProperty('--msg-size', p.msgSize + 'px'); r.style.setProperty('--code-size', p.codeSize + 'px');
    r.classList.toggle('no-logo', !p.showLogo); r.classList.toggle('no-project', !p.showProject); r.classList.toggle('no-meter', !p.showTokenMeter);
    r.classList.toggle('no-stats', !p.showStats); r.classList.toggle('show-time', p.showTime); r.classList.toggle('code-wrap', p.codeWrap);
    r.classList.toggle('no-syntax', !p.syntaxColors); r.classList.toggle('copy-hover', !p.copyAlways); r.classList.toggle('no-anim', !p.animations);
    md.options.thinkOpen = p.thinkOpen; $('#input').spellcheck = p.spellcheck;
    restartHealthTimer();
  }
  const syncPrefs = () => { if (state.settings && state.settings.prefs) { state.prefs = state.settings.prefs; applyPrefs(); } };
  async function setPref(id, value) {
    const note = $('#pf-note');
    try { state.settings = await api('/settings', { method: 'PUT', body: { prefs: { [id]: value } } }); syncPrefs(); note.textContent = ''; renderControls(); renderStage(); }
    catch (e) { note.textContent = e.message; }
  }
  function prefRow(o) {
    const row = mk('div', 'pf-row'); const txt = mk('div', 'pf-txt'); txt.append(mk('div', 'pf-label', kb(o.label))); if (o.hint) txt.append(mk('div', 'pf-hint', o.hint));
    const ctl = mk('div', 'pf-ctl'); let input; const reset = mk('button', 'pf-reset', '↺'); reset.type = 'button'; reset.title = 'Valeur par défaut';
    const cur = () => state.prefs[o.id]; const sameAsDefault = () => cur() === o.def || (cur() == null && o.def == null);
    if (o.type === 'bool') { input = mk('input', 'switch'); input.type = 'checkbox'; input.checked = !!cur(); input.onchange = async () => { await setPref(o.id, input.checked); reset.hidden = sameAsDefault(); }; }
    else if (o.type === 'select') { input = mk('select'); for (const [k, label] of o.choices) { const op = mk('option', '', label); op.value = k; input.append(op); } input.value = String(cur()); input.onchange = async () => { await setPref(o.id, input.value); reset.hidden = sameAsDefault(); }; }
    else if (o.type === 'num') {
      input = mk('input'); input.type = 'number'; input.min = o.min; input.max = o.max; input.step = o.int ? 1 : 'any'; if (o.nullable) input.placeholder = 'auto'; input.value = cur() ?? '';
      input.onchange = async () => { await setPref(o.id, input.value === '' ? (o.nullable ? null : o.def) : Number(input.value)); reset.hidden = sameAsDefault(); };
    } else { input = o.multiline ? mk('textarea') : mk('input'); if (o.multiline) input.rows = 3; else input.type = 'text'; input.spellcheck = false; input.value = cur() || ''; input.onchange = async () => { await setPref(o.id, input.value); reset.hidden = sameAsDefault(); }; }
    reset.hidden = sameAsDefault();
    reset.onclick = async () => { await setPref(o.id, o.def); renderPrefs(); };
    ctl.append(input, reset); row.append(txt, ctl); return row;
  }
  function renderPrefs() {
    const q = $('#pf-search').value.trim().toLowerCase(); const body = $('#pf-body'); body.replaceChildren();
    for (const g of schema.groups) {
      const opts = schema.options.filter((o) => o.group === g.id && (!q || (o.label + ' ' + (o.hint || '')).toLowerCase().includes(q)));
      if (!opts.length) continue;
      const det = mk('details', 'pf-group'); det.open = !!q || g.id === 'look'; det.append(mk('summary', '', `${g.label} · ${opts.length}`));
      for (const o of opts) det.append(prefRow(o)); body.append(det);
    }
    if (!body.children.length) body.append(mk('p', 'note', 'Aucune option ne correspond à cette recherche.'));
  }
  function renderProfiles() {
    const box = $('#pf-profiles'); box.replaceChildren();
    for (const pr of PROFILES) {
      const b = mk('button', 'profile'); b.type = 'button'; b.append(mk('b', '', pr.label), mk('span', '', pr.hint));
      b.onclick = async () => { try { state.settings = await api('/settings', { method: 'PUT', body: { ...pr.settings, prefs: pr.prefs } }); syncPrefs(); setEffort(pr.effort); renderPrefs(); $('#pf-note').textContent = `Profil « ${pr.label} » appliqué.`; } catch (e) { $('#pf-note').textContent = e.message; } };
      box.append(b);
    }
  }
  async function openPrefs() {
    closeMenu(); hideSlash();
    try { if (!schema) schema = await api('/prefs-schema'); state.settings = await api('/settings'); syncPrefs(); } catch (e) { toast(e.message); return; }
    $('#pf-note').textContent = ''; renderProfiles(); renderPrefs(); $('#prefs').showModal(); $('#pf-search').focus();
  }

  /* ---------- usage & token limits ---------- */
  let usageData = null; let chartMode = 'tokens';
  const fmtNum = (n) => Math.round(n).toLocaleString('fr-FR');
  const fmtTok = (n) => (n < 1000 ? String(n) : n < 1e6 ? (n / 1e3).toFixed(n < 1e4 ? 1 : 0) + 'k' : n < 1e9 ? (n / 1e6).toFixed(n < 1e7 ? 2 : 1) + 'M' : (n / 1e9).toFixed(2) + 'Md').replace('.', ',');
  const fmtCost = (c) => (c == null ? '—' : c === 0 ? '$0.00' : c < 0.01 ? '<$0.01' : '$' + c.toFixed(2));
  const delta = (cur, prev) => (prev > 0 ? Math.round(((cur - prev) / prev) * 100) : null);
  const deltaText = (d) => (d === null ? '' : (d > 0 ? '+' : d < 0 ? '−' : '') + Math.abs(d) + ' %');
  const dash = (n, f = fmtTok) => (n ? f(n) : '-');

  function renderSession(c) {
    const box = $('#u-session'); box.replaceChildren();
    box.append(mk('h3', '', 'Cette session'), mk('p', 'sub', 'Comment la fenêtre de contexte du modèle est remplie à la prochaine requête (estimation).'));
    const parts = [['seg-sys', c.systemTokens, 'Prompt système'], ['seg-hist', c.historyTokens, 'Historique envoyé'], ['seg-res', c.reserve, 'Réservé à la réponse'], ['seg-free', Math.max(0, c.window - c.systemTokens - c.historyTokens - c.reserve), 'Libre']];
    const bar = mk('div', 'ctxbar'); const legend = mk('div', 'legend');
    for (const [cls, v, label] of parts) {
      const i = mk('i', cls); i.style.width = Math.min(100, (v / c.window) * 100) + '%'; i.title = `${label} : ${fmtNum(v)} tokens`; bar.append(i);
      const row = mk('div'); const sw = mk('span', 'sw ' + cls); row.append(sw, mk('span', '', label), mk('b', '', fmtNum(v))); legend.append(row);
    }
    const facts = mk('div', 'u-facts');
    const fact = (k, v) => { const d = mk('div'); d.append(k + ' : ', mk('b', '', v)); facts.append(d); };
    fact('Fenêtre de contexte', `${fmtNum(c.window)} tokens (${c.local ? 'modèle local, réglable dans Réglages' : 'modèle cloud, réglable par fournisseur'})`);
    fact('Messages envoyés au modèle', `${c.keptMessages} sur ${c.totalMessages}${c.droppedMessages ? ` · ${c.droppedMessages} ancien${c.droppedMessages > 1 ? 's' : ''} laissé${c.droppedMessages > 1 ? 's' : ''} de côté` : ''}`);
    fact('Dernière requête (chiffre réel du modèle)', c.lastPrompt ? fmtNum(c.lastPrompt) + ' tokens' : 'pas encore de réponse');
    const how = mk('p', 'sub', 'Quand l\'historique dépasse la place disponible, les plus anciens messages sont écartés ; le prompt système et ton dernier message restent toujours. Les valeurs ci-dessus sont estimées à environ 3,5 caractères par token ; les chiffres réels sont ceux du tableau.');
    box.append(bar, legend, facts, how);
  }
  function renderCards(u) {
    const t = u.totals; const p = u.previous;
    $('#u-cost').textContent = fmtCost(t.cost); $('#u-cost-d').textContent = deltaText(delta(t.cost, p.cost));
    $('#u-cost-n').textContent = t.unpriced ? `${t.unpriced} requête${t.unpriced > 1 ? 's' : ''} cloud sans prix renseigné, non comptée${t.unpriced > 1 ? 's' : ''}` : 'Estimé à partir des prix saisis';
    $('#u-req').textContent = fmtNum(t.requests); $('#u-req-d').textContent = deltaText(delta(t.requests, p.requests)); $('#u-req-n').textContent = '';
    $('#u-tok').textContent = fmtTok(t.tokens); $('#u-tok-d').textContent = deltaText(delta(t.tokens, p.tokens));
    $('#u-tok-n').textContent = `${fmtTok(t.input)} entrée · ${fmtTok(t.cacheRead + t.cacheWrite)} cache · ${fmtTok(t.output)} sortie`;
  }
  function renderChart() {
    const u = usageData; const box = $('#u-chart'); box.replaceChildren();
    const cost = chartMode === 'cost';
    $('#u-t-cost').classList.toggle('on', cost); $('#u-t-tok').classList.toggle('on', !cost);
    $('#u-chart-title').textContent = cost ? 'Coût par jour' : 'Tokens par jour';
    $('#u-chart-sub').textContent = cost ? 'Modèles cloud dont le prix est renseigné.' : 'Entrée + sortie, tous modèles confondus.';
    const key = cost ? 'cost' : 'tokens'; const vals = u.daily.map((d) => d[key]); const max = Math.max(0, ...vals);
    const W = 1000; const H = 170; const L = 58; const R = 8; const T = 14; const B = 26;
    const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    const el = (n, a, txt) => { const e = document.createElementNS(NS, n); for (const [k, v] of Object.entries(a)) e.setAttribute(k, v); if (txt !== undefined) e.textContent = txt; return e; };
    svg.append(el('line', { x1: L, x2: W - R, y1: T, y2: T }), el('line', { x1: L, x2: W - R, y1: H - B, y2: H - B }));
    svg.append(el('text', { x: 4, y: T + 4 }, max > 0 ? (cost ? fmtCost(max) : fmtTok(max)) : ''), el('text', { x: 4, y: H - B + 4 }, '0'));
    const n = vals.length; const slot = (W - L - R) / n; const bw = Math.max(2, slot * 0.62);
    vals.forEach((v, i) => {
      const h = max > 0 ? (v / max) * (H - T - B) : 0;
      const r = el('rect', { class: 'bar' + (v > 0 ? '' : ' zero'), x: L + i * slot + (slot - bw) / 2, y: H - B - Math.max(h, 1.5), width: bw, height: Math.max(h, 1.5) });
      r.append(el('title', {}, `${u.daily[i].date} : ${cost ? fmtCost(v) : fmtNum(v) + ' tokens'}`)); svg.append(r);
    });
    const step = Math.max(1, Math.ceil(n / 6));
    for (let i = 0; i < n; i += step) { const [, m, d] = u.daily[i].date.split('-'); svg.append(el('text', { x: L + i * slot, y: H - 8 }, `${d}/${m}`)); }
    box.append(svg);
  }
  function renderModels(u) {
    const tb = $('#u-models'); tb.replaceChildren();
    $('#u-m-count').textContent = `${u.models.length} modèle${u.models.length > 1 ? 's' : ''} · ${u.providers} fournisseur${u.providers > 1 ? 's' : ''}`;
    const head = mk('tr'); for (const h of ['Modèle', 'Requêtes', 'Entrée', 'Cache lecture', 'Cache écriture', 'Sortie', 'Coût']) head.append(mk('th', '', h));
    const thead = mk('thead'); thead.append(head); tb.append(thead);
    const body = mk('tbody');
    if (!u.models.length) { const r = mk('tr'); const c = mk('td', 'dim', 'Aucune requête sur cette période.'); c.colSpan = 7; r.append(c); body.append(r); }
    for (const m of u.models) {
      const r = mk('tr'); const name = mk('td'); name.append(mk('span', 'mtag', m.providerId === 'ollama' ? 'Local' : 'Cloud'), m.model);
      if (m.providerId !== 'ollama') name.append(mk('span', 'mprov', m.provider));
      r.append(name, mk('td', '', fmtNum(m.requests)), mk('td', '', dash(m.input)), mk('td', m.cacheRead ? '' : 'dim', dash(m.cacheRead)), mk('td', m.cacheWrite ? '' : 'dim', dash(m.cacheWrite)), mk('td', '', dash(m.output)), mk('td', '', m.unpriced && !m.cost ? '—' : fmtCost(m.cost)));
      body.append(r);
    }
    tb.append(body);
  }
  function renderLimits(u, s) {
    const t = s.tokenLimit;
    $('#u-l-period').value = t.period; $('#u-l-tokens').value = t.tokens || ''; $('#u-l-local').checked = t.includeLocal; $('#u-l-reply').value = s.numPredict > 0 ? s.numPredict : '';
    const box = $('#u-limit-bar'); box.replaceChildren();
    if (!u.limit) { box.append(mk('p', 'note', 'Aucun plafond actif. Rien n\'est limité, à part la fenêtre de contexte du modèle.')); return; }
    const pct = Math.min(100, (u.limit.used / u.limit.tokens) * 100);
    const prog = mk('div', 'prog' + (pct >= 85 ? ' hot' : '')); const fill = mk('i'); fill.style.width = pct + '%'; prog.append(fill);
    box.append(prog, mk('p', 'note', `${fmtNum(u.limit.used)} / ${fmtNum(u.limit.tokens)} tokens ${u.limit.period === 'day' ? 'aujourd\'hui' : 'ce mois-ci'}${u.limit.includeLocal ? '' : ' (modèles cloud uniquement)'}`));
  }
  async function loadUsage() {
    const days = Number($('#u-range').value);
    const t = activeTab(); const ref = currentRef();
    const q = new URLSearchParams({ providerId: ref.providerId, mode: state.mode, effort: state.effort }); if (t && t.conv) q.set('conv', t.conv.id);
    const [u, s, c] = await Promise.all([api('/usage?days=' + days), api('/settings'), api('/context?' + q)]);
    state.settings = s; syncPrefs(); usageData = u;
    renderSession(c); renderCards(u); renderChart(); renderModels(u); renderLimits(u, s); renderControls();
  }
  async function openUsage() {
    closeMenu(); hideSlash();
    try { await loadUsage(); } catch (e) { toast(e.message); return; }
    $('#usage').showModal();
  }
  async function saveLimits() {
    const note = $('#u-l-note'); note.textContent = '';
    const period = $('#u-l-period').value; const tokens = Number($('#u-l-tokens').value) || 0;
    if (period !== 'none' && !(tokens > 0)) { note.textContent = 'Indique le nombre de tokens autorisés.'; return; }
    try {
      await api('/settings', { method: 'PUT', body: { numPredict: $('#u-l-reply').value, tokenLimit: { period, tokens, includeLocal: $('#u-l-local').checked } } });
      await loadUsage(); note.textContent = 'Enregistré.';
    } catch (e) { note.textContent = e.message; }
  }
  async function downloadFile(url, name) {
    const res = await fetch(url); if (!res.ok) throw new Error('Export impossible'); const blob = await res.blob();
    const a = mk('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  async function exportConv() { const c = activeConv(); if (!c) return toast('Cette session est vide.'); try { await downloadFile('/api/conversations/' + c.id + '/export', 'freecode-session.md'); } catch (e) { toast(e.message); } }
  async function exportCsv() {
    try {
      const res = await fetch('/api/usage.csv?days=' + $('#u-range').value); const blob = await res.blob();
      const a = mk('a'); a.href = URL.createObjectURL(blob); a.download = 'freecode-usage.csv'; document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (e) { toast(e.message); }
  }

  /* ---------- providers (OpenAI, Claude, compatible APIs) ---------- */
  const CATALOG = [
    { name: 'qwen2.5-coder:1.5b', note: 'Code · très rapide', size: '≈ 1 Go' },
    { name: 'qwen2.5-coder:3b', note: 'Code · équilibré', size: '≈ 1,9 Go' },
    { name: 'qwen2.5-coder:7b', note: 'Code · meilleur, lent avec 8 Go de RAM', size: '≈ 4,7 Go' },
    { name: 'deepseek-coder:1.3b', note: 'Code · DeepSeek, très léger', size: '≈ 0,8 Go' },
    { name: 'deepseek-r1:1.5b', note: 'DeepSeek-R1 distillé · réfléchit avant de répondre (lent)', size: '≈ 1,1 Go' },
    { name: 'deepseek-r1:7b', note: 'DeepSeek-R1 distillé · réfléchit avant de répondre (lent)', size: '≈ 4,7 Go' },
    { name: 'qwen3:1.7b', note: 'Général · rapide', size: '≈ 1,4 Go' },
    { name: 'qwen3:4b', note: 'Général · bon compromis', size: '≈ 2,6 Go' },
    { name: 'llama3.2:3b', note: 'Général · Meta', size: '≈ 2 Go' },
    { name: 'gemma3:1b', note: 'Général · Google, très léger', size: '≈ 0,8 Go' },
    { name: 'gemma3:4b', note: 'Général · Google', size: '≈ 3,3 Go' },
    { name: 'phi3:mini', note: 'Général · Microsoft', size: '≈ 2,2 Go' },
  ];
  function renderCatalog() {
    const ul = $('#s-catalog'); ul.replaceChildren();
    for (const c of CATALOG) {
      const li = mk('li'); const have = state.models.some((m) => m.name === c.name);
      const n = mk('span', 'n', c.name); const z = mk('span', 'z', `${c.note} · ${c.size}`);
      const b = mk('button', 'mini', have ? 'Installé' : 'Installer'); b.type = 'button'; b.disabled = have || !state.health.ollama;
      b.onclick = async () => { b.disabled = true; try { await pullModel(c.name, (t) => { $('#cat-status').textContent = t; }); await refreshModels(); renderCatalog(); renderSettingsModels(); } catch (e) { $('#cat-status').textContent = e.message; b.disabled = false; } };
      li.append(n, z, b); ul.append(li);
    }
  }
  const PRESETS = [
    { id: 'custom', label: 'Personnalisé (API compatible OpenAI)', type: 'openai', url: '', note: 'Renseigne l\'adresse de l\'API et ta clé. Fonctionne avec tout service qui imite l\'API OpenAI.' },
    { id: 'openrouter', label: 'OpenRouter · modèles gratuits', type: 'openai', url: 'https://openrouter.ai/api/v1', key: 'https://openrouter.ai/keys', freeOnly: true, note: 'Une clé gratuite donne accès à de nombreux modèles « :free » (DeepSeek, Llama, Qwen…), avec des limites de débit. Seuls les modèles gratuits sont listés.' },
    { id: 'groq', label: 'Groq · gratuit, très rapide', type: 'openai', url: 'https://api.groq.com/openai/v1', key: 'https://console.groq.com/keys', note: 'Offre gratuite avec limites de requêtes par minute et par jour.' },
    { id: 'gemini', label: 'Google Gemini · gratuit', type: 'openai', url: 'https://generativelanguage.googleapis.com/v1beta/openai', key: 'https://aistudio.google.com/apikey', note: 'Offre gratuite via Google AI Studio ; les limites ont changé plusieurs fois.' },
    { id: 'cerebras', label: 'Cerebras · gratuit, très rapide', type: 'openai', url: 'https://api.cerebras.ai/v1', key: 'https://cloud.cerebras.ai', contextTokens: 8000, note: 'Offre gratuite, contexte limité (environ 8 000 tokens).' },
    { id: 'mistral', label: 'Mistral · offre gratuite', type: 'openai', url: 'https://api.mistral.ai/v1', key: 'https://console.mistral.ai/api-keys', note: 'Offre d\'essai gratuite avec limites.' },
    { id: 'huggingface', label: 'Hugging Face · modèles ouverts', type: 'openai', url: 'https://router.huggingface.co/v1', key: 'https://huggingface.co/settings/tokens', note: 'Un jeton Hugging Face donne accès à des modèles ouverts ; quota gratuit limité.' },
    { id: 'deepseek', label: 'DeepSeek · payant (très bon marché)', type: 'openai', url: 'https://api.deepseek.com', key: 'https://platform.deepseek.com/api_keys', note: 'Pas d\'offre gratuite garantie : l\'API se paie à l\'usage.' },
    { id: 'openai', label: 'OpenAI', type: 'openai', url: 'https://api.openai.com/v1', key: 'https://platform.openai.com/api-keys', note: 'Payant.' },
    { id: 'anthropic', label: 'Claude (Anthropic)', type: 'anthropic', url: 'https://api.anthropic.com', key: 'https://console.anthropic.com/settings/keys', note: 'Payant.' },
    { id: 'lmstudio', label: 'LM Studio (sur ton Mac)', type: 'openai', url: 'http://localhost:1234/v1', note: 'Lance le serveur local de LM Studio. Saisis n\'importe quelle clé d\'au moins 8 caractères, par exemple « lm-studio-local ».' },
  ];
  function applyPreset() {
    const pr = PRESETS.find((x) => x.id === $('#pv-preset').value) || PRESETS[0];
    $('#pv-type').value = pr.type; $('#pv-url').value = pr.url; if (pr.id !== 'custom') $('#pv-name').value = pr.label.split(' · ')[0].split(' (')[0];
    $('#pv-url').placeholder = pr.type === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1';
    const help = $('#pv-help'); help.replaceChildren(pr.note);
    if (pr.key) { help.append(' '); const a = mk('a', '', 'Obtenir une clé'); a.href = pr.key; a.target = '_blank'; a.rel = 'noopener noreferrer'; help.append(a); }
    help.append(mk('span', 'faint', ' Les offres gratuites changent : vérifie les limites sur le site du fournisseur.'));
  }
  const TYPE_LABEL = { openai: 'OpenAI / compatible', anthropic: 'Claude (Anthropic)' };
  async function refreshProviders() { try { const r = await api('/providers'); state.providers = r.providers; state.secureStorage = r.secureStorage; } catch { /* keep */ } }
  function renderProviders() {
    const ul = $('#pv-list'); ul.replaceChildren();
    $('#pv-secure').textContent = state.secureStorage ? 'La clé est chiffrée dans le coffre de clés du système et n\'est jamais renvoyée à l\'interface.' : 'Le coffre de clés du système n\'est pas disponible dans ce mode : renseigne le nom d\'une variable d\'environnement plutôt que la clé.';
    $('#pv-key').disabled = !state.secureStorage;
    if (!state.providers.length) ul.append(mk('li', 'none', 'Aucun fournisseur cloud pour le moment.'));
    for (const pv of state.providers) {
      const li = mk('li');
      const head = mk('div', 'pv-head'); head.append(mk('b', '', pv.name), mk('span', 'z', `${TYPE_LABEL[pv.type]} · ${pv.hasKey ? 'clé enregistrée' : 'clé manquante'}`));
      const row = mk('div', 'pv-row'); const inp = mk('input'); inp.value = pv.models.join(', '); inp.placeholder = 'Modèles séparés par des virgules'; inp.spellcheck = false;
      const act = async (fn) => { try { await fn(); await refreshProviders(); renderProviders(); renderControls(); } catch (e) { $('#pv-note').textContent = e.message; } };
      const save = mk('button', 'mini', 'Enregistrer'); save.type = 'button'; save.onclick = () => act(() => api('/providers/' + pv.id, { method: 'PUT', body: { models: inp.value } }));
      const ref = mk('button', 'mini', 'Charger la liste'); ref.type = 'button'; ref.onclick = () => act(() => api('/providers/' + pv.id + '/refresh', { method: 'POST' }));
      const del = mk('button', 'mini danger', 'Retirer'); del.type = 'button'; del.onclick = () => { if (confirm(`Retirer ${pv.name} et sa clé API de ce Mac ?`)) act(() => api('/providers/' + pv.id, { method: 'DELETE' })); };
      row.append(inp, save, ref, del);
      const prices = mk('div', 'pv-row pv-prices'); const pin = mk('input'); const pout = mk('input');
      for (const [i, ph, v] of [[pin, '$ par million de tokens en entrée', pv.priceIn], [pout, '$ par million de tokens en sortie', pv.priceOut]]) { i.type = 'number'; i.min = '0'; i.step = 'any'; i.placeholder = ph; i.value = v ?? ''; }
      const sp = mk('button', 'mini', 'Enregistrer les prix'); sp.type = 'button'; sp.onclick = () => act(() => api('/providers/' + pv.id, { method: 'PUT', body: { priceIn: pin.value, priceOut: pout.value } }));
      prices.append(pin, pout, sp); li.append(head, row, prices, mk('p', 'note', 'Prix facultatifs, saisis par toi : ils servent à estimer le coût. Sans prix, le coût reste « — ».')); ul.append(li);
    }
  }
  const presetExtras = () => { const pr = PRESETS.find((x) => x.id === $('#pv-preset').value) || {}; return { ...(pr.freeOnly ? { freeOnly: true } : {}), ...(pr.contextTokens ? { contextTokens: pr.contextTokens } : {}) }; };
  async function addProvider() {
    const note = $('#pv-note'); note.textContent = '';
    const b = $('#pv-add'); b.disabled = true;
    try {
      const r = await api('/providers', { method: 'POST', body: { name: $('#pv-name').value, type: $('#pv-type').value, baseUrl: $('#pv-url').value.trim() || undefined, ...presetExtras(), apiKey: $('#pv-key').value, keyEnv: $('#pv-env').value, models: $('#pv-models').value } });
      for (const id of ['#pv-name', '#pv-url', '#pv-key', '#pv-env', '#pv-models']) $(id).value = '';
      await refreshProviders(); renderProviders(); renderControls();
      note.textContent = r.warning || `${r.provider.name} ajouté (${r.provider.models.length} modèle${r.provider.models.length > 1 ? 's' : ''}).`;
    } catch (e) { note.textContent = e.message; }
    b.disabled = false;
  }

  /* ---------- projects ---------- */
  async function refreshProjects() { try { state.projects = await api('/projects'); } catch { /* keep */ } if (!state.projects.some((p) => p.id === state.projectId)) state.projectId = 'default'; }
  function openProjectMenu() {
    const items = state.projects.map((p) => ({ label: p.name, hint: p.path, checked: p.id === state.projectId, onPick: () => setProject(p.id) }));
    items.push({ sep: true }, { label: 'Ajouter un projet…', onPick: () => { $('#p-name').value = ''; $('#p-path').value = ''; $('#p-note').textContent = ''; $('#project-dialog').showModal(); $('#p-name').focus(); } });
    const cur = project(state.projectId);
    if (!cur.builtin) items.push({ label: 'Retirer « ' + cur.name + ' »', onPick: async () => { if (!confirm(`Retirer le projet « ${cur.name} » ? Ses sessions passent dans le projet par défaut ; les fichiers du dossier ne sont pas touchés.`)) return; await api('/projects/' + cur.id, { method: 'DELETE' }); await refreshProjects(); state.projectId = 'default'; renderControls(); saveUi(); } });
    openMenu($('#btn-project'), items);
  }
  async function saveProject() {
    try {
      const p = await api('/projects', { method: 'POST', body: { name: $('#p-name').value, path: $('#p-path').value } });
      await refreshProjects(); $('#project-dialog').close(); await setProject(p.id);
    } catch (e) { $('#p-note').textContent = e.message; }
  }

  /* ---------- refreshers ---------- */
  async function refreshModels() { try { state.models = await api('/models'); } catch { state.models = []; } renderControls(); showBanner(); }
  async function refreshSystem() { try { state.system = await api('/system'); } catch { /* keep */ } }
  async function refreshHealth() { try { state.health = await api('/health'); } catch { state.health = { ollama: false }; } await refreshSystem(); await refreshModels(); }

  /* ---------- attachments ---------- */
  async function addFiles(files) {
    for (const f of files) {
      if (f.type.startsWith('image/')) { toast(`${f.name} : les modèles de code installés ne lisent pas les images.`); continue; }
      if (f.size > 5 * 1024 * 1024) { toast(`${f.name} dépasse 5 Mo.`); continue; }
      const text = await f.text();
      if (text.slice(0, 8000).includes('\u0000')) { toast(`${f.name} n'est pas un fichier texte.`); continue; }
      state.attachments.push({ name: f.name, text, size: f.size });
    }
    renderChips();
  }

  /* ---------- wiring ---------- */
  document.querySelectorAll('[data-icon]').forEach((b) => b.prepend(icon(b.dataset.icon, b.classList.contains('icon') ? 16 : 17)));
  for (const sel of ['#btn-agent', '#btn-model', '#btn-effort', '#btn-project']) $(sel).append(icon('chev', 12, 'chev'));
  buildLogo(); setSending(false);

  $('#btn-newtab').onclick = () => openMenu($('#btn-newtab'), [
    { label: 'Nouvelle session', hint: 'discussion', keys: ['⌘', 'N'], onPick: () => newSession('chat') },
    { label: 'Nouvelle session Code', hint: 'agit sur un projet', keys: ['⌘', '⇧', 'N'], onPick: () => newSession('code') },
  ]);
  $('#btn-search').onclick = () => openHistory('all');
  $('#btn-history').onclick = () => openHistory('project');
  $('#btn-settings').onclick = openPrefs;
  $('#pf-close').onclick = () => $('#prefs').close();
  $('#pf-search').oninput = renderPrefs;
  $('#pf-models').onclick = () => { $('#prefs').close(); openSettings(); };
  $('#pf-reset').onclick = async () => { if (!confirm('Remettre toutes les préférences à leur valeur par défaut ?')) return; try { state.settings = await api('/settings', { method: 'PUT', body: { prefs: Object.fromEntries(schema.options.map((o) => [o.id, o.def])) } }); syncPrefs(); renderPrefs(); } catch (e) { $('#pf-note').textContent = e.message; } };
  $('#fv-close').onclick = () => $('#fileview').close();
  $('#tree-refresh').onclick = () => { loadTree(); const c = activeConv(); if (c) loadEdits(c.id).then(renderEditList); };
  $('#h-close').onclick = () => $('#history').close();
  $('#ctx').onclick = openUsage;
  $('#u-close').onclick = () => $('#usage').close();
  $('#u-range').onchange = loadUsage;
  $('#u-export').onclick = exportCsv;
  $('#u-l-save').onclick = saveLimits;
  $('#u-t-cost').onclick = () => { chartMode = 'cost'; renderChart(); };
  $('#u-t-tok').onclick = () => { chartMode = 'tokens'; renderChart(); };
  $('#h-search').oninput = loadHistory;
  $('#s-save').onclick = saveSettings;
  $('#pv-add').onclick = addProvider;
  for (const pr of PRESETS) { const o = mk('option', '', pr.label); o.value = pr.id; $('#pv-preset').append(o); }
  $('#pv-preset').onchange = applyPreset; applyPreset();
  $('#pv-type').onchange = () => { $('#pv-url').placeholder = $('#pv-type').value === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1'; };
  $('#p-save').onclick = saveProject;
  $('#s-pull-go').onclick = async () => { const n = $('#s-pull').value.trim(); if (!n) return; $('#s-pull-go').disabled = true; try { await pullModel(n, (t) => { $('#s-pull-status').textContent = t; }); await refreshModels(); renderSettingsModels(); } catch (e) { $('#s-pull-status').textContent = e.message; } $('#s-pull-go').disabled = false; };
  for (const id of ['#history', '#settings', '#project-dialog', '#usage', '#prefs', '#fileview']) $(id).addEventListener('mousedown', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
  for (const id of ['#settings', '#project-dialog']) $(id).addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'BUTTON') return;
    e.preventDefault(); if (e.target.id === 's-pull') $('#s-pull-go').click(); else if (id === '#project-dialog') saveProject();
  });

  $('#btn-plus').onclick = () => openMenu($('#btn-plus'), [
    { label: 'Images et fichiers', keys: ['⌘', 'U'], onPick: () => $('#file').click() },
    { sep: true },
    { label: 'Commandes', keys: ['/'], onPick: () => { const i = $('#input'); i.value = '/'; i.focus(); updateSlash(); } },
    { label: 'Contexte', keys: ['@'], hint: 'bientôt', disabled: true },
    { label: 'Commande shell', keys: ['!'], hint: 'bientôt', disabled: true },
  ]);
  $('#btn-agent').onclick = () => openMenu($('#btn-agent'), currentKind() === 'code' ? [
    { label: 'Demander', hint: 'avant chaque modification et chaque commande', checked: state.permission === 'ask', onPick: () => { state.permission = 'ask'; renderControls(); } },
    { label: 'Modifications automatiques', hint: 'les commandes demandent toujours', checked: state.permission === 'edits', onPick: () => { state.permission = 'edits'; renderControls(); } },
    { label: 'Lecture seule', hint: 'explorer sans rien changer', checked: state.permission === 'readonly', onPick: () => { state.permission = 'readonly'; renderControls(); } },
  ] : [
    { label: 'Build', hint: 'répond et écrit du code', checked: state.mode !== 'plan', onPick: () => setMode('build') },
    { label: 'Plan', hint: 'analyse, sans coder', checked: state.mode === 'plan', onPick: () => setMode('plan') },
    { sep: true }, { label: 'Pour agir sur un projet : nouvelle session Code', hint: '⌘⇧N', onPick: () => newSession('code') },
  ]);
  $('#btn-model').onclick = () => {
    const cur = currentModel(); const curProv = currentRef().providerId;
    const items = [{ header: 'Local · Ollama' }];
    if (state.models.length) for (const m of state.models) items.push({ label: m.name, hint: gb(m.size) + (isHeavy(m) ? ' · lourd pour ta RAM' : ''), checked: curProv === 'ollama' && m.name === cur, onPick: () => setModelRef('ollama', m.name) });
    else items.push({ label: state.health.ollama ? 'Aucun modèle installé' : 'Ollama n\'est pas lancé', disabled: true });
    for (const pv of state.providers) {
      items.push({ sep: true }, { header: pv.name + ' · cloud' });
      if (pv.models.length) for (const m of pv.models.slice(0, 60)) items.push({ label: m, checked: curProv === pv.id && m === cur, onPick: () => setModelRef(pv.id, m) });
      else items.push({ label: 'Aucun modèle : ajoute-en dans les réglages', disabled: true });
    }
    items.push({ sep: true }, { label: 'Fournisseurs et modèles…', onPick: openSettings });
    openMenu($('#btn-model'), items);
  };
  $('#btn-effort').onclick = () => openMenu($('#btn-effort'), Object.keys(EFFORT_LABEL).map((k) => ({ label: EFFORT_LABEL[k], hint: EFFORT_HINT[k], checked: state.effort === k, onPick: () => setEffort(k) })));
  $('#btn-project').onclick = openProjectMenu;
  $('#file').onchange = async (e) => { await addFiles([...e.target.files]); e.target.value = ''; };

  $('#input').addEventListener('input', () => { autosize(); updateSlash(); });
  $('#input').addEventListener('keydown', (e) => {
    if (!$('#slash').hidden) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); slashSel = (slashSel + (e.key === 'ArrowDown' ? 1 : -1) + slashItems.length) % slashItems.length; updateSlash(); return; }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); runSlash(slashSel); return; }
      if (e.key === 'Escape') { e.preventDefault(); hideSlash(); return; }
    }
    if (e.key === 'Enter' && !e.isComposing) { // send with Enter, or with ⌘+Enter when the preference says so
      const send_ = state.prefs.sendKey === 'mod' ? (e.metaKey || e.ctrlKey) : !e.shiftKey;
      if (send_) { e.preventDefault(); $('#composer').requestSubmit(); }
    }
  });
  $('#composer').addEventListener('submit', (e) => {
    e.preventDefault();
    if (state.streaming) return stop();
    const i = $('#input'); if (!i.value.trim()) return;
    const text = i.value; i.value = ''; autosize(); hideSlash(); send(text);
  });
  $('#thread').addEventListener('click', async (e) => {
    const t = e.target;
    if (t.classList.contains('act-retry')) { if (state.streaming) return busyToast(); send('', { retry: true }); return; }
    if (t.classList.contains('act-copy')) { await copyText(t.dataset.text); t.textContent = 'Copié'; setTimeout(() => { t.textContent = 'Copier'; }, 1200); return; }
    if (!t.classList.contains('copy')) return;
    await copyText(t.closest('.code').querySelector('code').textContent);
    t.textContent = 'Copié'; setTimeout(() => { t.textContent = 'Copier'; }, 1200);
  });
  window.addEventListener('keydown', (e) => {
    const mod = e.metaKey || e.ctrlKey; const k = e.key.toLowerCase();
    if (mod && (k === 'n' || k === 't')) { e.preventDefault(); newSession(e.shiftKey ? 'code' : 'chat'); }
    else if (mod && k === 'w') { e.preventDefault(); const t = activeTab(); if (t) closeTab(t.key); }
    else if (mod && k === 'k') { e.preventDefault(); openHistory('all'); }
    else if (mod && k === ',') { e.preventDefault(); openPrefs(); }
    else if (mod && k === 'u') { e.preventDefault(); $('#file').click(); }
    else if (e.key === 'Escape') { if (menuEl) closeMenu(); else if (state.streaming && !document.querySelector('dialog[open]')) stop(); }
  });
  window.addEventListener('resize', () => { closeMenu(); hideSlash(); });

  (async function init() {
    try { state.settings = await api('/settings'); syncPrefs(); } catch { /* banner explains */ }
    await refreshProjects(); await refreshProviders();
    let ui = {}; try { ui = await api('/ui-state'); } catch { /* fresh start */ }
    const P = state.prefs;
    state.mode = ui.mode === 'plan' ? 'plan' : 'build';
    if (['build', 'plan'].includes(P.startMode)) state.mode = P.startMode; // "mode at start-up" preference (Code is a tab, not a mode)
    if (EFFORT_LABEL[ui.effort]) state.effort = ui.effort;
    if (state.projects.some((p) => p.id === ui.projectId)) state.projectId = ui.projectId;
    if (P.restoreTabs !== false) for (const id of ui.tabs || []) { const c = await api('/conversations/' + id).catch(() => null); if (c) { addTab(c); loadEdits(id); } }
    if (P.startMode === 'code') { const empty = state.tabs.find((t) => !t.conv && t.kind === 'code'); if (!empty) addTab(null, 'code'); }
    const wanted = state.tabs.find((t) => t.conv && t.conv.id === ui.active);
    if (!state.tabs.length) addTab(null); else if (P.startMode !== 'code') state.active = (wanted || state.tabs[state.tabs.length - 1]).key;
    const c = activeConv(); if (c && c.projectId) state.projectId = c.projectId;
    renderAll(); await refreshHealth(); renderAll(); $('#input').focus(); warmup();
  })();
})();
