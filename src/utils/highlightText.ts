import { expandTermVariants } from './searchQuery';

export interface TextSegment {
  text: string;
  highlighted: boolean;
}

export interface SearchHighlightController {
  count: number;
  focusMatch: (index: number) => DOMRect | null;
  cleanup: () => void;
}

const COMBINING_MARKS_RE = /[\u0300-\u036f]/g;

interface FoldedIndexMap {
  folded: string;
  origStart: number[];
  origEnd: number[];
}

function buildFoldedWithIndexMap(original: string): FoldedIndexMap {
  let folded = '';
  const origStart: number[] = [];
  const origEnd: number[] = [];

  for (let i = 0; i < original.length; i += 1) {
    const ch = original[i];
    const lower = ch.toLowerCase();

    if (lower === 'ß') {
      folded += 'ss';
      origStart.push(i, i);
      origEnd.push(i + 1, i + 1);
      continue;
    }

    const stripped = lower.normalize('NFD').replace(COMBINING_MARKS_RE, '');
    if (stripped.length === 0) {
      // Standalone combining diacritic mark — extend previous base character's span
      if (origEnd.length > 0) {
        origEnd[origEnd.length - 1] = i + 1;
      }
      continue;
    }

    for (let j = 0; j < stripped.length; j += 1) {
      folded += stripped[j];
      origStart.push(i);
      origEnd.push(i + 1);
    }
  }

  return { folded, origStart, origEnd };
}

function expandUniqueVariants(terms: readonly string[]): string[] {
  const set = new Set<string>();
  for (const raw of terms) {
    const clean = raw.trim();
    if (clean.length < 2) continue;
    const expanded = expandTermVariants(clean);
    for (const v of expanded.variants) {
      if (v.length >= 2) set.add(v);
    }
  }
  return Array.from(set).toSorted((a, b) => b.length - a.length);
}

function findMappedMatches(
  original: string,
  variants: readonly string[],
): Array<{ start: number; end: number }> {
  if (!original || variants.length === 0) return [];
  const { folded, origStart, origEnd } = buildFoldedWithIndexMap(original);
  if (!folded) return [];

  const rawRanges: Array<{ start: number; end: number }> = [];
  for (let vIdx = 0; vIdx < variants.length; vIdx += 1) {
    const term = variants[vIdx];
    let pos = folded.indexOf(term);
    while (pos !== -1) {
      const endPos = pos + term.length;
      if (endPos <= origEnd.length) {
        const start = origStart[pos];
        const end = origEnd[endPos - 1];
        if (end > start) {
          rawRanges.push({ start, end });
        }
      }
      pos = folded.indexOf(term, endPos);
    }
  }

  if (rawRanges.length <= 1) return rawRanges;
  rawRanges.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: Array<{ start: number; end: number }> = [rawRanges[0]];
  for (let i = 1; i < rawRanges.length; i += 1) {
    const prev = merged[merged.length - 1];
    const cur = rawRanges[i];
    if (cur.start <= prev.end) {
      prev.end = Math.max(prev.end, cur.end);
    } else {
      merged.push(cur);
    }
  }
  return merged;
}

/**
 * Splits a plain string into highlighted and non-highlighted segments for list rows,
 * supporting accent-insensitive & German umlaut/digraph matching (`mueller` highlights `Müller`).
 */
export function splitHighlightSegments(
  input: string,
  terms: readonly string[],
): TextSegment[] {
  if (!input || terms.length === 0) {
    return [{ text: input, highlighted: false }];
  }
  const variants = expandUniqueVariants(terms);
  if (variants.length === 0) {
    return [{ text: input, highlighted: false }];
  }

  const hits = findMappedMatches(input, variants);
  if (hits.length === 0) {
    return [{ text: input, highlighted: false }];
  }

  const out: TextSegment[] = [];
  let cursor = 0;
  for (const hit of hits) {
    if (hit.start > cursor) {
      out.push({ text: input.slice(cursor, hit.start), highlighted: false });
    }
    out.push({ text: input.slice(hit.start, hit.end), highlighted: true });
    cursor = hit.end;
  }
  if (cursor < input.length) {
    out.push({ text: input.slice(cursor), highlighted: false });
  }
  return out;
}

/**
 * Finds the best excerpt around any matching term (diacritic & umlaut aware) for body snippets.
 */
export function buildFoldedMatchSnippet(
  text: string,
  terms: readonly string[],
  maxContextBefore = 48,
  maxContextAfter = 105,
): string {
  if (!text || terms.length === 0) return '';
  const variants = expandUniqueVariants(terms);
  if (variants.length === 0) return '';
  const hits = findMappedMatches(text, variants);
  if (hits.length === 0) return '';

  const first = hits[0];
  const start = Math.max(0, first.start - maxContextBefore);
  const end = Math.min(text.length, first.end + maxContextAfter);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  return `${prefix}${text.slice(start, end).replace(/\s+/g, ' ').trim()}${suffix}`;
}

