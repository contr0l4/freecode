'use strict';
// Cloud providers: OpenAI-compatible Chat Completions and the Anthropic Messages API (both streamed).
const { OllamaError: ProviderError } = require('./ollama');
const { estimateTokens } = require('./context');

const isOfficialOpenAI = (base) => /^https:\/\/api\.openai\.com(\/|$)/.test(base);

function scrub(text, key) {
  let t = String(text);
  if (key && key.length >= 8) t = t.split(key).join('***');
  return t;
}

async function* sse(res) {
  const dec = new TextDecoder(); let buf = '';
  const parse = (block) => {
    let event = 'message'; const data = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    return data.length ? { event, data: data.join('\n') } : null;
  };
  for await (const part of res.body) {
    buf = (buf + dec.decode(part, { stream: true })).replace(/\r\n/g, '\n');
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) { const b = parse(buf.slice(0, i)); buf = buf.slice(i + 2); if (b) yield b; }
  }
  if (buf.trim()) { const b = parse(buf); if (b) yield b; }
}

async function httpError(res, provider, key) {
  let msg = `${provider.name} a répondu HTTP ${res.status}`;
  try {
    const j = await res.json();
    const m = (j.error && (j.error.message || j.error)) || j.message;
    if (m) msg = typeof m === 'string' ? m : JSON.stringify(m);
  } catch { /* keep default */ }
  msg = scrub(msg, key);
  if (res.status === 401 || res.status === 403) return new ProviderError(`Clé API refusée par ${provider.name} : ${msg}`, 'auth');
  if (res.status === 429) return new ProviderError(`${provider.name} limite le débit ou le quota est épuisé : ${msg}`, 'rate');
  if (res.status === 404 && /model/i.test(msg)) return new ProviderError(msg, 'model_missing');
  return new ProviderError(msg, 'http');
}

async function call(url, { method = 'GET', headers, body, signal, provider, key }) {
  let res;
  try {
    res = await fetch(url, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined, signal });
  } catch (e) {
    if (signal && signal.aborted) throw e;
    throw new ProviderError(`Impossible de joindre ${provider.name} (${new URL(url).host}). Vérifie ta connexion.`, 'unreachable');
  }
  if (!res.ok) throw await httpError(res, provider, key);
  return res;
}

const authHeaders = (provider, key) => (provider.type === 'anthropic'
  ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' }
  : { Authorization: `Bearer ${key}` });

function finish(t0, tFirst, usage, text) {
  const end = Date.now();
  const replyTokens = usage && usage.out != null ? usage.out : estimateTokens(text);
  const genSec = tFirst ? (end - tFirst) / 1000 : 0;
  const cacheRead = (usage && usage.cacheRead) || 0; const cacheWrite = (usage && usage.cacheWrite) || 0;
  return {
    promptTokens: ((usage && usage.in) || 0) + cacheRead + cacheWrite,
    cacheRead, cacheWrite,
    replyTokens,
    tokensPerSecond: genSec > 0.05 && replyTokens ? Number((replyTokens / genSec).toFixed(2)) : null,
    totalSeconds: Number(((end - t0) / 1000).toFixed(1)),
    estimated: !(usage && usage.out != null),
  };
}

