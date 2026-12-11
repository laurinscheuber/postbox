import type { ItemKind, MessageSummary } from '../types/mail';

/**
 * A single query term expanded into folded variants so German umlauts and ASCII digraphs
 * (`ä↔ae`, `ö↔oe`, `ü↔ue`, `ß↔ss`) as well as accented characters (`é↔e`, `ç↔c`) match seamlessly.
 */
export interface TermVariants {
  raw: string;
  variants: string[];
}

export interface ParsedSearchClause {
  /** Each entry is an OR-group of free-text terms (e.g. `invoice OR rechnung`); all groups are AND'd. */
  textTerms: TermVariants[][];
  bodyTerms: TermVariants[];
  excludedTerms: TermVariants[];
  fromTerms: TermVariants[][]; // each element is an OR-list (from:a|b)
  excludedFromTerms: TermVariants[];
  toTerms: TermVariants[][];
  excludedToTerms: TermVariants[];
  subjectTerms: TermVariants[][];
  excludedSubjectTerms: TermVariants[];
  folderTerms: TermVariants[][];
  excludedFolderTerms: TermVariants[];
  filenameTerms: TermVariants[][];
  extensions: string[][]; // each element is an OR-list (ext:pdf|docx)
  excludedExtensions: string[];
  itemKinds: ItemKind[];
  hasAttachment: boolean;
  isUnread?: boolean;
  isStarred?: boolean;
  afterTs: number | null;
  beforeTs: number | null;
  minSizeBytes: number | null;
  maxSizeBytes: number | null;
}

export interface ParsedSearchQuery {
  raw: string;
  /** Top-level OR clauses: a message matches if ANY clause matches. */
  clauses: ParsedSearchClause[];
  /** Flattened fields (union across clauses) for backwards compatibility and quick feature checks. */
  textTerms: string[];
  bodyTerms: string[];
  excludedTerms: string[];
  fromTerms: string[];
  excludedFromTerms: string[];
  toTerms: string[];
  subjectTerms: string[];
  folderTerms: string[];
  filenameTerms: string[];
  extensions: string[];
  itemKinds: ItemKind[];
  hasAttachment: boolean;
  isUnread?: boolean;
  isStarred?: boolean;
  afterTs: number | null;
  beforeTs: number | null;
  minSizeBytes: number | null;
  maxSizeBytes: number | null;
  requiresBodySearch: boolean;
  highlightTerms: string[];
  hasAnyCriteria: boolean;
  hasTextTerms: boolean;
}

export interface ActiveQueryChip {
  id: string;
  label: string;
  rawToken?: string;
  kind: 'operator' | 'filter';
}

const COMBINING_MARKS_RE = /[\u0300-\u036f]/g;

/**
 * Strips accents/diacritics and folds `ß` → `ss` for fast accent-insensitive matching.
 */
export function foldDiacritics(input: string): string {
  if (!input) return '';
  return input
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(COMBINING_MARKS_RE, '');
}

/**
 * Expands a search term into accent-folded variants + German digraph equivalents (`ä↔ae`, `ö↔oe`, `ü↔ue`).
 * Because expansion is query-side, English words like "blue" or "true" in the haystack are never corrupted.
 */
export function expandTermVariants(rawTerm: string): TermVariants {
  const clean = rawTerm.trim();
  const lower = clean.toLowerCase();
  const set = new Set<string>();

  const folded = foldDiacritics(lower);
  if (folded) set.add(folded);

  // If query uses German umlauts (ä/ö/ü), also match ASCII digraph spellings (ae/oe/ue)
  if (/[äöü]/.test(lower)) {
    const digraph = lower
      .replace(/ä/g, 'ae')
      .replace(/ö/g, 'oe')
      .replace(/ü/g, 'ue')
      .replace(/ß/g, 'ss')
      .normalize('NFD')
      .replace(COMBINING_MARKS_RE, '');
    if (digraph) set.add(digraph);
  }

  // If query uses German ASCII digraphs (ae/oe/ue), also match umlaut-folded spellings (a/o/u)
  if (/(?:ae|oe|ue)/.test(folded)) {
    const collapsed = folded
      .replace(/ae/g, 'a')
      .replace(/oe/g, 'o')
      .replace(/ue/g, 'u');
    if (collapsed && collapsed.length >= 2) set.add(collapsed);
  }

  return {
    raw: clean,
    variants: Array.from(set),
  };
}

export function matchesTermVariants(foldedHaystack: string, term: TermVariants): boolean {
  if (!foldedHaystack) return false;
  for (let i = 0; i < term.variants.length; i += 1) {
    if (foldedHaystack.includes(term.variants[i])) return true;
  }
  return false;
}

function matchesWordBoundary(foldedHaystack: string, variant: string): boolean {
  const idx = foldedHaystack.indexOf(variant);
  if (idx === -1) return false;
  const before = idx === 0 ? ' ' : foldedHaystack[idx - 1];
  const after = idx + variant.length >= foldedHaystack.length ? ' ' : foldedHaystack[idx + variant.length];
  return !/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after);
}

