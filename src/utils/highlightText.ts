export interface TextSegment {
  text: string;
  highlighted: boolean;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Splits a plain string into highlighted and non-highlighted segments for list rows.
 */
export function splitHighlightSegments(
  input: string,
  terms: readonly string[],
): TextSegment[] {
  if (!input || terms.length === 0) {
    return [{ text: input, highlighted: false }];
  }
  const cleanTerms = terms.filter((t) => t.trim().length >= 2);
  if (cleanTerms.length === 0) {
    return [{ text: input, highlighted: false }];
  }

  const pattern = new RegExp(`(${cleanTerms.map(escapeRegExp).join('|')})`, 'gi');
  const parts = input.split(pattern);
  const out: TextSegment[] = [];

  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (!part) continue;
    out.push({
      text: part,
      highlighted: i % 2 === 1,
    });
  }
  return out;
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
 */
export function applyDomSearchHighlights(
  root: Node,
  targetDoc: Document,
  targetWin: Window,
  terms: readonly string[],
): { count: number; cleanup: () => void } {
  const win = targetWin as HighlightCapableWindow;
  const cleanTerms = terms
    .map((t) => t.trim().toLowerCase())
    .filter((t) => t.length >= 2);

  // Clear any prior highlights registered in this window
  win.CSS?.highlights?.delete('search-results');

  if (cleanTerms.length === 0) {
    return { count: 0, cleanup: () => {} };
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

  const findMatches = (text: string): Array<{ start: number; end: number }> => {
    const lower = text.toLowerCase();
    const rawRanges: Array<{ start: number; end: number }> = [];
    for (const term of cleanTerms) {
      let pos = lower.indexOf(term);
      while (pos !== -1) {
        rawRanges.push({ start: pos, end: pos + term.length });
        pos = lower.indexOf(term, pos + term.length);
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
  };

  // Primary: CSS Custom Highlight API (zero DOM mutation)
  if (win.CSS?.highlights && typeof win.Highlight === 'function') {
    const ranges: Range[] = [];
    for (const textNode of textNodes) {
      const value = textNode.textContent ?? '';
      const hits = findMatches(value);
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
      cleanup: () => {
        win.CSS?.highlights?.delete('search-results');
      },
    };
  }

  // Fallback: safe TreeWalker <mark> wrapping (no innerHTML)
  const createdMarks: HTMLElement[] = [];
  for (const textNode of textNodes) {
    const value = textNode.textContent ?? '';
    const hits = findMatches(value);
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

  return {
    count: createdMarks.length,
    cleanup: () => {
      for (const mark of createdMarks) {
        if (!mark.parentNode) continue;
        const text = targetDoc.createTextNode(mark.textContent ?? '');
        mark.replaceWith(text);
      }
    },
  };
}
