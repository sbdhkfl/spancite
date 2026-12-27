import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { findSpan, verifyExtractions, renderHighlights, formatCitation, offsetToLineColumn } from '../src/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, '..', 'bin', 'spancite.js');

test('exact match returns offsets, line and column', () => {
  const src = 'The invoice was sent on 2026-01-15.\nPayment is due in 30 days.';
  const span = findSpan(src, '2026-01-15');
  assert.equal(span.method, 'exact');
  assert.equal(span.confidence, 1);
  assert.equal(span.start, 24);
  assert.equal(span.end, 34);
  assert.equal(span.line, 1);
  assert.equal(span.column, 25);
  assert.equal(span.endLine, 1);
  assert.equal(src.slice(span.start, span.end), '2026-01-15');
});

test('whitespace-normalized match maps back to original offsets', () => {
  const src = 'Acme   Corp\n  agreed to pay\n$1,250.00 by Friday.';
  const span = findSpan(src, 'Acme Corp agreed to pay $1,250.00');
  assert.equal(span.method, 'whitespace');
  assert.equal(src.slice(span.start, span.end), 'Acme   Corp\n  agreed to pay\n$1,250.00');
  assert.equal(span.line, 1);
  assert.equal(span.endLine, 3);
});

test('case-insensitive match handles normalized casing', () => {
  const src = 'The Term is thirty (30) days from DELIVERY.';
  const span = findSpan(src, 'thirty (30) days from delivery');
  assert.equal(span.method, 'casefold');
  assert.equal(span.text, 'thirty (30) days from DELIVERY');
});

test('duplicate occurrences respect occurrence index', () => {
  const src = 'alpha beta alpha gamma alpha';
  const first = findSpan(src, 'alpha');
  assert.equal(first.start, 0);
  const second = findSpan(src, 'alpha', { occurrence: 2 });
  assert.equal(second.start, 11);
  const third = findSpan(src, 'alpha', { occurrence: 3 });
  assert.equal(third.start, 23);
  assert.equal(findSpan(src, 'alpha', { occurrence: 4 }), null);
});

test('fuzzy token match catches minor paraphrase with lower confidence', () => {
  const src = 'The vendor shall deliver all goods within ten business days of order.';
  const span = findSpan(src, 'vendor shall deliver all goods within ten business days of ordering');
  assert.equal(span.method, 'fuzzy');
  assert.ok(span.confidence > 0.82 && span.confidence < 1);
  assert.match(span.text, /^vendor shall deliver/);

  const minor = findSpan(src, 'The vendor shall deliver all goods within fifteen business days', { threshold: 0.7 });
  assert.ok(minor);
  assert.equal(minor.method, 'fuzzy');
  assert.ok(minor.confidence < 1 && minor.confidence >= 0.7);
});

test('unrelated quote is ungrounded', () => {
  const src = 'The quick brown fox jumps over the lazy dog.';
  assert.equal(findSpan(src, 'quantum entanglement stabilizes the lattice'), null);
  assert.equal(findSpan(src, 'quick brown foxes', { allowFuzzy: false }), null);
  assert.equal(findSpan(src, ''), null);
});

test('unicode offsets follow JS UTF-16 indices and line tracking', () => {
  const src = '🚀 Launch\n\nCafé opening at 9:00.\n日本語のテキスト';
  const span = findSpan(src, '9:00');
  assert.equal(src.slice(span.start, span.end), '9:00');
  assert.equal(span.line, 3);
  const jp = findSpan(src, '日本語');
  assert.equal(jp.line, 4);
  assert.equal(offsetToLineColumn(src, 0).line, 1);
});