interface RawToken {
  text: string;
  startsWithQuote: boolean;
}

function tokenizeQuery(raw: string): RawToken[] {
  const tokens: RawToken[] = [];
  let i = 0;
  const len = raw.length;

  while (i < len) {
    while (i < len && /\s/.test(raw[i])) i += 1;
    if (i >= len) break;

    const startsWithQuote = raw[i] === '"';
    let token = '';
    while (i < len && !/\s/.test(raw[i])) {
      if (raw[i] === '"') {
        i += 1;
        while (i < len && raw[i] !== '"') {
          token += raw[i];
          i += 1;
        }
        if (i < len && raw[i] === '"') i += 1;
      } else {
        token += raw[i];
        i += 1;
      }
    }
    if (token) tokens.push({ text: token, startsWithQuote });
  }
  return tokens;
}

function getOperatorKey(tok: RawToken): string | null {
  if (tok.startsWithQuote) return null;
  const body = tok.text.startsWith('-') && tok.text.length > 1 ? tok.text.slice(1) : tok.text;
  const colonIdx = body.indexOf(':');
  if (colonIdx <= 0 || colonIdx >= body.length - 1) return null;
  return body.slice(0, colonIdx).toLowerCase();
}

function isNegatedToken(tok: RawToken): boolean {
  return !tok.startsWithQuote && tok.text.startsWith('-') && tok.text.length > 1;
}

function parseFlexibleDateToken(val: string, endOfDay: boolean): number | null {
  // YYYY-MM-DD
  if (/^\d{4}-\d{2}-\d{2}$/.test(val)) {
    const suffix = endOfDay ? 'T23:59:59.999' : 'T00:00:00.000';
    const ts = new Date(`${val}${suffix}`).getTime();
    return Number.isNaN(ts) ? null : ts;
  }
  // YYYY-MM
  const ym = val.match(/^(\d{4})-(\d{2})$/);
  if (ym) {
    const year = Number(ym[1]);
    const month = Number(ym[2]);
    if (month < 1 || month > 12) return null;
    if (endOfDay) {
      return new Date(year, month, 0, 23, 59, 59, 999).getTime();
    }
    return new Date(year, month - 1, 1, 0, 0, 0, 0).getTime();
  }
  // YYYY
  if (/^\d{4}$/.test(val)) {
    const year = Number(val);
    if (year < 1970 || year > 2100) return null;
    return endOfDay
      ? new Date(year, 11, 31, 23, 59, 59, 999).getTime()
      : new Date(year, 0, 1, 0, 0, 0, 0).getTime();
  }
  return null;
}

function parseRelativeAgeToken(val: string, nowMs: number): number | null {
  const m = val.toLowerCase().match(/^(\d+)(d|w|m|y)$/);
  if (!m) return null;
  const amount = Number(m[1]);
  const unit = m[2];
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const dayMs = 86_400_000;
  if (unit === 'd') return nowMs - amount * dayMs;
  if (unit === 'w') return nowMs - amount * 7 * dayMs;
  if (unit === 'm') return nowMs - amount * 30 * dayMs;
  if (unit === 'y') return nowMs - amount * 365 * dayMs;
  return null;
}

export function parseSizeToken(val: string): number | null {
  const m = val.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(b|k|kb|m|mb|g|gb)?$/);
  if (!m) return null;
  const num = Number(m[1]);
  if (!Number.isFinite(num) || num < 0) return null;
  const unit = m[2] || 'b';
  if (unit === 'k' || unit === 'kb') return Math.round(num * 1024);
  if (unit === 'm' || unit === 'mb') return Math.round(num * 1024 * 1024);
  if (unit === 'g' || unit === 'gb') return Math.round(num * 1024 * 1024 * 1024);
  return Math.round(num);
}

function createEmptyClause(): ParsedSearchClause {
  return {
    textTerms: [],
    bodyTerms: [],
    excludedTerms: [],
    fromTerms: [],
    excludedFromTerms: [],
    toTerms: [],
    excludedToTerms: [],
    subjectTerms: [],
    excludedSubjectTerms: [],
    folderTerms: [],
    excludedFolderTerms: [],
    filenameTerms: [],
    extensions: [],
    excludedExtensions: [],
    itemKinds: [],
    hasAttachment: false,
    afterTs: null,
    beforeTs: null,
    minSizeBytes: null,
    maxSizeBytes: null,
  };
}

function parsePipeVariants(val: string): TermVariants[] {
  return val
    .split('|')
    .map((p) => p.trim())
    .filter(Boolean)
    .map(expandTermVariants);
}

/**
 * Parses Gmail/Outlook-style power search queries with:
 * - Diacritic & German umlaut/digraph folding (`Müller` ↔ `Mueller` ↔ `Muller`, `ß` ↔ `ss`)
 * - Boolean `OR` / `||` clauses and `|` pipe alternatives inside operators (`ext:pdf|docx`, `from:a|b`)
 * - `from:`, `to:`, `cc:`, `subject:`, `body:`, `folder:`/`in:`, `has:attachment`, `ext:`, `filename:`
 * - `larger:` / `smaller:` size filters (`larger:5mb`, `smaller:500kb`)
 * - Flexible dates (`after:2026`, `after:2026-05`, `after:2026-05-01`, `newer_than:30d`, `older_than:1y`)
 * - `type:mail|calendar|contact|task`, `is:unread|read|starred`, `"quoted phrases"`, and `-negation`
 */
