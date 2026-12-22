'use strict';
// Code mode: a small tool-using agent that works inside ONE project folder.
// Tools are plain tags in the model's text (works with any model, local or cloud), executed here with strict path confinement.
// Reads run freely; file changes need approval (or the user's explicit "allow edits" choice) and are undoable; commands always need approval.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

class ToolError extends Error {}
const TOOLS = ['list_files', 'read_file', 'search_files', 'write_file', 'edit_file', 'run_command'];
const BODYLESS = new Set(['list_files', 'read_file', 'search_files']);
const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '__pycache__', '.venv', 'venv', 'target', '.DS_Store']);
const SENSITIVE = /(^|\/)(\.env(\..*)?|id_rsa.*|id_ed25519.*|.*\.pem|.*\.key|.*\.p12|\.npmrc|\.netrc|credentials)$/i;
const MAX_FILE = 2 * 1024 * 1024;

/* ---------- parsing ---------- */
function parseAttrs(s) { const o = {}; for (const m of s.matchAll(/(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) o[m[1]] = m[2] ?? m[3]; return o; }
const trimNl = (x) => x.replace(/^\r?\n/, '').replace(/\r?\n$/, '');

// First tool call in the text: complete, or { incomplete: true } when its closing tag never came.
function parseToolCall(text) {
  const re = new RegExp(`<(${TOOLS.join('|')})\\b([^>]*?)(/>|>)`, 'g');
  const m = re.exec(text);
  if (!m) return null;
  const name = m[1]; const attrs = parseAttrs(m[2]);
  if (m[3] === '/>') return { name, attrs, body: '', start: m.index, end: re.lastIndex };
  const close = `</${name}>`; const idx = text.indexOf(close, re.lastIndex);
  if (idx < 0) return BODYLESS.has(name) ? { name, attrs, body: '', start: m.index, end: re.lastIndex } : { name, attrs, incomplete: true, start: m.index };
  return { name, attrs, body: text.slice(re.lastIndex, idx), start: m.index, end: idx + close.length };
}
const stripToolCall = (text) => { const c = parseToolCall(text); return c ? text.slice(0, c.start).trimEnd() : text; };

/* ---------- paths ---------- */
function resolveInside(root, rel) {
  if (typeof rel !== 'string' || rel.includes('\0')) throw new ToolError('Chemin invalide.');
  const realRoot = fs.realpathSync(root);
  const abs = path.resolve(realRoot, rel || '.');
  if (abs !== realRoot && !abs.startsWith(realRoot + path.sep)) throw new ToolError('Ce chemin sort du dossier du projet : refusé.');
  let probe = abs; while (!fs.existsSync(probe)) probe = path.dirname(probe);
  const realProbe = fs.realpathSync(probe); // a symlink must not lead outside the project
  if (realProbe !== realRoot && !realProbe.startsWith(realRoot + path.sep)) throw new ToolError('Ce chemin sort du dossier du projet (lien symbolique) : refusé.');
  const real = path.relative(realRoot, path.join(realProbe, path.relative(probe, abs))); // where it really leads, for the secret and .git rules
  const slash = (p) => p.split(path.sep).join('/'); // Windows uses \\, the secret and .git rules expect /
  return { abs, realRoot, real: slash(real), rel: slash(path.relative(realRoot, abs)) || '.' };
}
const isBinary = (buf) => buf.subarray(0, 8000).includes(0);

/* ---------- diff (for approval cards) ---------- */
function unifiedDiff(a, b, ctx = 2) {
  const A = a.split('\n'); const B = b.split('\n');
  if (A.length * B.length > 4e6) return { summary: `${A.length} → ${B.length} lignes (fichier trop grand pour afficher le détail)`, lines: [] };
  const n = A.length; const m = B.length; const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const ops = []; let i = 0; let j = 0;
  while (i < n && j < m) { if (A[i] === B[j]) { ops.push([' ', A[i]]); i++; j++; } else if (dp[i + 1][j] >= dp[i][j + 1]) ops.push(['-', A[i++]]); else ops.push(['+', B[j++]]); }
  while (i < n) ops.push(['-', A[i++]]); while (j < m) ops.push(['+', B[j++]]);
  const keep = new Array(ops.length).fill(false);
  ops.forEach((o, k) => { if (o[0] !== ' ') for (let d = -ctx; d <= ctx; d++) if (ops[k + d]) keep[k + d] = true; });
  const lines = []; let gap = false;
  ops.forEach((o, k) => { if (keep[k]) { if (gap && lines.length) lines.push(['…', '']); gap = false; lines.push(o); } else gap = true; });
  const added = ops.filter((o) => o[0] === '+').length; const removed = ops.filter((o) => o[0] === '-').length;
  return { summary: `+${added} −${removed}`, lines: lines.slice(0, 400) };
}

/* ---------- edit history (every file change is recorded and undoable) ---------- */
class Edits {
  constructor(dir) { this.dir = dir; fs.mkdirSync(dir, { recursive: true }); }
  file(id) { if (!/^[0-9a-f-]{36}$/.test(id)) throw new ToolError('Identifiant invalide'); return path.join(this.dir, id + '.json'); }
  record(e) { const id = crypto.randomUUID(); fs.writeFileSync(this.file(id), JSON.stringify({ id, ts: Date.now(), undone: false, ...e })); return id; }
  get(id) { try { return JSON.parse(fs.readFileSync(this.file(id), 'utf8')); } catch { return null; } }
  list(convId) {
    const out = [];
    for (const f of fs.readdirSync(this.dir)) { const e = this.get(f.replace(/\.json$/, '')); if (e && e.convId === convId) out.push({ id: e.id, path: e.path, ts: e.ts, undone: e.undone, created: e.before === null }); }
    return out.sort((a, b) => a.ts - b.ts);
  }
  undo(id) {
    const e = this.get(id); if (!e) throw new ToolError('Modification introuvable.');
    if (e.undone) throw new ToolError('Cette modification est déjà annulée.');
    const { abs } = resolveInside(e.root, e.path);
    const current = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
    if (current !== e.after) throw new ToolError('Le fichier a changé depuis cette modification : annulation refusée pour ne rien écraser.');
    if (e.before === null) fs.unlinkSync(abs); else fs.writeFileSync(abs, e.before);
    e.undone = true; fs.writeFileSync(this.file(id), JSON.stringify(e));
    return { path: e.path, restored: e.before !== null };
  }
}

/* ---------- approvals: the loop waits for the user's click ---------- */
class Approvals {
  constructor() { this.pending = new Map(); }
  ask(send, payload, signal, timeoutMs = 10 * 60 * 1000) {
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      const finish = (v) => { clearTimeout(timer); signal.removeEventListener('abort', onAbort); this.pending.delete(id); resolve(v); };
      const onAbort = () => finish({ allow: false });
      const timer = setTimeout(() => finish({ allow: false }), timeoutMs);
      signal.addEventListener('abort', onAbort);
      this.pending.set(id, finish);
      send('approval', { id, ...payload });
    });
  }
  answer(id, allow, extra = {}) { const f = this.pending.get(id); if (!f) return false; f({ allow: !!allow, ...extra }); return true; }
}