test('verifyExtractions separates grounded from hallucinations and computes coverage', () => {
  const src = 'Contract date: 2026-02-01. Total: $42,000. Signed by Jane Doe.';
  const result = verifyExtractions(src, [
    { label: 'date', text: '2026-02-01' },
    { label: 'amount', text: '$42,000' },
    { label: 'signer', text: 'Jane Doe' },
    { label: 'risk', text: 'unlimited liability' },
  ]);
  assert.equal(result.total, 4);
  assert.equal(result.groundedCount, 3);
  assert.equal(result.ungroundedCount, 1);
  assert.equal(result.coverage, 0.75);
  assert.equal(result.ungrounded[0].label, 'risk');
  assert.equal(result.ungrounded[0].reason, 'not_found_in_source');
  assert.equal(result.items[0].span.start, 15);
});

test('verifyExtractions accepts plain strings and empty input', () => {
  const r = verifyExtractions('hello world', ['world', 'missing']);
  assert.equal(r.total, 2);
  assert.equal(r.groundedCount, 1);
  assert.equal(r.items[0].label, 'item_1');
  const empty = verifyExtractions('hello', []);
  assert.equal(empty.coverage, 1);
  assert.equal(empty.total, 0);
  assert.throws(() => verifyExtractions('x', 'not-array'), /array/);
});

test('renderHighlights escapes HTML and does not nest overlapping spans', () => {
  const src = 'A <script> alert("x") </script> B';
  const span = findSpan(src, 'alert("x")');
  const html = renderHighlights(src, [{ label: 'call', span }]);
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('<mark data-label="call"'));
  assert.ok(html.includes('alert(&quot;x&quot;)</mark>'));

  const src2 = 'alpha beta gamma';
  const html2 = renderHighlights(src2, [
    { label: 'one', span: { start: 0, end: 10, confidence: 1 } },
    { label: 'two', span: { start: 6, end: 16, confidence: 1 } },
  ]);
  assert.equal(html2.match(/<mark/g).length, 1);
});

test('formatCitation renders line ranges', () => {
  const src = 'one two\nthree four';
  const span = findSpan(src, 'two three');
  const line = formatCitation({ label: 'phrase', span });
  assert.match(line, /phrase: "two\nthree" \(lines 1–2, 99% whitespace\)/);
  assert.match(formatCitation({ label: 'x', span: null }), /UNGROUNDED/);
});

test('CLI verify emits JSON, HTML and exit codes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'spancite-'));
  try {
    const src = join(dir, 'source.txt');
    const ext = join(dir, 'extractions.json');
    const html = join(dir, 'report.html');
    writeFileSync(src, 'Agreement dated 2026-03-04 between Acme Corp and Globex.');
    writeFileSync(ext, JSON.stringify([{ label: 'date', text: '2026-03-04' }, { label: 'party', text: 'Acme Corp' }]));
    const ok = spawnSync(process.execPath, [cli, 'verify', '--source', src, '--extractions', ext, '--json'], { encoding: 'utf8' });
    assert.equal(ok.status, 0, ok.stderr);
    const parsed = JSON.parse(ok.stdout);
    assert.equal(parsed.coverage, 1);
    assert.equal(parsed.groundedCount, 2);
    assert.match(ok.stderr, /^$/);

    writeFileSync(ext, JSON.stringify([{ label: 'date', text: '2026-03-04' }, { label: 'party', text: 'Initech' }]));
    const bad = spawnSync(process.execPath, [cli, 'verify', '--source', src, '--extractions', ext, '--html', html, '--json'], { encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.equal(JSON.parse(bad.stdout).ungroundedCount, 1);
    assert.match(readFileSync(html, 'utf8'), /UNGROUNDED/);
    const never = spawnSync(process.execPath, [cli, 'verify', '--source', src, '--extractions', ext, '--fail-on', 'never'], { encoding: 'utf8' });
    assert.equal(never.status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI find works with stdin', () => {
  const r = spawnSync(process.execPath, [cli, 'find', '--source', '-', '--text', 'needle', '--json'], { input: 'haystack needle haystack', encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.found, true);
  assert.equal(out.span.start, 9);
  const miss = spawnSync(process.execPath, [cli, 'find', '--source', '-', '--text', 'absent'], { input: 'haystack', encoding: 'utf8' });
  assert.equal(miss.status, 1);
});