export function parseSearchQuery(raw: string, nowMs: number = Date.now()): ParsedSearchQuery {
  const tokens = tokenizeQuery(raw.trim());

  // First pass: bind tight `A OR B` between two free-text terms or two same-key positive operators
  // (e.g., `invoice OR rechnung ext:pdf` -> `(invoice OR rechnung) AND ext:pdf`,
  // `from:alice OR from:bob` -> `from:alice|bob`), while splitting heterogeneous ORs (e.g. `from:a OR to:a`)
  // into separate top-level clauses.
  type ClauseUnit =
    | { kind: 'token'; tok: RawToken }
    | { kind: 'textOrGroup'; rawTerms: string[] };

  const clauseUnitGroups: ClauseUnit[][] = [[]];
  let idx = 0;

  while (idx < tokens.length) {
    const cur = tokens[idx];
    const isOrOp = !cur.startsWithQuote && (cur.text === 'OR' || cur.text === '||');

    if (isOrOp) {
      const currentClause = clauseUnitGroups[clauseUnitGroups.length - 1];
      const prevUnit = currentClause[currentClause.length - 1];
      const nextTok = tokens[idx + 1];

      if (prevUnit && nextTok && !isNegatedToken(nextTok)) {
        const nextKey = getOperatorKey(nextTok);

        // Case 1: chain onto an existing free-text OR group (`a OR b OR c`)
        if (prevUnit.kind === 'textOrGroup' && nextKey === null) {
          prevUnit.rawTerms.push(nextTok.text);
          idx += 2;
          continue;
        }

        // Case 2: two adjacent positive free-text tokens (`invoice OR rechnung`)
        if (
          prevUnit.kind === 'token' &&
          !isNegatedToken(prevUnit.tok) &&
          getOperatorKey(prevUnit.tok) === null &&
          nextKey === null
        ) {
          currentClause[currentClause.length - 1] = {
            kind: 'textOrGroup',
            rawTerms: [prevUnit.tok.text, nextTok.text],
          };
          idx += 2;
          continue;
        }

        // Case 3: two adjacent positive operators with the same key (`from:a OR from:b`, `ext:pdf OR ext:docx`)
        if (
          prevUnit.kind === 'token' &&
          !isNegatedToken(prevUnit.tok) &&
          nextKey !== null &&
          getOperatorKey(prevUnit.tok) === nextKey &&
          ['from', 'to', 'cc', 'bcc', 'subject', 'folder', 'in', 'ext', 'filename', 'file', 'attachment', 'type'].includes(
            nextKey,
          )
        ) {
          const prevVal = prevUnit.tok.text.slice(prevUnit.tok.text.indexOf(':') + 1);
          const nextVal = nextTok.text.slice(nextTok.text.indexOf(':') + 1);
          currentClause[currentClause.length - 1] = {
            kind: 'token',
            tok: {
              text: `${nextKey}:${prevVal}|${nextVal}`,
              startsWithQuote: false,
            },
          };
          idx += 2;
          continue;
        }
      }

      if (currentClause.length > 0) {
        clauseUnitGroups.push([]);
      }
      idx += 1;
      continue;
    }

    clauseUnitGroups[clauseUnitGroups.length - 1].push({ kind: 'token', tok: cur });
    idx += 1;
  }

  const nonEmptyGroups = clauseUnitGroups.filter((g) => g.length > 0);
  const clauses: ParsedSearchClause[] = [];
  const highlightRaw: string[] = [];

  for (const group of nonEmptyGroups) {
    const clause = createEmptyClause();

    for (const unit of group) {
      if (unit.kind === 'textOrGroup') {
        const alts = unit.rawTerms
          .map(expandTermVariants)
          .filter((tv) => tv.variants.length > 0);
        if (alts.length > 0) {
          clause.textTerms.push(alts);
          for (const a of alts) highlightRaw.push(a.raw);
        }
        continue;
      }

      const tok = unit.tok;
      const token = tok.text;
      const isNegated = isNegatedToken(tok);
      const body = isNegated ? token.slice(1) : token;
      const colonIdx = tok.startsWithQuote ? -1 : body.indexOf(':');

      if (colonIdx > 0 && colonIdx < body.length - 1) {
        const key = body.slice(0, colonIdx).toLowerCase();
        const val = body.slice(colonIdx + 1).trim();
        const valLower = val.toLowerCase();

        if (key === 'from') {
          if (isNegated) {
            clause.excludedFromTerms.push(...parsePipeVariants(val));
          } else {
            const alts = parsePipeVariants(val);
            if (alts.length > 0) {
              clause.fromTerms.push(alts);
              for (const a of alts) highlightRaw.push(a.raw);
            }
          }
          continue;
        }
        if (key === 'to' || key === 'cc' || key === 'bcc') {
          if (isNegated) {
            clause.excludedToTerms.push(...parsePipeVariants(val));
          } else {
            const alts = parsePipeVariants(val);
            if (alts.length > 0) {
              clause.toTerms.push(alts);
              for (const a of alts) highlightRaw.push(a.raw);
            }
          }
          continue;
        }
        if (key === 'subject') {
          if (isNegated) {
            clause.excludedSubjectTerms.push(...parsePipeVariants(val));
          } else {
            const alts = parsePipeVariants(val);
            if (alts.length > 0) {
              clause.subjectTerms.push(alts);
              for (const a of alts) highlightRaw.push(a.raw);
            }
          }
          continue;
        }
        if (key === 'body') {
          if (isNegated) {
            clause.excludedTerms.push(...parsePipeVariants(val));
          } else {
            const alts = parsePipeVariants(val);
            for (const a of alts) {
              clause.bodyTerms.push(a);
              highlightRaw.push(a.raw);
            }
          }
          continue;
        }
        if (key === 'folder' || key === 'in') {
          if (isNegated) {
            clause.excludedFolderTerms.push(...parsePipeVariants(val));
          } else {
            const alts = parsePipeVariants(val);
            if (alts.length > 0) clause.folderTerms.push(alts);
          }
          continue;
        }
        if (key === 'has' && (valLower === 'attachment' || valLower === 'attachments')) {
          clause.hasAttachment = !isNegated;
          continue;
        }
        if (key === 'ext') {
          const exts = valLower
            .split('|')
            .map((e) => e.trim().replace(/^\./, ''))
            .filter(Boolean);
          if (exts.length > 0) {
            if (isNegated) {
              clause.excludedExtensions.push(...exts);
            } else {
              clause.extensions.push(exts);
              clause.hasAttachment = true;
            }
          }
          continue;
        }
        if (key === 'filename' || key === 'file' || key === 'attachment') {
          const alts = parsePipeVariants(val);
          if (alts.length > 0) {
            clause.filenameTerms.push(alts);
            clause.hasAttachment = true;
            for (const a of alts) highlightRaw.push(a.raw);
          }
          continue;
        }
        if (key === 'type') {
          const kindTokens = valLower.split('|').map((s) => s.trim());
          for (const k of kindTokens) {
            if (k === 'mail' || k === 'email') clause.itemKinds.push('mail');
            else if (k === 'calendar' || k === 'event' || k === 'meeting') clause.itemKinds.push('calendar');
            else if (k === 'contact' || k === 'contacts') clause.itemKinds.push('contact');
            else if (k === 'task' || k === 'tasks') clause.itemKinds.push('task');
          }
          continue;
        }
        if (key === 'after' || key === 'since') {
          const ts = parseFlexibleDateToken(val, false);
          if (ts !== null) clause.afterTs = ts;
          continue;
        }
        if (key === 'before' || key === 'until') {
          const ts = parseFlexibleDateToken(val, true);
          if (ts !== null) clause.beforeTs = ts;
          continue;
        }
        if (key === 'newer_than' || key === 'newer') {
          const ts = parseRelativeAgeToken(val, nowMs);
          if (ts !== null) clause.afterTs = ts;
          continue;
        }
        if (key === 'older_than' || key === 'older') {
          const ts = parseRelativeAgeToken(val, nowMs);
          if (ts !== null) clause.beforeTs = ts;
          continue;
        }
        if (key === 'larger' || key === 'size' || key === 'minsize') {
          const bytes = parseSizeToken(val);
          if (bytes !== null) clause.minSizeBytes = bytes;
          continue;
        }
        if (key === 'smaller' || key === 'maxsize') {
          const bytes = parseSizeToken(val);
          if (bytes !== null) clause.maxSizeBytes = bytes;
          continue;
        }
        if (key === 'is') {
          if (valLower === 'unread') clause.isUnread = !isNegated;
          else if (valLower === 'read') clause.isUnread = isNegated;
          else if (valLower === 'starred' || valLower === 'bookmarked') {
            clause.isStarred = !isNegated;
          }
          continue;
        }
      }

      const tv = expandTermVariants(body);
      if (isNegated) {
        if (tv.variants.length > 0) clause.excludedTerms.push(tv);
      } else if (tv.variants.length > 0) {
        clause.textTerms.push([tv]);
        highlightRaw.push(body);
      }
    }

    clauses.push(clause);
  }

  if (clauses.length === 0) {
    clauses.push(createEmptyClause());
  }

  // Deduplicate highlight terms (longest first so substring highlights don't split longer matches)
  const uniqueHighlight = new Map<string, string>();
  for (const t of highlightRaw) {
    const clean = t.trim();
    if (clean.length >= 2) {
      uniqueHighlight.set(foldDiacritics(clean), clean);
    }
  }
  const highlightTerms = Array.from(uniqueHighlight.values()).toSorted(
    (a, b) => b.length - a.length,
  );

  // Flatten convenience summary fields across clauses
  const textTerms = clauses.flatMap((c) => c.textTerms.flatMap((g) => g.map((t) => t.variants[0])));
  const bodyTerms = clauses.flatMap((c) => c.bodyTerms.map((t) => t.variants[0]));
  const excludedTerms = clauses.flatMap((c) => c.excludedTerms.map((t) => t.variants[0]));
  const fromTerms = clauses.flatMap((c) => c.fromTerms.flatMap((g) => g.map((t) => t.variants[0])));
  const excludedFromTerms = clauses.flatMap((c) => c.excludedFromTerms.map((t) => t.variants[0]));
  const toTerms = clauses.flatMap((c) => c.toTerms.flatMap((g) => g.map((t) => t.variants[0])));
  const subjectTerms = clauses.flatMap((c) =>
    c.subjectTerms.flatMap((g) => g.map((t) => t.variants[0])),
  );
  const folderTerms = clauses.flatMap((c) =>
    c.folderTerms.flatMap((g) => g.map((t) => t.variants[0])),
  );
  const filenameTerms = clauses.flatMap((c) =>
    c.filenameTerms.flatMap((g) => g.map((t) => t.variants[0])),
  );
  const extensions = clauses.flatMap((c) => c.extensions.flat());
  const itemKinds = Array.from(new Set(clauses.flatMap((c) => c.itemKinds)));
  const hasAttachment = clauses.every((c) => c.hasAttachment);
  const isUnread = clauses.length === 1 ? clauses[0].isUnread : clauses.find((c) => c.isUnread !== undefined)?.isUnread;
  const isStarred = clauses.length === 1 ? clauses[0].isStarred : clauses.find((c) => c.isStarred !== undefined)?.isStarred;
  const afterTs = clauses.length === 1 ? clauses[0].afterTs : null;
  const beforeTs = clauses.length === 1 ? clauses[0].beforeTs : null;
  const minSizeBytes = clauses.length === 1 ? clauses[0].minSizeBytes : null;
  const maxSizeBytes = clauses.length === 1 ? clauses[0].maxSizeBytes : null;
  const requiresBodySearch = clauses.some((c) => c.bodyTerms.length > 0);
  const hasTextTerms =
    textTerms.length > 0 ||
    bodyTerms.length > 0 ||
    subjectTerms.length > 0 ||
    fromTerms.length > 0 ||
    toTerms.length > 0 ||
    filenameTerms.length > 0;

  const hasAnyCriteria =
    nonEmptyGroups.length > 0 &&
    clauses.some(
      (c) =>
        c.textTerms.length > 0 ||
        c.bodyTerms.length > 0 ||
        c.excludedTerms.length > 0 ||
        c.fromTerms.length > 0 ||
        c.excludedFromTerms.length > 0 ||
        c.toTerms.length > 0 ||
        c.excludedToTerms.length > 0 ||
        c.subjectTerms.length > 0 ||
        c.excludedSubjectTerms.length > 0 ||
        c.folderTerms.length > 0 ||
        c.excludedFolderTerms.length > 0 ||
        c.filenameTerms.length > 0 ||
        c.extensions.length > 0 ||
        c.excludedExtensions.length > 0 ||
        c.itemKinds.length > 0 ||
        c.hasAttachment ||
        c.isUnread !== undefined ||
        c.isStarred !== undefined ||
        c.afterTs !== null ||
        c.beforeTs !== null ||
        c.minSizeBytes !== null ||
        c.maxSizeBytes !== null,
    );

  return {
    raw,
    clauses,
    textTerms,
    bodyTerms,
    excludedTerms,
    fromTerms,
    excludedFromTerms,
    toTerms,
    subjectTerms,
    folderTerms,
    filenameTerms,
    extensions,
    itemKinds,
    hasAttachment,
    isUnread,
    isStarred,
    afterTs,
    beforeTs,
    minSizeBytes,
    maxSizeBytes,
    requiresBodySearch,
    highlightTerms,
    hasAnyCriteria,
    hasTextTerms,
  };
}