interface HighlightCapableWindow extends Window {
  CSS?: typeof CSS & {
    highlights?: Map<string, unknown>;
  };
  Highlight?: new (...ranges: AbstractRange[]) => unknown;
}

/**
 * Highlights search terms inside a DOM root (either main document plain-text pane or
 * same-origin sanitized iframe document) using the CSS Custom Highlight API when available,
 * falling back to safe TreeWalker `<mark>` wrapping without `innerHTML`.
 * Returns a controller supporting match counts, jumping to any match (`focusMatch`), and cleanup.
 */
export function applyDomSearchHighlights(
  root: Node,
  targetDoc: Document,
  targetWin: Window,
  terms: readonly string[],
): SearchHighlightController {
  const win = targetWin as HighlightCapableWindow;
  const variants = expandUniqueVariants(terms);

  // Clear any prior highlights registered in this window
  win.CSS?.highlights?.delete('search-results');
  win.CSS?.highlights?.delete('search-active');

  if (variants.length === 0) {
    return { count: 0, focusMatch: () => null, cleanup: () => {} };
  }

  const walker = targetDoc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  let node = walker.nextNode();
  while (node) {
    const parentTag = node.parentElement?.tagName;
    if (parentTag !== 'STYLE' && parentTag !== 'SCRIPT') {
      textNodes.push(node as Text);
    }
    node = walker.nextNode();
  }

  // Primary: CSS Custom Highlight API (zero DOM mutation)
  if (win.CSS?.highlights && typeof win.Highlight === 'function') {
    const ranges: Range[] = [];
    for (const textNode of textNodes) {
      const value = textNode.textContent ?? '';
      const hits = findMappedMatches(value, variants);
      for (const hit of hits) {
        const range = targetDoc.createRange();
        range.setStart(textNode, hit.start);
        range.setEnd(textNode, hit.end);
        ranges.push(range);
      }
    }

    if (ranges.length > 0) {
      const highlight = new win.Highlight(...ranges);
      win.CSS.highlights.set('search-results', highlight);
    }

    return {
      count: ranges.length,
      focusMatch: (index: number) => {
        if (ranges.length === 0 || !win.CSS?.highlights || typeof win.Highlight !== 'function') {
          return null;
        }
        const safeIdx = ((index % ranges.length) + ranges.length) % ranges.length;
        const activeRange = ranges[safeIdx];
        win.CSS.highlights.set('search-active', new win.Highlight(activeRange));
        return activeRange.getBoundingClientRect();
      },
      cleanup: () => {
        win.CSS?.highlights?.delete('search-results');
        win.CSS?.highlights?.delete('search-active');
      },
    };
  }

  // Fallback: safe TreeWalker <mark> wrapping (no innerHTML)
  const createdMarks: HTMLElement[] = [];
  for (const textNode of textNodes) {
    const value = textNode.textContent ?? '';
    const hits = findMappedMatches(value, variants);
    if (hits.length === 0) continue;

    const frag = targetDoc.createDocumentFragment();
    let cursor = 0;
    for (const hit of hits) {
      if (hit.start > cursor) {
        frag.append(value.slice(cursor, hit.start));
      }
      const mark = targetDoc.createElement('mark');
      mark.className = 'pb-search-mark';
      mark.textContent = value.slice(hit.start, hit.end);
      createdMarks.push(mark);
      frag.append(mark);
      cursor = hit.end;
    }
    if (cursor < value.length) {
      frag.append(value.slice(cursor));
    }
    textNode.replaceWith(frag);
  }

  let activeMarkIdx = -1;

  return {
    count: createdMarks.length,
    focusMatch: (index: number) => {
      if (createdMarks.length === 0) return null;
      if (activeMarkIdx >= 0 && createdMarks[activeMarkIdx]) {
        createdMarks[activeMarkIdx].classList.remove('pb-search-mark-active');
      }
      const safeIdx = ((index % createdMarks.length) + createdMarks.length) % createdMarks.length;
      activeMarkIdx = safeIdx;
      const mark = createdMarks[safeIdx];
      mark.classList.add('pb-search-mark-active');
      return mark.getBoundingClientRect();
    },
    cleanup: () => {
      for (const mark of createdMarks) {
        if (!mark.parentNode) continue;
        const text = targetDoc.createTextNode(mark.textContent ?? '');
        mark.replaceWith(text);
      }
    },
  };
}
