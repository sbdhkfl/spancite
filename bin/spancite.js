#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { findSpan, verifyExtractions, renderHighlights, formatCitation } from '../src/index.js';

const argv = process.argv.slice(2);
const command = argv[0] && !argv[0].startsWith('-') ? argv[0] : 'help';
const rest = command === 'help' ? argv : argv.slice(1);

function flag(name, fallback) {
  const i = rest.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const v = rest[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}
const has = (name) => rest.includes(`--${name}`);
function fail(msg) { console.error(`spancite: ${msg}`); process.exit(1); }
function valueFlags() {
  return new Set(['--source', '--extractions', '--text', '--threshold', '--html', '--fail-on']);
}
function positionals() {
  const vf = valueFlags();
  return rest.filter((a, i) => !a.startsWith('--') && !vf.has(rest[i - 1]));
}
function readSource() {
  const src = flag('source');
  if (!src) fail('requires --source <file|->');
  try {
    return src === '-' ? readFileSync(0, 'utf8') : readFileSync(src, 'utf8');
  } catch (e) { fail(`cannot read source: ${e.message}`); }
}
function threshold() {
  const t = flag('threshold');
  if (t === undefined) return 0.82;
  const n = Number(t);
  if (!Number.isFinite(n) || n < 0 || n > 1) fail('--threshold expects a number between 0 and 1');
  return n;
}

function usage() {
  console.log(`spancite — verify that LLM extractions are grounded in source text

Usage:
  spancite verify --source <file|-> --extractions <file> [--threshold 0.82] [--json] [--html out.html] [--fail-on ungrounded|never]
  spancite find --source <file|-> --text "quote" [--threshold 0.82] [--json]

Examples:
  spancite verify --source paper.txt --extractions llm-output.json --html report.html
  spancite find --source contract.md --text "net 30 days" --json

Exit codes:
  verify exits 1 when any extraction cannot be grounded (unless --fail-on never).
`);
}

if (command === 'verify') {
  const source = readSource();
  const extPath = flag('extractions');
  if (!extPath || extPath === true) fail('verify requires --extractions <file>');
  let data;
  try { data = JSON.parse(readFileSync(extPath, 'utf8')); } catch (e) { fail(`cannot parse extractions JSON: ${e.message}`); }
  const extractions = Array.isArray(data) ? data : Array.isArray(data.extractions) ? data.extractions : null;
  if (!extractions) fail('extractions JSON must be an array or an object with an "extractions" array');
  let result;
  try { result = verifyExtractions(source, extractions, { threshold: threshold(), allowFuzzy: !has('no-fuzzy') }); } catch (e) { fail(e.message); }
  const htmlPath = flag('html');
  if (htmlPath && htmlPath !== true) {
    const html = `<!doctype html><meta charset="utf-8"><title>SpanCite report</title>
<style>body{font-family:ui-sans-serif,system-ui,sans-serif;max-width:960px;margin:32px auto;padding:0 18px;line-height:1.65;color:#111}h1{font-size:22px}pre{white-space:pre-wrap;background:#f6f8fa;border:1px solid #d0d7de;border-radius:10px;padding:18px}mark{background:#fde68a;border-bottom:2px solid #d97706;padding:1px 2px;border-radius:3px}.bad{color:#b91c1c}.ok{color:#047857}table{border-collapse:collapse;width:100%;font-size:14px}td,th{border:1px solid #d0d7de;padding:6px 8px;text-align:left}</style>
<h1>SpanCite grounding report</h1>
<p>${result.groundedCount}/${result.total} extractions grounded (${Math.round(result.coverage * 100)}% coverage).</p>
<h2>Source</h2><pre>${renderHighlights(source, result.items)}</pre>
<h2>Extractions</h2><table><tr><th>Label</th><th>Value</th><th>Status</th><th>Span</th></tr>
${result.items.map((r) => `<tr><td>${escapeCell(r.label)}</td><td>${escapeCell(r.text)}</td><td class="${r.grounded ? 'ok' : 'bad'}">${r.grounded ? 'grounded' : 'UNGROUNDED'}</td><td>${r.span ? `L${r.span.line}:C${r.span.column}–L${r.span.endLine} (${Math.round(r.span.confidence * 100)}% ${r.span.method})` : '—'}</td></tr>`).join('\n')}
</table>`;
    writeFileSync(htmlPath, html, 'utf8');
  }
  if (has('json')) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`${basename(sourceFileForLabel())}: ${result.groundedCount}/${result.total} grounded · coverage ${(result.coverage * 100).toFixed(1)}%`);
    for (const r of result.items) {
      console.log(`  ${r.grounded ? 'OK  ' : 'MISS'} ${formatCitation(r)}`);
    }
  }
  if (flag('fail-on', 'ungrounded') === 'ungrounded' && result.ungroundedCount > 0) process.exit(1);
  process.exit(0);
}

function sourceFileForLabel() { return flag('source') || 'stdin'; }
function escapeCell(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

if (command === 'find') {
  const source = readSource();
  const text = flag('text');
  if (!text || text === true) fail('find requires --text "quote"');
  let span;
  try { span = findSpan(source, text, { threshold: threshold(), allowFuzzy: !has('no-fuzzy') }); } catch (e) { fail(e.message); }
  if (has('json')) console.log(JSON.stringify({ found: Boolean(span), span }, null, 2));
  else if (span) console.log(`${span.line}:${span.column} [${span.method} ${Math.round(span.confidence * 100)}%] ${JSON.stringify(span.text)}`);
  else console.log('not found');
  process.exit(span ? 0 : 1);
}

if (command === 'help' || argv[0] === '--help' || argv[0] === '-h' || argv.length === 0) {
  usage();
  process.exit(0);
}
fail(`unknown command "${command}". Run "spancite --help".`);