export interface HeaderMatchOptions {
  hasAttachmentsOnly: boolean;
  fromTs: number | null;
  toTs: number | null;
  starredOnly?: boolean;
  starredSet?: ReadonlySet<string>;
  minSizeBytes?: number;
  itemKind?: ItemKind | '';
}

export interface ClauseEvaluation {
  clause: ParsedSearchClause;
  passesPreFilter: boolean;
  matchesHeaderText: boolean;
  needsAttachmentCheck: boolean;
  needsBodyCheck: boolean;
  missingTextTerms: TermVariants[][];
  score: number;
  matchSource?: MessageSummary['matchSource'];
}

export interface HeaderMatchResult {
  passesPreFilter: boolean;
  matchesHeaderText: boolean;
  needsAttachmentCheck: boolean;
  needsBodyCheck: boolean;
  /** Clauses that passed metadata pre-filtering and are eligible to match via header/attachments/body */
  candidateClauses: ClauseEvaluation[];
  score: number;
  matchSource?: MessageSummary['matchSource'];
}

function evaluateSingleClause(
  msg: MessageSummary,
  clause: ParsedSearchClause,
  options: HeaderMatchOptions,
  haystacks: {
    sender: string;
    to: string;
    subject: string;
    folder: string;
    snippet: string;
    date: string;
    combined: string;
  },
): ClauseEvaluation {
  const fail: ClauseEvaluation = {
    clause,
    passesPreFilter: false,
    matchesHeaderText: false,
    needsAttachmentCheck: false,
    needsBodyCheck: false,
    missingTextTerms: [],
    score: 0,
  };

  if ((options.hasAttachmentsOnly || clause.hasAttachment) && !msg.hasAttachments) {
    return fail;
  }

  const effectiveFromTs =
    options.fromTs !== null && clause.afterTs !== null
      ? Math.max(options.fromTs, clause.afterTs)
      : (options.fromTs ?? clause.afterTs);
  const effectiveToTs =
    options.toTs !== null && clause.beforeTs !== null
      ? Math.min(options.toTs, clause.beforeTs)
      : (options.toTs ?? clause.beforeTs);

  if (
    effectiveFromTs !== null &&
    !Number.isNaN(effectiveFromTs) &&
    (msg.timestamp === 0 || msg.timestamp < effectiveFromTs)
  ) {
    return fail;
  }
  if (
    effectiveToTs !== null &&
    !Number.isNaN(effectiveToTs) &&
    (msg.timestamp === 0 || msg.timestamp > effectiveToTs)
  ) {
    return fail;
  }

  const effectiveMinSize =
    options.minSizeBytes && clause.minSizeBytes !== null
      ? Math.max(options.minSizeBytes, clause.minSizeBytes)
      : (options.minSizeBytes || clause.minSizeBytes);
  if (effectiveMinSize && (msg.size ?? 0) < effectiveMinSize) {
    return fail;
  }
  if (clause.maxSizeBytes !== null && (msg.size ?? 0) > clause.maxSizeBytes) {
    return fail;
  }

  if (clause.isUnread !== undefined && !msg.isRead !== clause.isUnread) {
    return fail;
  }

  const requireStarred = options.starredOnly ? true : clause.isStarred;
  if (requireStarred !== undefined && options.starredSet) {
    if (options.starredSet.has(msg.id) !== requireStarred) {
      return fail;
    }
  }

  const msgKind = msg.itemKind ?? 'mail';
  if (options.itemKind && msgKind !== options.itemKind) {
    return fail;
  }
  if (clause.itemKinds.length > 0 && !clause.itemKinds.includes(msgKind)) {
    return fail;
  }

  for (const alts of clause.fromTerms) {
    if (!alts.some((t) => matchesTermVariants(haystacks.sender, t))) return fail;
  }
  for (const term of clause.excludedFromTerms) {
    if (matchesTermVariants(haystacks.sender, term)) return fail;
  }

  for (const alts of clause.toTerms) {
    if (!alts.some((t) => matchesTermVariants(haystacks.to, t))) return fail;
  }
  for (const term of clause.excludedToTerms) {
    if (matchesTermVariants(haystacks.to, term)) return fail;
  }

  for (const alts of clause.subjectTerms) {
    if (!alts.some((t) => matchesTermVariants(haystacks.subject, t))) return fail;
  }
  for (const term of clause.excludedSubjectTerms) {
    if (matchesTermVariants(haystacks.subject, term)) return fail;
  }

  for (const alts of clause.folderTerms) {
    if (!alts.some((t) => matchesTermVariants(haystacks.folder, t))) return fail;
  }
  for (const term of clause.excludedFolderTerms) {
    if (matchesTermVariants(haystacks.folder, term)) return fail;
  }

  for (const excluded of clause.excludedTerms) {
    if (matchesTermVariants(haystacks.combined, excluded)) return fail;
  }

  const needsAttachmentCheck =
    clause.extensions.length > 0 ||
    clause.excludedExtensions.length > 0 ||
    clause.filenameTerms.length > 0;

  let score = 0;
  let matchSource: MessageSummary['matchSource'];

  // Score operator hits
  if (clause.subjectTerms.length > 0) {
    score += 55 * clause.subjectTerms.length;
    matchSource = 'subject';
  }
  if (clause.fromTerms.length > 0) {
    score += 40 * clause.fromTerms.length;
    if (!matchSource) matchSource = 'sender';
  }
  if (clause.toTerms.length > 0) {
    score += 25 * clause.toTerms.length;
    if (!matchSource) matchSource = 'recipient';
  }

  // Evaluate free-text OR-groups against headers and track any groups still needing body search
  const missingTextTerms: TermVariants[][] = [];
  let subjectHits = 0;

  for (const group of clause.textTerms) {
    let groupMatched = false;
    let bestGroupScore = 0;
    let groupSubjectHit = false;
    let groupSource: MessageSummary['matchSource'];

    for (const tv of group) {
      const inSubject = matchesTermVariants(haystacks.subject, tv);
      const inSender = matchesTermVariants(haystacks.sender, tv);
      const inTo = matchesTermVariants(haystacks.to, tv);
      const inSnippet = matchesTermVariants(haystacks.snippet, tv);
      const inDate = matchesTermVariants(haystacks.date, tv);

      if (inSubject || inSender || inTo || inSnippet || inDate) {
        groupMatched = true;
        let termScore = 0;
        let termSource: MessageSummary['matchSource'];
        if (inSubject) {
          groupSubjectHit = true;
          const wordHit = tv.variants.some((v) => matchesWordBoundary(haystacks.subject, v));
          termScore += wordHit ? 65 : 45;
          termSource = 'subject';
        }
        if (inSender) {
          termScore += 35;
          if (!termSource) termSource = 'sender';
        }
        if (inTo) {
          termScore += 20;
          if (!termSource) termSource = 'recipient';
        }
        if (inSnippet) {
          termScore += 18;
          if (!termSource) termSource = 'body';
        }
        if (inDate) {
          termScore += 10;
        }
        if (termScore > bestGroupScore) {
          bestGroupScore = termScore;
          groupSource = termSource;
        }
      }
    }

    if (groupMatched) {
      score += bestGroupScore;
      if (groupSubjectHit) subjectHits += 1;
      if (groupSource === 'subject') {
        matchSource = 'subject';
      } else if (groupSource && !matchSource) {
        matchSource = groupSource;
      }
    } else {
      missingTextTerms.push(group);
    }
  }

  if (clause.textTerms.length > 1 && subjectHits === clause.textTerms.length) {
    score += 35; // Bonus when all query groups appear together in the subject
  }
  if (
    clause.textTerms.length === 1 &&
    clause.textTerms[0].some((tv) => tv.variants.includes(haystacks.subject))
  ) {
    score += 90; // Exact subject match boost
  }

  // Gentle recency tie-breaker (0..12 points) so equally relevant messages favor newer ones
  if (msg.timestamp > 0) {
    const ageDays = Math.max(0, (Date.now() - msg.timestamp) / 86_400_000);
    score += Math.round(12 / (1 + ageDays / 180));
  }

  const needsBodyCheck = missingTextTerms.length > 0 || clause.bodyTerms.length > 0;
  const matchesHeaderText = !needsBodyCheck;

  return {
    clause,
    passesPreFilter: true,
    matchesHeaderText,
    needsAttachmentCheck,
    needsBodyCheck,
    missingTextTerms,
    score,
    matchSource,
  };
}

