'use strict';
const fs = require('fs');
const crypto = require('crypto');
const { atomicWrite } = require('./config');

const DEFAULT_BASE = { openai: 'https://api.openai.com/v1', anthropic: 'https://api.anthropic.com' };
const MODEL_RE = /^[\w.\-:/@+]+$/;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

function cleanBase(type, raw) {
  let u;
  try { u = new URL(String(raw || DEFAULT_BASE[type]).trim()); } catch { throw new Error('Adresse invalide'); }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && LOOPBACK.has(u.hostname))) throw new Error('L\'adresse doit commencer par https:// (http:// n\'est accepté que pour localhost)');
  let s = u.origin + u.pathname.replace(/\/+$/, '');
  if (type === 'anthropic') s = s.replace(/\/v1$/, '');
  return s;
}
function cleanModels(input) {
  const list = Array.isArray(input) ? input : String(input || '').split(/[,\n]/);
  const out = [...new Set(list.map((x) => String(x).trim()).filter(Boolean))];
  if (out.some((m) => !MODEL_RE.test(m))) throw new Error('Nom de modèle invalide');
  return out.slice(0, 300);
}
const cleanInt = (v, lo, hi, def) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= lo ? Math.min(hi, n) : def; };

// Providers are stored in providers.json. API keys are only ever stored encrypted (secretBox = Electron safeStorage / macOS Keychain)
// or referenced by the name of an environment variable. They are never sent back to the interface.
class Providers {
  constructor(file, secretBox) {
    this.file = file; this.secretBox = secretBox || null; this.items = [];
    try { this.items = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first run */ }
  }
  save() { atomicWrite(this.file, JSON.stringify(this.items, null, 2)); }
  hasKey(p) { return !!((p.keyEnc && this.secretBox) || (p.keyEnv && process.env[p.keyEnv])); }
  view(p) { return { id: p.id, name: p.name, type: p.type, baseUrl: p.baseUrl, models: p.models, freeOnly: !!p.freeOnly, maxTokens: p.maxTokens, contextTokens: p.contextTokens, priceIn: p.priceIn ?? null, priceOut: p.priceOut ?? null, keyEnv: p.keyEnv || null, hasKey: this.hasKey(p) }; }
  list() { return this.items.map((p) => this.view(p)); }
  get(id) { return this.items.find((p) => p.id === id) || null; }
  key(p) {
    if (p.keyEnc && this.secretBox) { try { return this.secretBox.decrypt(p.keyEnc); } catch { return null; } }
    if (p.keyEnv && process.env[p.keyEnv]) return process.env[p.keyEnv];
    return null;
  }
  apply(p, input) {
    if ('name' in input) { const n = String(input.name || '').trim().slice(0, 40); if (!n) throw new Error('Le nom est vide'); p.name = n; }
    if ('baseUrl' in input || !p.baseUrl) p.baseUrl = cleanBase(p.type, input.baseUrl);
    if ('models' in input) p.models = cleanModels(input.models);
    if ('freeOnly' in input) p.freeOnly = !!input.freeOnly;
    if ('maxTokens' in input) p.maxTokens = cleanInt(input.maxTokens, 1, 1000000, 8192);
    if ('contextTokens' in input) p.contextTokens = cleanInt(input.contextTokens, 1024, 10000000, 100000);
    for (const k of ['priceIn', 'priceOut']) {
      if (!(k in input)) continue;
      if (input[k] === '' || input[k] === null) { p[k] = null; continue; }
      const n = Number(input[k]);
      if (!Number.isFinite(n) || n < 0) throw new Error('Prix invalide (dollars par million de tokens)');
      p[k] = n;
    }
    if (typeof input.keyEnv === 'string') {
      const e = input.keyEnv.trim();
      if (e && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(e)) throw new Error('Nom de variable d\'environnement invalide');
      p.keyEnv = e || undefined;
    }
    if (typeof input.apiKey === 'string' && input.apiKey.trim()) {
      const k = input.apiKey.trim();
      if (!/^[\x21-\x7E]{8,500}$/.test(k)) throw new Error('La clé API contient des caractères invalides (espaces, retours à la ligne…)');
      if (!this.secretBox) throw new Error('Le chiffrement du trousseau macOS n\'est pas disponible ici : utilise une variable d\'environnement.');
      p.keyEnc = this.secretBox.encrypt(k);
    }
  }
  add(input) {
    const type = input.type;
    if (type !== 'openai' && type !== 'anthropic') throw new Error('Type de fournisseur inconnu');
    const p = { id: crypto.randomUUID(), type, name: '', baseUrl: '', models: [], maxTokens: 8192, contextTokens: 100000 };
    this.apply(p, input);
    if (!this.hasKey(p) && !(typeof input.keyEnv === 'string' && input.keyEnv.trim())) throw new Error('Indique une clé API (ou le nom d\'une variable d\'environnement)');
    this.items.push(p); this.save();
    return p;
  }
  update(id, input) {
    const p = this.get(id); if (!p) return null;
    const draft = JSON.parse(JSON.stringify(p)); // validate on a copy: a refused field must not leave a half-applied change
    this.apply(draft, input); Object.assign(p, draft); this.save();
    return p;
  }
  remove(id) { const n = this.items.length; this.items = this.items.filter((p) => p.id !== id); if (this.items.length === n) return false; this.save(); return true; }
}

module.exports = { Providers };