/* ---------- tools ---------- */
const ignored = (ctx, name) => IGNORED_DIRS.has(name) || (ctx.ignoreDirs && ctx.ignoreDirs.has(name));

function toolList(ctx, a) {
  const { abs, rel } = resolveInside(ctx.root, a.path || '.');
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) throw new ToolError(`« ${rel} » n'est pas un dossier.`);
  const maxDepth = Math.min(4, Math.max(1, parseInt(a.depth, 10) || 1)); const out = []; let count = 0;
  const walk = (dir, depth, prefix) => {
    const ents = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => !ignored(ctx, e.name)).sort((x, y) => (y.isDirectory() - x.isDirectory()) || x.name.localeCompare(y.name));
    for (const e of ents) {
      if (++count > 300) { if (count === 301) out.push(prefix + '… (liste tronquée à 300 entrées)'); return; }
      out.push(prefix + e.name + (e.isDirectory() ? '/' : ''));
      if (e.isDirectory() && depth < maxDepth) walk(path.join(dir, e.name), depth + 1, prefix + '  ');
    }
  };
  walk(abs, 1, '');
  const text = out.length ? out.join('\n') : '(dossier vide)';
  return { forModel: `[list_files ${rel}]\n${text}`, preview: text, summary: `${Math.min(count, 300)} entrée(s)` };
}