export function evaluateMessageHeaderFilter(
  msg: MessageSummary,
  parsed: ParsedSearchQuery,
  options: HeaderMatchOptions,
): HeaderMatchResult {
  const haystacks = {
    sender: foldDiacritics(`${msg.senderName} ${msg.senderAddress}`),
    to: foldDiacritics(msg.toSummary),
    subject: foldDiacritics(msg.subject),
    folder: foldDiacritics(msg.folderPath),
    snippet: foldDiacritics(msg.snippet),
    date: foldDiacritics(msg.date ?? ''),
    combined: '',
  };
  haystacks.combined = `${haystacks.subject}\n${haystacks.sender}\n${haystacks.to}\n${haystacks.date}\n${haystacks.snippet}`;

  const candidateClauses: ClauseEvaluation[] = [];
  let anyHeaderMatch = false;
  let anyNeedsAtt = false;
  let anyNeedsBody = false;
  let bestScore = 0;
  let bestSource: MessageSummary['matchSource'];

  for (const clause of parsed.clauses) {
    const ev = evaluateSingleClause(msg, clause, options, haystacks);
    if (!ev.passesPreFilter) continue;
    candidateClauses.push(ev);
    if (ev.matchesHeaderText) anyHeaderMatch = true;
    if (ev.needsAttachmentCheck) anyNeedsAtt = true;
    if (ev.needsBodyCheck) anyNeedsBody = true;
    if (ev.score > bestScore) {
      bestScore = ev.score;
      bestSource = ev.matchSource;
    }
  }

  return {
    passesPreFilter: candidateClauses.length > 0,
    matchesHeaderText: anyHeaderMatch,
    needsAttachmentCheck: anyNeedsAtt,
    needsBodyCheck: anyNeedsBody,
    candidateClauses,
    score: bestScore,
    matchSource: bestSource,
  };
}

