'use strict';
// Splits streamed text into "thinking" (between <think> and </think>) and the answer. Tags may arrive cut in pieces.
const OPEN = '<think>'; const CLOSE = '</think>';
const partialSuffix = (buf, tag) => { for (let n = Math.min(tag.length - 1, buf.length); n > 0; n--) if (tag.startsWith(buf.slice(-n))) return n; return 0; };

class ThinkSplitter {
  constructor() { this.buf = ''; this.inThink = false; this.afterClose = false; }
  push(chunk) {
    this.buf += chunk; const out = [];
    for (;;) {
      if (!this.inThink) {
        const i = this.buf.indexOf(OPEN);
        if (i >= 0) { if (i > 0) out.push({ kind: 'answer', text: this.buf.slice(0, i) }); this.buf = this.buf.slice(i + OPEN.length); this.inThink = true; continue; }
        const keep = partialSuffix(this.buf, OPEN); const emit = this.buf.slice(0, this.buf.length - keep);
        if (emit) out.push({ kind: 'answer', text: this.afterClose ? emit.replace(/^\s+/, '') : emit });
        if (emit) this.afterClose = emit.replace(/^\s+/, '') === '' ? this.afterClose : false;
        this.buf = this.buf.slice(this.buf.length - keep); break;
      }
      const j = this.buf.indexOf(CLOSE);
      if (j >= 0) { if (j > 0) out.push({ kind: 'thinking', text: this.buf.slice(0, j) }); this.buf = this.buf.slice(j + CLOSE.length); this.inThink = false; this.afterClose = true; continue; }
      const keep = partialSuffix(this.buf, CLOSE); const emit = this.buf.slice(0, this.buf.length - keep);
      if (emit) out.push({ kind: 'thinking', text: emit });
      this.buf = this.buf.slice(this.buf.length - keep); break;
    }
    return out;
  }
  flush() { const t = this.buf; this.buf = ''; return t ? [{ kind: this.inThink ? 'thinking' : 'answer', text: t }] : []; }
}
module.exports = { ThinkSplitter };
