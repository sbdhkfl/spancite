/**
 * SpanCite — make LLM extractions verifiable.
 *
 * Given source text and extracted values (from langextract, Gemini, any LLM),
 * locate the exact span each value came from. Exact, whitespace-normalized and
 * case-insensitive matching run first; a token-window fuzzy matcher catches
 * minor paraphrase while still reporting a confidence score. Anything that
 * cannot be grounded is surfaced instead of silently trusted.
 */

function squash(text) {
  let out = '';
  const map = [];
  let inSpace = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      if (out.length > 0) inSpace = true;
      continue;
    }
    if (inSpace) {
      out += ' ';
      map.push(i - 1);
      inSpace = false;
    }
    out += ch;
    map.push(i);
  }
  return { out, map };
}

function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return starts;
}

export function offsetToLineColumn(text, offset, starts = lineStarts(text)) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo + 1, column: offset - starts[lo] + 1 };
}

function locate(text, offset, length, method, confidence, starts) {
  const { line, column } = offsetToLineColumn(text, offset, starts);
  return {
    start: offset,
    end: offset + length,
    text: text.slice(offset, offset + length),
    line,
    column,
    endLine: offsetToLineColumn(text, offset + Math.max(0, length - 1), starts).line,
    method,
    confidence,
  };
}

function lcsLength(a, b) {
  const dp = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    let prev = 0;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = a[i - 1] === b[j - 1] ? prev + 1 : Math.max(dp[j], dp[j - 1]);
      prev = tmp;
    }
  }
  return dp[b.length];
}

function tokenize(text) {
  const tokens = [];
  const re = /\S+/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    tokens.push({ raw: m[0], norm: m[0].toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''), start: m.index, end: m.index + m[0].length });
  }
  return tokens;
}

function equalsIgnoreCase(a, b) {
  return a.toLowerCase() === b.toLowerCase();
}

/**
 * Locate `quote` in `source`.
 * Returns {start,end,text,line,column,endLine,method,confidence} or null.
 */
export function findSpan(source, quote, { threshold = 0.82, allowFuzzy = true, occurrence = 1 } = {}) {
  if (typeof source !== 'string' || typeof quote !== 'string') throw new TypeError('source and quote must be strings');
  const needle = quote.trim();
  if (!needle) return null;
  if (!(threshold >= 0 && threshold <= 1)) throw new Error('threshold must be between 0 and 1');
  const starts = lineStarts(source);

  // 1. exact occurrences
  let from = 0;
  let exactOffset = -1;
  for (let n = 0; n < Math.max(1, occurrence); n++) {
    exactOffset = source.indexOf(needle, from);
    if (exactOffset === -1) break;
    from = exactOffset + 1;
  }
  if (exactOffset !== -1) return locate(source, exactOffset, needle.length, 'exact', 1, starts);
  if (occurrence > 1) return null;

  // 2. whitespace-normalized (preserves original offsets via map)
  const sq = squash(source);
  const nq = squash(needle);
  const squashedNeedle = nq.out;
  if (squashedNeedle) {
    const idx = sq.out.indexOf(squashedNeedle);
    if (idx !== -1) {
      const start = sq.map[idx];
      const end = sq.map[idx + squashedNeedle.length - 1] + 1;
      return locate(source, start, end - start, 'whitespace', 0.99, starts);
    }
  }

  // 3. case-insensitive, whitespace-normalized
  if (squashedNeedle && sq.out.toLowerCase().length === sq.out.length) {
    const idx = sq.out.toLowerCase().indexOf(squashedNeedle.toLowerCase());
    if (idx !== -1) {
      const start = sq.map[idx];
      const end = sq.map[idx + squashedNeedle.length - 1] + 1;
      return locate(source, start, end - start, 'casefold', 0.97, starts);
    }
  }

  // 4. fuzzy token window
  if (!allowFuzzy) return null;
  const qTokens = tokenize(needle);
  if (qTokens.length === 0) return null;
  const sTokens = tokenize(source);
  if (sTokens.length === 0) return null;
  const qNorm = qTokens.map((t) => t.norm || t.raw.toLowerCase());
  const sNorm = sTokens.map((t) => t.norm || t.raw.toLowerCase());
  let best = { score: 0, startIdx: -1, endIdx: -1 };
  const sizes = [...new Set([Math.max(1, qTokens.length - 1), qTokens.length, qTokens.length + 1])].filter((w) => w <= sTokens.length);
  for (const windowSize of sizes) {
    for (let i = 0; i + windowSize <= sTokens.length; i++) {
      const windowTokens = sNorm.slice(i, i + windowSize);
      const lcs = lcsLength(qNorm, windowTokens);
      const score = (2 * lcs) / (qNorm.length + windowTokens.length);
      if (score > best.score) best = { score, startIdx: i, endIdx: i + windowSize - 1 };
    }
  }
  if (best.startIdx === -1 || best.score < threshold) return null;
  const start = sTokens[best.startIdx].start;
  const end = sTokens[best.endIdx].end;
  return locate(source, start, end - start, 'fuzzy', Number(best.score.toFixed(4)), starts);
}

