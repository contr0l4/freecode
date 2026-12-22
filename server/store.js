'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { atomicWrite } = require('./config');

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

class Store {
  constructor(dir) {
    this.dir = dir;
    this.cache = new Map(); // id -> { mtimeMs, s }: the history list does not re-read every conversation each time
    fs.mkdirSync(dir, { recursive: true });
  }
  static validId(id) { return typeof id === 'string' && ID_RE.test(id); }
  file(id) {
    if (!Store.validId(id)) throw new Error('Invalid conversation id');
    return path.join(this.dir, `${id}.json`);
  }
  create(model, projectId, kind) {
    const now = Date.now();
    const conv = { id: crypto.randomUUID(), title: 'Session', model: model || null, projectId: projectId || 'default', kind: kind === 'code' ? 'code' : 'chat', createdAt: now, updatedAt: now, messages: [] };
    this.save(conv);
    return conv;
  }
  save(conv) {
    conv.updatedAt = Date.now();
    atomicWrite(this.file(conv.id), JSON.stringify(conv));
    return conv;
  }
  get(id) {
    if (!Store.validId(id)) return null;
    try { return JSON.parse(fs.readFileSync(this.file(id), 'utf8')); } catch { return null; }
  }
  delete(id) {
    if (!Store.validId(id)) return false;
    try { fs.unlinkSync(this.file(id)); return true; } catch { return false; }
  }
  all() {
    const out = [];
    for (const f of fs.readdirSync(this.dir)) {
      if (!f.endsWith('.json')) continue;
      const c = this.get(f.slice(0, -5));
      if (c) out.push(c);
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }
  summaries() {
    const out = []; const seen = new Set();
    for (const f of fs.readdirSync(this.dir)) {
      if (!f.endsWith('.json')) continue;
      const id = f.slice(0, -5); if (!Store.validId(id)) continue;
      let st; try { st = fs.statSync(path.join(this.dir, f)); } catch { continue; }
      seen.add(id);
      let c = this.cache.get(id);
      if (!c || c.mtimeMs !== st.mtimeMs) {
        const conv = this.get(id); if (!conv) continue;
        c = { mtimeMs: st.mtimeMs, s: { id, title: conv.title, model: conv.model, projectId: conv.projectId || 'default', kind: conv.kind || 'chat', updatedAt: conv.updatedAt, messageCount: conv.messages.length } };
        this.cache.set(id, c);
      }
      out.push(c.s);
    }
    for (const id of this.cache.keys()) if (!seen.has(id)) this.cache.delete(id);
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }
  list(q, projectId) {
    const needle = (q || '').trim().toLowerCase();
    if (!needle) return this.summaries().filter((c) => !projectId || c.projectId === projectId);
    return this.all()
      .filter((c) => !projectId || (c.projectId || 'default') === projectId)
      .filter((c) => !needle || c.title.toLowerCase().includes(needle) || c.messages.some((m) => m.content.toLowerCase().includes(needle)))
      .map((c) => ({ id: c.id, title: c.title, model: c.model, projectId: c.projectId || 'default', kind: c.kind || 'chat', updatedAt: c.updatedAt, messageCount: c.messages.length }));
  }
}

module.exports = { Store };