async function* openaiStream(provider, key, { model, messages, options, signal }) {
  const base = provider.baseUrl;
  const official = isOfficialOpenAI(base);
  const body = { model, messages, stream: true };
  if (official) body.stream_options = { include_usage: true };
  if (options.maxTokens > 0) body[official ? 'max_completion_tokens' : 'max_tokens'] = options.maxTokens;
  if (!official) { // official models may reject custom values, so these are only sent to compatible endpoints
    body.temperature = options.temperature;
    if (options.topP != null) body.top_p = options.topP;
    if (options.seed != null) body.seed = options.seed;
    if (options.stop && options.stop.length) body.stop = options.stop;
  }
  const t0 = Date.now(); let tFirst = 0; let usage = null; let text = '';
  const res = await call(`${base}/chat/completions`, { method: 'POST', headers: authHeaders(provider, key), body, signal, provider, key });
  for await (const ev of sse(res)) {
    if (ev.data === '[DONE]') break;
    const j = JSON.parse(ev.data);
    if (j.error) throw new ProviderError(scrub(j.error.message || JSON.stringify(j.error), key), 'http');
    if (j.usage) {
      const cached = (j.usage.prompt_tokens_details && j.usage.prompt_tokens_details.cached_tokens) || 0;
      usage = { in: Math.max(0, (j.usage.prompt_tokens || 0) - cached), cacheRead: cached, cacheWrite: 0, out: j.usage.completion_tokens };
    }
    const delta = (j.choices && j.choices[0] && j.choices[0].delta) || {};
    const reasoning = delta.reasoning_content || delta.reasoning; // some providers stream the model's reasoning separately
    if (reasoning) { if (!tFirst) tFirst = Date.now(); text += reasoning; yield { content: '', thinking: reasoning, done: false }; }
    const piece = delta.content;
    if (piece) { if (!tFirst) tFirst = Date.now(); text += piece; yield { content: piece, done: false }; }
  }
  yield { content: '', done: true, stats: finish(t0, tFirst, usage, text) };
}

async function* anthropicStream(provider, key, { model, messages, options, signal }) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const body = {
    model, stream: true,
    max_tokens: options.maxTokens > 0 ? options.maxTokens : provider.maxTokens || 8192, // the Anthropic API requires a cap
    messages: messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role, content: m.content })),
  };
  if (system) body.system = system;
  if (options.stop && options.stop.length) body.stop_sequences = options.stop;
  const t0 = Date.now(); let tFirst = 0; const usage = { in: 0, cacheRead: 0, cacheWrite: 0, out: null }; let text = '';
  const res = await call(`${provider.baseUrl}/v1/messages`, { method: 'POST', headers: authHeaders(provider, key), body, signal, provider, key });
  for await (const ev of sse(res)) {
    const j = JSON.parse(ev.data);
    if (ev.event === 'error' || j.type === 'error') throw new ProviderError(scrub((j.error && j.error.message) || 'Erreur du fournisseur', key), 'http');
    if (j.type === 'message_start' && j.message && j.message.usage) {
      const u = j.message.usage; usage.in = u.input_tokens || 0; usage.cacheRead = u.cache_read_input_tokens || 0; usage.cacheWrite = u.cache_creation_input_tokens || 0;
    }
    else if (j.type === 'message_delta' && j.usage && j.usage.output_tokens != null) usage.out = j.usage.output_tokens;
    else if (j.type === 'content_block_delta' && j.delta && j.delta.type === 'text_delta' && j.delta.text) {
      if (!tFirst) tFirst = Date.now(); text += j.delta.text; yield { content: j.delta.text, done: false };
    }
  }
  yield { content: '', done: true, stats: finish(t0, tFirst, usage, text) };
}

const chatStream = (provider, key, args) => (provider.type === 'anthropic' ? anthropicStream : openaiStream)(provider, key, args);

async function listModels(provider, key) {
  const signal = AbortSignal.timeout(10000);
  if (provider.type === 'anthropic') {
    const j = await (await call(`${provider.baseUrl}/v1/models?limit=1000`, { headers: authHeaders(provider, key), signal, provider, key })).json();
    return (j.data || []).map((m) => m.id).filter(Boolean);
  }
  const j = await (await call(`${provider.baseUrl}/models`, { headers: authHeaders(provider, key), signal, provider, key })).json();
  let ids = (j.data || []).map((m) => m.id).filter(Boolean);
  if (provider.freeOnly) ids = ids.filter((id) => id.endsWith(':free')); // OpenRouter marks its free models with this suffix
  if (isOfficialOpenAI(provider.baseUrl)) ids = ids.filter((id) => /^(gpt|o\d|chatgpt)/.test(id));
  return ids.sort();
}

module.exports = { chatStream, listModels, ProviderError };
