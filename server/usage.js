'use strict';
const fs = require('fs');
const path = require('path');

const pad = (n) => String(n).padStart(2, '0');
const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

// Start of the current day / month in the machine's time zone, used for token budgets.
function periodStart(period, now = Date.now()) {
  const d = new Date(now);
  if (period === 'day') { d.setHours(0, 0, 0, 0); return d.getTime(); }
  if (period === 'month') return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  return null;
}

// Append-only ledger: one JSON line per request that produced tokens. It survives deleting conversations.
class Ledger {
  constructor(file) { this.file = file; this.cache = null; }
  record(entry) { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.appendFileSync(this.file, JSON.stringify(entry) + '\n'); if (this.cache) this.cache.push(entry); }
  all() {
    if (this.cache) return this.cache;
    let txt = '';
    try { txt = fs.readFileSync(this.file, 'utf8'); } catch { return []; }
    const out = [];
    for (const line of txt.split('\n')) { if (!line) continue; try { out.push(JSON.parse(line)); } catch { /* skip a damaged line */ } }
    this.cache = out;
    return out;
  }
  sumTokens(since, includeLocal) {
    let n = 0;
    for (const e of this.all()) {
      if (e.ts < since || (!includeLocal && e.providerId === 'ollama')) continue;
      n += e.input + e.cacheRead + e.cacheWrite + e.output;
    }
    return n;
  }
}

const blank = () => ({ requests: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, tokens: 0, cost: 0, unpriced: 0 });
function add(t, e) {
  t.requests += 1; t.input += e.input; t.cacheRead += e.cacheRead; t.cacheWrite += e.cacheWrite; t.output += e.output;
  t.tokens += e.input + e.cacheRead + e.cacheWrite + e.output;
  if (e.cost == null) t.unpriced += 1; else t.cost += e.cost;
}

function range(days, now) {
  const end = new Date(now); const keys = [];
  for (let i = days - 1; i >= 0; i--) keys.push(dayKey(new Date(end.getFullYear(), end.getMonth(), end.getDate() - i).getTime()));
  const from = new Date(end.getFullYear(), end.getMonth(), end.getDate() - (days - 1)).getTime();
  const prevFrom = new Date(end.getFullYear(), end.getMonth(), end.getDate() - (2 * days - 1)).getTime();
  return { keys, from, prevFrom };
}

function summarize(entries, days, now = Date.now()) {
  const { keys, from, prevFrom } = range(days, now);
  const totals = blank(); const previous = blank();
  const daily = new Map(keys.map((k) => [k, { date: k, tokens: 0, cost: 0, requests: 0 }]));
  const models = new Map();
  for (const e of entries) {
    if (e.ts >= prevFrom && e.ts < from) { add(previous, e); continue; }
    if (e.ts < from) continue;
    add(totals, e);
    const d = daily.get(dayKey(e.ts));
    if (d) { d.tokens += e.input + e.cacheRead + e.cacheWrite + e.output; d.requests += 1; if (e.cost != null) d.cost += e.cost; }
    const mk = `${e.providerId}\u0000${e.model}`;
    if (!models.has(mk)) models.set(mk, { providerId: e.providerId, provider: e.provider, model: e.model, ...blank() });
    add(models.get(mk), e);
  }
  const rows = [...models.values()].sort((a, b) => b.cost - a.cost || b.tokens - a.tokens);
  return { days, totals, previous, daily: [...daily.values()], models: rows, providers: new Set(rows.map((r) => r.providerId)).size };
}

function toCsv(entries) {
  const safe = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const head = 'date,provider,model,input,cache_read,cache_write,output,cost_usd,estimated';
  return [head, ...entries.map((e) => [new Date(e.ts).toISOString(), e.provider, e.model, e.input, e.cacheRead, e.cacheWrite, e.output, e.cost == null ? '' : e.cost, e.estimated ? 'yes' : 'no'].map(safe).join(','))].join('\n') + '\n';
}

module.exports = { Ledger, periodStart, summarize, toCsv, range };