export function matchesClauseAttachments(
  filenames: readonly string[],
  clause: ParsedSearchClause,
): boolean {
  const needsCheck =
    clause.extensions.length > 0 ||
    clause.excludedExtensions.length > 0 ||
    clause.filenameTerms.length > 0;
  if (!needsCheck) return true;

  const foldedNames = filenames.map((n) => foldDiacritics(n));

  for (const exclExt of clause.excludedExtensions) {
    if (foldedNames.some((n) => n.endsWith(`.${exclExt}`))) return false;
  }

  if (clause.extensions.length === 0 && clause.filenameTerms.length === 0) {
    return true;
  }
  if (foldedNames.length === 0) return false;

  for (const extGroup of clause.extensions) {
    const groupHit = extGroup.some((ext) => foldedNames.some((n) => n.endsWith(`.${ext}`)));
    if (!groupHit) return false;
  }

  for (const nameGroup of clause.filenameTerms) {
    const groupHit = nameGroup.some((tv) =>
      foldedNames.some((n) => matchesTermVariants(n, tv)),
    );
    if (!groupHit) return false;
  }

  return true;
}

export function matchesAttachmentFilenames(
  filenames: readonly string[],
  parsed: ParsedSearchQuery,
): boolean {
  return parsed.clauses.some((clause) => matchesClauseAttachments(filenames, clause));
}