function toolRead(ctx, a) {
  const { abs, rel, real } = resolveInside(ctx.root, a.path);
  if (SENSITIVE.test(rel) || SENSITIVE.test(real)) throw new ToolError(`« ${rel} » ressemble à un fichier de secrets : il n'est pas lu pour éviter de l'envoyer à un modèle.`);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new ToolError(`Fichier introuvable : ${rel}`);
  if (fs.statSync(abs).size > MAX_FILE) throw new ToolError('Fichier trop volumineux (> 2 Mo).');
  const buf = fs.readFileSync(abs); if (isBinary(buf)) throw new ToolError('Fichier binaire : non lisible.');
  const lines = buf.toString('utf8').split('\n'); const total = lines.length;
  const start = Math.max(1, parseInt(a.start, 10) || 1); let end = Math.min(total, parseInt(a.end, 10) || total);
  let chars = 0; let last = start - 1;
  for (let i = start; i <= end; i++) { chars += lines[i - 1].length + 1; if (chars > ctx.maxChars && i > start) break; last = i; }
  const shown = lines.slice(start - 1, last).join('\n');
  const more = last < end ? `\n[… tronqué : lignes ${start}–${last} affichées sur ${total}. Relis la suite avec start="${last + 1}".]` : '';
  return { forModel: `[read_file ${rel} lignes ${start}-${last} sur ${total}]\n${shown}${more}`, preview: shown.slice(0, 1500), summary: `${last - start + 1} ligne(s)` };
}

function toolSearch(ctx, a) {
  const { abs, realRoot } = resolveInside(ctx.root, a.path || '.');
  const pat = String(a.pattern || ''); if (!pat || pat.length > 200) throw new ToolError('Motif de recherche vide ou trop long.');
  let re; try { re = new RegExp(pat, 'i'); } catch { re = new RegExp(pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); }
  const hits = []; let scanned = 0;
  const walk = (p) => {
    if (hits.length >= 60 || scanned > 2000) return;
    let st; try { st = fs.lstatSync(p); } catch { return; } // never follow symlinks: they can point outside the project
    if (st.isDirectory()) { for (const n of fs.readdirSync(p)) if (!ignored(ctx, n)) walk(path.join(p, n)); return; }
    if (!st.isFile() || st.size > 1024 * 1024) return;
    const rel = path.relative(realRoot, p); if (SENSITIVE.test(rel)) return;
    scanned++; const buf = fs.readFileSync(p); if (isBinary(buf)) return;
    buf.toString('utf8').split('\n').forEach((l, i) => { if (hits.length < 60 && re.test(l)) hits.push(`${rel}:${i + 1}: ${l.trim().slice(0, 200)}`); });
  };
  walk(abs);
  const text = hits.length ? hits.join('\n') : 'Aucun résultat.';
  return { forModel: `[search_files "${pat}"]\n${text}${hits.length >= 60 ? '\n[… limité à 60 résultats]' : ''}`, preview: text.slice(0, 1500), summary: `${hits.length} résultat(s)` };
}

async function applyChange(ctx, rel, abs, before, after, label) {
  if (/(^|\/)\.git(\/|$)/i.test(resolveInside(ctx.root, rel).real)) throw new ToolError('Les fichiers de .git ne sont pas modifiables.');
  if (after.length > MAX_FILE) throw new ToolError('Contenu trop volumineux (> 2 Mo).');
  if (before === after) return { forModel: `[${label} ${rel}] Aucun changement : le contenu est identique.`, preview: 'Aucun changement', summary: 'identique', status: 'done' };
  const diff = unifiedDiff(before ?? '', after);
  if (!ctx.autoEdits) {
    const ans = await ctx.approvals.ask(ctx.send, { kind: 'edit', name: label, path: rel, created: before === null, diff }, ctx.signal);
    if (ans.autoEdits) ctx.setAutoEdits();
    if (!ans.allow) return { forModel: `[${label} ${rel}] L'utilisateur a refusé cette modification. Ne la refais pas telle quelle ; propose autre chose ou demande-lui.`, preview: 'Refusé', summary: 'refusé', status: 'denied', diff };
  }
  if ((fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null) !== before) throw new ToolError(`« ${rel} » a changé pendant l'attente : rien n'a été écrit. Relis-le avant de recommencer.`);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.fc-${process.pid}.tmp`; fs.writeFileSync(tmp, after); fs.renameSync(tmp, abs);
  const editId = ctx.edits.record({ convId: ctx.convId, root: ctx.root, path: rel, before, after });
  return { forModel: `[${label} ${rel}] Modification appliquée (${diff.summary}).`, preview: diff.summary, summary: diff.summary, status: 'done', diff, editId };
}

async function toolWrite(ctx, a, body) {
  const { abs, rel } = resolveInside(ctx.root, a.path);
  if (fs.existsSync(abs) && !fs.statSync(abs).isFile()) throw new ToolError(`« ${rel} » n'est pas un fichier.`);
  const before = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
  return applyChange(ctx, rel, abs, before, trimNl(body), 'write_file');
}

