'use strict';
const fs = require('fs');
const path = require('path');
const prefs = require('./prefs');

const OLD_DEFAULT_PROMPTS = ['You are freecode, an assistant specialised in programming, software engineering, networking, operating systems and defensive cybersecurity. Answer in the language the user writes in. Be concise: go straight to the answer, keep explanations to a few sentences, and give long or detailed answers only when the user asks for them. Put code in fenced blocks with a language tag. Never claim to have run code, read files or reached the network unless a tool result in this conversation shows it.', 'You are freecode, an assistant specialised in programming, software engineering, networking, operating systems and defensive cybersecurity. Answer in the language the user writes in. Be precise and practical. Put code in fenced blocks with a language tag. Never claim to have run code, read files or reached the network: you can only see this conversation.', 'You are FREE CODE, a local assistant specialised in programming, software engineering, networking, operating systems and defensive cybersecurity. Answer in the language the user writes in. Be precise and practical. Put code in fenced blocks with a language tag. Never claim to have run code, read files or reached the network: you can only see this conversation.']; // earlier defaults, replaced automatically by the concise one
const DEFAULTS = Object.freeze({
  ollamaUrl: 'http://127.0.0.1:11434',
  defaultModel: 'qwen2.5-coder:3b',
  temperature: 0.2,
  numCtx: 4096,
  numPredict: -1, // -1 = no cap on reply length
  keepAlive: '30m', // keeps the model in memory so the next question does not wait for it to load
  prefs: Object.freeze(prefs.defaults()),
  tokenLimit: Object.freeze({ period: 'none', tokens: 0, includeLocal: false }), // period: none | day | month
  systemPrompt:
    'You are an assistant specialised in programming, software engineering, networking, operating systems and defensive cybersecurity. Answer in the language the user writes in. Be concise: go straight to the answer, keep explanations to a few sentences, and give long or detailed answers only when the user asks for them. Put code in fenced blocks with a language tag. Never claim to have run code, read files or reached the network unless a tool result in this conversation shows it.',
});

function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function sanitize(patch, base) {
  const out = { ...base };
  const num = (v, lo, hi) => (Number.isFinite(Number(v)) && v !== '' && v !== null ? Math.min(hi, Math.max(lo, Number(v))) : undefined);
  if (typeof patch.ollamaUrl === 'string') {
    let u;
    try { u = new URL(patch.ollamaUrl.trim()); } catch { throw new Error('Ollama URL is not a valid URL'); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Ollama URL must start with http:// or https://');
    out.ollamaUrl = u.origin;
  }
  if (typeof patch.defaultModel === 'string' && patch.defaultModel.trim()) out.defaultModel = patch.defaultModel.trim();
  if ('temperature' in patch) { const n = num(patch.temperature, 0, 2); if (n !== undefined) out.temperature = n; }
  if ('numCtx' in patch) { const n = num(patch.numCtx, 512, 1048576); if (n !== undefined) out.numCtx = Math.round(n); }
  if ('numPredict' in patch) {
    const n = Number(patch.numPredict);
    if (patch.numPredict === '' || patch.numPredict === null || n <= 0) out.numPredict = -1;
    else if (Number.isFinite(n)) out.numPredict = Math.round(n);
  }
  if (typeof patch.keepAlive === 'string' && /^(-1|\d+[smh]?|\d+m\d+s)$/.test(patch.keepAlive.trim())) out.keepAlive = patch.keepAlive.trim();
  if (typeof patch.systemPrompt === 'string') out.systemPrompt = patch.systemPrompt;
  if (patch.prefs && typeof patch.prefs === 'object') out.prefs = prefs.sanitize(patch.prefs, out.prefs);
  if (patch.tokenLimit && typeof patch.tokenLimit === 'object') {
    const t = patch.tokenLimit; const cur = { ...out.tokenLimit };
    if (['none', 'day', 'month'].includes(t.period)) cur.period = t.period;
    if ('tokens' in t) { const n = Math.round(Number(t.tokens)); if (Number.isFinite(n) && n >= 0) cur.tokens = Math.min(n, 1e12); }
    if (typeof t.includeLocal === 'boolean') cur.includeLocal = t.includeLocal;
    out.tokenLimit = cur;
  }
  return out;
}

class Settings {
  constructor(file) {
    this.file = file;
    this.data = { ...DEFAULTS };
    try { this.data = sanitize(JSON.parse(fs.readFileSync(file, 'utf8')), this.data); } catch { /* first run or unreadable: defaults */ }
    if (OLD_DEFAULT_PROMPTS.includes(this.data.systemPrompt)) this.data.systemPrompt = DEFAULTS.systemPrompt;
    if (this.data.keepAlive === '5m') this.data.keepAlive = DEFAULTS.keepAlive;
  }
  get() { return { ...this.data }; }
  update(patch) {
    this.data = sanitize(patch || {}, this.data);
    atomicWrite(this.file, JSON.stringify(this.data, null, 2));
    return this.get();
  }
}

module.exports = { Settings, DEFAULTS, atomicWrite };
