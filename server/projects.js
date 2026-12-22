'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { atomicWrite } = require('./config');

// A project is a named folder on this Mac. The built-in project is listed but its folder is never created implicitly.
class Projects {
  constructor(file, defaultPath) {
    this.file = file;
    this.builtin = { id: 'default', name: 'Projet par défaut', path: defaultPath, builtin: true };
    this.custom = [];
    try { this.custom = JSON.parse(fs.readFileSync(file, 'utf8')).filter((p) => p && p.id && p.name && p.path); } catch { /* first run */ }
  }
  list() { return [this.builtin, ...this.custom]; }
  get(id) { return this.list().find((p) => p.id === id) || null; }
  add(name, dir) {
    name = String(name || '').trim().slice(0, 60);
    if (!name) throw new Error('Le nom du projet est vide');
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new Error('Le chemin doit être absolu (par exemple /Users/toi/Documents/mon-projet)');
    const resolved = path.resolve(dir);
    let st;
    try { st = fs.statSync(resolved); } catch { throw new Error('Ce dossier n\'existe pas'); }
    if (!st.isDirectory()) throw new Error('Ce chemin n\'est pas un dossier');
    const p = { id: crypto.randomUUID(), name, path: resolved };
    this.custom.push(p);
    atomicWrite(this.file, JSON.stringify(this.custom, null, 2));
    return p;
  }
  remove(id) {
    const before = this.custom.length;
    this.custom = this.custom.filter((p) => p.id !== id);
    if (this.custom.length === before) return false;
    atomicWrite(this.file, JSON.stringify(this.custom, null, 2));
    return true;
  }
}

module.exports = { Projects };
