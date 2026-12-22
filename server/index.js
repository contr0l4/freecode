'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { Settings } = require('./config');
const { Store } = require('./store');
const { trimHistory, estimateTokens, replyReserve, advanceStart } = require('./context');
const { ThinkSplitter } = require('./thinking');
const prefsMod = require('./prefs');
const { Ledger, periodStart, summarize, toCsv, range } = require('./usage');
const ollama = require('./ollama');
const { Projects } = require('./projects');
const { Providers } = require('./providers');
const { parseToolCall, executeTool, Edits, Approvals, resolveInside, IGNORED_DIRS, SENSITIVE, isBinary } = require('./agent');
const remote = require('./remote');
const { composeSystem, expandMessage, cleanAttachments, identityLine, MODES, EFFORTS } = require('./prompt');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
const MODEL_RE = /^[\w.\-:/@+]+$/;
const MAX_BODY = 8 * 1024 * 1024;

function createServer({ dataDir, publicDir = path.join(__dirname, '..', 'public'), defaultProjectPath = path.join(os.homedir(), 'Documents', 'Projet par défaut', ), secretBox = null }) {
  const settings = new Settings(path.join(dataDir, 'settings.json'));
  const store = new Store(path.join(dataDir, 'conversations'));
  const projects = new Projects(path.join(dataDir, 'projects.json'), defaultProjectPath);
  const providers = new Providers(path.join(dataDir, 'providers.json'), secretBox);
  const edits = new Edits(path.join(dataDir, 'edits'));
  const approvals = new Approvals();
  const ledger = new Ledger(path.join(dataDir, 'usage.jsonl'));
  // First start with the usage ledger: import the real token counts already stored in earlier conversations (v0.1 and v0.2 kept them).
  if (!fs.existsSync(path.join(dataDir, 'usage.jsonl'))) {
    for (const c of store.all()) for (const m of c.messages) {
      if (m.role !== 'assistant' || !m.stats) continue;
      const pv = c.providerId && c.providerId !== 'ollama' ? providers.get(c.providerId) : null;
      const cacheRead = m.stats.cacheRead || 0; const cacheWrite = m.stats.cacheWrite || 0;
      const e = { ts: m.ts, providerId: c.providerId || 'ollama', provider: m.provider || 'Ollama', model: m.model, convId: c.id, input: Math.max(0, (m.stats.promptTokens || 0) - cacheRead - cacheWrite), cacheRead, cacheWrite, output: m.stats.replyTokens || 0, estimated: !!m.stats.estimated, seconds: m.stats.totalSeconds || null };
      e.cost = c.providerId && c.providerId !== 'ollama' ? costOf(pv, e) : 0;
      ledger.record(e);
    }
  }
  const uiFile = path.join(dataDir, 'ui-state.json');
  const busy = new Set(); // conversation ids with a reply in progress
  let server;

  const json = (res, code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  };
  const readJson = (req) => new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { reject(new Error('Request too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new Error('Invalid JSON')); } });
    req.on('error', reject);
  });
  const sse = (res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    return (event, data) => { if (!res.writableEnded && !res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
  };
  const base = () => settings.get().ollamaUrl;

  // Only this app's own page may talk to the API (blocks DNS rebinding and cross-site requests).
  function originOk(req) {
    const port = server.address().port;
    const host = String(req.headers.host || '').toLowerCase();
    if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return false;
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin && req.headers.origin !== `http://${host}`) return false;
    return true;
  }

  function serveStatic(req, res, pathname) {
    let rel;
    try { rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, ''); } catch { res.writeHead(400); return res.end('Bad request'); }
    const file = path.resolve(publicDir, rel);
    if (file !== publicDir && !file.startsWith(publicDir + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  }

  const fmtN = (n) => Math.round(n).toLocaleString('fr-FR');
  function budgetFor(s, local) {
    const t = s.tokenLimit;
    if (!t || t.period === 'none' || !(t.tokens > 0)) return null;
    if (local && !t.includeLocal) return null; // local models are not limited unless the user asked for it
    const used = ledger.sumTokens(periodStart(t.period), t.includeLocal);
    return { limit: t.tokens, used, remaining: t.tokens - used, period: t.period, includeLocal: t.includeLocal };
  }
  function costOf(provider, e) {
    if (!provider) return 0; // local model: no money spent
    if (provider.priceIn == null && provider.priceOut == null) return null; // prices not entered: unknown, never invented
    return ((e.input + e.cacheRead + e.cacheWrite) * (provider.priceIn || 0) + e.output * (provider.priceOut || 0)) / 1e6;
  }
  // Decides, before a model call, whether the token budget allows it and how long the reply may be.
  function checkBudget(s, provider, trimmed) {
    const bs = budgetFor(s, !provider);
    let maxTokens = s.numPredict;
    if (!bs) return { bs, maxTokens };
    if (bs.remaining <= trimmed.estimatedTokens) {
      return { bs, maxTokens, error: `Limite de tokens atteinte : ${fmtN(bs.used)} utilisés sur ${fmtN(bs.limit)} ${bs.period === 'day' ? 'aujourd\'hui' : 'ce mois-ci'}. Modifie ou retire la limite dans « Tokens ».` };
    }
    const cap = bs.remaining - trimmed.estimatedTokens; // the reply may not exceed what is left of the budget
    const ceiling = maxTokens > 0 ? maxTokens : (provider ? provider.maxTokens : Infinity);
    if (cap < ceiling) maxTokens = Math.max(1, cap);
    return { bs, maxTokens };
  }

  async function chat(req, res, id) {
    const conv = store.get(id);
    if (!conv) return json(res, 404, { error: 'Conversation not found' });
    if (busy.has(id)) return json(res, 409, { error: 'A reply is already being generated in this conversation' });
    let body;
    try { body = await readJson(req); } catch (e) { return json(res, 400, { error: e.message }); }
    let content = String(body.content || '').trim();
    let attachments = cleanAttachments(body.attachments);
    if (body.retry) { // regenerate: drop everything after the last real user message and ask again
      while (conv.messages.length && !(conv.messages[conv.messages.length - 1].role === 'user' && !conv.messages[conv.messages.length - 1].tool)) conv.messages.pop();
      const last = conv.messages.pop();
      if (!last) return json(res, 400, { error: 'Rien à régénérer' });
      content = last.content; attachments = last.attachments || [];
    }
    if (!content) return json(res, 400, { error: 'Message is empty' });
    const s = settings.get(); const pf = s.prefs;
    const providerId = String(body.providerId || conv.providerId || 'ollama');
    const provider = providerId === 'ollama' ? null : providers.get(providerId);
    if (providerId !== 'ollama' && !provider) return json(res, 400, { error: 'Fournisseur inconnu' });
    const key = provider ? providers.key(provider) : null;
    if (provider && !key) return json(res, 400, { error: `Aucune clé API utilisable pour ${provider.name}. Ajoute-la dans les réglages.` });
    const model = String(body.model || conv.model || s.defaultModel);
    if (!MODEL_RE.test(model)) return json(res, 400, { error: 'Invalid model name' });

    const mode = conv.kind === 'code' ? 'code' : (Object.hasOwn(MODES, body.mode) ? body.mode : 'build');
    const effort = Object.hasOwn(EFFORTS, body.effort) ? body.effort : 'default';
    const perm = ['ask', 'edits', 'readonly'].includes(body.permission) ? body.permission : 'ask'; // like Claude Code: ask / accept edits / read-only
    const agentMode = mode === 'code';
    let project = null; let realRoot = null;
    if (agentMode) {
      project = projects.get(conv.projectId) || projects.get('default');
      try { realRoot = fs.realpathSync(project.path); if (!fs.statSync(realRoot).isDirectory()) throw new Error('not a folder'); }
      catch { return json(res, 400, { kind: 'no_folder', projectId: project.id, error: `Le dossier du projet « ${project.name} » n'existe pas : ${project.path}` }); }
    }
    const allowWrites = pf.allowWrites && perm !== 'readonly';
    const allowCommands = pf.allowCommands && perm !== 'readonly';
    const autoEdits = allowWrites && (pf.autoEdits || perm === 'edits' || body.autoApproveEdits === true);

    // Thinking: native when the model supports it, otherwise the model is asked to think out loud (shown live as "Réflexion").
    const nativeThinking = !provider && (await ollama.capabilities(base(), model)).includes('thinking');
    const thinkParam = !nativeThinking ? undefined : (/^gpt-oss/.test(model) ? { low: 'low', default: 'medium', high: 'medium', max: 'high' }[effort] : (effort === 'high' || effort === 'max'));
    const userMsg = { role: 'user', content, attachments, ts: Date.now() };
    const system = composeSystem(s.systemPrompt, mode, effort, pf, { nativeThinking, identity: identityLine(model, provider ? provider.name : null) })
      + (agentMode ? `\n\nProject: ${project.name}${allowWrites ? '' : '\nFile changes are disabled: read-only.'}${allowCommands ? '' : '\nCommands are disabled.'}` : '');
    const ctxTokens = provider ? provider.contextTokens : s.numCtx;
    const estimate = (m) => estimateTokens(expandMessage(m));
    const sysTokens = estimateTokens(system);
    // The window start is remembered in the conversation and moves in big steps, so Ollama keeps reusing its cache between turns.
    const build = (all) => {
      conv.ctxStart = advanceStart(all, conv.ctxStart, Math.max(256, ctxTokens - replyReserve(ctxTokens, s.numPredict)) - sysTokens, pf.maxHistory, estimate);
      const t = trimHistory([{ role: 'system', content: system }, ...all.slice(conv.ctxStart).filter((m) => m.content).map((m) => ({ role: m.role, content: expandMessage(m) }))], ctxTokens, s.numPredict);
      t.dropped += conv.ctxStart; return t;
    };

    // Work out what will be sent, then check the token budget BEFORE anything is saved or sent.
    let trimmed = build([...conv.messages, userMsg]);
    let budget = checkBudget(s, provider, trimmed);
    if (budget.error) return json(res, 429, { kind: 'budget', error: budget.error });

    conv.model = model; conv.providerId = providerId;
    conv.messages.push(userMsg);
    if (conv.title === 'Session') conv.title = pf.titleMode === 'date' ? new Date().toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : content.replace(/\s+/g, ' ').slice(0, 48);
    store.save(conv);

    busy.add(id);
    const send = sse(res);
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    const ignoreDirs = new Set(String(pf.ignoreDirs || '').split(',').map((x) => x.trim()).filter(Boolean));
    let runAutoEdits = autoEdits;
    const toolCtx = {
      root: realRoot, realRoot, convId: id, send, signal: ac.signal, approvals, edits, ignoreDirs, allowWrites, allowCommands,
      get autoEdits() { return runAutoEdits; }, setAutoEdits: () => { if (allowWrites) runAutoEdits = true; },
      maxChars: pf.toolMaxChars || Math.max(2000, Math.min(60000, Math.floor(ctxTokens * 3.5 * 0.25))),
      commandTimeoutMs: pf.cmdTimeout * 1000,
    };
    const stopSeqs = prefsMod.lines(pf.stop);
    const ollamaOptions = (maxTok) => ({
      temperature: s.temperature, num_ctx: s.numCtx, num_predict: maxTok,
      ...(pf.topP != null ? { top_p: pf.topP } : {}), ...(pf.topK != null ? { top_k: pf.topK } : {}),
      ...(pf.repeatPenalty != null ? { repeat_penalty: pf.repeatPenalty } : {}), ...(pf.seed != null ? { seed: pf.seed } : {}),
      ...(pf.numThread != null ? { num_thread: pf.numThread } : {}), ...(stopSeqs.length ? { stop: stopSeqs } : {}),
    });
    send('meta', { model, provider: provider ? provider.name : null, title: conv.title, dropped: trimmed.dropped, estimatedTokens: trimmed.estimatedTokens, thinking: effort === 'high' || effort === 'max', budget: budget.bs ? { used: budget.bs.used, limit: budget.bs.limit, period: budget.bs.period } : null });

    async function modelStep(msgs, maxTokens) {
      let text = ''; let thinking = ''; let stats = null; let error = null; let aborted = false; let tool = null; let tStart = 0; let tEnd = 0;
      const split = new ThinkSplitter();
      const onThink = (t) => { if (!t) return; if (!tStart) tStart = Date.now(); thinking += t; send('thinking', { t }); };
      const onAnswer = (t) => {
        if (!t) return false;
        if (tStart && !tEnd) tEnd = Date.now();
        text += t; send('token', { t });
        if (agentMode) { const call = parseToolCall(text); if (call && !call.incomplete) { tool = call; return true; } } // stop generating once the tool call is complete
        return false;
      };
      try {
        const stream = provider
          ? remote.chatStream(provider, key, { model, messages: msgs, options: { temperature: s.temperature, maxTokens, topP: pf.topP, seed: pf.seed, stop: stopSeqs }, signal: ac.signal })
          : ollama.chatStream(base(), { model, messages: msgs, options: ollamaOptions(maxTokens), keepAlive: s.keepAlive, think: thinkParam }, ac.signal);
        outer: for await (const c of stream) {
          if (c.thinking) onThink(c.thinking);
          if (c.content) for (const part of split.push(c.content)) { if (part.kind === 'thinking') onThink(part.text); else if (onAnswer(part.text)) break outer; }
          if (c.done) stats = c.stats;
        }
        if (!tool) for (const part of split.flush()) { if (part.kind === 'thinking') onThink(part.text); else onAnswer(part.text); }
      } catch (e) {
        if (ac.signal.aborted) aborted = true; else error = { message: e.message, kind: e.kind || 'unknown' };
      }
      const thinkSeconds = tStart ? Math.round(((tEnd || Date.now()) - tStart) / 100) / 10 : 0;
      return { text, thinking: thinking.trim(), thinkSeconds, stats, error, aborted, tool };
    }
    function recordUsage(stats, text, est) { // recorded even when the reply was stopped early; estimates are flagged
      if (!pf.usageTracking || (!stats && !text)) return;
      const cacheRead = (stats && stats.cacheRead) || 0; const cacheWrite = (stats && stats.cacheWrite) || 0;
      const totalIn = stats ? stats.promptTokens : est;
      const entry = { ts: Date.now(), providerId, provider: provider ? provider.name : 'Ollama', model, convId: id, input: Math.max(0, totalIn - cacheRead - cacheWrite), cacheRead, cacheWrite, output: stats ? stats.replyTokens : estimateTokens(text), estimated: !stats || !!stats.estimated, seconds: stats ? stats.totalSeconds : null };
      entry.cost = costOf(provider, entry);
      try { ledger.record(entry); } catch (e) { console.error('usage ledger write failed', e.message); }
    }

    let lastStats = null; let lastPartial = false;
    try {
      const maxSteps = agentMode ? pf.maxSteps : 1;
      for (let step = 0; step < maxSteps; step++) {
        if (step > 0) { // later steps: rebuild the context (it now holds tool results) and re-check the budget
          trimmed = build(conv.messages); budget = checkBudget(s, provider, trimmed);
          if (budget.error) { send('error', { kind: 'budget', message: budget.error }); break; }
          send('step', { n: step });
        }
        const out = await modelStep(trimmed.messages, budget.maxTokens);
        lastStats = out.stats; lastPartial = out.aborted || !!out.error;
        let call = out.tool;
        let text = out.text;
        if (call) text = text.slice(0, call.end);
        else if (agentMode && !out.error && !out.aborted) { const c = parseToolCall(text); if (c && c.incomplete) call = c; }
        const msg = (text || out.thinking) ? { role: 'assistant', content: text, ...(out.thinking ? { thinking: out.thinking, thinkSeconds: out.thinkSeconds } : {}), ts: Date.now(), model, provider: provider ? provider.name : null, stats: out.stats, partial: lastPartial } : null;
        recordUsage(out.stats, out.text + out.thinking, trimmed.estimatedTokens);
        if (out.error) send('error', out.error);
        if (!call || out.error || out.aborted) { if (msg) conv.messages.push(msg); store.save(conv); break; }

        let r;
        if (call.incomplete) r = { status: 'error', forModel: `[${call.name}] Erreur : la balise <${call.name}> n'a pas été fermée. Réécris l'appel complet.`, preview: 'Balise non fermée', summary: 'erreur' };
        else { send('tool', { phase: 'start', name: call.name, args: call.attrs }); r = await executeTool(call, toolCtx); }
        const info = { name: call.name, args: { ...call.attrs, ...(call.name === 'run_command' ? { command: (call.body || '').trim() } : {}) }, status: r.status, summary: r.summary, result: r.preview, editId: r.editId || null, diff: r.diff || null };
        if (msg) { msg.tool = info; conv.messages.push(msg); }
        conv.messages.push({ role: 'user', tool: true, content: r.forModel, ts: Date.now() });
        store.save(conv);
        send('tool', { phase: 'end', ...info });
        if (ac.signal.aborted) break;
        if (step === maxSteps - 1) send('note', { message: `Arrêt après ${maxSteps} étapes. Écris « continue » pour poursuivre.` });
      }
    } catch (e) {
      console.error('chat failed', e);
      send('error', { message: e.message, kind: 'internal' });
    } finally {
      busy.delete(id);
      try { store.save(conv); } catch { /* disk full or similar: nothing more to do */ }
      send('done', { stats: lastStats, partial: lastPartial });
      if (!res.writableEnded) res.end();
    }
  }

  async function pullModel(req, res) {
    let body;
    try { body = await readJson(req); } catch (e) { return json(res, 400, { error: e.message }); }
    const name = String(body.name || '').trim();
    if (!MODEL_RE.test(name)) return json(res, 400, { error: 'Invalid model name' });
    const send = sse(res);
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    try {
      for await (const p of ollama.pull(base(), name, ac.signal)) send('progress', p);
      send('done', {});
    } catch (e) { if (!ac.signal.aborted) send('error', { message: e.message, kind: e.kind || 'unknown' }); }
    if (!res.writableEnded) res.end();
  }

  async function api(req, res, url) {
    const p = url.pathname; const m = req.method;
    const seg = p.split('/').filter(Boolean); // ['api', ...]
    try {
      if (p === '/api/health' && m === 'GET') {
        try { return json(res, 200, { ok: true, ollama: true, ollamaVersion: await ollama.version(base()) }); }
        catch { return json(res, 200, { ok: true, ollama: false, ollamaVersion: null }); }
      }
      if (p === '/api/models' && m === 'GET') {
        const models = await ollama.listModels(base());
        return json(res, 200, models.map((x) => ({ name: x.name, size: x.size, parameters: x.details && x.details.parameter_size, quantization: x.details && x.details.quantization_level })));
      }
      if (p === '/api/models/pull' && m === 'POST') return await pullModel(req, res);
      if (seg[1] === 'models' && seg.length === 3 && m === 'DELETE') {
        const name = decodeURIComponent(seg[2]);
        if (!MODEL_RE.test(name)) return json(res, 400, { error: 'Invalid model name' });
        await ollama.removeModel(base(), name);
        return json(res, 200, { ok: true });
      }
      if (p === '/api/system' && m === 'GET') {
        let loaded = [];
        try { loaded = (await ollama.running(base())).map((x) => ({ name: x.name, size: x.size, sizeVram: x.size_vram })); } catch { /* ollama down */ }
        const cpus = os.cpus();
        return json(res, 200, { platform: process.platform, arch: process.arch, cpu: cpus[0] ? cpus[0].model : 'unknown', cores: cpus.length, totalMemory: os.totalmem(), loaded });
      }
      if (p === '/api/ollama/start' && m === 'POST') {
        if (process.platform !== 'darwin') return json(res, 501, { error: 'Starting Ollama from here is only supported on macOS' });
        spawn('open', ['-a', 'Ollama'], { detached: true, stdio: 'ignore' }).unref();
        return json(res, 200, { ok: true });
      }
      if (p === '/api/settings') {
        if (m === 'GET') return json(res, 200, settings.get());
        if (m === 'PUT') return json(res, 200, settings.update(await readJson(req)));
      }
      if (seg[1] === 'approvals' && seg.length === 3 && m === 'POST') {
        const b = await readJson(req);
        return json(res, approvals.answer(seg[2], b.allow === true, { autoEdits: b.autoEdits === true }) ? 200 : 404, { ok: true });
      }
      if (p === '/api/edits' && m === 'GET') return json(res, 200, Store.validId(url.searchParams.get('conv')) ? edits.list(url.searchParams.get('conv')) : []);
      if (seg[1] === 'edits' && seg.length === 4 && seg[3] === 'undo' && m === 'POST') {
        try { return json(res, 200, edits.undo(seg[2])); } catch (e) { return json(res, 400, { error: e.message }); }
      }
      if (p === '/api/warmup' && m === 'POST') { // load the local model into memory now, so the first question does not wait for it
        const b = await readJson(req);
        const st = settings.get();
        if (MODEL_RE.test(String(b.model || ''))) ollama.warm(base(), b.model, st.keepAlive, { num_ctx: st.numCtx, ...(st.prefs.numThread != null ? { num_thread: st.prefs.numThread } : {}) }).catch(() => {});
        return json(res, 202, { ok: true });
      }
      if (seg[1] === 'projects' && seg.length === 4 && seg[3] === 'create-folder' && m === 'POST') {
        const pr = projects.get(seg[2]);
        if (!pr || !pr.builtin) return json(res, 400, { error: 'Seul le dossier du projet par défaut peut être créé ici.' });
        fs.mkdirSync(pr.path, { recursive: true });
        return json(res, 200, { ok: true, path: pr.path });
      }
      if (seg[1] === 'conversations' && seg.length === 4 && seg[3] === 'export' && m === 'GET') {
        const c = Store.validId(seg[2]) ? store.get(seg[2]) : null;
        if (!c) return json(res, 404, { error: 'Conversation not found' });
        const lines = [`# ${c.title}`, '', `Modèle : ${c.model || '—'}`, ''];
        for (const x of c.messages) {
          if (x.role === 'user' && x.tool) continue; // tool results are shown on the assistant message that asked for them
          lines.push(x.role === 'user' ? '## Toi' : `## freecode${x.model ? ' (' + x.model + ')' : ''}`, '', x.content, '');
          if (x.role === 'assistant' && x.tool) lines.push(`> Outil : ${x.tool.name} ${JSON.stringify(x.tool.args)} — ${x.tool.summary}`, '');
          if (x.role === 'assistant' && x.stats && settings.get().prefs.exportStats) lines.push(`_${x.stats.replyTokens} tokens · ${x.stats.tokensPerSecond || '?'} tok/s_`, '');
        }
        res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': 'attachment; filename="freecode-session.md"', 'Cache-Control': 'no-store' });
        return res.end(lines.join('\n'));
      }
      if (p === '/api/prefs-schema' && m === 'GET') return json(res, 200, prefsMod.schema());
      if ((p === '/api/tree' || p === '/api/file') && m === 'GET') {
        const pr = projects.get(url.searchParams.get('project')); if (!pr) return json(res, 404, { error: 'Projet introuvable' });
        let root; try { root = fs.realpathSync(pr.path); } catch { return json(res, 404, { kind: 'no_folder', error: `Le dossier « ${pr.path} » n'existe pas.` }); }
        let r; try { r = resolveInside(root, url.searchParams.get('path') || '.'); } catch (e) { return json(res, 400, { error: e.message }); }
        if (!fs.existsSync(r.abs)) return json(res, 404, { error: 'Introuvable' });
        if (p === '/api/tree') {
          if (!fs.statSync(r.abs).isDirectory()) return json(res, 400, { error: 'Ce n\'est pas un dossier' });
          const extra = new Set(String(settings.get().prefs.ignoreDirs || '').split(',').map((x) => x.trim()).filter(Boolean));
          const entries = fs.readdirSync(r.abs, { withFileTypes: true }).filter((e) => !IGNORED_DIRS.has(e.name) && !extra.has(e.name))
            .sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name)).slice(0, 500).map((e) => ({ name: e.name, dir: e.isDirectory() }));
          return json(res, 200, { path: r.rel, entries });
        }
        if (!fs.statSync(r.abs).isFile()) return json(res, 400, { error: 'Ce n\'est pas un fichier' });
        if (SENSITIVE.test(r.rel) || SENSITIVE.test(r.real)) return json(res, 403, { error: 'Fichier de secrets : non affiché.' });
        const buf = fs.readFileSync(r.abs); if (isBinary(buf)) return json(res, 415, { error: 'Fichier binaire : non affiché.' });
        const truncated = buf.length > 200 * 1024;
        return json(res, 200, { path: r.rel, content: buf.subarray(0, 200 * 1024).toString('utf8'), truncated, size: buf.length });
      }
      if (p === '/api/usage' && m === 'GET') {
        const days = Math.min(365, Math.max(1, Math.round(Number(url.searchParams.get('days'))) || 30));
        const s = settings.get(); const t = s.tokenLimit;
        const limit = t && t.period !== 'none' && t.tokens > 0 ? { period: t.period, tokens: t.tokens, includeLocal: t.includeLocal, used: ledger.sumTokens(periodStart(t.period), t.includeLocal) } : null;
        return json(res, 200, { ...summarize(ledger.all(), days), limit, replyCap: s.numPredict });
      }
      if (p === '/api/usage.csv' && m === 'GET') {
        const days = Math.min(365, Math.max(1, Math.round(Number(url.searchParams.get('days'))) || 30));
        const from = range(days, Date.now()).from;
        res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="freecode-usage.csv"', 'Cache-Control': 'no-store' });
        return res.end(toCsv(ledger.all().filter((e) => e.ts >= from)));
      }
      if (p === '/api/context' && m === 'GET') {
        const q = url.searchParams; const s = settings.get();
        const conv = Store.validId(q.get('conv')) ? store.get(q.get('conv')) : null;
        const pid = q.get('providerId') || (conv && conv.providerId) || 'ollama';
        const pv = pid === 'ollama' ? null : providers.get(pid);
        const mode = Object.hasOwn(MODES, q.get('mode')) ? q.get('mode') : 'build';
        const effort = Object.hasOwn(EFFORTS, q.get('effort')) ? q.get('effort') : 'default';
        const msgs = conv ? conv.messages : [];
        const t = trimHistory([{ role: 'system', content: composeSystem(s.systemPrompt, mode, effort) }, ...msgs.map((x) => ({ role: x.role, content: expandMessage(x) }))], pv ? pv.contextTokens : s.numCtx, s.numPredict);
        const last = [...msgs].reverse().find((x) => x.stats);
        return json(res, 200, { window: pv ? pv.contextTokens : s.numCtx, local: !pv, reserve: t.reserve, budget: t.budget, systemTokens: t.systemTokens, historyTokens: Math.max(0, t.estimatedTokens - t.systemTokens), keptMessages: t.messages.length - 1, totalMessages: msgs.length, droppedMessages: t.dropped, lastPrompt: last ? last.stats.promptTokens : null, estimated: true });
      }
      if (p === '/api/providers') {
        if (m === 'GET') return json(res, 200, { secureStorage: !!secretBox, providers: providers.list() });
        if (m === 'POST') {
          const b = await readJson(req);
          let created;
          try { created = providers.add(b); } catch (e) { return json(res, 400, { error: e.message }); }
          let warning = null;
          if (!created.models.length) {
            try { created.models = (await remote.listModels(created, providers.key(created))).slice(0, 300); providers.save(); }
            catch (e) { warning = `Fournisseur ajouté, mais la liste des modèles n'a pas pu être chargée (${e.message}). Saisis les modèles à la main.`; }
          }
          return json(res, 201, { provider: providers.view(created), warning });
        }
      }
      if (seg[1] === 'providers' && seg.length >= 3) {
        const pv = providers.get(seg[2]);
        if (!pv) return json(res, 404, { error: 'Fournisseur introuvable' });
        if (seg.length === 3 && m === 'DELETE') { providers.remove(pv.id); return json(res, 200, { ok: true }); }
        if (seg.length === 3 && m === 'PUT') {
          try { providers.update(pv.id, await readJson(req)); } catch (e) { return json(res, 400, { error: e.message }); }
          return json(res, 200, providers.view(providers.get(pv.id)));
        }
        if (seg.length === 4 && seg[3] === 'refresh' && m === 'POST') {
          const k = providers.key(pv);
          if (!k) return json(res, 400, { error: 'Aucune clé API utilisable' });
          try { pv.models = (await remote.listModels(pv, k)).slice(0, 300); providers.save(); } catch (e) { return json(res, e.kind === 'unreachable' ? 502 : 400, { error: e.message }); }
          return json(res, 200, providers.view(pv));
        }
      }
      if (p === '/api/projects') {
        if (m === 'GET') return json(res, 200, projects.list());
        if (m === 'POST') {
          const b = await readJson(req);
          try { return json(res, 201, projects.add(b.name, b.path)); } catch (e) { return json(res, 400, { error: e.message }); }
        }
      }
      if (seg[1] === 'projects' && seg.length === 3 && m === 'DELETE') {
        if (seg[2] === 'default') return json(res, 400, { error: 'Le projet par défaut ne peut pas être retiré' });
        if (!projects.remove(seg[2])) return json(res, 404, { error: 'Projet introuvable' });
        for (const c of store.all()) if (c.projectId === seg[2]) { c.projectId = 'default'; store.save(c); }
        return json(res, 200, { ok: true });
      }
      if (p === '/api/ui-state') {
        if (m === 'GET') { try { return json(res, 200, JSON.parse(fs.readFileSync(uiFile, 'utf8'))); } catch { return json(res, 200, {}); } }
        if (m === 'PUT') {
          const b = await readJson(req);
          const clean = {
            tabs: Array.isArray(b.tabs) ? b.tabs.filter((x) => Store.validId(x)).slice(0, 30) : [],
            active: Store.validId(b.active) ? b.active : null,
            mode: Object.hasOwn(MODES, b.mode) ? b.mode : 'build',
            effort: Object.hasOwn(EFFORTS, b.effort) ? b.effort : 'default',
            projectId: projects.get(b.projectId) ? b.projectId : 'default',
          };
          require('./config').atomicWrite(uiFile, JSON.stringify(clean));
          return json(res, 200, clean);
        }
      }
      if (p === '/api/conversations') {
        if (m === 'GET') return json(res, 200, store.list(url.searchParams.get('q'), url.searchParams.get('project')));
        if (m === 'POST') { const b = await readJson(req); return json(res, 201, store.create(b.model || settings.get().defaultModel, projects.get(b.projectId) ? b.projectId : 'default', b.kind)); }
      }
      if (seg[1] === 'conversations' && seg.length >= 3) {
        const id = seg[2];
        if (!Store.validId(id)) return json(res, 400, { error: 'Invalid conversation id' });
        if (seg.length === 4 && seg[3] === 'chat' && m === 'POST') return await chat(req, res, id);
        if (seg.length === 3) {
          if (m === 'GET') { const c = store.get(id); return c ? json(res, 200, c) : json(res, 404, { error: 'Conversation not found' }); }
          if (m === 'DELETE') return json(res, store.delete(id) ? 200 : 404, { ok: true });
          if (m === 'PATCH') {
            const c = store.get(id); if (!c) return json(res, 404, { error: 'Conversation not found' });
            const b = await readJson(req);
            if (typeof b.title === 'string' && b.title.trim()) c.title = b.title.trim().slice(0, 120);
            if (typeof b.model === 'string' && MODEL_RE.test(b.model)) c.model = b.model;
            if (projects.get(b.projectId)) c.projectId = b.projectId;
            if (b.providerId === 'ollama' || providers.get(b.providerId)) c.providerId = b.providerId;
            return json(res, 200, store.save(c));
          }
        }
      }
      return json(res, 404, { error: 'Unknown endpoint' });
    } catch (e) {
      return json(res, e.kind === 'unreachable' ? 502 : 500, { error: e.message, kind: e.kind });
    }
  }

  server = http.createServer((req, res) => {
    try {
      if (!originOk(req)) { res.writeHead(403); return res.end('Forbidden'); }
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) {
        return api(req, res, url).catch((e) => { console.error(e); if (!res.headersSent) json(res, 500, { error: 'Erreur interne' }); else if (!res.writableEnded) res.end(); });
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
      return serveStatic(req, res, url.pathname);
    } catch (e) { // a malformed URL must never take the server down
      console.error(e); if (!res.headersSent) res.writeHead(400); res.end();
    }
  });
  server.unloadModels = async () => { try { for (const m of await ollama.running(base())) await ollama.warm(base(), m.name, 0); } catch { /* Ollama not running */ } };
  server.shouldUnload = () => !!settings.get().prefs.unloadOnQuit;
  const days = settings.get().prefs.autoDeleteDays;
  if (days > 0) { // clean-up of old sessions, only when the user asked for it
    const cutoff = Date.now() - days * 86400000; let n = 0;
    for (const c of store.all()) if (c.updatedAt < cutoff && store.delete(c.id)) n++;
    if (n) console.log(`freecode: ${n} session(s) inactive depuis plus de ${days} jours supprimée(s)`);
  }
  server.settings = settings;
  server.store = store;
  return server;
}

module.exports = { createServer };

if (require.main === module) {
  const dataDir = process.env.FREECODE_DATA || path.join(os.homedir(), '.freecode');
  const srv = createServer({ dataDir });
  srv.listen(Number(process.env.PORT) || 5173, '127.0.0.1', () => console.log(`freecode on http://127.0.0.1:${srv.address().port}  (data: ${dataDir})`));
}