async function toolEdit(ctx, a, body) {
  const { abs, rel } = resolveInside(ctx.root, a.path);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new ToolError(`Fichier introuvable : ${rel}. Utilise write_file pour en créer un.`);
  const s = /<search>([\s\S]*?)<\/search>/.exec(body); const r = /<replace>([\s\S]*?)<\/replace>/.exec(body);
  if (!s || !r) throw new ToolError('edit_file attend <search>…</search> puis <replace>…</replace>.');
  const search = trimNl(s[1]); const replace = trimNl(r[1]);
  if (!search) throw new ToolError('Le texte à chercher est vide.');
  const before = fs.readFileSync(abs, 'utf8'); const count = before.split(search).length - 1;
  if (count === 0) throw new ToolError('Texte introuvable dans le fichier (vérifie l\'indentation exacte). Relis le fichier avec read_file puis recommence.');
  if (count > 1) throw new ToolError(`Ce texte apparaît ${count} fois : ajoute des lignes autour pour qu'il soit unique.`);
  return applyChange(ctx, rel, abs, before, before.replace(search, () => replace), 'edit_file');
}

function cleanEnv() {
  const env = {}; for (const [k, v] of Object.entries(process.env)) if (!/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i.test(k)) env[k] = v;
  return env; // API keys of freecode itself are never handed to commands
}
async function toolRun(ctx, a, body) {
  const cmd = trimNl(body).trim(); if (!cmd) throw new ToolError('Commande vide.');
  const ans = await ctx.approvals.ask(ctx.send, { kind: 'command', command: cmd, cwd: '.' }, ctx.signal);
  if (!ans.allow) return { forModel: `[run_command] L'utilisateur a refusé d'exécuter cette commande.`, preview: 'Refusé', summary: 'refusé', status: 'denied' };
  const timeoutMs = ctx.commandTimeoutMs || 120000; const cap = Math.max(2000, ctx.maxChars);
  return new Promise((resolve) => {
    const child = spawn(cmd, { shell: true, cwd: ctx.realRoot, env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    let out = ''; let truncated = false; let timedOut = false;
    const add = (d) => { if (out.length < cap) out += d.toString('utf8'); else truncated = true; };
    child.stdout.on('data', add); child.stderr.on('data', add);
    const kill = () => { try { if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F']); else process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ } };
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
    const onAbort = () => kill(); ctx.signal.addEventListener('abort', onAbort);
    const done = (code, err) => {
      clearTimeout(timer); ctx.signal.removeEventListener('abort', onAbort);
      const text = (out.slice(0, cap) + (truncated ? '\n[… sortie tronquée]' : '')).trim() || '(aucune sortie)';
      const head = err ? `erreur : ${err}` : timedOut ? `arrêtée après ${timeoutMs / 1000} s` : `code de sortie ${code}`;
      resolve({ forModel: `[run_command ${cmd}] ${head}\n${text}`, preview: `${head}\n${text}`.slice(0, 3000), summary: head, status: code === 0 && !err && !timedOut ? 'done' : 'error' });
    };
    child.on('error', (e) => done(null, e.message)); child.on('close', (code) => done(code));
  });
}

async function executeTool(call, ctx) {
  if ((call.name === 'write_file' || call.name === 'edit_file') && ctx.allowWrites === false) return { status: 'error', forModel: `[${call.name}] Erreur : les modifications de fichiers sont désactivées dans les préférences (lecture seule).`, preview: 'Lecture seule', summary: 'désactivé' };
  if (call.name === 'run_command' && ctx.allowCommands === false) return { status: 'error', forModel: '[run_command] Erreur : les commandes sont désactivées dans les préférences.', preview: 'Commandes désactivées', summary: 'désactivé' };
  try {
    switch (call.name) {
      case 'list_files': return { status: 'done', ...toolList(ctx, call.attrs) };
      case 'read_file': return { status: 'done', ...toolRead(ctx, call.attrs) };
      case 'search_files': return { status: 'done', ...toolSearch(ctx, call.attrs) };
      case 'write_file': return await toolWrite(ctx, call.attrs, call.body);
      case 'edit_file': return await toolEdit(ctx, call.attrs, call.body);
      case 'run_command': return await toolRun(ctx, call.attrs, call.body);
      default: throw new ToolError('Outil inconnu.');
    }
  } catch (e) {
    const msg = e instanceof ToolError ? e.message : `Erreur interne de l'outil : ${e.message}`;
    return { status: 'error', forModel: `[${call.name}] Erreur : ${msg}`, preview: msg, summary: 'erreur' };
  }
}

module.exports = { parseToolCall, stripToolCall, executeTool, Edits, Approvals, unifiedDiff, resolveInside, ToolError, TOOLS, IGNORED_DIRS, SENSITIVE, isBinary };
