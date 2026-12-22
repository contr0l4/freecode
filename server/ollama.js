'use strict';

class OllamaError extends Error {
  constructor(message, kind) { super(message); this.kind = kind; }
}

async function call(base, pathname, { method = 'GET', body, signal, timeoutMs } = {}) {
  const ctl = new AbortController();
  const onAbort = () => ctl.abort();
  if (signal) signal.addEventListener('abort', onAbort, { once: true });
  const timer = timeoutMs ? setTimeout(() => ctl.abort(), timeoutMs) : null;
  let res;
  try {
    res = await fetch(base + pathname, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctl.signal,
    });
  } catch (e) {
    if (signal && signal.aborted) throw e;
    throw new OllamaError(`Impossible de joindre Ollama (${base}). Ouvre l'application Ollama puis réessaie.`, 'unreachable');
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!res.ok) {
    let msg = `Ollama a répondu HTTP ${res.status}`;
    try { const j = await res.json(); if (j.error) msg = j.error; } catch { /* keep default */ }
    throw new OllamaError(msg, /not found/i.test(msg) ? 'model_missing' : 'http');
  }
  return res;
}

async function* ndjson(res) {
  const dec = new TextDecoder();
  let buf = '';
  for await (const part of res.body) {
    buf += dec.decode(part, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) yield JSON.parse(line);
    }
  }
  if (buf.trim()) yield JSON.parse(buf);
}

const version = async (base) => (await (await call(base, '/api/version', { timeoutMs: 2000 })).json()).version;
const listModels = async (base) => (await (await call(base, '/api/tags', { timeoutMs: 5000 })).json()).models || [];
const running = async (base) => (await (await call(base, '/api/ps', { timeoutMs: 3000 })).json()).models || [];
// Options that change how the model is loaded (context size, threads) must match the chat requests, or Ollama reloads the model.
const warm = async (base, model, keepAlive, options) => { await call(base, '/api/generate', { method: 'POST', body: { model, prompt: '', stream: false, keep_alive: keepAlive, ...(options ? { options } : {}) }, timeoutMs: 180000 }); };
const removeModel = async (base, name) => { await call(base, '/api/delete', { method: 'DELETE', body: { model: name }, timeoutMs: 15000 }); };

async function* pull(base, name, signal) {
  const res = await call(base, '/api/pull', { method: 'POST', body: { model: name, stream: true }, signal });
  for await (const c of ndjson(res)) {
    if (c.error) throw new OllamaError(c.error, 'http');
    yield { status: c.status, total: c.total || 0, completed: c.completed || 0 };
  }
}

const capCache = new Map();
// What the model can do ("thinking", "tools"…), from /api/show. Unknown = empty list.
async function capabilities(base, model) {
  const k = base + '|' + model; const hit = capCache.get(k);
  if (hit && Date.now() - hit.t < 600000) return hit.caps;
  let caps = [];
  try { const j = await (await call(base, '/api/show', { method: 'POST', body: { model }, timeoutMs: 8000 })).json(); caps = Array.isArray(j.capabilities) ? j.capabilities : []; } catch { /* old Ollama or model missing */ }
  capCache.set(k, { t: Date.now(), caps }); return caps;
}

async function* chatStream(base, { model, messages, options, keepAlive, think }, signal) {
  const res = await call(base, '/api/chat', {
    method: 'POST',
    body: { model, messages, stream: true, keep_alive: keepAlive, options, ...(think !== undefined ? { think } : {}) },
    signal,
  });
  for await (const c of ndjson(res)) {
    if (c.error) throw new OllamaError(c.error, /not found/i.test(c.error) ? 'model_missing' : 'http');
    const out = { content: (c.message && c.message.content) || '', thinking: (c.message && c.message.thinking) || '', done: !!c.done };
    if (c.done) {
      const evalSec = (c.eval_duration || 0) / 1e9;
      out.stats = {
        promptTokens: c.prompt_eval_count || 0,
        replyTokens: c.eval_count || 0,
        tokensPerSecond: evalSec > 0 ? Number(((c.eval_count || 0) / evalSec).toFixed(2)) : null,
        totalSeconds: Number(((c.total_duration || 0) / 1e9).toFixed(1)),
        doneReason: c.done_reason || null,
        loadSeconds: Number(((c.load_duration || 0) / 1e9).toFixed(1)),
        promptSeconds: Number(((c.prompt_eval_duration || 0) / 1e9).toFixed(1)),
      };
    }
    yield out;
  }
}

module.exports = { OllamaError, version, listModels, running, removeModel, pull, chatStream, warm, capabilities };
