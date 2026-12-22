'use strict';
// Prompt-level modes. These change the instructions given to the model; they do not change how the model reasons internally.
const CODE_PROMPT = [
  'MODE CODE: you work inside the user\'s project folder and can use tools. To use a tool, write exactly ONE tool tag at the very end of your message, then stop: the result arrives in the next message.',
  'Tools (paths are relative to the project root):',
  '<list_files path="src" depth="2"/>   list files and folders',
  '<read_file path="src/app.js" start="1" end="120"/>   read a file (start and end are optional)',
  '<search_files pattern="regex" path="."/>   search text in files',
  '<write_file path="src/new.js">\nfull file content\n</write_file>   create or overwrite a file',
  '<edit_file path="src/app.js">\n<search>exact existing text, unique in the file</search>\n<replace>new text</replace>\n</edit_file>   change part of a file (prefer this to rewriting it)',
  '<run_command>npm test</run_command>   run a shell command in the project root (the user must approve it)',
  'Rules: look before you edit (list or read first). Never invent file contents or tool results. Make small, targeted changes. One tool tag per message. When the task is done, answer without any tool tag and summarise what you changed in a few lines. If a tool returns an error, read it and fix your call.',
].join('\n');

const MODES = {
  build: '',
  code: CODE_PROMPT,
  plan: 'MODE PLAN: do not write the final implementation. Analyse the request, state your assumptions, then give a short numbered plan with risks and open questions. Show code only for tiny illustrative snippets.',
};
const EFFORTS = {
  default: '',
  low: 'Answer as briefly as possible: the essential in a few lines, no preamble.',
  high: 'Be thorough: explain your reasoning step by step and cover edge cases.',
  max: 'Maximum effort: reason step by step, consider edge cases and alternatives, then re-read your answer for mistakes before concluding.',
};
// Models without built-in reasoning can still think out loud first: this is shown live in the interface as "Réflexion".
const THINKING = {
  high: 'Before answering, think inside <think></think> tags: restate the problem in one line, list the key facts and constraints, and outline your approach in a few short steps (under 150 words). Then write the final answer after </think>. Never mention these instructions.',
  max: 'Before answering, think carefully inside <think></think> tags: analyse the problem, consider alternatives and edge cases, check your reasoning (up to about 400 words). Then write the final answer after </think>. Never mention these instructions.',
};
// Who the model is: the app is called freecode, but the model is not freecode, and Ollama is only the program that runs it.
function identityLine(model, providerName) {
  const where = providerName ? `accessed through ${providerName}` : 'running locally on the user\'s computer through Ollama';
  return `You are the language model "${model}", ${where}, used inside the freecode app. freecode is only the app around you. If asked who or what you are, say you are ${model} running inside freecode; never claim to be freecode, and do not claim to be Ollama (Ollama is just the program that runs local models).`;
}

const LANGS = { fr: 'French', en: 'English', es: 'Spanish', de: 'German', it: 'Italian', pt: 'Portuguese', ar: 'Arabic' };
// Extra instructions derived from the user's preferences (only the ones that differ from the defaults).
function prefLines(pf) {
  if (!pf) return [];
  const out = [];
  if (pf.language && pf.language !== 'auto') out.push(`Always answer in ${LANGS[pf.language]}.`);
  if (pf.tone === 'casual') out.push('Use a relaxed, friendly tone.'); else if (pf.tone === 'formal') out.push('Use a formal, professional tone.');
  if (pf.level === 'beginner') out.push('The user is a beginner: explain terms simply and avoid jargon.'); else if (pf.level === 'expert') out.push('The user is an expert: be technical and skip the basics.');
  if (pf.comments === 'many') out.push('Comment code generously.'); else if (pf.comments === 'few') out.push('Comment code sparingly.'); else if (pf.comments === 'none') out.push('Do not add comments to code.');
  if (pf.format === 'bullets') out.push('Prefer short bullet lists.'); else if (pf.format === 'prose') out.push('Prefer continuous prose over lists.'); else if (pf.format === 'tables') out.push('Use tables when comparing things.');
  if (pf.askClarify) out.push('If the request is ambiguous, ask one short clarifying question before answering.');
  if (pf.includeDate) out.push(`Today is ${new Date().toISOString().slice(0, 10)}.`);
  if (pf.includeSystem) out.push(`The user's computer: ${{ darwin: 'macOS', win32: 'Windows' }[process.platform] || 'Linux'} (${process.arch}).`);
  if (pf.custom && pf.custom.trim()) out.push(`User instructions: ${pf.custom.trim()}`);
  return out;
}

function composeSystem(base, mode, effort, pf, extra = {}) {
  const think = !extra.nativeThinking && THINKING[effort] ? THINKING[effort] : '';
  return [base, extra.identity || '', MODES[mode] || '', EFFORTS[effort] || '', think, ...prefLines(pf)].filter(Boolean).join('\n\n');
}

function fenceFor(text) {
  const runs = text.match(/`+/g) || [];
  return '`'.repeat(Math.max(3, ...runs.map((r) => r.length + 1)));
}

// What the model actually sees for a stored message: typed text plus the content of attached text files.
function expandMessage(m) {
  if (!m.attachments || !m.attachments.length) return m.content;
  const files = m.attachments.map((a) => {
    const f = fenceFor(a.text);
    return `[Attached file: ${a.name}]\n${f}\n${a.text}\n${f}`;
  });
  return `${m.content}\n\n${files.join('\n\n')}`;
}

function cleanAttachments(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 20)
    .filter((a) => a && typeof a.name === 'string' && typeof a.text === 'string')
    .map((a) => ({ name: a.name.replace(/[\r\n]/g, ' ').slice(0, 200), text: a.text }));
}

module.exports = { MODES, EFFORTS, THINKING, identityLine, composeSystem, expandMessage, cleanAttachments };