/**
 * Checks whether a message body satisfies a clause's remaining missing text terms, explicit `body:`
 * terms, and `-excluded` terms. Combined header+body queries (e.g., `invoice` in subject + `zurich`
 * in body) work seamlessly because only `missingTextTerms` are required from the body.
 */
export function matchesClauseBody(
  bodyText: string,
  clauseEval: ClauseEvaluation,
): { matched: boolean; bonusScore: number; matchedTerm?: TermVariants } {
  const foldedBody = foldDiacritics(bodyText);

  for (const excluded of clauseEval.clause.excludedTerms) {
    if (matchesTermVariants(foldedBody, excluded)) {
      return { matched: false, bonusScore: 0 };
    }
  }

  let bonusScore = 0;
  let firstMatched: TermVariants | undefined;

  for (const group of clauseEval.missingTextTerms) {
    const hit = group.find((tv) => matchesTermVariants(foldedBody, tv));
    if (!hit) return { matched: false, bonusScore: 0 };
    if (!firstMatched) firstMatched = hit;
    const wordHit = hit.variants.some((v) => matchesWordBoundary(foldedBody, v));
    bonusScore += wordHit ? 22 : 14;
  }

  for (const tv of clauseEval.clause.bodyTerms) {
    if (!matchesTermVariants(foldedBody, tv)) {
      return { matched: false, bonusScore: 0 };
    }
    if (!firstMatched) firstMatched = tv;
    const wordHit = tv.variants.some((v) => matchesWordBoundary(foldedBody, v));
    bonusScore += wordHit ? 22 : 14;
  }

  return { matched: true, bonusScore, matchedTerm: firstMatched };
}

