# SpanCite

**Verify that any LLM's extracted facts are actually grounded in the source text.** Give SpanCite a source document and an extraction file (JSON); it locates each claim in the source with exact offsets, line and column, highlights the evidence in HTML, and fails CI when a claim cannot be grounded.

[![CI](https://github.com/sbdhkfl/spancite/actions/workflows/ci.yml/badge.svg)](https://github.com/sbdhkfl/spancite/actions/workflows/ci.yml)
[![Pages](https://github.com/sbdhkfl/spancite/actions/workflows/pages.yml/badge.svg)](https://github.com/sbdhkfl/spancite/actions/workflows/pages.yml)
[![Live verifier](https://img.shields.io/badge/demo-live-ef4444)](https://sbdhkfl.github.io/spancite/)

> Part of the **Mag 7 series** — one improved or goal-aligned open-source project per Magnificent Seven company.

---

## Why this exists (Mag 7 analysis: Google)

Google's open-source attention is concentrated on **AI you can trust and verify** — grounding model output in real sources — plus developer AI tooling:

| Repository | Stars | What it is | Google's goal it serves |
| --- | ---: | --- | --- |
| [`google/langextract`](https://github.com/google/langextract) | ~39.8k | Python library extracting structured info from text with source-grounded spans | Reliable, attributable LLM extraction |
| [`google/gemini-cli`](https://github.com/google/gemini-cli) | ~110.3k | Terminal AI agent | Developer AI adoption |
| [`google-gemini/gemini-skills`](https://github.com/google-gemini/gemini-skills) | ~8.4k | Skills for Gemini | Agent capabilities |
| [`google-deepmind/alphafold3`](https://github.com/google-deepmind/alphafold3) | ~8.9k | Biomolecular structure prediction | AI for science |

**The gap:** `langextract` does extraction and grounding inside one Python pipeline. But most teams already have a model, a prompt and a pile of JSON outputs — and no independent way to ask: *"Are these quotes really in the source? Where exactly? What if whitespace, casing or OCR noise differs? What if the model hallucinated a quote?"* There was no zero-dependency, language-agnostic verifier that checks the **grounding of any extraction format** after the fact, and no browser tool for spot-checking a contract, paper or transcript.

**SpanCite** is that verifier: exact → whitespace-normalized → case-folded → fuzzy matching, with offsets, line/column, coverage stats, an HTML evidence report and CI exit codes — in ~250 lines of dependency-free JavaScript.

## What it does

- **`find`** — locate a quote in source text: exact, whitespace-normalized, case-folded or fuzzy (`threshold` default `0.82`), with `start`, `end`, `line`, `column`, `endLine`, `method`, `confidence`
- **`verify`** — validate a whole extractions JSON file against a source; accepts strings or objects (`text`, `quote`, `value`, `extraction` as text keys; `label`, `field`, `name` as labels); returns grounded/ungrounded lists, coverage, per-item citations
- **`--html report.html`** — standalone evidence report: source text with each grounded span `<mark>`-highlighted and labeled (non-overlapping, HTML-escaped); ungrounded items listed separately
- **`--fail-on ungrounded`** — exit `1` if anything can't be grounded, ready for CI gates
- **`--no-fuzzy`** — exact/whitespace/casefold only for strict legal or medical review
- **Browser checker** — paste source + extractions, get grounded/ungrounded results and highlighted source: <https://sbdhkfl.github.io/spancite/>

## Quick start

Extractions can be a JSON array of strings or objects:

```json
[
  "The agreement may be terminated with 30 days written notice.",
  { "label": "payment", "text": "net 30 days" },
  { "label": "hallucination", "text": "treble damages are capped at $50,000" }
]
```

```bash
git clone https://github.com/sbdhkfl/spancite
cd spancite

node bin/spancite.js find --source contract.md --text "net 30 days" --json
node bin/spancite.js verify --source contract.md --extractions llm-output.json
node bin/spancite.js verify --source contract.md --extractions llm-output.json --html report.html
node bin/spancite.js verify --source contract.md --extractions out.json --fail-on ungrounded --json
```

Output:

```
grounded 2/3 (66.7%)
  ✓ payment :: "net 30 days" → line 12, col 34 (exact)
  ✗ hallucination :: "treble damages are capped at $50,000" — not found (best 0.41)
```

## Library

```js
import { findSpan, verifyExtractions, renderHighlights, formatCitation } from 'spancite';

const hit = findSpan(source, 'net 30 days', { threshold: 0.82 });
// { start, end, text, line, column, endLine, method: 'exact', confidence: 1 }

const report = verifyExtractions(source, extractions, { threshold: 0.82, allowFuzzy: true });
console.log(report.groundedCount, report.ungrounded, renderHighlights(source, report.items));
```

Exports: `offsetToLineColumn`, `findSpan`, `verifyExtractions`, `renderHighlights`, `formatCitation`.

## How it compares

| | SpanCite | `langextract` | manual spot-check |
| --- | --- | --- | --- |
| Works on any model's output | ✅ | Gemini/Llama via pipeline | ✅ |
| Post-hoc grounding verification | ✅ | built into extraction | ❌ |
| Exact / whitespace / casefold / fuzzy tiers | ✅ | mostly exact alignment | ❌ |
| JSON input → offsets + line/column | ✅ | Python only | ❌ |
| Standalone HTML evidence report | ✅ | ❌ | manual |
| CI exit code on ungrounded claims | ✅ | ❌ | ❌ |
| Dependencies / runtime | 0 / Node ≥20 or browser | Python + LLM SDK | — |

## Tests

```bash
npm test
# 13 tests passing (node:test)
```

Tests cover exact, whitespace, casefold and fuzzy matches; duplicate-occurrence handling; fuzzy threshold boundaries; line/column/endLine calculations; extraction normalization (strings and multiple object key conventions); coverage and ungrounded reporting; highlight escaping and non-overlap; CLI verify/find, `--html`, `--fail-on` and exit codes.

## Honest limitations

- Fuzzy matching is a character-level similarity heuristic, not semantic entailment. A paraphrased claim ("payment is due in a month") will **not** ground against "net 30 days" — by design, because SpanCite verifies quotes, not meaning.
- `occurrence > 1` returns `null` for the exact-duplicate case rather than guessing which occurrence was meant; pass surrounding context in the quote to disambiguate.
- Highlights are non-overlapping by design; overlapping extraction claims are rendered using the first span that claims each region.
- HTML output escapes source text; it is a review artifact, not a full document renderer.

## License

MIT © 2026 sbdhkfl. Not affiliated with Google. "Google", "Gemini" and "LangExtract" are trademarks of their respective owners.