function itemText(item) {
  if (typeof item === 'string') return item;
  if (!item || typeof item !== 'object') return '';
  const v = item.text ?? item.quote ?? item.value ?? item.extraction ?? '';
  return typeof v === 'string' ? v : String(v);
}

function itemLabel(item, index) {
  if (item && typeof item === 'object') return item.label ?? item.field ?? item.name ?? `item_${index + 1}`;
  return `item_${index + 1}`;
}

/**
 * Verify a list of extractions against source text.
 */
export function verifyExtractions(source, extractions, options = {}) {
  if (typeof source !== 'string') throw new TypeError('source must be a string');
  if (!Array.isArray(extractions)) throw new TypeError('extractions must be an array');
  const items = [];
  const grounded = [];
  const ungrounded = [];
  for (let i = 0; i < extractions.length; i++) {
    const raw = extractions[i];
    const label = itemLabel(raw, i);
    const text = itemText(raw);
    const span = findSpan(source, text, options);
    const record = { index: i, label, text, grounded: Boolean(span), span, reason: span ? null : 'not_found_in_source' };
    items.push(record);
    if (span) grounded.push(record);
    else ungrounded.push(record);
  }
  const total = items.length;
  return {
    total,
    groundedCount: grounded.length,
    ungroundedCount: ungrounded.length,
    coverage: total === 0 ? 1 : Number((grounded.length / total).toFixed(4)),
    items,
    grounded,
    ungrounded,
  };
}

function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Render source text with grounded spans wrapped in <mark>.
 * Label/confidence are exposed as title/data attributes.
 */
export function renderHighlights(source, items) {
  const spans = [];
  for (const it of items) {
    const s = it.span || it;
    if (s && Number.isInteger(s.start) && Number.isInteger(s.end) && s.end > s.start && s.start >= 0 && s.end <= source.length) {
      spans.push({ start: s.start, end: s.end, label: it.label || 'match', confidence: s.confidence ?? 1 });
    }
  }
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const chosen = [];
  let cursor = 0;
  for (const s of spans) {
    if (s.start < cursor) continue;
    chosen.push(s);
    cursor = s.end;
  }
  let html = '';
  let pos = 0;
  for (const s of chosen) {
    html += escapeHtml(source.slice(pos, s.start));
    html += `<mark data-label="${escapeHtml(String(s.label))}" title="${escapeHtml(String(s.label))} · ${Math.round(s.confidence * 100)}%">${escapeHtml(source.slice(s.start, s.end))}</mark>`;
    pos = s.end;
  }
  html += escapeHtml(source.slice(pos));
  return html;
}

export function formatCitation(record) {
  if (!record || !record.span) return `${record?.label ?? 'item'}: UNGROUNDED`;
  const s = record.span;
  const lines = s.line === s.endLine ? `line ${s.line}` : `lines ${s.line}–${s.endLine}`;
  return `${record.label}: "${s.text}" (${lines}, ${Math.round(s.confidence * 100)}% ${s.method})`;
}
