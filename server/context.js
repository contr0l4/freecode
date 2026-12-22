'use strict';
// Rough token estimate (no tokenizer is bundled): ~3.5 characters per token for code and prose.
const estimateTokens = (text) => Math.ceil(String(text).length / 3.5) + 4;

// Keeps the system prompt and the newest turns that fit in the context window.
// Returns how many older messages were left out so the UI can say so.
const replyReserve = (numCtx, numPredict) => (numPredict > 0 ? Math.min(numPredict, Math.floor(numCtx / 2)) : Math.floor(numCtx * 0.25));

function trimHistory(messages, numCtx, numPredict) {
  const reserve = replyReserve(numCtx, numPredict);
  const budget = Math.max(256, numCtx - reserve);
  const system = messages[0] && messages[0].role === 'system' ? [messages[0]] : [];
  const rest = messages.slice(system.length);
  let used = system.reduce((n, m) => n + estimateTokens(m.content), 0);
  const kept = [];
  for (let i = rest.length - 1; i >= 0; i--) {
    const cost = estimateTokens(rest[i].content);
    if (kept.length > 0 && used + cost > budget) break; // newest message is always kept
    kept.unshift(rest[i]);
    used += cost;
  }
  const systemTokens = system.reduce((n, m) => n + estimateTokens(m.content), 0);
  return { messages: [...system, ...kept], dropped: rest.length - kept.length, estimatedTokens: used, systemTokens, reserve, budget };
}

// Which messages go to the model. The start index is remembered in the conversation and moved forward in big steps (down to 60 % of the budget),
// not one message per turn: the beginning of the prompt then stays identical for many turns, so Ollama reuses its cache instead of re-reading everything.
function advanceStart(msgs, start, budgetTokens, maxMessages, estimate) {
  let s = Math.max(0, Math.min(start || 0, msgs.length - 1));
  const total = (from) => { let n = 0; for (let i = from; i < msgs.length; i++) n += estimate(msgs[i]); return n; };
  const over = (from) => total(from) > budgetTokens || (maxMessages > 0 && msgs.length - from > maxMessages);
  if (!over(s)) return s;
  const relaxedMax = maxMessages > 0 ? Math.max(2, Math.floor(maxMessages * 0.6)) : Infinity;
  while (s < msgs.length - 1 && (total(s) > budgetTokens * 0.6 || msgs.length - s > relaxedMax)) s++;
  return s;
}

module.exports = { trimHistory, estimateTokens, replyReserve, advanceStart };