export function matchesBodyTerms(bodyText: string, parsed: ParsedSearchQuery): boolean {
  const foldedBody = foldDiacritics(bodyText);
  return parsed.clauses.some((clause) => {
    for (const excluded of clause.excludedTerms) {
      if (matchesTermVariants(foldedBody, excluded)) return false;
    }
    const textOk = clause.textTerms.every((group) =>
      group.some((tv) => matchesTermVariants(foldedBody, tv)),
    );
    if (!textOk) return false;
    return clause.bodyTerms.every((tv) => matchesTermVariants(foldedBody, tv));
  });
}

/**
 * Checks whether a PST/MBOX folder path can possibly satisfy the query's `folder:` / `-folder:`
 * constraints across at least one OR clause so non-matching folders can be skipped outright.
 */
export function folderPathCouldMatchQuery(folderPath: string, parsed: ParsedSearchQuery): boolean {
  const foldedPath = foldDiacritics(folderPath);
  return parsed.clauses.some((clause) => {
    for (const alts of clause.folderTerms) {
      if (!alts.some((tv) => matchesTermVariants(foldedPath, tv))) return false;
    }
    for (const excl of clause.excludedFolderTerms) {
      if (matchesTermVariants(foldedPath, excl)) return false;
    }
    return true;
  });
}

/**
 * Extracts clickable active operator chips from a raw query string so users can inspect
 * and remove individual operators without manually editing syntax.
 */
export function extractQueryOperatorTokens(raw: string): Array<{ rawToken: string; label: string }> {
  const out: Array<{ rawToken: string; label: string }> = [];
  const regex = /(-?[a-zA-Z_]+:(?:"[^"]+"|\S+))/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(raw)) !== null) {
    const token = match[1];
    const key = token.replace(/^-/, '').split(':')[0].toLowerCase();
    if (
      [
        'from',
        'to',
        'cc',
        'bcc',
        'subject',
        'body',
        'folder',
        'in',
        'has',
        'ext',
        'filename',
        'file',
        'attachment',
        'type',
        'after',
        'since',
        'before',
        'until',
        'newer_than',
        'newer',
        'older_than',
        'older',
        'larger',
        'smaller',
        'size',
        'minsize',
        'maxsize',
        'is',
      ].includes(key)
    ) {
      out.push({ rawToken: token, label: token });
    }
  }
  return out;
}

export function removeTokenFromQuery(raw: string, tokenToRemove: string): string {
  const idx = raw.indexOf(tokenToRemove);
  if (idx === -1) return raw;
  const before = raw.slice(0, idx);
  const after = raw.slice(idx + tokenToRemove.length);
  return `${before} ${after}`.replace(/\s+/g, ' ').trim();
}
